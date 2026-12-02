/**
 * M3PE-RD-xxx — reading the personal email back (the reader account, written once per run). READ dummy check:
 * plain row := dummy, both caches cleared, then the read must still return the real email (it can only come from
 * the PII copy). Plus the pii:v1 cache refill and the routes that must not carry the email.
 */
import { expect } from '@playwright/test';
import { NO_AUTH, ROUTES, dig } from '../../src/client';
import {
  admin,
  clearKeys,
  db,
  expectOk,
  readDummy,
  readerOn,
  reader,
  requireReadFlag,
  session,
} from '../../src/checks';
import { peCase, type Fx } from '../../src/define';
import { blockPrereq } from '../../../m2/src/prereq';
import { piiEmailKey, redisGet, redisValue } from '../../src/redis-keys';
import { userAuth } from '../../src/session';

/** GET /V1/users/:ref as the reader; a 403 (failed review) blocks with M3PEQ-13. */
async function showOwn(fx: Fx, platform: 'android' | 'ios') {
  const { r, s } = await readerOn(fx, platform);
  const res = await fx.client.call(ROUTES.showOwn, {
    auth: userAuth(s),
    device: s.device,
    pathParams: { ref: r.ref },
  });
  fx.observe('GET /V1/users/:ref (own)', res);
  if (res.status === 403)
    blockPrereq('M3PEQ-13', 'GET /V1/users/:ref → 403: the fresh profile failed moderation');
  expectOk(res, 'GET /V1/users/:ref');
  return res;
}

peCase('M3PE-RD-001', async (fx, v, c) => {
  const platform = v as 'android' | 'ios';
  await readDummy(
    fx,
    c.id,
    v,
    async () => dig((await showOwn(fx, platform)).json(), 'user', 'general_information', 'personal_email'),
    'own profile general_information.personal_email',
  );
});

peCase('M3PE-RD-002', async (fx) => {
  const app = await db(fx);
  const auth = await admin(fx);
  const r = await reader(fx);
  await requireReadFlag(fx, app, r.session);
  await clearKeys(fx, auth, [piiEmailKey(r.userId)]);
  await showOwn(fx, 'android');
  const got = await redisGet(
    { client: fx.client, observe: fx.observe },
    auth,
    piiEmailKey(r.userId),
    fx.owned,
  );
  expect(got.status, 'Redis GET of the pii:v1 email key').toBe(200);
  expect(redisValue(got) === r.email, 'the pii:v1 email key holds the reader’s email').toBe(true);
});

peCase('M3PE-RD-003', async (fx) => {
  const { r, s } = await readerOn(fx, 'android');
  for (const [route, label] of [
    [ROUTES.fetchOwnInfo, 'fetch_own_info'],
    [ROUTES.fetchSettings, 'fetch_settings'],
  ] as const) {
    const res = await fx.client.call(route, { auth: userAuth(s), device: s.device });
    fx.observe(label, res);
    expectOk(res, label);
    expect(res.rawText().includes(r.email), `${label}: the reply does not contain the email`).toBe(false);
  }
});

peCase('M3PE-RD-004', async (fx) => {
  const r = await reader(fx);
  const viewer = await session(fx, 'viewer', 'android');
  const res = await fx.client.call(ROUTES.profileInfo, {
    auth: userAuth(viewer),
    device: viewer.device,
    query: { ref: r.ref },
  });
  fx.observe('viewer profile_info of the reader', res);
  expect(res.rawText().includes(r.email), 'the viewer’s reply does not contain the reader’s email').toBe(
    false,
  );
});

peCase('M3PE-NEG-002', async (fx) => {
  const r = await reader(fx);
  const res = await fx.client.call(ROUTES.showOwn, {
    auth: NO_AUTH,
    device: fx.sessions.anonDevice('android'),
    pathParams: { ref: r.ref },
  });
  fx.observe('GET /V1/users/:ref without token', res);
  expect(res.status).toBe(401);
  expect(res.rawText()).toContain('unauthorized_request');
  expect(res.rawText().includes(r.email), 'the reply does not contain the email').toBe(false);
});
