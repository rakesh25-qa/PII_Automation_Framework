/**
 * M3PE-CMS-xxx — the personal email in the CMS (CMS admin JWT + webcms; QA’s M2FN admin, OTP from its TOTP secret).
 * POST /admin/update_profile (AdminUser#update_profile_data) re-applies the WHOLE profile, so it is always sent the
 * full profile just read from GET /admin/users/:ref with only personal_email changed — never a partial body.
 */
import { expect } from '@playwright/test';
import { bodyOf, dig, ROUTES } from '../../src/client';
import {
  admin,
  cmsReadOk,
  db,
  emailFor,
  emailRow,
  expectOk,
  expectPiiCopy,
  readDummy,
  reader,
  requireTestToken,
} from '../../src/checks';
import { peCase } from '../../src/define';

peCase('M3PE-CMS-001', async (fx, v, c) => {
  requireTestToken(fx);
  const app = await db(fx);
  const auth = await admin(fx);
  const r = await reader(fx);
  const show = await fx.client.call(ROUTES.adminShowUser, { auth, pathParams: { ref: r.ref } });
  fx.observe('GET /admin/users/:ref', show);
  expectOk(show, 'GET /admin/users/:ref');
  const user = bodyOf(show).user;
  expect(
    user && typeof user === 'object' && !Array.isArray(user),
    'the reply has the full profile (user)',
  ).toBe(true);
  const other = emailFor(fx, c.id, v);
  const res = await fx.client.call(ROUTES.adminUpdateProfile, {
    auth,
    body: { ...(user as Record<string, unknown>), ref: r.ref, personal_email: other },
  });
  fx.observe('POST /admin/update_profile', res);
  expectOk(res, 'POST /admin/update_profile');
  expect(bodyOf(res).status, 'reply status is true').toBe(true);
  expect((await emailRow(fx, app, r.session, r.email))?.plainMatches, 'account_emails.name unchanged').toBe(
    true,
  );
  expect(
    (await emailRow(fx, app, r.session, other))?.plainMatches,
    'the CMS email is not on the profile',
  ).toBe(false);
  await expectPiiCopy(fx, r.session, r.email, 'PII copy after the CMS edit');
});

peCase('M3PE-CMS-002', async (fx, v, c) => {
  const auth = await admin(fx);
  await readDummy(
    fx,
    c.id,
    v,
    async (r) => {
      const res = await fx.client.call(ROUTES.adminShowUser, { auth, pathParams: { ref: r.ref } });
      fx.observe('GET /admin/users/:ref', res);
      cmsReadOk(res, 'GET /admin/users/:ref');
      return dig(res.json(), 'user', 'personal_email');
    },
    'CMS user.personal_email',
  );
});

peCase('M3PE-CMS-003', async (fx, v, c) => {
  const auth = await admin(fx);
  await readDummy(
    fx,
    c.id,
    v,
    async (r) => {
      const res = await fx.client.call(ROUTES.adminMemberSearch, { auth, query: { ref: r.ref, page: '1' } });
      fx.observe('GET /admin/member/search', res);
      cmsReadOk(res, 'GET /admin/member/search');
      const list = bodyOf(res).profile_list;
      const hit = Array.isArray(list)
        ? (list.find((p) => (p as Record<string, unknown>).ref === r.ref) as
            Record<string, unknown> | undefined)
        : undefined;
      return hit?.email;
    },
    'CMS member search email',
  );
});

peCase('M3PE-CMS-004', async (fx, v, c) => {
  const auth = await admin(fx);
  await readDummy(
    fx,
    c.id,
    v,
    async (r) => {
      const res = await fx.client.call(ROUTES.adminCompleteInfo, { auth, query: { ref: r.ref } });
      fx.observe('GET /admin/member/fetch_complete_info', res);
      cmsReadOk(res, 'GET /admin/member/fetch_complete_info');
      return dig(res.json(), 'profile_data', 'personal_email');
    },
    'CMS complete info profile_data.personal_email',
  );
});

peCase('M3PE-CMS-005', async (fx, v, c) => {
  const auth = await admin(fx);
  await readDummy(
    fx,
    c.id,
    v,
    async (r) => {
      const res = await fx.client.call(ROUTES.adminProfileDetails, { auth, query: { ref: r.ref } });
      fx.observe('GET /admin/members/download_profile_details', res);
      cmsReadOk(res, 'GET /admin/members/download_profile_details');
      return bodyOf(res).personal_email;
    },
    'CMS profile details personal_email',
  );
});
