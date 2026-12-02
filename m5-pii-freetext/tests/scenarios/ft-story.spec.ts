/**
 * M5FT-STY-xxx — the bio ("about", table account_stories: about / encrypted_free_text_about; resource_type
 * account_story, field account_story_about). WRITE cases run as [android] and [ios] (device-type header).
 */
import { expect } from '@playwright/test';
import { bodyOf, dig, NO_AUTH, ROUTES } from '../../src/client';
import {
  admin,
  bioDummyRead,
  clearKeys,
  db,
  expectBothCopies,
  expectOk,
  note,
  ownProfileCachesAfterWrite,
  requireTestToken,
  saveBio,
  session,
  storyRow,
  textFor,
  webSession,
} from '../../src/checks';
import { ftCase, type Fx } from '../../src/define';
import { piiKey, profileKey, redisGet, redisValue } from '../../src/redis-keys';
import { userAuth, type FtSession } from '../../src/session';
import { expectedBio, longText } from '../../src/texts';

/**
 * Save `typed` as `s`, check the reply, then the WRITE check on account_stories. `rowOwner` = the same account’s app
 * session (its user id scopes the read-only SELECT; a web login reply may not carry it).
 */
async function writeBio(fx: Fx, s: FtSession, typed: string, rowOwner: FtSession = s): Promise<void> {
  requireTestToken(fx);
  const app = await db(fx);
  const expected = expectedBio(typed)!;
  const before = await storyRow(fx, app, rowOwner, expected);
  const res = await saveBio(fx, s, typed);
  fx.observe('save bio', res);
  expectOk(res, 'save bio');
  const b = bodyOf(res);
  expect(dig(b, 'user', 'about') === expected, 'reply user.about equals the expected text').toBe(true);
  expect(
    dig(b, 'user', 'story', 'about') === expected,
    'reply user.story.about equals the expected text',
  ).toBe(true);
  expect(b.ref === rowOwner.ref, 'reply ref is the owner’s ref').toBe(true);
  const after = await storyRow(fx, app, rowOwner, expected);
  await expectBothCopies(fx, 'account_stories', 'storyAbout', before?.envelope, after, expected);
  await ownProfileCachesAfterWrite(fx, rowOwner, 'storyAbout', after!.id, expected, before?.envelope);
}

/** user.story.about, plus user.about when the reply has it (both must be the real text). */
function bioOf(res: { json(): unknown }): unknown[] {
  const about = dig(res.json(), 'user', 'about');
  return [dig(res.json(), 'user', 'story', 'about'), ...(about !== undefined ? [about] : [])];
}

ftCase('M5FT-STY-001', async (fx, v) => {
  const s = await session(fx, 'owner', v as 'android' | 'ios');
  await writeBio(fx, s, textFor(fx, ['story', 'alpha'], v));
});

ftCase('M5FT-STY-002', async (fx) => {
  const app = await session(fx, 'owner', 'android');
  const s = await webSession(fx, 'owner');
  await writeBio(fx, s, textFor(fx, ['story', 'web', 'alpha'], 'web'), app);
});

ftCase('M5FT-STY-003', async (fx, v) => {
  const owner = await session(fx, 'owner', 'android');
  const reader = v === 'web' ? await webSession(fx, 'owner') : owner;
  const route = v === 'web' ? ROUTES.webProfileInfo : ROUTES.profileInfo;
  await bioDummyRead(
    fx,
    owner,
    textFor(fx, ['story', 'bravo'], v),
    async () => {
      const res = await fx.client.call(route, {
        auth: userAuth(reader),
        device: reader.device,
        query: { ref: owner.ref! },
      });
      fx.observe('profile_info (own)', res);
      expectOk(res, 'profile_info');
      return bioOf(res);
    },
    'owner profile_info',
  );
});

ftCase('M5FT-STY-004', async (fx) => {
  const owner = await session(fx, 'owner', 'android');
  const viewer = await session(fx, 'viewer', 'android');
  await bioDummyRead(
    fx,
    owner,
    textFor(fx, ['story', 'charlie'], 'android'),
    async () => {
      const res = await fx.client.call(ROUTES.profileInfo, {
        auth: userAuth(viewer),
        device: viewer.device,
        query: { ref: owner.ref! },
      });
      fx.observe('profile_info (viewer)', res);
      expectOk(res, 'viewer profile_info');
      return bioOf(res);
    },
    'viewer profile_info',
  );
});

ftCase('M5FT-STY-005', async (fx) => {
  requireTestToken(fx);
  const app = await db(fx);
  const auth = await admin(fx);
  const s = await session(fx, 'owner', 'android');
  fx.owned.refs.add(s.ref!);
  const text = textFor(fx, ['story', 'delta'], 'android');
  expectOk(await saveBio(fx, s, text), 'save bio');
  const row = await storyRow(fx, app, s, text);
  expect(row?.plainMatches, 'the bio is saved').toBe(true);
  await clearKeys(fx, auth, [profileKey(s.ref!)]);
  const read = await fx.client.call(ROUTES.profileInfo, {
    auth: userAuth(s),
    device: s.device,
    query: { ref: s.ref! },
  });
  expectOk(read, 'profile_info');
  const got = await redisGet(
    { client: fx.client, observe: fx.observe },
    auth,
    piiKey('storyAbout', row!.id),
    fx.owned,
  );
  expect(got.status, 'Redis GET of the pii:v1 bio key').toBe(200);
  expect(redisValue(got) === text, 'the pii:v1 bio key holds the saved text').toBe(true);
  note('observed', 'plain text in the pii:v1 key is by design (user, 2026-12-01)');
});

ftCase('M5FT-STY-006', async (fx) => {
  const res = await fx.client.call(ROUTES.about, {
    auth: NO_AUTH,
    device: fx.sessions.anonDevice('android'),
    body: { about: textFor(fx, ['story', 'echo']) },
  });
  fx.observe('about without token', res);
  expect(res.status).toBe(401);
  expect(res.rawText()).toContain('unauthorized_request');
});

ftCase('M5FT-STY-007', async (fx, v) => {
  const s = await session(fx, 'owner', v as 'android' | 'ios');
  const typed = longText(fx.m2Config.runId, 501, v);
  expect(typed.length).toBe(501);
  await writeBio(fx, s, typed);
});
