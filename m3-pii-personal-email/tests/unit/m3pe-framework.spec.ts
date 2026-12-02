/**
 * Self-tests of the M3 PII personal-email suite (project m3pe-unit; no network, no .env needed; part of npm run verify).
 */
import { expect, test } from '@playwright/test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { Logger } from '../../../core/utils/logger';
import { maskSecretsOnly } from '../../../core/utils/redaction';
import { assertSuiteFiltered } from '../../../m2/src/db/app-db';
import { allTitles, M3PE_CASES, titleOf } from '../../scripts/m3pe-cases.data';
import { M3PE_QUESTIONS } from '../../scripts/m3pe-questions';
import { ROUTES } from '../../src/client';
import { loadM3peConfig } from '../../src/config';
import {
  DbDummyWriter,
  DUMMY_DISABLED_REASON,
  DUMMY_SQL,
  dummyRefusal,
  DummyWriteGuardError,
  type EmailRowWrite,
} from '../../src/db-dummy-writer';
import { resetRefusal } from '../../src/checks';
import {
  AISLE_EMAIL_PATTERN,
  HARDCODED_EMAIL,
  isMailSafeAddress,
  malformedEmail,
  domainRefusal,
  dummyEmail,
  dummyPattern,
  EmailGuardError,
  realEmail,
  realPattern,
} from '../../src/emails';
import { emailOf } from '../../src/pii-reader';
import { piiEmailKey, profileKey, redisRefusal, submissionKey, type PeKeyScope } from '../../src/redis-keys';
import { PeSessions, PhoneGuardError, phoneRefusal, SessionError } from '../../src/session';
import { headersFor } from '../../../m5-pii-freetext/src/client';

const SUITE = path.resolve(__dirname, '../..');
const SELF = path.resolve(__filename);
const RUN = 'qa-m2-20261201t101010-abcd';
const DOMAIN = 'example.test';

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f);
    return statSync(p).isDirectory() ? files(p) : /\.(ts|json|md)$/.test(f) ? [p] : [];
  });
}
const code = () =>
  ['src', 'tests', 'scripts', 'config', 'docs']
    .flatMap((d) => files(path.join(SUITE, d)))
    .filter((f) => f !== SELF);

test.describe('M3PE framework self-tests', () => {
  test('UT-M3PE-001 every case is well formed and has exactly one peCase registration', () => {
    const ids = new Set<string>();
    const qids = new Set(M3PE_QUESTIONS.map((q) => q.id));
    for (const c of M3PE_CASES) {
      expect(c.id, 'ID format').toMatch(/^M3PE-(WRT|RD|CMS|NEG)-\d{3}$/);
      expect(ids.has(c.id), `${c.id} repeated`).toBe(false);
      ids.add(c.id);
      expect(c.id.split('-')[1]).toBe(c.area);
      expect(c.variants.length, `${c.id} variants`).toBeGreaterThan(0);
      expect(
        c.expected.length && c.source.length && c.steps.length,
        `${c.id} expected/source/steps`,
      ).toBeTruthy();
      if (c.status === 'Opt-in') expect(c.optIn, `${c.id} opt-in env`).toBeTruthy();
      if (c.status === 'Blocked') expect(c.blockedReason, `${c.id} block reason`).toMatch(/M3PEQ-\d{2}/);
      for (const q of c.questions) expect(qids.has(q), `${c.id} cites unknown ${q}`).toBe(true);
      if (c.status !== 'Blocked' && c.source.includes('from code'))
        expect(c.source, `${c.id}: code-derived source is labelled`).toContain('confirm with Dev');
    }
    for (const id of ['M3PE-WRT-001', 'M3PE-RD-001'])
      expect(M3PE_CASES.find((c) => c.id === id)!.variants, `${id}: app variants`).toEqual([
        'android',
        'ios',
      ]);
    const specs = files(path.join(SUITE, 'tests/scenarios'))
      .map((f) => readFileSync(f, 'utf8'))
      .join('\n');
    const registered = [...specs.matchAll(/peCase\('(M3PE-[A-Z]+-\d{3})'/g)].map((m) => m[1]!);
    expect([...registered].sort()).toEqual([...ids].sort());
    expect(new Set(allTitles()).size, 'titles are unique').toBe(allTitles().length);
    expect(
      titleOf(
        M3PE_CASES.find((c) => c.id === 'M3PE-WRT-001')!,
        'ios',
      ),
    ).toBe('M3PE-WRT-001 App onboarding submit saves the email — both copies written [ios]');
  });

  test('UT-M3PE-002 the phone guard allows only 10-digit 1071 numbers, never the 106 series', async () => {
    expect(phoneRefusal('1071000014')).toBeUndefined();
    for (const bad of ['1061616161', '1060000000', '1069696969', '1072000000', '9876543210', '107100001', ''])
      expect(phoneRefusal(bad), bad.slice(0, 3)).toBeDefined();
    const sessions = new PeSessions(
      loadM3peConfig({ M3PE_OWNER_NUMBER: '1061616161', M3PE_READER_NUMBER: '1072000000' }),
      { baseUrl: 'http://127.0.0.1:9', timeoutMs: 500 },
      new Logger({ level: 'error', toConsole: false }),
      RUN,
    );
    // Refused before anything is sent (the base URL is unroutable; a network attempt would fail differently).
    await expect(sessions.pe('owner', 'android')).rejects.toBeInstanceOf(PhoneGuardError);
    await expect(sessions.pe('reader', 'ios')).rejects.toBeInstanceOf(PhoneGuardError);
    expect(sessions.peDevice('owner', 'ios').uniqueIdentifier).toBe(`${RUN}-m3pe-owner-ios`);
    expect(sessions.peDevice('reader', 'android').uniqueIdentifier).toBe(`${RUN}-m3pe-reader-android`);
  });

  test('UT-M3PE-003 synthetic emails: test domain only, run-unique, app pattern, scrubbed', () => {
    const a = realEmail(RUN, 'M3PE-WRT-001', 'android', DOMAIN);
    const b = realEmail(RUN, 'M3PE-WRT-001', 'ios', DOMAIN);
    const d = dummyEmail(RUN, 'M3PE-RD-001', 'android', DOMAIN);
    expect(a).toBe('qa-m3pe-qa-m2-20261201t101010-abcd-wrt-001-android@example.test');
    expect(a).not.toBe(b);
    expect(d).toBe('qa-dummy-plain-qa-m2-20261201t101010-abcd-rd-001-android@example.test');
    for (const e of [a, b, d]) {
      expect(e).toMatch(AISLE_EMAIL_PATTERN);
      expect(e).toBe(e.toLowerCase());
      expect(e.split('@')[0]!.length).toBeLessThanOrEqual(64);
      expect(maskSecretsOnly(`x ${e} y`)).not.toContain(e);
    }
    expect(realPattern(DOMAIN).test(a)).toBe(true);
    expect(realPattern(DOMAIN).test(d)).toBe(false);
    expect(dummyPattern(DOMAIN).test(d)).toBe(true);
    expect(dummyPattern(DOMAIN).test(a)).toBe(false);
    for (const ok of ['example.test', 'qa.invalid', 'example.com', 'x.example'])
      expect(domainRefusal(ok)).toBeUndefined();
    for (const bad of [
      'gmail.com',
      'aisle.co',
      'example.co',
      'Example.test',
      'example.test.com',
      '',
      'a b.test',
    ])
      expect(domainRefusal(bad), bad).toBeDefined();
    expect(() => realEmail(RUN, 'M3PE-WRT-001', 'android', 'gmail.com')).toThrow(EmailGuardError);
    // The app’s pattern refuses what validate_email would replace with HARDCODED_EMAIL.
    for (const bad of ['not-an-email', 'a..b@example.test', '.a@example.test', 'a@.example.test'])
      expect(AISLE_EMAIL_PATTERN.test(bad), bad).toBe(false);
  });

  test('UT-M3PE-004 the PII reply parser finds only the EMAIL item', () => {
    expect(emailOf({ data: { items: [{ field: 'EMAIL', value: 'x@example.test' }], count: 1 } })).toEqual({
      count: 1,
      value: 'x@example.test',
    });
    expect(emailOf({ data: { items: [{ field: 'NAME', value: 'Qa' }] } })).toEqual({
      count: 0,
      value: undefined,
    });
    expect(emailOf({ items: [{ field: 'email', value: 'y@example.test' }] }).value).toBe('y@example.test');
    expect(emailOf(null)).toEqual({ count: 0, value: undefined });
  });

  test('UT-M3PE-005 the dummy writer allows only suite email ↔ dummy on one suite-owned account_emails row', async () => {
    const suite = new Set(['501', '502']);
    const real = realEmail(RUN, 'M3PE-READER', 'android', DOMAIN);
    const dummy = dummyEmail(RUN, 'M3PE-RD-001', 'android', DOMAIN);
    const ok: EmailRowWrite = { rowId: '9', from: real, to: dummy, suiteUserIds: ['501'] };
    expect(dummyRefusal(ok, true, suite, DOMAIN)).toBeUndefined();
    expect(dummyRefusal({ ...ok, from: dummy, to: real }, true, suite, DOMAIN)).toBeUndefined();
    expect(dummyRefusal(ok, false, suite, DOMAIN)).toBe(DUMMY_DISABLED_REASON);
    expect(DUMMY_DISABLED_REASON).toBe('needs dummy write — set M3PE_DB_DUMMY_WRITE=true');
    const bad: Partial<EmailRowWrite>[] = [
      { to: 'someone@gmail.com' },
      { to: 'qa-dummy-plain-x@gmail.com' },
      { from: 'abc@gmail.com' },
      { from: dummy, to: dummy },
      { from: real, to: real },
      { to: "x'; DROP TABLE account_emails; --" },
      { rowId: '1 OR 1=1' },
      { rowId: '' },
      { suiteUserIds: [] },
      { suiteUserIds: ['999'] },
      { suiteUserIds: ['501', '999'] },
      { suiteUserIds: ['501 OR 1=1'] },
    ];
    for (const b of bad)
      expect(dummyRefusal({ ...ok, ...b }, true, suite, DOMAIN), JSON.stringify(b)).toBeDefined();
    // The SQL: one table, one column, current value checked, exactly one referencing profile, owned by the suite.
    expect(DUMMY_SQL).toMatch(/^UPDATE account_emails SET name = \$1 WHERE id = \$2::bigint AND name = \$3 /);
    expect(DUMMY_SQL).toContain('(SELECT count(*) FROM profiles p WHERE p.email_id = account_emails.id) = 1');
    expect(DUMMY_SQL).toContain('p.user_id = ANY($4::bigint[])');
    expect(DUMMY_SQL).not.toMatch(/\b(delete|insert|drop|alter)\b/i);
    // write() refuses before connecting: flag off, and a non-suite account with the flag on.
    const db = {
      engine: 'postgres' as const,
      host: '127.0.0.1',
      port: 9,
      database: 'x',
      user: 'x',
      password: undefined,
      ssl: false,
      connectTimeoutMs: 100,
    };
    const off = new DbDummyWriter(loadM3peConfig({}), db, () => suite);
    await expect(off.write(ok)).rejects.toBeInstanceOf(DummyWriteGuardError);
    const on = new DbDummyWriter(loadM3peConfig({ M3PE_DB_DUMMY_WRITE: 'true' }), db, () => suite);
    await expect(on.write({ ...ok, suiteUserIds: ['777'] })).rejects.toBeInstanceOf(DummyWriteGuardError);
    await expect(on.write({ ...ok, to: 'abc@gmail.com' })).rejects.toBeInstanceOf(DummyWriteGuardError);
    expect(loadM3peConfig({ M3PE_DB_DUMMY_WRITE: 'yes' }).dbDummyWrite).toBe(false);
  });

  test('UT-M3PE-006 the Redis guard allows only the email cache keys of suite user ids / refs', () => {
    const scope: PeKeyScope = { userIds: new Set(['11']), refs: new Set(['ABCD1234']) };
    expect(piiEmailKey('11')).toBe('pii:v1:user:11:email');
    expect(profileKey('ABCD1234')).toBe('AISLE_staging_profile_ABCD1234');
    expect(submissionKey('11')).toBe('AISLE_staging_profile_submission_data_11');
    for (const k of [piiEmailKey('11'), profileKey('ABCD1234'), submissionKey('11')])
      expect(redisRefusal(k, scope), k).toBeUndefined();
    for (const k of [
      piiEmailKey('12'),
      profileKey('OTHER999'),
      submissionKey('12'),
      'pii:v1:user:11:first_name',
      'pii:v1:user:11:phone',
      'pii:v1:user:*:email',
      'AISLE_staging_profile_*',
      'AISLE_staging_configuration_constant',
      `${piiEmailKey('11')} `,
      '',
      undefined,
    ])
      expect(redisRefusal(k, scope), String(k)).toBeDefined();
  });

  test('UT-M3PE-007 the suite never references the key revocation or any promote API', () => {
    const forbidden = [
      ['keys', 'revoke'].join('/'),
      ['', 'promote'].join('/'),
      ['proxy', 'revoke'].join('_'),
      ['proxy', 'promote'].join('_'),
      ['revoke', 'FreeTextKey'].join(''),
      ['promote', 'TransientPhone'].join(''),
    ];
    for (const f of code()) {
      const text = readFileSync(f, 'utf8');
      for (const bad of forbidden)
        expect(text.includes(bad), `${path.relative(SUITE, f)} references ${bad}`).toBe(false);
    }
    for (const r of Object.values(ROUTES))
      for (const bad of forbidden) expect(r.path.includes(bad)).toBe(false);
  });

  test('UT-M3PE-008 requests: hyphenated device headers, webcms for CMS, no credential, no phone_code_id, no console', () => {
    const device = {
      deviceType: 'ios' as const,
      appVersion: '7.9.15',
      uniqueIdentifier: `${RUN}-m3pe-owner-ios`,
    };
    expect(headersFor(ROUTES.submitProfile, device)).toEqual({
      Accept: 'application/json',
      'device-type': 'ios',
      'app-version': '7.9.15',
      'unique-identifier': `${RUN}-m3pe-owner-ios`,
    });
    expect(headersFor(ROUTES.redisDelete, undefined)).toEqual({ Accept: 'application/json', webcms: 'true' });
    for (const r of [
      ROUTES.adminShowUser,
      ROUTES.adminUpdateProfile,
      ROUTES.adminMemberSearch,
      ROUTES.redisGet,
    ])
      expect(r.webcms, r.path).toBe(true);
    for (const f of code().filter((x) => x.endsWith('.ts') && !x.includes(`${path.sep}scripts${path.sep}`))) {
      const text = readFileSync(f, 'utf8');
      expect(text, path.relative(SUITE, f)).not.toMatch(/phone_code_id\s*:/);
      expect(text, path.relative(SUITE, f)).not.toMatch(/console\./);
    }
  });

  test('UT-M3PE-009 config: defaults, and DB write login registered with the scrubber', () => {
    const c = loadM3peConfig({});
    expect(c.numbers).toEqual({
      owner: undefined,
      reader: undefined,
      viewer: undefined,
      throwaway: undefined,
    });
    expect(c.dbDummyWrite).toBe(false);
    expect(c.accountReset).toBe(false);
    expect(c.emailDomain).toBe('example.test');
    expect(loadM3peConfig({ AISLE_TEST_EMAIL_DOMAIN: 'QA.Invalid' }).emailDomain).toBe('qa.invalid');
    expect(loadM3peConfig({ M3PE_ACCOUNT_RESET: '1' }).accountReset).toBe(false);
    const secret = 'm3pe-unit-db-pass-Zq8';
    loadM3peConfig({ M3PE_DB_WRITE_PASSWORD: secret, M3PE_DB_WRITE_USER: 'm3pe_unit_writer' });
    expect(maskSecretsOnly(`pw=${secret}`)).not.toContain(secret);
    expect(maskSecretsOnly('user=m3pe_unit_writer')).not.toContain('m3pe_unit_writer');
  });

  test('UT-M3PE-010 the read-only SQL catalog is suite-filtered, read only and returns no email value', () => {
    const cat = JSON.parse(readFileSync(path.join(SUITE, 'config/db-queries.json'), 'utf8')) as {
      aislewebQueries: Record<string, { sql: string; params: string[] }>;
    };
    expect(Object.keys(cat.aislewebQueries).sort()).toEqual(['m3peEmailReadFlag', 'm3peEmailRow']);
    for (const [n, q] of Object.entries(cat.aislewebQueries)) {
      expect(() => assertSuiteFiltered(n, q)).not.toThrow();
      expect(q.sql.trim()).toMatch(/^SELECT\b/);
      expect(q.sql).not.toMatch(/\b(update|insert|delete|drop|alter)\b/i);
      // account_emails.name is only ever compared, never selected as a column.
      expect(q.sql).not.toMatch(/SELECT[^()]*\be\.name\b\s*(AS|,)/i);
      expect(q.sql).not.toMatch(/,\s*e\.name\s*(AS\b|,|\sFROM)/i);
    }
  });

  test('UT-M3PE-012 the shared abc@gmail.com row and the throwaway account are never written or reset', async () => {
    const suite = new Set(['501']);
    const real = realEmail(RUN, 'M3PE-READER', 'android', DOMAIN);
    const dummy = dummyEmail(RUN, 'M3PE-RD-001', 'android', DOMAIN);
    const bad = malformedEmail(RUN, 'M3PE-WRT-008', 'android', DOMAIN);
    expect(HARDCODED_EMAIL).toBe('abc@gmail.com');
    // Malformed value: no @, fails the app pattern, ends in the test domain, scrubbed.
    expect(bad).toBe('qa-bad-email-qa-m2-20261201t101010-abcd-wrt-008-android.example.test');
    expect(bad.includes('@')).toBe(false);
    expect(AISLE_EMAIL_PATTERN.test(bad)).toBe(false);
    expect(maskSecretsOnly(bad)).not.toContain(bad);
    expect(() => malformedEmail(RUN, 'M3PE-WRT-008', 'android', 'gmail.com')).toThrow(EmailGuardError);
    // Dummy writer: never from / to HARDCODED_EMAIL, the malformed value, or any non-test-domain value.
    for (const v of [
      HARDCODED_EMAIL,
      'ABC@gmail.com',
      bad,
      'qa-m3pe-x@gmail.com',
      'qa-dummy-plain-x@aisle.co',
    ]) {
      expect(
        dummyRefusal({ rowId: '9', from: v, to: dummy, suiteUserIds: ['501'] }, true, suite, DOMAIN),
        v,
      ).toBeDefined();
      expect(
        dummyRefusal({ rowId: '9', from: real, to: v, suiteUserIds: ['501'] }, true, suite, DOMAIN),
        v,
      ).toBeDefined();
      expect(
        dummyRefusal({ rowId: '9', from: dummy, to: v, suiteUserIds: ['501'] }, true, suite, DOMAIN),
        v,
      ).toBeDefined();
    }
    // Reset guard: an account whose email is abc@gmail.com is never reset (the delete would mail it); the throwaway
    // account is never reset at all; test-domain / malformed-test-domain / no email may be (with the flag).
    expect(isMailSafeAddress(HARDCODED_EMAIL, DOMAIN)).toBe(false);
    expect(isMailSafeAddress('x@example.test.gmail.com', DOMAIN)).toBe(false);
    expect(isMailSafeAddress(real, DOMAIN)).toBe(true);
    expect(isMailSafeAddress(bad, DOMAIN)).toBe(true);
    const hard = { emailUnset: false, mailSafe: isMailSafeAddress(HARDCODED_EMAIL, DOMAIN) };
    for (const role of ['owner', 'reader'] as const) {
      expect(resetRefusal(role, hard, true), role).toContain('not on the test domain');
      expect(resetRefusal(role, { emailUnset: false, mailSafe: true }, true)).toBeUndefined();
      expect(resetRefusal(role, { emailUnset: true, mailSafe: false }, true)).toBeUndefined();
      expect(resetRefusal(role, { emailUnset: false, mailSafe: true }, false)).toContain(
        'M3PE_ACCOUNT_RESET',
      );
    }
    for (const row of [hard, { emailUnset: true, mailSafe: true }, { emailUnset: false, mailSafe: true }])
      expect(resetRefusal('throwaway', row, true)).toContain('never reset');
    const sessions = new PeSessions(
      loadM3peConfig({ M3PE_THROWAWAY_NUMBER: '1071000099' }),
      { baseUrl: 'http://127.0.0.1:9', timeoutMs: 500 },
      new Logger({ level: 'error', toConsole: false }),
      RUN,
    );
    const fake = {
      role: 'owner' as const,
      mobileNumber: '1071000099',
      platform: 'android' as const,
      device: sessions.peDevice('throwaway', 'android'),
      token: undefined as never,
      userId: '1',
      ref: 'R1',
    };
    await expect(sessions.resetPe('throwaway', fake)).rejects.toBeInstanceOf(SessionError);
    // The SQL computes the same mail-safe rule.
    const cat = readFileSync(path.join(SUITE, 'config/db-queries.json'), 'utf8');
    expect(cat).toContain("WHEN strpos(e.name, '@') > 0 THEN lower(split_part(e.name, '@', 2)) = $3::text");
    expect(cat).toContain("right(lower(e.name), length($3::text) + 1) = ('.' || $3::text)");
  });

  test('UT-M3PE-011 no real email address or credential appears in the suite files', () => {
    for (const f of code()) {
      const text = readFileSync(f, 'utf8');
      const addrs = [...text.matchAll(/[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi)].map((m) => m[0]);
      for (const a of addrs) {
        const domain = a.split('@')[1]!.toLowerCase();
        // gmail.com appears only as the documented HARDCODED_EMAIL fallback the suite refuses to send.
        const allowed =
          domainRefusal(domain) === undefined || a === 'abc@gmail.com' || a === 'someone@gmail.com';
        expect(allowed, `${path.relative(SUITE, f)}: ${domain}`).toBe(true);
      }
      expect(text, path.relative(SUITE, f)).not.toMatch(/eyJ[A-Za-z0-9_-]{10,}\./);
    }
  });
});
