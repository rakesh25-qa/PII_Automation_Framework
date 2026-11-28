/**
 * M2 PII First Name — vernac backend paths (V1 single profile, V2 lists, V3 conversations, V4 own name, VW1 app
 * write, VX2 PII field cache, per-app check, flag / outage windows). Design:
 * m2-pii-firstname/scripts/m2fn-vernac-cases.data.ts (approved 2026-11-11; R4 2026-11-27: the hide cases are NOT
 * APPLICABLE, and since Postgres = PII after the 26-Nov revert every view is checked "through PII" — D’s PII name cache
 * key is deleted before the view and must be filled again with the name afterwards).
 *
 * Team accounts only (the nine team numbers, testapp.koode.co); every change is restored in teardown (src/vn/fixtures).
 * Relations that already exist among the team users are used first (M2FNQ-34). Since 2026-11-12 (QA lead) the list
 * cases may create ONE like between two team users of the same app and VHID-003 may send ONE fake chat message in a
 * team-only conversation (src/vn/setup.ts); both cannot be undone and are recorded as "irreversible".
 */
import { blockPrereq } from '../../../m2/src/prereq';
import { record } from '../../src/first-name';
import { INTERNALS } from '../../../m2/src/scenarios/helpers';
import {
  byId,
  expectThroughPii,
  firstNames,
  mainPair,
  renameKnown,
  VN,
  vnName,
  vnNameOf,
  vnParamScenario,
  vnScenario,
} from '../../src/vn/define';
import { expect, VN_BLOCK, type VnCtx } from '../../src/vn/fixtures';
import { VN_APP_NAMES, type VnApp } from '../../src/vn/guard';
import { vnPiiNameKey, vnProfileKey, vnRedis } from '../../src/vn/redis';
import { createTeamLike } from '../../src/vn/setup';
import { usable, writable, type TeamUser } from '../../src/vn/team';

const bodyName = (b: unknown): unknown => {
  const o = b as Record<string, unknown> | undefined;
  const user = o?.user as Record<string, unknown> | undefined;
  const gi = (user?.general_information ?? o?.general_information) as Record<string, unknown> | undefined;
  return gi?.first_name ?? o?.first_name ?? user?.first_name;
};

async function profileOf(vn: VnCtx, viewer: TeamUser, about: TeamUser) {
  const res = await vn.asUser(viewer, VN.profile, { query: { ref: about.ref! } });
  expect(res.status, 'fetch_profile HTTP status').toBe(200);
  return bodyName(res.json());
}

async function cacheName(vn: VnCtx, key: string): Promise<{ status: number; name: unknown }> {
  const res = await vnRedis(vn.client, 'get', await vn.admin(), key, vn.keyScope());
  if (res.status !== 200) return { status: res.status, name: undefined };
  const v = (res.json() as { value?: unknown }).value;
  try {
    const j = JSON.parse(String(v)) as Record<string, unknown>;
    return {
      status: 200,
      name: (j.general_information as Record<string, unknown> | undefined)?.first_name ?? j.first_name,
    };
  } catch {
    return { status: 200, name: v };
  }
}

const profileKeyOf = (vn: VnCtx, u: TeamUser) => vnProfileKey(vn.cfg.redisEnv, u.ref!);
const piiKeyOf = (vn: VnCtx, u: TeamUser) =>
  vnPiiNameKey(vn.cfg.redisEnv, vn.cfg.piiCallerId, vn.team.tenants[u.app]!, u.userId);

// ---- Setup -------------------------------------------------------------------------------------------------------------
vnScenario('M2FN-VSET-001', async (vn) => {
  const t = vn.team;
  record(
    `team users: ${t.users.map((u) => `${u.app} ${u.label} ${u.state ?? 'no profile'}${u.hasPiiName ? ' PII' : ''}${u.selfieVerified ? ' selfie' : ''}`).join('; ')}`,
  );
  record(`skipped (out of scope): ${t.skipped.map((s) => `app ${s.app} ${s.label}`).join(', ') || 'none'}`);
  record(
    `relations among team users: ${t.likes.length} likes, ${t.passes.length} passes, ${t.invites.length} invites, ${t.blocks.length} blocks, ${t.conversations.length} conversations`,
  );
  expect(t.testNumbers, 'the nine numbers are registered test numbers').toBe(9);
  for (const app of vn.cfg.apps) {
    const users = t.users.filter((u) => u.app === app && usable(u));
    expect.soft(users.length, `${app}: at least one usable team user`).toBeGreaterThan(0);
    expect.soft(t.flags[app], `${app}: both name flags enabled`).toEqual({ read: true, write: true });
    expect.soft(Boolean(t.tenants[app]), `${app}: PII tenant set`).toBe(true);
    const u = users.find((x) => x.state === 'approved') ?? users[0];
    if (!u) continue;
    const res = await vn.asUser(u, VN.appLaunch);
    expect.soft(res.status, `${app}: app_launch after login`).toBe(200);
    expect
      .soft(
        typeof (res.json() as Record<string, unknown> | undefined)?.first_name,
        `${app}: first_name in app_launch`,
      )
      .toBe('string');
  }
});

// ---- V1 ------------------------------------------------------------------------------------------------------------------
vnScenario('M2FN-VPRF-001', async (vn) => {
  const { d, a } = mainPair(vn);
  const name = await renameKnown(vn, d);
  const shown = await expectThroughPii(vn, d, name, 'fetch_profile', () => profileOf(vn, a, d));
  expect(shown, 'another member sees the new name').toBe(name);
  expect((await vn.dbName(d, name)).isValue, 'Postgres holds the same name').toBe(true);
});

vnScenario('M2FN-VPRF-002', async (vn) => {
  const { d, a } = mainPair(vn);
  const name = await renameKnown(vn, d);
  const admin = await vn.admin();
  const del = await vnRedis(vn.client, 'delete', admin, profileKeyOf(vn, d), vn.keyScope());
  expect(del.status, 'DELETE profile key').toBe(200);
  expect((await cacheName(vn, profileKeyOf(vn, d))).status, 'key gone').toBe(404);
  const miss = await expectThroughPii(vn, d, name, 'cache miss read', () => profileOf(vn, a, d));
  expect(miss, 'cache miss read').toBe(name);
  const cached = await cacheName(vn, profileKeyOf(vn, d));
  expect(cached.status, 'key refilled').toBe(200);
  expect(cached.name, 'refilled cache holds the new name').toBe(name);
  expect(await profileOf(vn, a, d), 'cache hit read').toBe(name);
});

vnScenario('M2FN-VPRF-003', async (vn) => {
  const { a } = mainPair(vn);
  const fake = `QX${vnName(vn, 'Q').toUpperCase().slice(-6)}`;
  const res = await vn.asUser(a, VN.profile, { query: { ref: fake } });
  expect(res.status, 'fetch_profile with an unknown ref').toBe(200);
  expect(firstNames(res.json()), 'no first_name in the reply').toEqual([]);
});

// ---- V2 ------------------------------------------------------------------------------------------------------------------
interface ListCase {
  route: typeof VN.passed;
  viewer: TeamUser;
  about: TeamUser;
  what: string;
}

/** Existing relations whose listed member may be made divergent (writable), in order of preference. */
function listCases(vn: VnCtx, needVerified = false): ListCase[] {
  const out: ListCase[] = [];
  const ok = (u: TeamUser | undefined) => u && writable(u) && (!needVerified || u.selfieVerified);
  for (const l of vn.team.likes.filter((x) => !x.likedBack && !x.passed)) {
    const viewer = byId(vn, l.a);
    const about = byId(vn, l.b);
    if (viewer && usable(viewer) && ok(about))
      out.push({ route: VN.requestSent, viewer, about: about!, what: 'sent-likes list' });
  }
  for (const p of vn.team.passes) {
    const viewer = byId(vn, p.a);
    const about = byId(vn, p.b);
    if (viewer && usable(viewer) && ok(about))
      out.push({ route: VN.passed, viewer, about: about!, what: 'passed list' });
  }
  return out;
}

async function listedName(vn: VnCtx, lc: ListCase): Promise<unknown> {
  const res = await vn.asUser(lc.viewer, lc.route);
  expect(res.status, `${lc.what} HTTP status`).toBe(200);
  return vnNameOf(res.json(), lc.about.ref!);
}

/**
 * The first relation whose viewer’s list shows the member. When no existing like or pass does, create one like
 * between two team users of the same app (QA lead 2026-11-12; once per run, later cases find it as existing).
 */
async function firstListed(vn: VnCtx, needVerified = false): Promise<ListCase> {
  for (const lc of listCases(vn, needVerified)) {
    // Only viewers whose list holds team users alone (no likes / passes to non-team members, DB count).
    const counts =
      (
        await vn.db.appQuery<Record<string, unknown>>('foreignRelationCounts', [
          [...vn.db.suite],
          lc.viewer.userId,
        ])
      )[0] ?? {};
    if (Number(lc.route === VN.passed ? (counts.passes ?? 1) : (counts.likes_sent ?? 1)) !== 0) {
      record(`${lc.what}: ${lc.viewer.label} also lists non-team members — not called`);
      continue;
    }
    if ((await listedName(vn, lc)) !== undefined) return lc;
    record(`${lc.what}: ${lc.viewer.label} → ${lc.about.label} is not listed (relation state)`);
  }
  const { viewer, about } = await createTeamLike(vn, { needVerified });
  const lc: ListCase = { route: VN.requestSent, viewer, about, what: 'sent-likes list' };
  if ((await listedName(vn, lc)) === undefined)
    blockPrereq(
      VN_BLOCK.state,
      `The new like ${viewer.label} → ${about.label} (${viewer.app}) is not in the viewer’s sent-likes list`,
    );
  return lc;
}

vnScenario('M2FN-VLST-001', async (vn) => {
  const lc = await firstListed(vn);
  await vn.setHide(lc.about, false);
  const name = await renameKnown(vn, lc.about);
  const shown = await expectThroughPii(vn, lc.about, name, lc.what, () => listedName(vn, lc));
  expect(shown, `${lc.what} shows the new name`).toBe(name);
});

vnScenario('M2FN-VLST-002', async (vn) => {
  const lc = await firstListed(vn);
  await vn.setHide(lc.about, false);
  const name = await renameKnown(vn, lc.about);
  const key = profileKeyOf(vn, lc.about);
  expect(
    (await vnRedis(vn.client, 'delete', await vn.admin(), key, vn.keyScope())).status,
    'DELETE profile key',
  ).toBe(200);
  const shown = await expectThroughPii(vn, lc.about, name, `${lc.what} (cache miss)`, () =>
    listedName(vn, lc),
  );
  expect(shown, 'the list reply shows the new name').toBe(name);
  const cached = await cacheName(vn, key);
  record(
    `profile cache after the list fill: HTTP ${cached.status}${cached.status === 200 ? `, ${cached.name === name ? 'holds the name' : 'holds another value'}` : ''} (Postgres = PII, so it cannot show the source)`,
  );
});

// ---- V3 ------------------------------------------------------------------------------------------------------------------
function conversationPair(vn: VnCtx, needVerified = false, preferFull = false) {
  const convs = preferFull
    ? [...vn.team.conversations].sort((x, y) => Number(y.full) - Number(x.full))
    : vn.team.conversations;
  for (const c of convs) {
    for (const [dId, aId] of [
      [c.b, c.a],
      [c.a, c.b],
    ] as const) {
      const d = byId(vn, dId);
      const a = byId(vn, aId);
      if (d && a && writable(d) && usable(a) && (!needVerified || d.selfieVerified)) return { d, a, conv: c };
    }
  }
  return blockPrereq(
    'M2FNQ-34',
    'No existing conversation between two team users where one has a PII name (no new relations, QA lead 2026-11-11)',
  );
}

async function chatName(vn: VnCtx, viewer: TeamUser, about: TeamUser, route = VN.combined) {
  const res = await vn.asUser(viewer, route);
  expect(res.status, `${route.path} HTTP status`).toBe(200);
  return vnNameOf(res.json(), about.ref!);
}

vnScenario('M2FN-VCHT-001', async (vn) => {
  const { d, a } = conversationPair(vn);
  const before = await chatName(vn, a, d);
  if (before === undefined)
    blockPrereq('M2FNQ-34', 'The existing conversation is not in the partner’s combined chat list');
  const name = await renameKnown(vn, d);
  const after = await expectThroughPii(vn, d, name, 'combined_messages_list', () => chatName(vn, a, d));
  expect(after, 'the chat list shows the new name').toBe(name);
});

// ---- V4 ------------------------------------------------------------------------------------------------------------------
vnScenario('M2FN-VOWN-001', async (vn) => {
  const { d } = mainPair(vn);
  const name = await renameKnown(vn, d);
  const launch = await expectThroughPii(vn, d, name, 'app_launch', () => vn.asUser(d, VN.appLaunch));
  expect(launch.status).toBe(200);
  expect((launch.json() as Record<string, unknown>).first_name, 'app_launch first_name').toBe(name);
  const own = await expectThroughPii(vn, d, name, 'fetch_own_profile', () => vn.asUser(d, VN.ownProfile));
  expect(own.status).toBe(200);
  expect(bodyName(own.json()), 'fetch_own_profile first_name').toBe(name);
  expect((await vn.dbName(d, name)).isValue, 'Postgres holds the same name').toBe(true);
});

vnScenario('M2FN-VOWN-002', async (vn) => {
  const res = await vn.client.call(VN.fetchLoginResponse, { app: mainPair(vn).app, body: {} });
  vn.observe('fetch_login_response (no credential)', res);
  record(`fetch_login_response answered HTTP ${res.status} (from code: 500, M2FNQ-40)`);
  expect(firstNames(res.json()), 'no first_name in the reply').toEqual([]);
});

vnScenario('M2FN-VOWN-003', async (vn) => {
  const { a, app } = mainPair(vn);
  const other = VN_APP_NAMES.find((x) => x !== app)!;
  const own = await vn.asUser(a, VN.appLaunch);
  const cross = await vn.asUser(a, VN.appLaunch, {}, other);
  expect(own.status).toBe(200);
  expect(cross.status).toBe(200);
  const o = own.json() as Record<string, unknown>;
  const x = cross.json() as Record<string, unknown>;
  expect(x.ref, 'same member').toBe(o.ref);
  expect(x.first_name, 'same name (the app comes from the token)').toBe(o.first_name);
});

vnScenario('M2FN-VOWN-004', async (vn) => {
  let pick: { u: TeamUser; viewer: TeamUser } | undefined;
  for (const u of vn.team.users.filter((x) => usable(x) && !x.hasPiiName && x.state === 'approved')) {
    const viewer = vn.team.users.find(
      (x) => x.app === u.app && x !== u && usable(x) && x.state === 'approved',
    );
    if (viewer) {
      pick = { u, viewer };
      break;
    }
  }
  if (!pick)
    return blockPrereq(
      VN_BLOCK.state,
      'Every approved team user has a PII name — no member without one to test (M2FNQ-58)',
    );
  const launch = await vn.asUser(pick.u, VN.appLaunch);
  expect(launch.status, 'app_launch: no server error').toBeLessThan(500);
  expect(
    (launch.json() as Record<string, unknown> | undefined)?.first_name ?? null,
    'own name is null',
  ).toBeNull();
  expect((await profileOf(vn, pick.viewer, pick.u)) ?? null, 'others see a null name').toBeNull();
});

// ---- VW1 (app) -------------------------------------------------------------------------------------------------------------
vnScenario('M2FN-VWRT-001', async (vn) => {
  const { d } = mainPair(vn);
  const o = await vn.save(d);
  const fake = vnName(vn, 'Qa');
  const res = await vn.asUser(d, VN.updateProfile, { body: { general_information: { first_name: fake } } });
  expect(res.status, 'update_profile HTTP status').toBe(200);
  expect((res.json() as Record<string, unknown>).first_name, 'the reply shows the old name').toBe(
    o.firstName,
  );
  expect(await vn.cmsName(d), 'PII name unchanged').toBe(o.firstName);
  expect((await vn.dbName(d, o.firstName)).isValue, 'Postgres unchanged').toBe(true);
});

// ---- VX2 PII field cache ---------------------------------------------------------------------------------------------------
vnScenario('M2FN-VCAC-001', async (vn) => {
  const { d, a } = mainPair(vn);
  const o = await vn.save(d);
  const key = piiKeyOf(vn, d);
  await profileOf(vn, a, d);
  const first = await cacheName(vn, key);
  expect(first.status, 'PII field cache filled by a read').toBe(200);
  expect(first.name, 'cached value = the current name').toBe(o.firstName);
  const fake = vnName(vn, 'Qa');
  expect((await vn.rename(d, fake)).status, 'CMS rename').toBe(200);
  expect((await cacheName(vn, key)).status, 'the rename cleared the PII field cache').toBe(404);
  expect(await profileOf(vn, a, d), 'read after the rename').toBe(fake);
  const again = await cacheName(vn, key);
  expect(again.status, 'refilled').toBe(200);
  expect(again.name, 'refilled with the new name').toBe(fake);
});

// ---- Every app -------------------------------------------------------------------------------------------------------------
for (const app of VN_APP_NAMES)
  vnParamScenario('M2FN-VAPP-001', app, async (vn) => {
    if (!vn.cfg.apps.includes(app as VnApp))
      return blockPrereq(VN_BLOCK.state, `${app} is not in M2FN_VN_APPS`);
    // A member whose name is not hidden first; a hidden one is un-hidden for the case (restored in teardown).
    const d = vn.team.users
      .filter((u) => u.app === app && writable(u) && u.state === 'approved')
      .sort((x, y) => Number(x.hide) - Number(y.hide) || y.number.localeCompare(x.number))[0];
    const a = d && vn.team.users.find((u) => u.app === app && u !== d && usable(u) && u.state === 'approved');
    if (!d || !a)
      return blockPrereq(
        VN_BLOCK.state,
        `${app}: no approved team user with a PII name plus a second approved user (a rename would create a PII name, which cannot be undone)`,
      );
    await vn.setHide(d, false);
    const name = await renameKnown(vn, d);
    expect(
      await expectThroughPii(vn, d, name, `${app} fetch_profile`, () => profileOf(vn, a, d)),
      `${app}: another member sees the new name`,
    ).toBe(name);
    const launch = await expectThroughPii(vn, d, name, `${app} app_launch`, () => vn.asUser(d, VN.appLaunch));
    expect((launch.json() as Record<string, unknown>).first_name, `${app}: own name`).toBe(name);
  });

// ---- Flag / outage windows (Dev windows only, M2FNQ-47) -------------------------------------------------------------------
vnScenario('M2FN-VFLG-001', async (vn) => {
  const w = vn.cfg.flagWindow;
  if (!w || w.mode !== 'read_off')
    return blockPrereq('M2FNQ-47', 'No read-off window (M2FN_VN_FLAG_WINDOW=<App>:read_off)');
  // Since the 26-Nov revert a CMS rename writes Postgres and PII alike, so only a rename made while the WRITE flag was
  // off (VFLG-002) leaves a member whose Postgres name differs from PII. That needs both windows in a row (M2FNQ-47).
  return blockPrereq(
    'M2FNQ-47',
    'Needs Dev’s write-flag-off window first (a CMS rename then changes Postgres only), then the read-flag-off window',
  );
});

vnScenario('M2FN-VFLG-002', async (vn) => {
  const w = vn.cfg.flagWindow;
  if (!w || w.mode !== 'write_off')
    return blockPrereq('M2FNQ-47', 'No write-off window (M2FN_VN_FLAG_WINDOW=<App>:write_off)');
  const d = vn.team.users.find((u) => u.app === w.app && writable(u));
  if (!d) return blockPrereq(VN_BLOCK.state, `${w.app}: no writable team user`);
  const o = await vn.save(d);
  const before = await vn.piiRow(d);
  const fake = vnName(vn, 'Qa');
  expect((await vn.rename(d, fake)).status).toBe(200);
  expect((await vn.dbName(d, fake)).isValue, 'Postgres changed').toBe(true);
  expect((await vn.piiRow(d))?.hash, 'PII row unchanged').toBe(before?.hash);
  expect(await vn.cmsName(d), 'views keep the old PII name').toBe(o.firstName);
});

vnScenario('M2FN-VERR-001', async (vn) => {
  const app = vn.cfg.piiOutageApp;
  if (!app) return blockPrereq('M2FNQ-47', 'No PII outage window (M2FN_VN_PII_OUTAGE_WINDOW=<App>)');
  const d = vn.team.users.find((u) => u.app === app && writable(u));
  if (!d) return blockPrereq(VN_BLOCK.state, `${app}: no writable team user`);
  const o = await vn.save(d);
  // No Postgres fallback since bbc3e753c: a read during the outage answers an error or a null name.
  const launch = await vn.asUser(d, VN.appLaunch);
  const shown = (launch.json() as Record<string, unknown> | undefined)?.first_name;
  record(
    `app_launch during the outage: HTTP ${launch.status}, first_name ${shown == null ? 'null' : 'present'}`,
  );
  expect.soft(INTERNALS.test(launch.rawText()), 'no stack trace or file path').toBe(false);
  expect
    .soft(launch.status >= 400 || shown == null, 'no Postgres fallback: an error or a null name')
    .toBe(true);
  const res = await vn.rename(d, vnName(vn, 'Qa'));
  expect(res.status, 'rename during the outage').toBe(503);
  expect((await vn.dbName(d, o.firstName)).isValue, 'Postgres unchanged').toBe(true);
});

// ---- Blocked by design (shown so their reasons are reported) --------------------------------------------------------------
for (const id of ['M2FN-VLST-003', 'M2FN-VHID-004', 'M2FN-VWRT-002'])
  vnScenario(id, async () => {
    blockPrereq('M2FN-VN', 'Blocked by design (see the case’s questions / decision)');
  });
