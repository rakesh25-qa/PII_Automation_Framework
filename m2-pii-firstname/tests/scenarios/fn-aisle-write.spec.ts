/**
 * M2 PII First Name — Aisle write paths and cross-path cases: A-W1 name write (member edit and the two CMS write
 * paths for the length / null-byte cases), A-W2 reset profile, A-R8 chat-list cache, read / write gate windows and PII
 * errors. Design: m2-pii-firstname/scripts/m2fn-firstname-cases.data.ts (approved 2026-11-11; R4 2026-11-27: names
 * are saved as typed since the 26-Nov revert, reset copies the PII name, the hide cases are NOT APPLICABLE).
 *
 * Synthetic accounts only (+91 10…, never the 106 series); every rename targets the case’s own throwaway account.
 * Gate / outage cases run only inside a Dev window (M2FN_FLAG_WINDOW, M2FN_PII_OUTAGE_WINDOW) — QA never changes
 * flags or AISLE_staging_configuration_constant. Chat-list cases stay Blocked until the conversation cache key and its
 * key-guard permission are known (M2FNQ-10).
 */
import { expect } from '@playwright/test';
import { blockPrereq } from '../../../m2/src/prereq';
import { asTestToken, asUser, call, deepFind, INTERNALS } from '../../../m2/src/scenarios/helpers';
import { scenario, type Fx } from '../../src/define';
import type { ApiResponse } from '../../../core/http/api-response';
import type { Profile } from '../../../m2/src/accounts/accounts';
import {
  adminCaller,
  adminEditBody,
  cachedProfileName,
  clearPiiKey,
  divergent,
  expectDbName,
  getKey,
  ownName,
  piiRead,
  profileInfo,
  profileSource,
  record,
  refFor,
  requireOwnAccount,
  resetAccount,
  uniqueName,
  userIdOf,
} from '../../src/first-name';
import { test } from '../../src/fixtures';
import { bodyOf, piiFirstNameKey } from '../../src/redis-keys';

/** M2FN-WRT-002: fake names a member edit must save exactly as typed (26-Nov revert; seen on staging 27-Nov). */
const AS_TYPED: string[] = [
  'Anne-Marie',
  'Jos\u00e9', // é as one character
  'Jose\u0301', // e + combining accent
  ' Ravi ', // outer spaces are kept by the member edit
  'O’Neil',
  'Mary Ann',
  'Dr. Ravi',
  'Ravi2',
  '123',
  'देवी',
  '李',
  '😀',
  'Ra\u200bvi', // a hidden zero-width space
  'Q',
];

/** The three name-write paths of M2FN-WRT-007 / 008 / 009. */
const WRITE_PATHS = [
  'member edit (API-058)',
  'CMS update_profile (API-140)',
  'CMS approve_and_edit (API-139)',
] as const;
type WritePath = (typeof WRITE_PATHS)[number];

async function writeName(fx: Fx, path: WritePath, p: Profile, name: string): Promise<ApiResponse> {
  if (path === 'member edit (API-058)')
    return call(fx, 'API-058', asUser(fx, p, undefined, 'owner'), { synthetic: { firstName: name } });
  requireOwnAccount(fx, p);
  const api = path === 'CMS update_profile (API-140)' ? 'API-140' : 'API-139';
  return call(fx, api, await adminCaller(fx, p), { body: adminEditBody(fx, p, name) });
}

/** A run-unique fake name made only of letters, exactly `n` characters long. */
function longName(fx: Fx, n: number): string {
  const base = uniqueName(fx, 'Qa');
  return (base + 'abcdefghijklmnopqrstuvwxyz'.repeat(Math.ceil(n / 26) + 1)).slice(0, n);
}

/** Rename with a normal short fake name so PII and the Aisle DB agree again before the next variant. */
async function realign(fx: Fx, p: Profile): Promise<string> {
  const z = uniqueName(fx, 'Zk');
  const res = await writeName(fx, 'member edit (API-058)', p, z);
  expect(res.status, `re-align with a short fake name: HTTP ${res.status}`).toBe(200);
  expect((await piiRead(fx, userIdOf(p))).name === z, 're-align: PII holds the short name').toBe(true);
  await expectDbName(fx, userIdOf(p), z, 're-align: the Aisle DB holds the short name');
  return z;
}

/** Soft check: the PII name equals the Aisle-DB name (a null byte can never be stored by the Aisle DB). */
async function expectPiiEqualsDb(fx: Fx, userId: string, label: string): Promise<void> {
  const pii = (await piiRead(fx, userId)).name;
  if (typeof pii !== 'string') {
    expect.soft(false, `${label}: the PII service has a name`).toBe(true);
    return;
  }
  if (pii.includes('\u0000')) {
    expect
      .soft(false, `${label}: PII = Aisle DB (PII holds a null byte, which the Aisle DB cannot store)`)
      .toBe(true);
    return;
  }
  await expectDbName(fx, userId, pii, `${label}: PII = Aisle DB (nothing half-saved)`);
}

const shapeOf = (res: ApiResponse) => {
  const j = res.json();
  return j && typeof j === 'object'
    ? `{${Object.keys(j as object).join(', ')}}`
    : res.rawText().trim()
      ? 'text'
      : 'empty';
};

test.describe('M2 PII First Name — Aisle writes, reset, chat list and gates', () => {
  test.describe.configure({ timeout: 300_000 });

  // ---- A-W1 name write -----------------------------------------------------------------------------------------
  scenario('M2FN-WRT-001', async (fx) => {
    const d = await divergent(fx, 'M2FN-WRT-001');
    const userId = userIdOf(d.p);
    const z = uniqueName(fx, 'Zv');
    const edit = await call(fx, 'API-058', asUser(fx, d.p, undefined, 'owner'), {
      synthetic: { firstName: z },
    });
    expect(edit.status, `user/edit: HTTP ${edit.status}`).toBe(200);
    expect.soft(deepFind(edit.json(), 'first_name') === z, 'the edit reply shows Z').toBe(true);
    expect((await ownName(fx, d.p)).name === z, 'own profile shows Z').toBe(true);
    const a = await fx.accounts.onboarded(0);
    expect((await profileInfo(fx, a, d.p)).name === z, 'A sees Z').toBe(true);
    expect((await piiRead(fx, userId)).name === z, 'the PII service holds Z').toBe(true);
    const key = await getKey(fx, piiFirstNameKey(userId), 'PII key after the edit');
    expect(key.value === z, 'the PII field cache holds Z').toBe(true);
    const cached = await cachedProfileName(fx, refFor(d.p));
    record(
      `profile cache after the edit: ${cached.status === 200 ? (cached.name === z ? 'holds Z' : 'holds another value') : `HTTP ${cached.status} (pending profiles are not cached)`}`,
    );
    if (cached.status === 200) expect.soft(cached.name === z, 'the profile cache holds Z').toBe(true);
    await expectDbName(fx, userId, z, 'Aisle DB profiles.first_name = Z');
  });

  scenario('M2FN-WRT-002', async (fx) => {
    const p = await fx.accounts.throwaway('M2FN-WRT-002');
    const userId = userIdOf(p);
    for (const [i, input] of AS_TYPED.entries()) {
      const label = `value ${i + 1}`;
      const edit = await writeName(fx, 'member edit (API-058)', p, input);
      expect.soft(edit.status, `${label}: user/edit HTTP ${edit.status}`).toBe(200);
      const pii = await piiRead(fx, userId);
      expect.soft(pii.name === input, `${label}: PII holds the name exactly as typed`).toBe(true);
      await expectDbName(fx, userId, input, `${label}: the Aisle DB holds the name exactly as typed`);
    }
  });

  scenario('M2FN-WRT-003', async (fx) => {
    const p = await fx.accounts.throwaway('M2FN-WRT-003');
    const userId = userIdOf(p);
    const known = (await piiRead(fx, userId)).name;
    expect(typeof known === 'string', 'the account has a PII name').toBe(true);
    for (const v of ['', '   ', known as string]) {
      const edit = await call(fx, 'API-058', asUser(fx, p, undefined, 'owner'), {
        synthetic: { firstName: v },
      });
      const kind = v === '' ? 'blank' : v.trim() === '' ? 'spaces-only' : 'unchanged';
      if (kind === 'blank') expect.soft(edit.status, `blank edit: HTTP ${edit.status}`).toBe(200);
      else record(`edit with a ${kind} name: HTTP ${edit.status}`);
      expect((await piiRead(fx, userId)).name === known, `${kind} edit: the PII name is unchanged`).toBe(
        true,
      );
    }
  });

  scenario('M2FN-WRT-004', async (fx) => {
    const p = await fx.accounts.throwaway('M2FN-WRT-004');
    const userId = userIdOf(p);
    const known = (await piiRead(fx, userId)).name;
    const res = await call(fx, 'API-057', asUser(fx, p, undefined, 'owner'), {
      synthetic: { firstName: uniqueName(fx, 'Zu'), gender: p.gender ?? 'Male' },
    });
    record(`second submit_profile: HTTP ${res.status}`);
    expect((await piiRead(fx, userId)).name === known, 'the PII name is unchanged').toBe(true);
  });

  scenario('M2FN-WRT-005', async (fx) => {
    if (fx.m2fnConfig.flagWindow !== 'write_off')
      blockPrereq('M2FNQ-08', 'Needs Dev’s write-gate-OFF window (set M2FN_FLAG_WINDOW=write_off during it)');
    const p = await fx.accounts.throwaway('M2FN-WRT-005');
    const userId = userIdOf(p);
    const old = (await piiRead(fx, userId)).name;
    const z = uniqueName(fx, 'Zt');
    const edit = await call(fx, 'API-058', asUser(fx, p, undefined, 'owner'), {
      synthetic: { firstName: z },
    });
    record(`edit while the write gate is off: HTTP ${edit.status}`);
    await expectDbName(fx, userId, z, 'Aisle DB = Z');
    const pii = await piiRead(fx, userId);
    expect.soft(pii.name === old, 'PII keeps the old name').toBe(true);
    const own = await ownName(fx, p);
    record(
      `own profile shows ${own.name === old ? 'the OLD PII name (M2FNQ-25)' : own.name === z ? 'Z' : 'another value'}`,
    );
  });

  scenario('M2FN-WRT-006', async (fx) => {
    if (!fx.m2fnConfig.piiOutageWindow)
      blockPrereq('M2FNQ-09', 'Needs Dev’s PII-error window (set M2FN_PII_OUTAGE_WINDOW=true during it)');
    const p = await fx.accounts.throwaway('M2FN-WRT-006');
    const userId = userIdOf(p);
    const z = uniqueName(fx, 'Zs');
    const edit = await call(fx, 'API-058', asUser(fx, p, undefined, 'owner'), {
      synthetic: { firstName: z },
    });
    record(`edit during the PII error window: HTTP ${edit.status}`);
    expect(INTERNALS.test(edit.rawText()), 'no stack trace or file path').toBe(false);
    const db = await expectDbName(fx, userId, z, 'Aisle DB = Z (code prediction)');
    record(
      `Aisle DB ${db === undefined ? 'not checked' : db ? 'holds Z' : 'does not hold Z'}; PII is read after the window`,
    );
  });

  scenario('M2FN-WRT-007', async (fx) => {
    const p = await fx.accounts.throwaway('M2FN-WRT-007');
    const userId = userIdOf(p);
    await realign(fx, p);
    const r255 = await writeName(fx, 'member edit (API-058)', p, longName(fx, 255));
    record(`member edit with 255 characters: HTTP ${r255.status} (recorded only)`);
    for (const path of WRITE_PATHS)
      for (const n of [256, 1024]) {
        await realign(fx, p);
        const label = `${path}, ${n} characters`;
        const res = await writeName(fx, path, p, longName(fx, n));
        record(`${label}: HTTP ${res.status}`);
        expect.soft(res.status, `${label}: no server error (bug 14zmk4dp3m8)`).toBeLessThan(500);
        expect.soft(INTERNALS.test(res.rawText()), `${label}: no stack trace or file path`).toBe(false);
        await expectPiiEqualsDb(fx, userId, label);
      }
    await realign(fx, p);
  });

  scenario('M2FN-WRT-008', async (fx) => {
    const p = await fx.accounts.throwaway('M2FN-WRT-008');
    const userId = userIdOf(p);
    for (const path of WRITE_PATHS) {
      await realign(fx, p);
      const res = await writeName(fx, path, p, `${uniqueName(fx, 'Qa')}\u0000${uniqueName(fx, 'Zy')}`);
      record(`${path}, null byte: HTTP ${res.status}`);
      expect.soft(res.status, `${path}: no server error (bug 14zmk4dphky)`).toBeLessThan(500);
      expect.soft(INTERNALS.test(res.rawText()), `${path}: no stack trace or file path`).toBe(false);
      await expectPiiEqualsDb(fx, userId, `${path}, null byte`);
    }
    await realign(fx, p);
  });

  scenario('M2FN-WRT-009', async (fx) => {
    const p = await fx.accounts.throwaway('M2FN-WRT-009');
    const userId = userIdOf(p);
    const known = await realign(fx, p);
    for (const path of WRITE_PATHS)
      for (const n of [1025, 5000]) {
        const label = `${path}, ${n} characters`;
        const res = await writeName(fx, path, p, longName(fx, n));
        record(`${label}: HTTP ${res.status}, body ${shapeOf(res)}`);
        expect.soft(res.status, `${label}: refused with 422`).toBe(422);
        expect
          .soft((await piiRead(fx, userId)).name === known, `${label}: the PII name is unchanged`)
          .toBe(true);
        await expectDbName(fx, userId, known, `${label}: the Aisle-DB name is unchanged`);
      }
  });

  // ---- A-W2 reset ------------------------------------------------------------------------------------------------
  scenario('M2FN-RST-001', async (fx) => {
    const p = await fx.accounts.throwaway('M2FN-RST-001');
    const oldId = userIdOf(p);
    const before = (await piiRead(fx, oldId)).name;
    expect(typeof before === 'string', 'the account has a PII name before the reset').toBe(true);
    const { n } = await resetAccount(fx, 'M2FN-RST-001');
    const userId = userIdOf(n);
    expect(userId !== oldId, 'the reset gives a new user id').toBe(true);
    expect((await piiRead(fx, userId)).name === before, 'PII holds the old name for the new account').toBe(
      true,
    );
    await expectDbName(fx, userId, before as string, 'the Aisle DB holds the old name for the new account');
    const own = await ownName(fx, n);
    expect.soft(own.res.status, `own profile: HTTP ${own.res.status}`).toBe(200);
    expect.soft(own.name === before, 'the own profile shows the old name').toBe(true);
    const a = await fx.accounts.onboarded(0);
    expect.soft((await profileInfo(fx, a, n)).name === before, 'A sees the old name').toBe(true);
  });

  scenario('M2FN-RST-002', async (fx) => {
    const { n } = await resetAccount(fx, 'M2FN-RST-002');
    const userId = userIdOf(n);
    const z = uniqueName(fx, 'Zr');
    const edit = await call(fx, 'API-058', asUser(fx, n, undefined, 'owner'), {
      synthetic: { firstName: z },
    });
    expect(edit.status, `user/edit after the reset: HTTP ${edit.status}`).toBe(200);
    expect((await piiRead(fx, userId)).name === z, 'PII holds Z').toBe(true);
    expect((await ownName(fx, n)).name === z, 'own profile shows Z').toBe(true);
    const a = await fx.accounts.onboarded(0);
    expect((await profileInfo(fx, a, n)).name === z, 'A sees Z').toBe(true);
    await expectDbName(fx, userId, z, 'Aisle DB = Z');
  });

  // ---- A-R8 chat list (Blocked until M2FNQ-10; CHT-004 / HID-003 are hide cases, NOT APPLICABLE) ---------------------
  for (const id of ['M2FN-CHT-001', 'M2FN-CHT-002', 'M2FN-CHT-003'])
    scenario(id, async () => {
      blockPrereq(
        'M2FNQ-10',
        'The conversation cache key name and the key-guard permission for the suite’s own conversation are not known yet',
      );
    });

  // ---- Gates / PII errors --------------------------------------------------------------------------------------------
  scenario('M2FN-FLG-001', async (fx) => {
    if (fx.m2fnConfig.flagWindow !== 'read_off')
      blockPrereq('M2FNQ-08', 'Needs Dev’s read-gate-OFF window (set M2FN_FLAG_WINDOW=read_off during it)');
    const d = await divergent(fx, 'M2FN-D');
    const a = await fx.accounts.onboarded(0);
    expect.soft((await profileInfo(fx, a, d.p)).name === d.x, 'profile_info answers X').toBe(true);
    const list = await call(fx, 'API-003', asTestToken(fx), { body: { refs: [refFor(d.p)] } });
    const entry = ((bodyOf(list).profiles ?? {}) as Record<string, { first_name?: unknown } | null>)[
      refFor(d.p)
    ];
    expect.soft(entry?.first_name === d.x, 'profile_first_names answers X').toBe(true);
    expect.soft((await ownName(fx, d.p)).name === d.x, 'own profile answers X').toBe(true);
    expect
      .soft((await piiRead(fx, userIdOf(d.p))).name === d.y, 'the PII read route still answers Y')
      .toBe(true);
    const search = await call(fx, 'API-160', await adminCaller(fx, d.p), {
      query: { first_name: d.y, ref: refFor(d.p), phone_number: d.p.mobileNumber, page: '1' },
    });
    expect
      .soft(
        JSON.stringify(search.json() ?? {}).includes(refFor(d.p)),
        'the CMS PII search still finds D by Y',
      )
      .toBe(true);
    const src = await profileSource(fx, refFor(d.p));
    expect.soft(src.body.profile_response_uses_pii === false, 'profile_response_uses_pii false').toBe(true);
  });

  scenario('M2FN-ERR-001', async (fx) => {
    if (!fx.m2fnConfig.piiOutageWindow)
      blockPrereq('M2FNQ-09', 'Needs Dev’s PII-error window (set M2FN_PII_OUTAGE_WINDOW=true during it)');
    const d = await divergent(fx, 'M2FN-ERR-001');
    await clearPiiKey(fx, userIdOf(d.p));
    const a = await fx.accounts.onboarded(0);
    const replies = [
      ['profile_info', (await profileInfo(fx, a, d.p)).res],
      ['profile_first_names', await call(fx, 'API-003', asTestToken(fx), { body: { refs: [refFor(d.p)] } })],
      ['PII read route', await call(fx, 'API-001', asTestToken(fx), { query: { user_id: userIdOf(d.p) } })],
      [
        'CMS name search',
        await call(fx, 'API-160', await adminCaller(fx, d.p), {
          query: { first_name: d.y, ref: refFor(d.p), phone_number: d.p.mobileNumber, page: '1' },
        }),
      ],
    ] as const;
    record(`PII error window: ${replies.map(([l, r]) => `${l} HTTP ${r.status}`).join('; ')}`);
    for (const [label, r] of replies) {
      expect.soft(INTERNALS.test(r.rawText()), `${label}: no stack trace or file path`).toBe(false);
      expect.soft(r.rawText().includes(d.x), `${label}: no Aisle-DB name in the body`).toBe(false);
    }
  });
});
