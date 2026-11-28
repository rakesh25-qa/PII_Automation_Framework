/**
 * M2 PII First Name — vernac CMS paths: member views (V4), activity lists (V6), name writes (VW1), name search (VS1,
 * through the PII search since 7116b15cf), the Redis key API (VX6), the sparks activity bypass (VX9) and provider
 * egress (VX4, blocked). Design: m2-pii-firstname/scripts/m2fn-vernac-cases.data.ts (approved 2026-11-11; R4
 * 2026-11-27: views are checked "through PII", blank CMS names answer 500 by decision).
 *
 * CMS reads name ONLY team users: member searches always filter by the member’s ref (or a run-unique name), activity
 * lists are called only when the listed user has no relation with a non-team member (DB counts). Every rename is
 * restored in teardown. Queue / state-changing routes are never called (M2FNQ-53).
 */
import { blockPrereq } from '../../../m2/src/prereq';
import { INTERNALS } from '../../../m2/src/scenarios/helpers';
import { record } from '../../src/first-name';
import {
  byId,
  expectThroughPii,
  mainPair,
  renameKnown,
  VN,
  vnMalayalamName,
  vnName,
  vnNameOf,
  vnScenario,
} from '../../src/vn/define';
import { expect, VN_BLOCK, type VnCtx } from '../../src/vn/fixtures';
import { vnAbsentKey, vnPiiNameKey, vnProfileKey, vnRedis, vnRedisRaw } from '../../src/vn/redis';
import { usable, writable, type TeamUser } from '../../src/vn/team';

const obj = (b: unknown) => (b && typeof b === 'object' ? (b as Record<string, unknown>) : {});
const hasValue = (b: unknown) => 'value' in obj(b);

async function appViewName(vn: VnCtx, viewer: TeamUser, about: TeamUser) {
  const res = await vn.asUser(viewer, VN.profile, { query: { ref: about.ref! } });
  const gi = obj(obj(obj(res.json()).user).general_information);
  return gi.first_name;
}

// ---- V4 member views -------------------------------------------------------------------------------------------------------
vnScenario('M2FN-VCMS-001', async (vn) => {
  const { d } = mainPair(vn);
  const name = await renameKnown(vn, d);
  const info = await expectThroughPii(vn, d, name, 'fetch_complete_info', () =>
    vn.asAdmin(VN.cmsCompleteInfo, d.app, { query: { ref: d.ref! } }),
  );
  expect(info.status).toBe(200);
  const ib = obj(info.json());
  expect(ib.first_name ?? ib.name ?? vnNameOf(ib, d.ref!), 'fetch_complete_info name').toBe(name);
  const user = await expectThroughPii(vn, d, name, '/admin/users/:ref', () => vn.cmsName(d));
  expect(user, '/admin/users/:ref first_name').toBe(name);
  const s = await vn.asAdmin(VN.cmsSearch, d.app, { query: { ref: d.ref!, page: '1' } });
  if (s.status !== 200) {
    record(`member/search answered HTTP ${s.status} (M2FNQ-56) — not asserted`);
    return;
  }
  const found = await expectThroughPii(vn, d, name, 'member/search', async () => {
    const r = await vn.asAdmin(VN.cmsSearch, d.app, { query: { ref: d.ref!, page: '1' } });
    return vnNameOf(r.json(), d.ref!);
  });
  expect(found, 'member/search name').toBe(name);
});

vnScenario('M2FN-VCMS-002', async (vn) => {
  const { d } = mainPair(vn);
  const o = await vn.save(d);
  const assoc = await vn.associate();
  const view = await vn.client.call(VN.cmsUser, { app: d.app, auth: assoc, pathParams: { ref: d.ref! } });
  vn.observe('associate GET users/:ref', view);
  expect(view.status, 'associate member view').toBe(401);
  expect(JSON.stringify(view.json() ?? {}).includes(o.firstName), 'no name in the refusal').toBe(false);
  const edit = await vn.client.call(VN.cmsUpdateProfile, {
    app: d.app,
    auth: assoc,
    body: {
      ref: o.ref,
      first_name: vnName(vn, 'Qa'),
      gender: o.gender,
      date_of_birth: o.dateOfBirth,
      phone_code_id: o.phoneCodeId,
      fetch_only_number: o.number,
    },
  });
  vn.observe('associate POST update_profile', edit);
  expect(edit.status, 'associate rename').toBe(401);
  expect(await vn.cmsName(d), 'name unchanged').toBe(o.firstName);
});

// ---- V6 activity lists ---------------------------------------------------------------------------------------------------------
vnScenario('M2FN-VPRJ-001', async (vn) => {
  const cand: { owner: TeamUser; d: TeamUser; filter: string; count: string }[] = [];
  const add = (ownerId: string, dId: string, filter: string, count: string) => {
    const owner = byId(vn, ownerId);
    const d = byId(vn, dId);
    if (owner && d && usable(owner) && writable(d)) cand.push({ owner, d, filter, count });
  };
  for (const b of vn.team.blocks) add(b.a, b.b, 'blocked_self', 'blocks');
  for (const l of vn.team.likes) add(l.a, l.b, 'likes_sent', 'likes_sent');
  for (const l of vn.team.likes) add(l.b, l.a, 'likes_received', 'likes_received');
  for (const p of vn.team.passes) add(p.a, p.b, 'user_passed', 'passes');
  for (const c of cand) {
    const counts =
      (
        await vn.db.appQuery<Record<string, number>>('foreignRelationCounts', [
          [...vn.db.suite],
          c.owner.userId,
        ])
      )[0] ?? {};
    if (Number(counts[c.count] ?? 1) !== 0) {
      record(`${c.filter} of ${c.owner.label}: also lists non-team members — not called`);
      continue;
    }
    const fake = await renameKnown(vn, c.d);
    const listed = await vn.asAdmin(VN.cmsActivity, c.owner.app, {
      query: { ref: c.owner.ref!, filter: c.filter, page: '1' },
    });
    expect(listed.status, `user_activity_v1 ${c.filter}`).toBe(200);
    if (vnNameOf(listed.json(), c.d.ref!) === undefined) {
      record(`${c.filter} of ${c.owner.label}: ${c.d.label} not listed`);
      continue;
    }
    const name = await expectThroughPii(vn, c.d, fake, `user_activity_v1 ${c.filter}`, async () => {
      const r = await vn.asAdmin(VN.cmsActivity, c.owner.app, {
        query: { ref: c.owner.ref!, filter: c.filter, page: '1' },
      });
      return vnNameOf(r.json(), c.d.ref!);
    });
    expect(name, `${c.filter}: the counterpart’s new name`).toBe(fake);
    return;
  }
  blockPrereq(
    'M2FNQ-34',
    'No existing relation among team users gives a CMS activity list with only team members that lists a member with a PII name',
  );
});

// ---- VW1 CMS writes --------------------------------------------------------------------------------------------------------------
vnScenario('M2FN-VCMW-001', async (vn) => {
  const { d, a } = mainPair(vn);
  await vn.save(d);
  const before = await vn.piiRow(d);
  const fake = vnName(vn, 'Qa');
  const res = await vn.rename(d, fake);
  expect(res.status, 'update_profile').toBe(200);
  expect(obj(res.json()).status, 'status true').toBe(true);
  expect(await appViewName(vn, a, d), 'another member’s view').toBe(fake);
  const launch = await vn.asUser(d, VN.appLaunch);
  expect(obj(launch.json()).first_name, 'own app_launch').toBe(fake);
  expect(await vn.cmsName(d), 'CMS view').toBe(fake);
  const cache = await vnRedis(
    vn.client,
    'get',
    await vn.admin(),
    vnProfileKey(vn.cfg.redisEnv, d.ref!),
    vn.keyScope(),
  );
  if (cache.status === 200) {
    const j = JSON.parse(String(obj(cache.json()).value)) as Record<string, unknown>;
    expect(obj(j.general_information).first_name, 'profile cache').toBe(fake);
  } else record(`profile cache key after the rename: HTTP ${cache.status}`);
  expect((await vn.dbName(d, fake)).isValue, 'Postgres').toBe(true);
  const after = await vn.piiRow(d);
  expect(after, 'PII NAME row exists').toBeDefined();
  expect(after!.hash === before?.hash, 'PII row rewritten (ciphertext changed)').toBe(false);
  expect(await vn.piiNotPlaintext(d, fake), 'ciphertext does not contain the plain name').toBe(true);
});

vnScenario('M2FN-VCMW-002', async (vn) => {
  const { d } = mainPair(vn);
  const double = `${vnName(vn, 'Qa')}  ${vnName(vn, 'Zy')}`;
  expect((await vn.rename(d, double)).status, 'CMS rename with a double inner space').toBe(200);
  const db = await vn.dbName(d, double);
  expect(db.isValue && db.double, 'Postgres keeps the double inner space').toBe(true);
  expect(await vn.freshName(d), 'fresh PII read: the same double-space value').toBe(double);
  const launch = await vn.asUser(d, VN.appLaunch);
  expect(obj(launch.json()).first_name, 'app view: the same double-space value').toBe(double);
});

vnScenario('M2FN-VCMW-003', async (vn) => {
  const { d } = mainPair(vn);
  const o = await vn.save(d);
  for (const bad of ['', '   ']) {
    const label = bad === '' ? 'blank name' : 'spaces-only name';
    const before = await vn.piiRow(d);
    const res = await vn.rename(d, bad);
    const b = res.json();
    record(
      `${label}: HTTP ${res.status}, body ${b && typeof b === 'object' ? `{${Object.keys(b).join(', ')}}` : 'not JSON'}`,
    );
    expect.soft(res.status, `${label}: HTTP 500 (expected, user decision 27-Nov)`).toBe(500);
    expect.soft(INTERNALS.test(res.rawText()), `${label}: no stack trace or file path`).toBe(false);
    expect(await vn.freshName(d), `${label}: name unchanged (fresh PII read)`).toBe(o.firstName);
    expect((await vn.dbName(d, o.firstName)).isValue, `${label}: Postgres unchanged`).toBe(true);
    const after = await vn.piiRow(d);
    expect(after?.hash === before?.hash, `${label}: PII row unchanged (same fingerprint)`).toBe(true);
    expect(after?.updatedAt === before?.updatedAt, `${label}: PII row unchanged (same update time)`).toBe(
      true,
    );
  }
});

vnScenario('M2FN-VCMW-004', async (vn) => {
  const { d } = mainPair(vn);
  const o = await vn.save(d);
  const before = await vn.piiRow(d);
  expect(before, 'PII NAME row').toBeDefined();
  const res = await vn.rename(d, o.firstName);
  expect(res.status).toBe(200);
  const after = await vn.piiRow(d);
  expect(after?.updatedAt, 'PII row update time unchanged').toBe(before!.updatedAt);
  expect(after?.hash, 'PII ciphertext unchanged').toBe(before!.hash);
});

vnScenario('M2FN-VCMW-005', async (vn) => {
  const d = vn.team.users
    .filter((u) => writable(u) && u.state === 'approved')
    .sort((x, y) => y.number.localeCompare(x.number))[0];
  if (!d)
    return blockPrereq(
      'M2FNQ-53',
      'No APPROVED team user with a PII name (approve_and_edit is never used on other users)',
    );
  if ((await vn.dbHide(d)).state !== 1)
    return blockPrereq('M2FNQ-53', 'The user is no longer approved (DB) — not used');
  await vn.save(d);
  const fake = vnName(vn, 'Qa');
  const res = await vn.rename(d, fake, VN.cmsApproveAndEdit);
  expect(res.status, 'approve_and_edit').toBe(200);
  expect(await vn.cmsName(d), 'new name').toBe(fake);
  expect((await vn.dbName(d, fake)).isValue, 'Postgres').toBe(true);
  expect((await vn.dbHide(d)).state, 'profile_state still approved').toBe(1);
});

vnScenario('M2FN-VCMW-006', async (vn) => {
  const { d, a } = mainPair(vn);
  await vn.save(d);
  const ml = vnMalayalamName(vn);
  expect((await vn.rename(d, ml)).status).toBe(200);
  expect(await vn.cmsName(d), 'CMS view').toBe(ml);
  expect(await appViewName(vn, a, d), 'app view').toBe(ml);
  expect((await vn.dbName(d, ml)).isValue, 'Postgres').toBe(true);
});

vnScenario('M2FN-VCMW-007', async (vn) => {
  let pick: { x: TeamUser; y: TeamUser } | undefined;
  for (const x of vn.team.users.filter((u) => writable(u))) {
    const y = vn.team.users.find((u) => u.number === x.number && u.app !== x.app && usable(u));
    if (y) {
      pick = { x, y };
      break;
    }
  }
  if (!pick)
    return blockPrereq(
      VN_BLOCK.state,
      'No team number with a writable user in one app and a user in another in-scope app',
    );
  const yName = await vn.cmsName(pick.y);
  expect(typeof yName, 'the other app’s user has a name').toBe('string');
  await vn.save(pick.x);
  expect((await vn.rename(pick.x, vnName(vn, 'Qa'))).status).toBe(200);
  expect(await vn.cmsName(pick.y), `${pick.y.app} user keeps its name`).toBe(yName);
  expect((await vn.dbName(pick.y, String(yName))).isValue, `${pick.y.app} Postgres unchanged`).toBe(true);
});

// ---- VS1 search ---------------------------------------------------------------------------------------------------------------------
vnScenario('M2FN-VSRC-001', async (vn) => {
  const { d } = mainPair(vn);
  const name = await renameKnown(vn, d);
  const search = async (first_name: string) => {
    const t = Date.now();
    const r = await vn.asAdmin(VN.cmsSearch, d.app, { query: { ref: d.ref!, first_name, page: '1' } });
    return { r, ms: Date.now() - t };
  };
  const exact = await search(name);
  record(`member/search by the exact name: HTTP ${exact.r.status} in ${exact.ms} ms (time recorded only)`);
  if (exact.r.status >= 500)
    return blockPrereq('M2FNQ-56', `GET /admin/member/search answered HTTP ${exact.r.status}`);
  expect(exact.r.status).toBe(200);
  expect(vnNameOf(exact.r.json(), d.ref!), 'the exact name finds D, shown with the new name').toBe(name);
  // Filtered by D’s ref as well, so no other member can appear even if the search matched partially.
  const half = await search(name.slice(0, Math.ceil(name.length / 2)));
  record(
    `member/search by the first half of the name: HTTP ${half.r.status} in ${half.ms} ms; D found: ${vnNameOf(half.r.json(), d.ref!) !== undefined} (M2FNQ-59 — recorded, not asserted)`,
  );
});

vnScenario('M2FN-VSRC-002', async (vn) => {
  const { d } = mainPair(vn);
  const name = await renameKnown(vn, d);
  const t = Date.now();
  const r = await vn.asAdmin(VN.cmsSearchProfiles, d.app, { query: { first_name: name, page: '1' } });
  record(
    `search_profiles by the exact run-unique name: HTTP ${r.status} in ${Date.now() - t} ms (time recorded only)`,
  );
  expect(r.status).toBe(200);
  const list = (obj(r.json()).profile_list as unknown[] | undefined) ?? [];
  record(`search_profiles listed ${list.length} profile(s) for the run-unique name`);
  expect(vnNameOf(list, d.ref!), 'the exact name finds D, shown with the new name').toBe(name);
  // No half-name search here: this search has no ref filter, so a partial match could list other members.
});

// ---- VX6 Redis key API ------------------------------------------------------------------------------------------------------------
vnScenario('M2FN-VRDK-001', async (vn) => {
  const admin = await vn.admin();
  const key = vnAbsentKey(vn.runId, 'absent');
  const g = await vnRedis(vn.client, 'get', admin, key, vn.keyScope());
  expect(g.status).toBe(404);
  expect(obj(g.json())).toEqual({ status: false, message: 'Redis key not found' });
  expect((g.header('cache-control') ?? '').toLowerCase()).toContain('no-store');
  const del = await vnRedis(vn.client, 'delete', admin, key, vn.keyScope());
  expect(del.status).toBe(200);
  expect(obj(del.json())).toMatchObject({ status: true, deleted: false });
  for (const q of [undefined, { key: '' }]) {
    const r = await vnRedisRaw(vn.client, 'get', admin, q);
    expect(r.status, `GET with ${q ? 'a blank key' : 'no key'}`).toBe(400);
    const b = obj(r.json());
    expect(b.status).toBe(false);
    expect(JSON.stringify(b.details ?? [])).toContain('"field":"key"');
  }
});

vnScenario('M2FN-VRDK-002', async (vn) => {
  const { d } = mainPair(vn);
  const key = vnProfileKey(vn.cfg.redisEnv, d.ref!);
  const assoc = await vnRedis(vn.client, 'get', await vn.associate(), key, vn.keyScope());
  expect(assoc.status, 'associate').toBe(401);
  expect(hasValue(assoc.json()), 'no value for the associate').toBe(false);
  await vn.w.cms.withUnverifiedAdmin(async (auth) => {
    if (auth.kind !== 'secret') throw new Error('no admin token');
    const r = await vnRedis(vn.client, 'get', auth.secret, key, vn.keyScope());
    expect(r.status, 'admin without the authenticator code').toBe(401);
    expect(hasValue(r.json()), 'no value without OTP').toBe(false);
  });
});

vnScenario('M2FN-VRDK-003', async (vn) => {
  const { d, a } = mainPair(vn);
  await appViewName(vn, a, d);
  const key = vnPiiNameKey(vn.cfg.redisEnv, vn.cfg.piiCallerId, vn.team.tenants[d.app]!, d.userId);
  const r = await vnRedis(vn.client, 'get', await vn.admin(), key, vn.keyScope());
  expect(r.status, 'admin reads the PII field cache key').toBe(200);
  expect(obj(r.json()).value, 'the plain name the app shows').toBe(await vn.cmsName(d));
  record('A permitted vernac admin reads a member’s decrypted first name (M2FNQ-05)');
});

// ---- Blocked by design (shown so their reasons are reported) --------------------------------------------------------------------
for (const id of ['M2FN-VSPK-001', 'M2FN-VEGR-001', 'M2FN-VEGR-002'])
  vnScenario(id, async () => {
    blockPrereq('M2FN-VN', 'Blocked by design (see the case’s questions)');
  });
