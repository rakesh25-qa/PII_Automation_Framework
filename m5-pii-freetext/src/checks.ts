/**
 * The shared steps of the M5 free-text cases: accounts, gates, the WRITE check (plain + encrypted, decrypted in
 * memory), the READ dummy check, the connected pair. Assertion messages carry only labels and booleans — never a
 * text, a key, an envelope or a token.
 */
import { expect, test } from '@playwright/test';
import type { ApiResponse } from '../../core/http/api-response';
import type { AppDb } from '../../m2/src/db/app-db';
import { blockPrereq, PREREQ } from '../../m2/src/prereq';
import { bodyOf, dig, ROUTES, type FtAuth } from './client';
import { numberEnvName, type Role } from './config';
import { DUMMY_DISABLED_REASON, DUMMY_TEXT, type DummyTable } from './db-dummy-writer';
import type { Fx } from './define';
import { contextOf, decryptEnvelope, parseEnvelope, type FtFieldName } from './free-text-crypto';
import { piiKey, profileKey, redisDelete, redisGet, redisValue } from './redis-keys';
import { PhoneGuardError, userAuth, type FtSession } from './session';
import { ftText } from './texts';

// ---- Gates ---------------------------------------------------------------------------------------------------

export async function session(fx: Fx, role: Role, platform: 'android' | 'ios'): Promise<FtSession> {
  if (!fx.sessions.numberOf(role))
    blockPrereq(
      'M5FTQ-01',
      `no ${role} account configured — set ${numberEnvName(role)} (an onboarded 1071 account)`,
    );
  try {
    return await fx.sessions.session(role, platform);
  } catch (e) {
    if (e instanceof PhoneGuardError) throw e;
    blockPrereq('M5FTQ-01', `${role} login failed: ${(e as Error).message}`);
  }
}

export async function webSession(fx: Fx, role: Role): Promise<FtSession> {
  if (!fx.sessions.numberOf(role))
    blockPrereq(
      'M5FTQ-01',
      `no ${role} account configured — set ${numberEnvName(role)} (an onboarded 1071 account)`,
    );
  // /web/* routes (Web::ApiController#authenticate_token) use User.verify_auth_token, which REJECTS ptfrm "web"
  // tokens (authenticatable.rb:319; Dev's lib/pii_endpoint_test/suite.rb:127 says the same) — so the web routes are
  // called with the account's APP token. platform "web" only selects the /web route (M5FTQ-02, from code).
  const app = await session(fx, role, 'android');
  return { ...app, platform: 'web' };
}

export async function db(fx: Fx): Promise<AppDb> {
  if (!fx.appDbWorker) blockPrereq(PREREQ.db.id, PREREQ.db.reason);
  if (!(await fx.appDbWorker.reachable()))
    blockPrereq(PREREQ.appDbUnreachable.id, PREREQ.appDbUnreachable.reason);
  return fx.appDbWorker;
}

export const admin = (fx: Fx): Promise<FtAuth> => fx.cms.admin() as Promise<FtAuth>;

export function requireDummy(fx: Fx): void {
  if (!fx.dummy.enabled) blockPrereq('M5FTQ-10', DUMMY_DISABLED_REASON);
}

export function requireTestToken(fx: Fx): void {
  if (!fx.keys.configured) blockPrereq('M5FT-TOKEN', 'AISLE_TEST_TOKEN (TEST_TOKEN) is not configured');
}

export const note = (type: string, description: string) =>
  test.info().annotations.push({ type, description });

/** A text unique to this run, case and platform (see texts.ts for the rules). */
export const textFor = (fx: Fx, words: string[], platform?: string) =>
  ftText(fx.m2Config.runId, words, platform);

const own = (fx: Fx, ...s: FtSession[]) => ({
  userIds: new Set(s.map((x) => x.userId).filter((x): x is string => !!x)),
  ownedIds: fx.owned.conversations as ReadonlySet<string>,
});
const ids = (...s: FtSession[]) => s.map((x) => x.userId).filter((x): x is string => !!x);

function needIds(...s: FtSession[]): void {
  for (const x of s)
    if (!x.userId || !x.ref) throw new Error(`${x.role}: the login reply had no user id / ref`);
}

// ---- Rows (read-only SELECT through the suite-filtered aisleweb adapter) ----------------------------------------

export interface Row {
  id: string;
  plainMatches: boolean;
  envelope: string | null;
}

type Q = Record<string, unknown>;
const toRow = (r: Q | undefined, plain = 'plain_matches', env = 'envelope'): Row | undefined =>
  r
    ? { id: String(r.id), plainMatches: r[plain] === true, envelope: (r[env] as string | null) ?? null }
    : undefined;

export async function storyRow(fx: Fx, app: AppDb, s: FtSession, text: string): Promise<Row | undefined> {
  needIds(s);
  const rows = await app.query<Q>('m5ftStoryRow', [ids(s), text], own(fx, s));
  const r = toRow(rows[0]);
  if (r) fx.owned.rows.storyAbout.add(r.id);
  return r;
}

export async function icebreakerRow(
  fx: Fx,
  app: AppDb,
  s: FtSession,
  text: string,
): Promise<Row | undefined> {
  needIds(s);
  const rows = await app.query<Q>('m5ftIcebreakerRow', [ids(s), text], own(fx, s));
  const r = toRow(rows[0]);
  if (r) fx.owned.rows.icebreakerAnswer.add(r.id);
  return r;
}

export interface ChatRow {
  id: string;
  content: Row;
  previous: Row;
}

export async function chatLatest(
  fx: Fx,
  app: AppDb,
  s: FtSession,
  conv: string,
  text: string,
  quote: string,
): Promise<ChatRow | undefined> {
  needIds(s);
  const r = (await app.query<Q>('m5ftChatLatestRow', [ids(s), conv, text, quote], own(fx, s)))[0];
  if (!r) return undefined;
  const id = String(r.id);
  fx.owned.rows.chatContent.add(id);
  fx.owned.rows.chatPrevious.add(id);
  return {
    id,
    content: toRow(r, 'content_matches', 'content_envelope')!,
    previous: toRow(r, 'previous_matches', 'previous_envelope')!,
  };
}

export async function conversationRow(
  fx: Fx,
  app: AppDb,
  s: FtSession,
  conv: string,
  text: string,
): Promise<Row | undefined> {
  needIds(s);
  const r = toRow((await app.query<Q>('m5ftConversationRow', [ids(s), conv, text], own(fx, s)))[0]);
  if (r) fx.owned.rows.conversationLast.add(r.id);
  return r;
}

// ---- WRITE check ------------------------------------------------------------------------------------------------

/** Decrypt an envelope in memory and compare with `expected` (only lengths are noted). */
export async function decryptsTo(
  fx: Fx,
  envelope: string,
  field: FtFieldName,
  expected: string,
): Promise<boolean> {
  const env = parseEnvelope(envelope);
  const key = await fx.keys.keyFor(env.keyId);
  const plain = decryptEnvelope(env, key, contextOf(field));
  note('observed', `${field}: decrypted ${plain.length} chars, expected ${expected.length} chars`);
  return plain === expected;
}

/** Plain column == expected, encrypted column present and changed by this save, decrypted copy == expected. */
export async function expectBothCopies(
  fx: Fx,
  label: string,
  field: FtFieldName,
  before: string | null | undefined,
  after: Row | undefined,
  expected: string,
): Promise<void> {
  expect(after, `${label}: the row exists`).toBeTruthy();
  expect(after!.plainMatches, `${label}: plain column equals the expected text`).toBe(true);
  expect(!!after!.envelope, `${label}: encrypted column is filled`).toBe(true);
  expect(after!.envelope !== before, `${label}: encrypted column changed by this save`).toBe(true);
  expect(
    await decryptsTo(fx, after!.envelope!, field, expected),
    `${label}: decrypted copy equals the expected text`,
  ).toBe(true);
}

/** The text of an encrypted envelope (in memory only; never logged). undefined when there is no envelope. */
export async function decryptText(
  fx: Fx,
  envelope: string | null | undefined,
  field: FtFieldName,
): Promise<string | undefined> {
  if (!envelope) return undefined;
  const env = parseEnvelope(envelope);
  return decryptEnvelope(env, await fx.keys.keyFor(env.keyId), contextOf(field));
}

export interface CacheCheck {
  label: string;
  /** The OLD cache key: AISLE_staging_profile_<ref> (bio, icebreaker) or AISLE_staging_conversation_<id> (chat). */
  oldKey: string;
  /** The NEW pii:v1 keys this save concerns, with the text each must hold. */
  pii: { field: FtFieldName; rowId: string; expected: string }[];
  /** The text the old key must show once rebuilt (the newest saved text). */
  current: string;
  /** The text before this save (decrypted from the previous envelope); must not survive in either key. */
  previous: string | undefined;
  /** A read API call that makes the app decrypt and cache the text again. */
  readBack: () => Promise<ApiResponse>;
}

/**
 * The Redis part of the WRITE check (tester's flow, 2026-12-02):
 *   1. straight after the save — OLD key: absent, or without the previous text; NEW pii:v1 key: absent or the new
 *      text (the app deletes it on save — free_text_store.rb:58-72 — so it is refilled by the next read);
 *   2. old key cleared, one read API call;
 *   3. NEW pii:v1 key holds exactly the new text; OLD key (if rebuilt) holds the new text and not the previous one.
 */
export async function expectCachesAfterWrite(fx: Fx, c: CacheCheck): Promise<void> {
  const auth = await admin(fx);
  const rfx = { client: fx.client, observe: fx.observe };
  const stale = (v: string) => !!c.previous && c.previous !== c.current && v.includes(c.previous);

  const old1 = await redisGet(rfx, auth, c.oldKey, fx.owned);
  if (old1.status === 200) {
    const v = String(redisValue(old1) ?? '');
    expect.soft(stale(v), `${c.label}: old key after save does not keep the previous text`).toBe(false);
    note(
      'observed',
      `old key after save: present, ${v.includes(c.current) ? 'has' : 'without'} the new text`,
    );
  } else {
    expect.soft(old1.status, `${c.label}: old key after save is absent (404) or readable (200)`).toBe(404);
    note('observed', 'old key after save: absent');
  }
  for (const p of c.pii) {
    const r = await redisGet(rfx, auth, piiKey(p.field, p.rowId), fx.owned);
    if (r.status === 200)
      expect
        .soft(redisValue(r) === p.expected, `${c.label}: ${p.field} pii:v1 key after save is the new text`)
        .toBe(true);
    else expect.soft(r.status, `${c.label}: ${p.field} pii:v1 key after save is absent (404)`).toBe(404);
    note('observed', `${p.field} pii:v1 key after save: ${r.status === 200 ? 'present' : 'absent'}`);
  }

  await redisDelete(rfx, auth, c.oldKey, fx.owned);
  const read = await c.readBack();
  fx.observe(`${c.label}: read after save`, read);
  expectOk(read, `${c.label}: read after save`);

  for (const p of c.pii) {
    const r = await redisGet(rfx, auth, piiKey(p.field, p.rowId), fx.owned);
    expect.soft(r.status, `${c.label}: ${p.field} pii:v1 key is filled by the read`).toBe(200);
    expect
      .soft(redisValue(r) === p.expected, `${c.label}: ${p.field} pii:v1 key holds exactly the new text`)
      .toBe(true);
  }
  const old2 = await redisGet(rfx, auth, c.oldKey, fx.owned);
  if (old2.status === 200) {
    const v = String(redisValue(old2) ?? '');
    expect.soft(v.includes(c.current), `${c.label}: rebuilt old key holds the new text`).toBe(true);
    expect.soft(stale(v), `${c.label}: rebuilt old key does not hold the previous text`).toBe(false);
  } else note('observed', 'old key not rebuilt by this read');
}

/**
 * Redis part of a bio / icebreaker WRITE: old key AISLE_staging_profile_<ref> + the new pii:v1 key of the saved row,
 * read back with the owner's own GET /V1/users/profile_info.
 */
export async function ownProfileCachesAfterWrite(
  fx: Fx,
  owner: FtSession,
  field: 'storyAbout' | 'icebreakerAnswer',
  rowId: string,
  expected: string,
  beforeEnvelope: string | null | undefined,
): Promise<void> {
  fx.owned.refs.add(owner.ref!);
  await expectCachesAfterWrite(fx, {
    label: field === 'storyAbout' ? 'bio' : 'icebreaker',
    oldKey: profileKey(owner.ref!),
    pii: [{ field, rowId, expected }],
    current: expected,
    previous: await decryptText(fx, beforeEnvelope, field),
    readBack: () =>
      fx.client.call(ROUTES.profileInfo, {
        auth: userAuth(owner),
        device: owner.device,
        query: { ref: owner.ref! },
      }),
  });
}

// ---- Saves ------------------------------------------------------------------------------------------------------

export function expectOk(res: ApiResponse, label: string): void {
  expect(res.status, `${label}: HTTP status`).toBe(200);
}

export function saveBio(fx: Fx, s: FtSession, about: string): Promise<ApiResponse> {
  return fx.client.call(s.platform === 'web' ? ROUTES.webAbout : ROUTES.about, {
    auth: userAuth(s),
    device: s.device,
    body: { about },
  });
}

/** GET /V1/introduction → the first unused intro question, then POST edit_icebreaker_v1. */
export async function saveIcebreaker(fx: Fx, s: FtSession, answer: string): Promise<ApiResponse> {
  const intro = await fx.client.call(ROUTES.introduction, { auth: userAuth(s), device: s.device });
  expectOk(intro, 'GET /V1/introduction');
  const q = dig(intro.json(), 'intro_questions', 0, 'question_id');
  expect(q !== undefined && q !== null, 'GET /V1/introduction: intro_questions[0].question_id').toBe(true);
  return fx.client.call(ROUTES.editIcebreaker, {
    auth: userAuth(s),
    device: s.device,
    body: { question_id: q, answer },
  });
}

// ---- READ dummy check ---------------------------------------------------------------------------------------------

export async function clearKeys(fx: Fx, auth: FtAuth, keys: string[]): Promise<void> {
  for (const k of keys) {
    const res = await redisDelete({ client: fx.client, observe: fx.observe }, auth, k, fx.owned);
    expect(res.status, 'Redis DELETE: HTTP status').toBe(200);
  }
}

export async function dummyWrite(
  fx: Fx,
  table: DummyTable,
  column: string,
  rowId: string,
  s: FtSession,
): Promise<void> {
  await fx.dummy.write({ table, column, rowId, suiteUserIds: ids(s) });
  note('observed', `dummy written: ${table}.${column} of one suite row`);
}

/**
 * READ check, last step (tester's flow): decrypt the row's encrypted copy in this case and require
 * decrypted text == typed text AND API value == decrypted text (never the dummy).
 */
export async function expectReadEqualsDecrypted(
  fx: Fx,
  envelope: string | null | undefined,
  field: FtFieldName,
  actual: unknown,
  typed: string,
  label: string,
): Promise<void> {
  const dec = await decryptText(fx, envelope, field);
  expect(dec !== undefined, `${label}: the row has an encrypted copy`).toBe(true);
  expect(dec === typed, `${label}: decrypted copy equals the typed text`).toBe(true);
  expectRealText(actual, dec!, `${label} (vs decrypted copy)`);
}

/** Real text = PASS; "FT dummy plain" = FAIL (read came from plain column). */
export function expectRealText(actual: unknown, expected: string, label: string): void {
  // Several reply fields carry the same text (e.g. user.story.about and user.about): every one must be real.
  const values = Array.isArray(actual) ? actual : [actual];
  expect(values.length > 0, `${label}: the read returned the field`).toBe(true);
  for (const v of values) {
    expect(v !== DUMMY_TEXT, `${label}: FAIL — read came from plain column`).toBe(true);
    expect(v === expected, `${label}: read returned the real text`).toBe(true);
  }
}

/** Re-save after a dummy check (never throws: a cleanup problem is noted, not hidden behind the result). */
export async function restoreBio(fx: Fx, app: AppDb, s: FtSession, text: string): Promise<void> {
  try {
    await saveBio(fx, s, text);
    if ((await storyRow(fx, app, s, text))?.plainMatches) return;
    // add_story skips a save equal to the decrypted bio (M5FTQ-06): save a distinct real text instead.
    const again = `${text} restore`;
    await saveBio(fx, s, again);
    const ok = (await storyRow(fx, app, s, again))?.plainMatches;
    note(
      ok ? 'observed' : 'warning',
      `bio restore: ${ok ? 'distinct restore text saved' : 'plain column NOT restored'}`,
    );
  } catch (e) {
    note('warning', `bio restore failed: ${(e as Error).message}`);
  }
}

/**
 * The bio READ dummy check: save → dummy in account_stories.about → clear profile + pii:v1 keys → read → re-save.
 * All gates run before anything is written.
 */
export async function bioDummyRead(
  fx: Fx,
  owner: FtSession,
  text: string,
  read: () => Promise<unknown>,
  label: string,
): Promise<void> {
  requireDummy(fx);
  requireTestToken(fx);
  const app = await db(fx);
  const auth = await admin(fx);
  needIds(owner);
  fx.owned.refs.add(owner.ref!);
  expectOk(await saveBio(fx, owner, text), 'save bio');
  const row = await storyRow(fx, app, owner, text);
  expect(row?.plainMatches, 'the real bio is saved').toBe(true);
  try {
    await dummyWrite(fx, 'account_stories', 'about', row!.id, owner);
    expect((await storyRow(fx, app, owner, DUMMY_TEXT))?.plainMatches, 'dummy is in the plain column').toBe(
      true,
    );
    await clearKeys(fx, auth, [profileKey(owner.ref!), piiKey('storyAbout', row!.id)]);
    await expectReadEqualsDecrypted(fx, row!.envelope, 'storyAbout', await read(), text, label);
  } finally {
    await restoreBio(fx, app, owner, text);
  }
}

// ---- Connected pair ---------------------------------------------------------------------------------------------

export interface Pair {
  a: FtSession;
  b: FtSession;
  conv: string;
}

/**
 * The conversations of a list_connected_profiles reply. testa2 (2026-12-02) answers
 * `{conversations: {messages: [...], totalPages, ...}, total_connections_count}`; a plain array is accepted too.
 */
export function connectedList(res: ApiResponse): Record<string, unknown>[] {
  const c = bodyOf(res).conversations;
  const list = Array.isArray(c) ? c : (c as { messages?: unknown } | undefined)?.messages;
  return Array.isArray(list) ? (list as Record<string, unknown>[]) : [];
}

/**
 * The conversation both suite accounts are members of — read-only from chat_members (aisleweb), because
 * list_connected_profiles returned no conversations for the suite pair on testa2 (2026-12-02, M5FTQ-13).
 */
async function findConversation(fx: Fx, a: FtSession, b: FtSession): Promise<string | undefined> {
  const app = await db(fx);
  const r = (await app.query<Q>('m5ftPairConversation', [ids(a, b)], own(fx, a, b)))[0];
  return r?.id === undefined || r.id === null ? undefined : String(r.id);
}

/** Chat person A: the sender account when M5FT_SENDER_NUMBER is set (a pair used only for chat), else the owner. */
export const chatRole = (fx: Fx): Role => (fx.sessions.numberOf('sender') ? 'sender' : 'owner');

/** Chat person A (on `platform`) and the partner (B) connected by a mutual like; Blocked when staging does not connect them. */
export async function pair(fx: Fx, platform: 'android' | 'ios'): Promise<Pair> {
  const a = await session(fx, chatRole(fx), platform);
  const b = await session(fx, 'partner', 'android');
  needIds(a, b);
  let conv = await findConversation(fx, a, b);
  if (!conv) {
    const like = await fx.client.call(ROUTES.likeSent, {
      auth: userAuth(a),
      device: a.device,
      body: { ref: b.ref },
    });
    const accept = await fx.client.call(ROUTES.likeAccept, {
      auth: userAuth(b),
      device: b.device,
      body: { ref: a.ref },
    });
    note('observed', `pair setup: like_sent HTTP ${like.status}, like_accept HTTP ${accept.status}`);
    for (let i = 0; i < 5 && !conv; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      conv = await findConversation(fx, a, b);
    }
  }
  if (!conv)
    blockPrereq(
      'M5FTQ-11',
      'the suite pair is not connected after like_sent / like_accept — both accounts must be approved with mutual age fit, and A needs likes left',
    );
  fx.owned.conversations.add(conv);
  fx.owned.refs.add(a.ref!);
  fx.owned.refs.add(b.ref!);
  return { a, b, conv };
}

export function sendMessage(
  fx: Fx,
  s: FtSession,
  toRef: string,
  text: string,
  quote: string,
): Promise<ApiResponse> {
  return fx.client.call(s.platform === 'web' ? ROUTES.webMessagesSend : ROUTES.messagesSend, {
    auth: userAuth(s),
    device: s.device,
    body: { ref: toRef, text, previous_message: quote },
  });
}

/** Poll (≤ 30 s) until the sender’s newest chat_messages row is a new one (ChatMessageWorker is async, M5FTQ-12). */
export async function waitForNewChatRow(
  fx: Fx,
  app: AppDb,
  s: FtSession,
  conv: string,
  text: string,
  quote: string,
  beforeId: string | undefined,
): Promise<ChatRow | undefined> {
  for (let i = 0; i < 15; i++) {
    const r = await chatLatest(fx, app, s, conv, text, quote);
    if (r && r.id !== beforeId) return r;
    await new Promise((res) => setTimeout(res, 2000));
  }
  return undefined;
}

/** The created_at bound of chat_messages: now + 1 minute, "YYYY-MM-DDTHH:MM:SSZ". */
export const chatCursor = () => new Date(Date.now() + 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
