/**
 * M5FT-CMS-xxx — the bio through the CMS (CMS admin JWT + webcms; QA’s M2FN admin, OTP from its TOTP secret).
 * POST /admin/update_profile (AdminUser#update_profile_data) re-applies the WHOLE profile, so it is always sent the
 * full profile just read from GET /admin/users/:ref with only `about` changed — never a partial body (M5FTQ-08).
 */
import { expect } from '@playwright/test';
import { bodyOf, ROUTES } from '../../src/client';
import {
  admin,
  bioDummyRead,
  db,
  expectBothCopies,
  expectOk,
  requireTestToken,
  session,
  storyRow,
  textFor,
  ownProfileCachesAfterWrite,
} from '../../src/checks';
import { ftCase } from '../../src/define';
import { expectedBio } from '../../src/texts';

ftCase('M5FT-CMS-001', async (fx) => {
  requireTestToken(fx);
  const app = await db(fx);
  const auth = await admin(fx);
  const owner = await session(fx, 'owner', 'android');
  const show = await fx.client.call(ROUTES.adminShowUser, { auth, pathParams: { ref: owner.ref! } });
  fx.observe('GET /admin/users/:ref', show);
  expectOk(show, 'GET /admin/users/:ref');
  const user = bodyOf(show).user;
  expect(
    user && typeof user === 'object' && !Array.isArray(user),
    'the reply has the full profile (user)',
  ).toBe(true);
  const typed = textFor(fx, ['cms', 'edit', 'alpha']);
  const expected = expectedBio(typed)!;
  const before = await storyRow(fx, app, owner, expected);
  const res = await fx.client.call(ROUTES.adminUpdateProfile, {
    auth,
    body: { ...(user as Record<string, unknown>), ref: owner.ref, about: typed },
  });
  fx.observe('POST /admin/update_profile', res);
  expectOk(res, 'POST /admin/update_profile');
  expect(bodyOf(res).status, 'reply status is true (M5FTQ-07: non-associate admin)').toBe(true);
  const after = await storyRow(fx, app, owner, expected);
  await expectBothCopies(fx, 'account_stories (CMS)', 'storyAbout', before?.envelope, after, expected);
  await ownProfileCachesAfterWrite(fx, owner, 'storyAbout', after!.id, expected, before?.envelope);
});

ftCase('M5FT-CMS-002', async (fx) => {
  const owner = await session(fx, 'owner', 'android');
  const auth = await admin(fx);
  await bioDummyRead(
    fx,
    owner,
    textFor(fx, ['cms', 'read', 'bravo'], 'android'),
    async () => {
      const res = await fx.client.call(ROUTES.adminShowUser, { auth, pathParams: { ref: owner.ref! } });
      fx.observe('GET /admin/users/:ref', res);
      expectOk(res, 'GET /admin/users/:ref');
      return (bodyOf(res).user as Record<string, unknown> | undefined)?.about;
    },
    'CMS user.about',
  );
});
