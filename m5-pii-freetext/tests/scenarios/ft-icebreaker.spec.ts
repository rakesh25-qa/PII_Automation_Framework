/**
 * M5FT-ICE-xxx — the icebreaker answer (table intro_answers: answer / encrypted_free_text_answer; resource_type
 * introduction_answer, field introduction_answer_answer). edit_icebreaker_v1 deletes the user’s answers and creates a
 * new row, so the row id (and its pii:v1 key) change on every save.
 */
import { expect } from '@playwright/test';
import { bodyOf, dig, ROUTES } from '../../src/client';
import {
  admin,
  clearKeys,
  db,
  dummyWrite,
  expectBothCopies,
  expectOk,
  expectReadEqualsDecrypted,
  icebreakerRow,
  note,
  ownProfileCachesAfterWrite,
  requireDummy,
  requireTestToken,
  saveIcebreaker,
  session,
  textFor,
} from '../../src/checks';
import { DUMMY_TEXT } from '../../src/db-dummy-writer';
import { ftCase, type Fx } from '../../src/define';
import { piiKey, profileKey } from '../../src/redis-keys';
import { userAuth, type FtSession } from '../../src/session';
import { expectedIcebreaker, longText } from '../../src/texts';

async function writeIcebreaker(fx: Fx, s: FtSession, typed: string): Promise<void> {
  requireTestToken(fx);
  const app = await db(fx);
  const expected = expectedIcebreaker(typed)!;
  const before = await icebreakerRow(fx, app, s, expected);
  const res = await saveIcebreaker(fx, s, typed);
  fx.observe('edit_icebreaker_v1', res);
  expectOk(res, 'edit_icebreaker_v1');
  const b = bodyOf(res);
  expect(b.status, 'reply status is true').toBe(true);
  expect(dig(b, 'icebreakers', 0, 'answer') === expected, 'reply icebreakers[0].answer equals the text').toBe(
    true,
  );
  expect(b.user !== undefined && b.ref === s.ref, 'reply carries user and the owner’s ref').toBe(true);
  const after = await icebreakerRow(fx, app, s, expected);
  await expectBothCopies(fx, 'intro_answers', 'icebreakerAnswer', before?.envelope, after, expected);
  await ownProfileCachesAfterWrite(fx, s, 'icebreakerAnswer', after!.id, expected, before?.envelope);
}

ftCase('M5FT-ICE-001', async (fx, v) => {
  const s = await session(fx, 'owner', v as 'android' | 'ios');
  await writeIcebreaker(fx, s, textFor(fx, ['icebreaker', 'alpha'], v));
});

ftCase('M5FT-ICE-002', async (fx, v) => {
  const s = await session(fx, 'owner', v as 'android' | 'ios');
  const typed = longText(fx.m2Config.runId, 201, v);
  expect(typed.length).toBe(201);
  await writeIcebreaker(fx, s, typed);
});

ftCase('M5FT-ICE-003', async (fx) => {
  requireDummy(fx);
  requireTestToken(fx);
  const app = await db(fx);
  const auth = await admin(fx);
  const s = await session(fx, 'owner', 'android');
  fx.owned.refs.add(s.ref!);
  const text = textFor(fx, ['icebreaker', 'bravo'], 'android');
  expectOk(await saveIcebreaker(fx, s, text), 'save icebreaker');
  const row = await icebreakerRow(fx, app, s, text);
  expect(row?.plainMatches, 'the real answer is saved').toBe(true);
  try {
    await dummyWrite(fx, 'intro_answers', 'answer', row!.id, s);
    expect((await icebreakerRow(fx, app, s, DUMMY_TEXT))?.plainMatches, 'dummy is in the plain column').toBe(
      true,
    );
    await clearKeys(fx, auth, [profileKey(s.ref!), piiKey('icebreakerAnswer', row!.id)]);
    const res = await fx.client.call(ROUTES.profileInfo, {
      auth: userAuth(s),
      device: s.device,
      query: { ref: s.ref! },
    });
    fx.observe('profile_info (own)', res);
    expectOk(res, 'profile_info');
    await expectReadEqualsDecrypted(
      fx,
      row!.envelope,
      'icebreakerAnswer',
      dig(res.json(), 'user', 'icebreakers', 0, 'answer'),
      text,
      'profile_info icebreakers[0].answer',
    );
  } finally {
    // edit_icebreaker_v1 always re-creates the row, so re-saving the same text restores both copies.
    const again = await saveIcebreaker(fx, s, text).catch(() => undefined);
    note(
      again?.status === 200 ? 'observed' : 'warning',
      `icebreaker re-save: HTTP ${again?.status ?? 'none'}`,
    );
  }
});
