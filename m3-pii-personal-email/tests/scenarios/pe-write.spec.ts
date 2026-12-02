/**
 * M3PE-WRT-xxx — saving the personal email (onboarding submit routes). WRITE check: account_emails.name (via
 * profiles.email_id) and the PII copy for the user id both equal the sent email after the same save, on an account
 * that had no profile before it. App routes run as [android] and [ios] (device-type header).
 */
import { expect } from '@playwright/test';
import {
  db,
  emailFor,
  emailRow,
  expectBothCopies,
  expectOk,
  expectPiiCopy,
  freshAccount,
  freshThrowaway,
  requireTestToken,
  submitProfile,
  submitProfileWeb,
  webSession,
  bodyOf,
  note,
  readerOn,
  session,
} from '../../src/checks';
import { registerSecretValue } from '../../../core/utils/redaction';
import { blockPrereq } from '../../../m2/src/prereq';
import { dig, PeClient, ROUTES } from '../../src/client';
import { peCase } from '../../src/define';
import { HARDCODED_EMAIL, malformedEmail } from '../../src/emails';
import { userAuth, USER_TOKEN_PLACEHOLDER } from '../../src/session';

peCase('M3PE-WRT-001', async (fx, v, c) => {
  requireTestToken(fx);
  const app = await db(fx);
  const s = await freshAccount(fx, app, 'owner', v as 'android' | 'ios');
  const email = emailFor(fx, c.id, v);
  expectOk(await submitProfile(fx, s, email), 'submit_profile');
  await expectBothCopies(fx, app, s, email, 'app submit');
});

peCase('M3PE-WRT-002', async (fx, v, c) => {
  requireTestToken(fx);
  const app = await db(fx);
  const s = await freshAccount(fx, app, 'owner', 'android');
  const web = await webSession(fx, 'owner');
  const email = emailFor(fx, c.id, v);
  expectOk(await submitProfile(fx, web, email), 'POST /web/user/update');
  await expectBothCopies(fx, app, s, email, 'web user update');
});

peCase('M3PE-WRT-003', async (fx, v, c) => {
  requireTestToken(fx);
  const app = await db(fx);
  const s = await freshAccount(fx, app, 'owner', 'android');
  const web = await webSession(fx, 'owner');
  const email = emailFor(fx, c.id, v);
  const res = await submitProfileWeb(fx, web, email);
  expectOk(res, 'submit_profile_web');
  expect(bodyOf(res).status, 'reply status is true').toBe(true);
  await expectBothCopies(fx, app, s, email, 'web sign-up');
});

peCase('M3PE-WRT-004', async (fx, v, c) => {
  requireTestToken(fx);
  const app = await db(fx);
  const s = await freshAccount(fx, app, 'owner', 'android');
  const email = emailFor(fx, c.id, v);
  expectOk(await submitProfile(fx, s, `  ${email} `), 'submit_profile (padded email)');
  await expectBothCopies(fx, app, s, email, 'padded email, trimmed');
});

peCase('M3PE-WRT-005', async (fx, v, c) => {
  requireTestToken(fx);
  const app = await db(fx);
  const s = await freshAccount(fx, app, 'owner', 'android');
  const first = emailFor(fx, c.id, `${v}-a`);
  const second = emailFor(fx, c.id, `${v}-b`);
  expectOk(await submitProfile(fx, s, first), 'first submit_profile');
  await expectBothCopies(fx, app, s, first, 'first submit');
  const again = await submitProfile(fx, s, second);
  expect(again.status, 'second submit_profile: HTTP status').toBe(200);
  const row = await emailRow(fx, app, s, first);
  expect(row?.plainMatches, 'account_emails.name is still the first email').toBe(true);
  expect((await emailRow(fx, app, s, second))?.plainMatches, 'the second email is not on the profile').toBe(
    false,
  );
  await expectPiiCopy(fx, s, first, 'after the second submit');
});

peCase('M3PE-WRT-006', async (fx, v, c) => {
  requireTestToken(fx);
  const app = await db(fx);
  const { r, s } = await readerOn(fx, v as 'android' | 'ios');
  const other = emailFor(fx, c.id, v);
  const res = await fx.client.call(ROUTES.userEdit, {
    auth: userAuth(s),
    device: s.device,
    // The safe body: ONLY personal_email — no photos / preferences / traits, so nothing else is re-applied.
    body: { data: { general_information: { personal_email: other } } },
  });
  fx.observe('POST /V1/user/edit', res);
  if (res.status === 403)
    blockPrereq('M3PEQ-13', 'POST /V1/user/edit → 403: the fresh profile failed moderation');
  expectOk(res, 'POST /V1/user/edit');
  expect(
    dig(res.json(), 'user', 'general_information', 'personal_email') === r.email,
    'the reply shows the original email',
  ).toBe(true);
  expect((await emailRow(fx, app, s, r.email))?.plainMatches, 'account_emails.name unchanged').toBe(true);
  expect((await emailRow(fx, app, s, other))?.plainMatches, 'the edited email is not on the profile').toBe(
    false,
  );
  await expectPiiCopy(fx, s, r.email, 'PII copy after the edit');
});

peCase('M3PE-WRT-007', async (fx, v, c) => {
  requireTestToken(fx);
  const app = await db(fx);
  if (!fx.peConfig.accountReset)
    blockPrereq('M3PEQ-02', 'reset_profile is an account reset — set M3PE_ACCOUNT_RESET=true');
  const s = await freshAccount(fx, app, 'owner', 'android');
  const email = emailFor(fx, c.id, v);
  expectOk(await submitProfile(fx, s, email), 'submit_profile');
  const before = await expectBothCopies(fx, app, s, email, 'before reset_profile (old user id)');
  // The reply is the NEW user's login response (it carries a token): sent through a client WITHOUT a recorder, and
  // the token is registered with the scrubber before anything else.
  const quiet = new PeClient(fx.settings, fx.log);
  const res = await quiet.call(ROUTES.resetProfile, { auth: userAuth(s), device: s.device, body: {} });
  const token = bodyOf(res).auth_token ?? dig(res.json(), 'data', 'auth_token');
  if (typeof token === 'string' && token) registerSecretValue(token, USER_TOKEN_PLACEHOLDER);
  note('observed', `POST /V1/user/reset_profile: HTTP ${res.status}`);
  if (res.status === 406)
    blockPrereq(
      'M3PEQ-10',
      'reset_profile refused (406): last reset within 6 months, or the profile is banned / disabled',
    );
  expectOk(res, 'POST /V1/user/reset_profile');
  fx.sessions.forget('owner');
  const s2 = await session(fx, 'owner', 'android');
  expect(s2.userId !== s.userId, 'the owner number now logs into a NEW user id').toBe(true);
  const after = await emailRow(fx, app, s2, email);
  expect(after, 'the new user has a profile').toBeTruthy();
  expect(after!.rowId === before.rowId, 'the new profile’s email_id is the old email_id').toBe(true);
  expect(after!.plainMatches, 'account_emails.name is the email (plain copied)').toBe(true);
  note(
    'assumption',
    'from code the PII copy of the new user id is missing → expected to FAIL (likely defect, M3PEQ-15)',
  );
  await expectPiiCopy(fx, s2, email, 'new user id after reset_profile');
});

peCase('M3PE-WRT-008', async (fx, v, c) => {
  requireTestToken(fx);
  const app = await db(fx);
  // A never-used account every run (configured number first, else a random unused 1071 number); it is never reset or
  // deleted afterwards, because it may now hold the real abc@gmail.com.
  const s = await freshThrowaway(fx, app);
  const bad = malformedEmail(fx.m2Config.runId, c.id, v, fx.peConfig.emailDomain);
  const res = await submitProfile(fx, s, bad);
  note('observed', `submit_profile with a malformed email: HTTP ${res.status}`);
  const row = await emailRow(fx, app, s, HARDCODED_EMAIL);
  const plainHard = row?.plainMatches === true;
  const asSent = (await emailRow(fx, app, s, bad))?.plainMatches === true;
  const pii = await fx.pii.read(s.userId!);
  const piiHard = pii.value === HARDCODED_EMAIL;
  note(
    'observed',
    `plain copy: ${row ? (row.emailUnset ? 'no email' : plainHard ? 'abc@gmail.com' : asSent ? 'the malformed value' : 'another value') : 'no profile'}; PII copy: HTTP ${pii.status}, ${pii.count ? (piiHard ? 'abc@gmail.com' : 'another value') : 'none'}`,
  );
  expect(plainHard || piiHard, 'malformed email was replaced by the hardcoded abc@gmail.com').toBe(false);
});

peCase('M3PE-WRT-009', async (fx, v, c) => {
  requireTestToken(fx);
  const app = await db(fx);
  const s = await freshAccount(fx, app, 'owner', 'android');
  const web = await webSession(fx, 'owner');
  const bad = malformedEmail(fx.m2Config.runId, c.id, v, fx.peConfig.emailDomain);
  const res = await submitProfileWeb(fx, web, bad);
  expectOk(res, 'submit_profile_web (malformed email)');
  expect(bodyOf(res).status, 'reply status is true').toBe(true);
  const row = await emailRow(fx, app, s, bad);
  const pii = await fx.pii.read(s.userId!);
  note(
    'observed',
    `validation gap (M3PEQ-16): PII copy HTTP ${pii.status}, EMAIL items ${pii.count}, equals the malformed value: ${String(pii.value === bad)}`,
  );
  expect(row, 'the profile exists').toBeTruthy();
  expect(row!.plainMatches, 'account_emails.name = the malformed value as sent').toBe(true);
});
