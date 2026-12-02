/**
 * Self-tests of the M5 PII free-text suite (project m5ft-unit; no network, no .env needed; part of npm run verify).
 */
import { expect, test } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { Logger } from '../../../core/utils/logger';
import { maskSecretsOnly } from '../../../core/utils/redaction';
import { assertSuiteFiltered } from '../../../m2/src/db/app-db';
import { allTitles, M5FT_CASES, titleOf } from '../../scripts/m5ft-cases.data';
import { M5FT_QUESTIONS } from '../../scripts/m5ft-questions';
import { headersFor, ROUTES } from '../../src/client';
import { loadM5ftConfig } from '../../src/config';
import {
  DbDummyWriter,
  DUMMY_DISABLED_REASON,
  DUMMY_TEXT,
  dummyRefusal,
  dummySql,
  DummyWriteGuardError,
  type DummyWrite,
} from '../../src/db-dummy-writer';
import {
  aadFor,
  contextOf,
  decryptEnvelope,
  encryptForTest,
  EnvelopeError,
  FT_FIELDS,
  parseEnvelope,
  type FtFieldName,
} from '../../src/free-text-crypto';
import { conversationKey, piiKey, profileKey, redisRefusal, type FtKeyScope } from '../../src/redis-keys';
import { FtSessions, PhoneGuardError, phoneRefusal } from '../../src/session';
import {
  expectedBio,
  expectedIcebreaker,
  ftText,
  longText,
  NUMBER_WORDS,
  runTag,
  textRuleViolation,
  VOCAB,
} from '../../src/texts';

const SUITE = path.resolve(__dirname, '../..');
const SELF = path.resolve(__filename);

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f);
    return statSync(p).isDirectory() ? files(p) : /\.(ts|json)$/.test(f) ? [p] : [];
  });
}
const code = () =>
  ['src', 'tests', 'scripts', 'config'].flatMap((d) => files(path.join(SUITE, d))).filter((f) => f !== SELF);

test.describe('M5FT framework self-tests', () => {
  test('UT-M5FT-001 every case is well formed and has exactly one ftCase registration', () => {
    const ids = new Set<string>();
    const qids = new Set(M5FT_QUESTIONS.map((q) => q.id));
    for (const c of M5FT_CASES) {
      expect(c.id, 'ID format').toMatch(/^M5FT-(KEY|STY|ICE|CHT|CMS)-\d{3}$/);
      expect(ids.has(c.id), `${c.id} repeated`).toBe(false);
      ids.add(c.id);
      expect(c.id.split('-')[1]).toBe(c.area);
      expect(c.variants.length, `${c.id} variants`).toBeGreaterThan(0);
      expect(
        c.expected.length && c.source.length && c.steps.length,
        `${c.id} expected/source/steps`,
      ).toBeTruthy();
      if (c.status === 'Opt-in') expect(c.optIn, `${c.id} opt-in env`).toBeTruthy();
      if (c.status === 'Blocked') expect(c.blockedReason, `${c.id} block reason`).toBeTruthy();
      for (const q of c.questions) expect(qids.has(q), `${c.id} cites unknown ${q}`).toBe(true);
      if (c.check === 'WRITE' && c.variants.some((v) => v === 'android'))
        expect(c.variants, `${c.id}: app WRITE cases run as android and ios`).toEqual(['android', 'ios']);
    }
    const specs = files(path.join(SUITE, 'tests/scenarios'))
      .map((f) => readFileSync(f, 'utf8'))
      .join('\n');
    const registered = [...specs.matchAll(/ftCase\('(M5FT-[A-Z]+-\d{3})'/g)].map((m) => m[1]!);
    expect([...registered].sort()).toEqual([...ids].sort());
    expect(new Set(allTitles()).size, 'titles are unique').toBe(allTitles().length);
    expect(
      titleOf(
        M5FT_CASES.find((c) => c.id === 'M5FT-STY-001')!,
        'ios',
      ),
    ).toBe('M5FT-STY-001 Save a bio — both copies written [ios]');
  });

  test('UT-M5FT-002 the phone guard allows only 10-digit 1071 numbers, never the 106 series', async () => {
    expect(phoneRefusal('1071000014')).toBeUndefined();
    expect(phoneRefusal('1071999999')).toBeUndefined();
    for (const bad of ['1061616161', '1060000000', '1069696969', '1072000000', '1000000000', '9876543210'])
      expect(phoneRefusal(bad), bad.slice(0, 3)).toBeDefined();
    for (const bad of ['107100001', '10710000141', '+911071000014', ' 1071000014', '', 1071000014])
      expect(phoneRefusal(bad)).toBeDefined();
    expect(phoneRefusal('1061616161')).toContain('106');
    // Refused before anything is sent (the base URL is unroutable; a network attempt would fail differently).
    const cfg = loadM5ftConfig({ M5FT_OWNER_NUMBER: '1061616161' });
    const sessions = new FtSessions(
      cfg,
      { baseUrl: 'http://127.0.0.1:9', timeoutMs: 500 },
      new Logger({ level: 'error', toConsole: false }),
      'qa-m2-unit',
    );
    await expect(sessions.session('owner', 'android')).rejects.toBeInstanceOf(PhoneGuardError);
    await expect(
      sessions.login('owner', '1072000000', sessions.device('owner', 'ios')),
    ).rejects.toBeInstanceOf(PhoneGuardError);
  });

  test('UT-M5FT-003 every suite text obeys the moderation-safe text rules', () => {
    const specs = files(path.join(SUITE, 'tests/scenarios')).map((f) => readFileSync(f, 'utf8'));
    const wordLists = specs.flatMap((s) =>
      [...s.matchAll(/textFor\(fx, \[([^\]]*)\]/g)].map((m) =>
        [...m[1]!.matchAll(/'([^']*)'/g)].map((w) => w[1]!),
      ),
    );
    expect(wordLists.length, 'the specs build their texts with textFor').toBeGreaterThan(15);
    const runs = ['qa-m2-20261201t101010-abcd', 'qa-m2-20261231t235959-zzzz', 'qa-m2-x'];
    const texts: string[] = [DUMMY_TEXT];
    for (const r of runs) {
      for (const words of wordLists)
        for (const p of ['android', 'ios', 'web', undefined]) {
          const t = ftText(r, words, p);
          texts.push(t, `${t} restore`);
        }
      for (const p of ['android', 'ios']) texts.push(longText(r, 501, p), longText(r, 201, p));
      expect(runTag(r)).toMatch(/^[bcdfghjklmnpqrstvwxz]{6}$/);
    }
    for (const t of texts) expect(textRuleViolation(t), t.slice(0, 40)).toBeUndefined();
    expect(longText(runs[0]!, 501).length).toBe(501);
    for (const w of VOCAB)
      for (const n of NUMBER_WORDS) expect(w.includes(n), `${w} contains ${n}`).toBe(false);
    // What the rules refuse:
    expect(textRuleViolation('FT story 2026-12-01 123638')).toBeDefined();
    expect(textRuleViolation('FT story alpha 12345')).toBeDefined();
    expect(textRuleViolation('FT story one two')).toBeDefined();
    expect(textRuleViolation('FT <b>story</b>')).toBeDefined();
    expect(textRuleViolation('FT story nine')).toBeDefined();
    expect(textRuleViolation('FT story badword')).toBeDefined();
    expect(textRuleViolation('FT story alpha 2026')).toBeUndefined();
  });

  test('UT-M5FT-004 envelope decrypt: vector made in-test, Ruby-equal AAD, tamper and wrong context refused', () => {
    expect(aadFor(contextOf('storyAbout')).toString('utf8')).toBe(
      '{"data_category":"free_text","field":"account_story_about","resource_type":"account_story"}',
    );
    for (const f of Object.keys(FT_FIELDS) as FtFieldName[]) {
      const aad = JSON.parse(aadFor(contextOf(f)).toString('utf8')) as Record<string, string>;
      expect(Object.keys(aad)).toEqual(['data_category', 'field', 'resource_type']);
    }
    const key = randomBytes(32);
    const keyId = '00000000-0000-4000-8000-000000000001';
    for (const text of [
      'FT story alpha',
      'line one\n\nline two',
      'emoji 😀 and తెలుగు',
      '',
      'k'.repeat(501),
    ]) {
      const raw = encryptForTest(text, key, keyId, contextOf('chatContent'));
      const env = parseEnvelope(raw);
      expect(env.keyId).toBe(keyId);
      expect(decryptEnvelope(env, key, contextOf('chatContent')) === text).toBe(true);
    }
    const raw = encryptForTest('FT story alpha', key, keyId, contextOf('storyAbout'));
    const env = parseEnvelope(raw);
    expect(() => decryptEnvelope(env, key, contextOf('icebreakerAnswer'))).toThrow(EnvelopeError);
    expect(() => decryptEnvelope(env, randomBytes(32), contextOf('storyAbout'))).toThrow(EnvelopeError);
    const tampered = { ...env, authTag: Buffer.from(env.authTag) };
    tampered.authTag[0] = tampered.authTag[0]! ^ 1;
    expect(() => decryptEnvelope(tampered, key, contextOf('storyAbout'))).toThrow(EnvelopeError);
    // Older envelopes name the key "key_id"; unsupported versions and loose base64 are refused.
    const obj = JSON.parse(raw) as Record<string, unknown>;
    const legacy: Record<string, unknown> = { ...obj, key_id: obj.free_text_key_id };
    delete legacy.free_text_key_id;
    expect(parseEnvelope(JSON.stringify(legacy)).keyId).toBe(keyId);
    expect(() => parseEnvelope({ ...obj, version: 2 })).toThrow(EnvelopeError);
    expect(() => parseEnvelope({ ...obj, nonce: 'not base64!' })).toThrow(EnvelopeError);
    expect(() => parseEnvelope('not json')).toThrow(EnvelopeError);
    // Errors never echo the envelope or the text.
    try {
      decryptEnvelope(env, randomBytes(32), contextOf('storyAbout'));
    } catch (e) {
      expect(String(e)).not.toContain('FT story alpha');
      expect(String(e)).not.toContain(String(obj.ciphertext));
    }
  });

  test('UT-M5FT-005 the dummy writer refuses everything but the allow-listed plain columns of suite rows', async () => {
    const suite = new Set(['501', '502']);
    const ok: DummyWrite = {
      table: 'account_stories',
      column: 'about',
      value: DUMMY_TEXT,
      rowId: '9',
      suiteUserIds: ['501'],
    };
    expect(dummyRefusal(ok, true, suite)).toBeUndefined();
    expect(dummyRefusal(ok, false, suite)).toBe(DUMMY_DISABLED_REASON);
    expect(DUMMY_DISABLED_REASON).toBe('needs dummy write — set M5FT_DB_DUMMY_WRITE=true');
    for (const [table, column] of [
      ['intro_answers', 'answer'],
      ['chat_messages', 'content'],
      ['chat_messages', 'previous_message'],
      ['chat_conversations', 'last_message'],
    ] as const)
      expect(dummyRefusal({ ...ok, table, column }, true, suite)).toBeUndefined();
    const bad: Partial<DummyWrite>[] = [
      { table: 'profiles', column: 'about' },
      { table: 'account_stories', column: 'encrypted_free_text_about' },
      { table: 'account_stories', column: 'user_id' },
      { table: 'chat_messages', column: 'about' },
      { table: 'account_stories; DROP TABLE x', column: 'about' },
      { value: 'FT story alpha' },
      { value: '' },
      { rowId: '1 OR 1=1' },
      { suiteUserIds: [] },
      { suiteUserIds: ['999'] },
      { suiteUserIds: ['501', '999'] },
      { suiteUserIds: ['501 OR 1=1'] },
    ];
    for (const b of bad) expect(dummyRefusal({ ...ok, ...b }, true, suite), JSON.stringify(b)).toBeDefined();
    expect(dummySql('account_stories', 'about')).toBe(
      'UPDATE account_stories SET about = $1 WHERE id = $2::bigint AND user_id = ANY($3::bigint[])',
    );
    expect(dummySql('chat_conversations', 'last_message')).toContain('cm.user_id = ANY($3::bigint[])');
    expect(() => dummySql('account_stories', 'encrypted_free_text_about')).toThrow(DummyWriteGuardError);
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
    const off = new DbDummyWriter(loadM5ftConfig({}), db, () => suite);
    await expect(
      off.write({ table: 'account_stories', column: 'about', rowId: '9', suiteUserIds: ['501'] }),
    ).rejects.toBeInstanceOf(DummyWriteGuardError);
    const on = new DbDummyWriter(loadM5ftConfig({ M5FT_DB_DUMMY_WRITE: 'true' }), db, () => suite);
    await expect(
      on.write({ table: 'account_stories', column: 'about', rowId: '9', suiteUserIds: ['777'] }),
    ).rejects.toBeInstanceOf(DummyWriteGuardError);
    await expect(
      on.write({ table: 'profiles', column: 'about', rowId: '9', suiteUserIds: ['501'] }),
    ).rejects.toBeInstanceOf(DummyWriteGuardError);
    await expect(
      on.write({
        table: 'account_stories',
        column: 'about',
        rowId: '9',
        suiteUserIds: ['501'],
        value: 'other',
      }),
    ).rejects.toBeInstanceOf(DummyWriteGuardError);
    expect(loadM5ftConfig({ M5FT_DB_DUMMY_WRITE: 'yes' }).dbDummyWrite).toBe(false);
  });

  test('UT-M5FT-006 the Redis guard allows only the free-text cache keys of suite-owned refs, rows and conversations', () => {
    const rows = Object.fromEntries(
      (Object.keys(FT_FIELDS) as FtFieldName[]).map((f) => [f, new Set<string>()]),
    ) as Record<FtFieldName, Set<string>>;
    rows.storyAbout.add('11');
    rows.icebreakerAnswer.add('12');
    rows.chatContent.add('13');
    rows.chatPrevious.add('13');
    rows.conversationLast.add('14');
    const scope: FtKeyScope = { refs: new Set(['ABCD1234']), rows, conversations: new Set(['14']) };
    for (const k of [
      profileKey('ABCD1234'),
      conversationKey('14'),
      piiKey('storyAbout', '11'),
      piiKey('icebreakerAnswer', '12'),
      piiKey('chatContent', '13'),
      piiKey('chatPrevious', '13'),
      piiKey('conversationLast', '14'),
    ])
      expect(redisRefusal(k, scope), k).toBeUndefined();
    expect(piiKey('storyAbout', '11')).toBe('pii:v1:account_story:11:account_story_about');
    expect(profileKey('ABCD1234')).toBe('AISLE_staging_profile_ABCD1234');
    expect(conversationKey('14')).toBe('AISLE_staging_conversation_14');
    for (const k of [
      profileKey('OTHER999'),
      conversationKey('15'),
      piiKey('storyAbout', '99'),
      piiKey('chatContent', '11'),
      'pii:v1:account_story:11:introduction_answer_answer',
      'pii:v1:user:11:first_name',
      'pii:v1:account_story:11:*',
      'AISLE_staging_profile_*',
      'AISLE_staging_configuration_constant',
      'AISLE_staging_preference_11',
      `${profileKey('ABCD1234')} `,
      '',
      undefined,
    ])
      expect(redisRefusal(k, scope), String(k)).toBeDefined();
  });

  test('UT-M5FT-007 the suite never references the key revocation or any promote API', () => {
    const forbidden = [
      ['keys', 'revoke'].join('/'),
      ['', 'promote'].join('/'),
      ['proxy', 'revoke'].join('_'),
      ['proxy', 'promote'].join('_'),
    ];
    for (const f of code()) {
      const text = readFileSync(f, 'utf8');
      for (const bad of forbidden)
        expect(text.includes(bad), `${path.relative(SUITE, f)} references ${bad}`).toBe(false);
    }
    for (const r of Object.values(ROUTES))
      for (const bad of forbidden) expect(r.path.includes(bad)).toBe(false);
  });

  test('UT-M5FT-008 requests: hyphenated device headers, webcms for CMS, no credential, login without phone_code_id', () => {
    const device = {
      deviceType: 'ios' as const,
      appVersion: '7.9.15',
      uniqueIdentifier: 'qa-m2-x-m5ft-owner-ios',
    };
    const h = headersFor(ROUTES.about, device);
    expect(h).toEqual({
      Accept: 'application/json',
      'device-type': 'ios',
      'app-version': '7.9.15',
      'unique-identifier': 'qa-m2-x-m5ft-owner-ios',
    });
    expect(headersFor(ROUTES.redisDelete, undefined)).toEqual({ Accept: 'application/json', webcms: 'true' });
    expect(
      Object.keys(headersFor(ROUTES.adminUpdateProfile, device)).some((k) => /authorization/i.test(k)),
    ).toBe(false);
    const session = readFileSync(path.join(SUITE, 'src/session.ts'), 'utf8');
    expect(session).not.toMatch(/phone_code_id\s*:/);
    expect(session).not.toMatch(/console\./);
  });

  test('UT-M5FT-009 config: defaults, and DB write login registered with the scrubber', () => {
    const c = loadM5ftConfig({});
    expect(c.numbers).toEqual({ owner: undefined, viewer: undefined, partner: undefined });
    expect(c.dbDummyWrite).toBe(false);
    expect(c.keyCreate).toBe(false);
    const secret = 'm5ft-unit-db-pass-Zq8';
    loadM5ftConfig({ M5FT_DB_WRITE_PASSWORD: secret, M5FT_DB_WRITE_USER: 'm5ft_unit_writer' });
    expect(maskSecretsOnly(`pw=${secret} user=m5ft_unit_writer`)).not.toContain(secret);
    expect(maskSecretsOnly(`user=m5ft_unit_writer`)).not.toContain('m5ft_unit_writer');
  });

  test('UT-M5FT-010 expected server normalisation (from code: trim_story! / trim_answer!)', () => {
    expect(expectedBio('  FT story   alpha  ')).toBe('FT story alpha');
    expect(expectedBio('FT\n\n\n\nstory')).toBe('FT\n\nstory');
    expect(expectedBio('FT\u0000 story')).toBe('FT story');
    expect(expectedBio('FT <b>story</b>')).toBeUndefined();
    expect(expectedIcebreaker('  FT   icebreaker  ')).toBe('FT   icebreaker');
  });

  test('UT-M5FT-011 the read-only SQL catalog is suite-filtered and read only', () => {
    const cat = JSON.parse(readFileSync(path.join(SUITE, 'config/db-queries.json'), 'utf8')) as {
      aislewebQueries: Record<string, { sql: string; params: string[] }>;
    };
    const names = Object.keys(cat.aislewebQueries);
    expect(names.length).toBe(5);
    for (const [n, q] of Object.entries(cat.aislewebQueries)) {
      expect(() => assertSuiteFiltered(n, q)).not.toThrow();
      expect(q.sql.trim()).toMatch(/^SELECT\b/);
      expect(q.sql).not.toMatch(/\b(update|insert|delete|drop|alter)\b/i);
    }
  });
});
