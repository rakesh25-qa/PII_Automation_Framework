/**
 * The shared steps of the M3 personal-email cases: accounts (fresh owner, the reader prepared once per run), gates,
 * the WRITE check (plain row + PII copy), the READ dummy check. Assertion messages carry only labels and booleans —
 * never an email, a token or a row value.
 */
import { randomInt } from 'node:crypto';
import { expect, test } from '@playwright/test';
import type { ApiResponse } from '../../core/http/api-response';
import { checkPhoto, submitProfileBody } from '../../m2/src/accounts/onboarding';
import type { AppDb } from '../../m2/src/db/app-db';
import { blockPrereq, PREREQ } from '../../m2/src/prereq';
import { bodyOf, ROUTES, type PeAuth } from './client';
import { numberEnvName, type PeRole } from './config';
import { DUMMY_DISABLED_REASON } from './db-dummy-writer';
import type { Fx } from './define';
import { dummyEmail, realEmail } from './emails';
import type { Reader } from './fixtures';
import { piiEmailKey, profileKey, redisDelete, redisGet, redisValue } from './redis-keys';
import { PhoneGuardError, userAuth, type PeSession } from './session';

export type AppPlatform = 'android' | 'ios';

export const note = (type: string, description: string) =>
  test.info().annotations.push({ type, description });

// ---- Gates ---------------------------------------------------------------------------------------------------

export async function db(fx: Fx): Promise<AppDb> {
  if (!fx.appDbWorker) blockPrereq(PREREQ.db.id, PREREQ.db.reason);
  if (!(await fx.appDbWorker.reachable()))
    blockPrereq(PREREQ.appDbUnreachable.id, PREREQ.appDbUnreachable.reason);
  return fx.appDbWorker;
}

export const admin = (fx: Fx): Promise<PeAuth> => fx.cms.admin() as Promise<PeAuth>;

export function requireTestToken(fx: Fx): void {
  if (!fx.pii.configured) blockPrereq('M3PE-TOKEN', 'AISLE_TEST_TOKEN (TEST_TOKEN) is not configured');
}

export function requireDummy(fx: Fx): void {
  if (!fx.dummy.enabled) blockPrereq('M3PEQ-05', DUMMY_DISABLED_REASON);
}

function requireNumber(fx: Fx, role: PeRole): void {
  if (!fx.sessions.numberOfPe(role))
    blockPrereq('M3PEQ-01', `no ${role} account configured — set ${numberEnvName(role)} (a 1071 account)`);
}

function track(fx: Fx, s: PeSession): PeSession {
  if (!s.userId) throw new Error(`${s.role}: the login reply had no user id`);
  fx.owned.userIds.add(s.userId);
  if (s.ref) fx.owned.refs.add(s.ref);
  return s;
}

/** The app session of a role (logged in with its 1071 number). */
export async function session(fx: Fx, role: PeRole, platform: AppPlatform): Promise<PeSession> {
  requireNumber(fx, role);
  try {
    return track(fx, await fx.sessions.pe(role, platform));
  } catch (e) {
    if (e instanceof PhoneGuardError) throw e;
    blockPrereq('M3PEQ-01', `${role} login failed: ${(e as Error).message}`);
  }
}

/** The session used for the web routes: the account's app token, marked platform "web". */
export async function webSession(fx: Fx, role: PeRole): Promise<PeSession> {
  // /web/user/update and /V1/sessions/submit_profile_web run authenticate_token → User.verify_auth_token, which
  // REJECTS ptfrm "web" tokens (authenticatable.rb:319; Dev's lib/pii_endpoint_test/suite.rb:127). So these routes
  // are called with the account's APP token; platform "web" only selects the /web route (from code — M3PEQ-07).
  const app = await session(fx, role, 'android');
  return { ...app, platform: 'web' };
}

// ---- Rows (read-only SELECT through the suite-filtered aisleweb adapter) ----------------------------------------

export interface EmailRow {
  ref: string | undefined;
  emailUnset: boolean;
  rowId: string | undefined;
  plainMatches: boolean;
  /** Mail to the current value can only end on the test domain (src/emails.ts isMailSafeAddress). */
  mailSafe: boolean;
  profileRefs: number;
}

type Q = Record<string, unknown>;
const own = (s: PeSession) => ({ userIds: new Set([s.userId!]), ownedIds: new Set<string>() });

/** The profile + account_emails row of `s` (undefined = no profile). `email` is compared in SQL only. */
export async function emailRow(
  fx: Fx,
  app: AppDb,
  s: PeSession,
  email: string,
): Promise<EmailRow | undefined> {
  const r = (await app.query<Q>('m3peEmailRow', [[s.userId!], email, fx.peConfig.emailDomain], own(s)))[0];
  if (!r) return undefined;
  const ref = r.ref === null || r.ref === undefined ? undefined : String(r.ref);
  if (ref) fx.owned.refs.add(ref);
  return {
    ref,
    emailUnset: r.email_unset === true,
    rowId: r.email_row_id === null || r.email_row_id === undefined ? undefined : String(r.email_row_id),
    plainMatches: r.plain_matches === true,
    mailSafe: r.mail_safe === true,
    profileRefs: Number(r.profile_refs ?? 0),
  };
}

/** READ precondition: ALLOW_PII_EMAIL_READ is true (read-only SELECT). Blocked otherwise. */
export async function requireReadFlag(fx: Fx, app: AppDb, s: PeSession): Promise<void> {
  const r = (await app.query<Q>('m3peEmailReadFlag', [[s.userId!]], own(s)))[0];
  note(
    'observed',
    `ALLOW_PII_EMAIL_READ rows: ${String(r?.flag_rows ?? 0)}, on: ${String(r?.flag_on === true)}`,
  );
  if (r?.flag_on !== true) blockPrereq('M3PEQ-04', 'PII email read flag is off — plain read is expected');
}

// ---- Accounts -----------------------------------------------------------------------------------------------------

/**
 * Why an account that already has a profile may NOT be reset (POST /V1/user/delete, which mails the account-deleted
 * mail to its current email), or undefined. Never the throwaway account (M3PE-WRT-008: its email may be the real
 * HARDCODED_EMAIL abc@gmail.com); never when the current email is not mail-safe; only with M3PE_ACCOUNT_RESET=true.
 */
export function resetRefusal(
  role: PeRole,
  row: Pick<EmailRow, 'emailUnset' | 'mailSafe'>,
  resetAllowed: boolean,
): string | undefined {
  if (role === 'throwaway')
    return 'the throwaway account already has a profile and is never reset by this suite — set M3PE_THROWAWAY_NUMBER to a never-used 1071 number';
  if (!resetAllowed)
    return `the ${role} account already has a profile — set M3PE_ACCOUNT_RESET=true (POST /V1/user/delete + login) or use a never-used 1071 number`;
  if (!row.emailUnset && !row.mailSafe)
    return `the ${role} account’s current email is not on the test domain — a reset would mail it`;
  return undefined;
}

/**
 * The app session of `role` on an account WITHOUT a profile (the email is written only while profiles.email_id is
 * NULL). When the account has a profile: reset it (M3PE_ACCOUNT_RESET=true; only when its current address is on the
 * test domain or empty, because the delete mails that address), log in again, and check the new user has no profile.
 */
export async function freshAccount(
  fx: Fx,
  app: AppDb,
  role: PeRole,
  platform: AppPlatform,
): Promise<PeSession> {
  let s = await session(fx, role, platform);
  const row = await emailRow(fx, app, s, '');
  if (!row) return s;
  const why = resetRefusal(role, row, fx.peConfig.accountReset);
  if (why) blockPrereq(role === 'throwaway' ? 'M3PEQ-08' : 'M3PEQ-02', why);
  if (!row.ref) throw new Error(`${role}: the profile has no ref`);
  const del = await fx.sessions.resetPe(role, { ...s, ref: row.ref });
  fx.observe('account reset (POST /V1/user/delete)', del);
  expect(del.status, 'account reset: HTTP status').toBe(200);
  s = await session(fx, role, platform);
  if (await emailRow(fx, app, s, ''))
    blockPrereq(
      'M3PEQ-02',
      `the ${role} account still has a profile after the reset (banned / disabled profiles are not deleted)`,
    );
  note(
    'observed',
    `${role} account reset to a fresh user (account-deleted mail went to a test-domain address or none)`,
  );
  return s;
}

/**
 * A NEVER-USED account for M3PE-WRT-008 (the email is written only on the first onboarding, and the throwaway account
 * is never reset because it may end up holding the real abc@gmail.com). Tries M3PE_THROWAWAY_NUMBER first; once that
 * one has a profile, it logs in with random 1071 numbers until one has no profile (up to 8 tries), so the case always
 * RUNS — a known defect must show as a failure, never as a skip (tester, 2026-12-02).
 */
export async function freshThrowaway(fx: Fx, app: AppDb): Promise<PeSession> {
  const configured = fx.sessions.numberOfPe('throwaway');
  const candidates = [
    ...(configured ? [configured] : []),
    ...Array.from({ length: 8 }, () => `1071${String(randomInt(0, 1_000_000)).padStart(6, '0')}`),
  ];
  for (const n of candidates) {
    const s = track(fx, await fx.sessions.login('owner', n, fx.sessions.peDevice('throwaway', 'android')));
    if (!(await emailRow(fx, app, s, ''))) {
      note(
        'observed',
        `throwaway: a never-used 1071 account${n === configured ? ' (M3PE_THROWAWAY_NUMBER)' : ' (picked by the suite)'}`,
      );
      return s;
    }
  }
  return blockPrereq('M3PEQ-08', 'no never-used 1071 number found after 9 tries');
}

/** A run-unique synthetic email for this case / variant (registered with the scrubber). */
export const emailFor = (fx: Fx, caseId: string, variant: string) =>
  realEmail(fx.m2Config.runId, caseId, variant, fx.peConfig.emailDomain);

let photosChecked: string[] | undefined;
/** The gender-matched male photo set of the M2 onboarding (every URL fetched once per worker: real image bytes). */
async function photos(fx: Fx): Promise<string[]> {
  if (!photosChecked) {
    const set = [...fx.m2Config.onboardingPhotos.Male];
    for (const url of set) await checkPhoto(url, fx.m2Config.http.timeoutMs);
    photosChecked = set;
  }
  return photosChecked;
}

/** The onboarding submit (app route, or /web/user/update for a web session) with `email` as personal_email. */
export async function submitProfile(fx: Fx, s: PeSession, email: string): Promise<ApiResponse> {
  const body = submitProfileBody({ firstName: 'Qamail', email, gender: 'Male', photos: await photos(fx) });
  const res = await fx.client.call(s.platform === 'web' ? ROUTES.webUserUpdate : ROUTES.submitProfile, {
    auth: userAuth(s),
    device: s.device,
    body,
  });
  fx.observe(s.platform === 'web' ? 'POST /web/user/update' : 'POST /V1/user/submit_profile', res);
  return res;
}

/** The web sign-up submit (POST /V1/sessions/submit_profile_web), body built from code (M3PEQ-07). */
export async function submitProfileWeb(fx: Fx, s: PeSession, email: string): Promise<ApiResponse> {
  const res = await fx.client.call(ROUTES.submitProfileWeb, {
    auth: userAuth(s),
    device: s.device,
    body: {
      data: {
        general_information: {
          first_name: 'Qamail',
          gender: 'male',
          date_of_birth: '1996-01-15',
          personal_email: email,
        },
        photos: [],
      },
    },
  });
  fx.observe('POST /V1/sessions/submit_profile_web', res);
  return res;
}

export function expectOk(res: ApiResponse, label: string): void {
  expect(res.status, `${label}: HTTP status`).toBe(200);
}

// ---- WRITE check ------------------------------------------------------------------------------------------------

/** The PII copy of `s`’s email equals `expected` exactly (value compared in memory only). */
export async function expectPiiCopy(fx: Fx, s: PeSession, expected: string, label: string): Promise<void> {
  const r = await fx.pii.read(s.userId!);
  note('observed', `${label}: PII read HTTP ${r.status}, EMAIL items ${r.count}`);
  expect(r.status, `${label}: PII read HTTP status`).toBe(200);
  expect(r.count, `${label}: the PII copy has an EMAIL item`).toBeGreaterThan(0);
  expect(r.value === expected, `${label}: the PII copy equals the sent email`).toBe(true);
}

/** Both copies hold `expected`: account_emails.name (via profiles.email_id) and the PII copy for the user id. */
export async function expectBothCopies(
  fx: Fx,
  app: AppDb,
  s: PeSession,
  expected: string,
  label: string,
): Promise<EmailRow> {
  const row = await emailRow(fx, app, s, expected);
  expect(row, `${label}: the profile exists`).toBeTruthy();
  expect(row!.emailUnset, `${label}: profiles.email_id is set`).toBe(false);
  expect(row!.plainMatches, `${label}: account_emails.name equals the sent email`).toBe(true);
  await expectPiiCopy(fx, s, expected, label);
  await expectEmailKeyAfterWrite(fx, s, row!.ref, expected, label);
  return row!;
}

/**
 * Redis part of an email WRITE (tester's flow, 2026-12-02): the save writes the new email straight into
 * pii:v1:user:<id>:email (Pii::FieldStore.write → FieldCache.write_user_field, field_store.rb:153), so right after the
 * save that key must hold exactly the sent email. The old profile key (AISLE_staging_profile_<ref>) is only observed:
 * the account is fresh (reset), so there is no previous email that could be left in it.
 */
export async function expectEmailKeyAfterWrite(
  fx: Fx,
  s: PeSession,
  ref: string | undefined,
  expected: string,
  label: string,
): Promise<void> {
  const auth = await admin(fx);
  const rfx = { client: fx.client, observe: fx.observe };
  const got = await redisGet(rfx, auth, piiEmailKey(s.userId!), fx.owned);
  expect.soft(got.status, `${label}: pii:v1 email key exists right after the save`).toBe(200);
  expect
    .soft(redisValue(got) === expected, `${label}: pii:v1 email key holds exactly the sent email`)
    .toBe(true);
  if (ref) {
    const old = await redisGet(rfx, auth, profileKey(ref), fx.owned);
    const v = old.status === 200 ? String(redisValue(old) ?? '') : '';
    note(
      'observed',
      `old profile key after save: ${old.status === 200 ? `present, ${v.includes(expected) ? 'has' : 'without'} the email` : 'absent'}`,
    );
  }
}

// ---- Reader (written once per run) --------------------------------------------------------------------------------

/** The reader account: fresh, onboarded through submit_profile with a run-unique email, WRITE-checked, then cached. */
export async function reader(fx: Fx): Promise<Reader> {
  if (fx.state.reader) return fx.state.reader;
  if (fx.state.readerError)
    blockPrereq('M3PEQ-01', `the reader account could not be prepared: ${fx.state.readerError}`);
  requireTestToken(fx);
  const app = await db(fx);
  const s = await freshAccount(fx, app, 'reader', 'android');
  try {
    // unique per preparation: a worker restarted after a failure re-prepares the reader, and account_emails has one
    // row per address — reusing the address would make two profiles share the row (the dummy guard then refuses).
    const email = emailFor(fx, 'M3PE-READER', `android-${Date.now().toString(36)}`);
    expectOk(await submitProfile(fx, s, email), 'reader submit_profile');
    const agree = await fx.client.call(ROUTES.communityAgreed, { auth: userAuth(s), device: s.device });
    fx.observe('POST update_community_message_agreed', agree);
    expectOk(agree, 'reader community agreement');
    const row = await expectBothCopies(fx, app, s, email, 'reader');
    if (!row.ref || !row.rowId) throw new Error('reader: no ref / account_emails row id');
    fx.state.reader = { session: s, userId: s.userId!, ref: row.ref, email, rowId: row.rowId };
    return fx.state.reader;
  } catch (e) {
    fx.state.readerError = (e as Error).message.split('\n')[0];
    throw e;
  }
}

/** The reader’s session on a platform (same user; logs in again when the platform changes). */
export async function readerOn(fx: Fx, platform: AppPlatform): Promise<{ r: Reader; s: PeSession }> {
  const r = await reader(fx);
  const s = await session(fx, 'reader', platform);
  if (s.userId !== r.userId) blockPrereq('M3PEQ-01', 'the reader account changed during the run');
  return { r, s };
}

// ---- READ dummy check ---------------------------------------------------------------------------------------------

export async function clearKeys(fx: Fx, auth: PeAuth, keys: string[]): Promise<void> {
  for (const k of keys) {
    const res = await redisDelete({ client: fx.client, observe: fx.observe }, auth, k, fx.owned);
    expect(res.status, 'Redis DELETE: HTTP status').toBe(200);
  }
}

/** Real email = PASS; the dummy = FAIL (read came from plain column). */
export function expectRealEmail(actual: unknown, real: string, dummy: string, label: string): void {
  expect(actual !== undefined && actual !== null, `${label}: the read returned the field`).toBe(true);
  expect(actual !== dummy, `${label}: FAIL — read came from plain column`).toBe(true);
  expect(actual === real, `${label}: read returned the real email`).toBe(true);
}

/**
 * The READ dummy check on the reader: read flag on → plain row := dummy → clear pii:v1 + profile keys → read →
 * restore the row (guarded) and clear the profile key. All gates run before anything is written.
 */
export async function readDummy(
  fx: Fx,
  caseId: string,
  variant: string,
  read: (r: Reader) => Promise<unknown>,
  label: string,
): Promise<void> {
  requireDummy(fx);
  requireTestToken(fx);
  const app = await db(fx);
  const auth = await admin(fx);
  const r = await reader(fx);
  await requireReadFlag(fx, app, r.session);
  const before = await emailRow(fx, app, r.session, r.email);
  expect(before?.plainMatches, 'the reader’s plain row holds the real email').toBe(true);
  expect(before?.rowId === r.rowId, 'it is the row the suite wrote').toBe(true);
  expect(before?.profileRefs, 'exactly one profile references the row').toBe(1);
  const dummy = dummyEmail(fx.m2Config.runId, caseId, variant, fx.peConfig.emailDomain);
  const suiteUserIds = [r.userId];
  await fx.dummy.write({ rowId: r.rowId, from: r.email, to: dummy, suiteUserIds });
  note('observed', 'dummy written: account_emails.name of the reader’s row');
  try {
    expect(
      (await emailRow(fx, app, r.session, dummy))?.plainMatches,
      'the dummy is in the plain column',
    ).toBe(true);
    await clearKeys(fx, auth, [piiEmailKey(r.userId), profileKey(r.ref)]);
    expectRealEmail(await read(r), r.email, dummy, label);
  } finally {
    try {
      await fx.dummy.write({ rowId: r.rowId, from: dummy, to: r.email, suiteUserIds });
      await clearKeys(fx, auth, [profileKey(r.ref)]);
      note('observed', 'restore: the reader’s row holds the real email again');
    } catch (e) {
      note('warning', `restore failed — the dummy row is left in place: ${(e as Error).message}`);
    }
  }
}

/** A CMS read: 401 / 403 block with M3PEQ-12 (admin permission), anything else must be 200. */
export function cmsReadOk(res: ApiResponse, label: string): void {
  if (res.status === 401 || res.status === 403)
    blockPrereq('M3PEQ-12', `${label}: HTTP ${res.status} — QA’s CMS admin has no access to this route`);
  expectOk(res, label);
}

export { bodyOf };
