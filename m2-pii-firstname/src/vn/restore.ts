/**
 * Save-and-restore for the vernac team accounts (QA lead 2026-11-11): every case that changes a name or the hide
 * setting saves the original FIRST and puts it back in teardown — even when the case fails — then checks the
 * restore (fresh PII read = original name, Postgres = original name, DB hide flag = original).
 *
 * Originals are taken from a FRESH PII read (the user’s PII name cache key is deleted first, then the CMS view
 * GET /admin/users/:ref reads first_name through the PII getter) plus gender, date of birth, phone code id and number,
 * and the DB hide flag. A user whose Postgres name differs from its PII name BEFORE the case is refused for writes.
 *
 * Name restore (R4, approved 2026-11-27 — the restore gap of 27-Nov): Vernacs writes PII only when the Postgres value
 * changes, and a failed save (e.g. a null byte) can leave PII changed while Postgres rolled back and the PII name
 * cache still holds the old value. So the restore never trusts a cached read: it reads PII fresh, then
 *  - nothing to do when PII and Postgres both hold the original;
 *  - one CMS rename when Postgres differs from the original;
 *  - a TWO-STEP rename (a temporary run-unique fake name, then the original) when Postgres already holds the original
 *    but PII does not — a plain re-save would write nothing to PII.
 * It verifies with a second fresh PII read, the Postgres check and (when it wrote) the PII row’s update time, and
 * clears the profile cache key. Without a working fresh read it reports "NOT verified" — never "verified".
 *
 * A local journal (reports/m2fn-vn/restore-journal.json, git-ignored) records every saved original until it is
 * restored, so `npm run m2fn:vn:restore` can finish an interrupted run. It holds only team test accounts’ names.
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import type { Secret } from '../../../core/utils/secret';
import { VN, type VnClient } from './client';
import type { VnDb } from './db';
import type { VnApp } from './guard';
import { vnPiiNameKey, vnProfileKey, vnRedis, type VnKeyScope } from './redis';
import type { Team, TeamUser } from './team';

export interface Original {
  key: string;
  app: VnApp;
  userId: string;
  ref: string;
  label: string;
  firstName: string;
  gender: string;
  dateOfBirth: string;
  phoneCodeId: number | string;
  number: string;
  hide: boolean;
  savedAt: string;
}

export const JOURNAL = path.resolve(__dirname, '../../../reports/m2fn-vn/restore-journal.json');

export function readJournal(file: string = JOURNAL): Original[] {
  if (!existsSync(file)) return [];
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Original[];
  } catch {
    return [];
  }
}

function writeJournal(entries: Original[], file: string = JOURNAL): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(entries, null, 2));
}

/** Add an original (keeps an earlier unrestored one for the same user: that is the true original). */
export function journalAdd(o: Original, file: string = JOURNAL): Original {
  const all = readJournal(file);
  const earlier = all.find((x) => x.key === o.key);
  if (earlier) return earlier;
  writeJournal([...all, o], file);
  return o;
}

export function journalDone(key: string, file: string = JOURNAL): void {
  writeJournal(
    readJournal(file).filter((x) => x.key !== key),
    file,
  );
}

/** The CMS update_profile / approve_and_edit body that keeps every other field as it is. */
export function editBody(o: Original, firstName: string): Record<string, unknown> {
  return {
    ref: o.ref,
    first_name: firstName,
    gender: o.gender,
    date_of_birth: o.dateOfBirth,
    phone_code_id: o.phoneCodeId,
    fetch_only_number: o.number,
  };
}

// ---- Name restore (shared by the test teardown and npm run m2fn:vn:restore) ------------------------------------------
export type RestoreStep = 'none' | 'rename' | 'two-step';

/** What the name restore must do, from a fresh PII read and the Postgres check. */
export function restorePlan(s: { piiIsOriginal: boolean; dbIsOriginal: boolean }): RestoreStep {
  if (s.piiIsOriginal && s.dbIsOriginal) return 'none';
  if (!s.dbIsOriginal) return 'rename';
  return 'two-step';
}

/** Everything the name restore needs (the same calls in the teardown and in the restore script). */
export interface VnRestoreEnv {
  client: VnClient;
  admin: () => Promise<Secret>;
  db: VnDb;
  team: Team;
  scope: VnKeyScope;
}

let tempCounter = 0;
/** A run-unique temporary fake name (letters only) for the first step of a two-step restore. */
export function restoreTempName(now: number = Date.now()): string {
  tempCounter += 1;
  let n = (now % 10_000_000) * 100 + (tempCounter % 100);
  let s = '';
  do {
    s = String.fromCharCode(97 + (n % 26)) + s;
    n = Math.floor(n / 26);
  } while (n > 0);
  return `Qrestore${s}`;
}

/**
 * The PII name of `u`, read fresh: DELETE its PII name cache key (guarded), then read the CMS view, which goes through
 * the PII getter and refills the key from the PII service. Undefined when the fresh read is not possible.
 */
export async function freshPiiName(env: VnRestoreEnv, u: TeamUser): Promise<string | undefined> {
  const tenant = env.team.tenants[u.app];
  if (!tenant || !u.ref) return undefined;
  const key = vnPiiNameKey(env.scope.env, env.scope.callerId, tenant, u.userId);
  const del = await vnRedis(env.client, 'delete', await env.admin(), key, env.scope, u.app);
  if (del.status !== 200) return undefined;
  const view = await env.client.call(VN.cmsUser, {
    app: u.app,
    auth: await env.admin(),
    pathParams: { ref: u.ref },
  });
  if (view.status !== 200) return undefined;
  const v = (view.json() as { user?: { first_name?: unknown } } | undefined)?.user?.first_name;
  return typeof v === 'string' ? v : undefined;
}

async function dbIsName(env: VnRestoreEnv, u: TeamUser, name: string): Promise<boolean> {
  const r = await env.db.appQuery<Record<string, unknown>>('profileNameIs', [
    [...env.db.suite],
    u.userId,
    name,
  ]);
  return r[0]?.is_value === true;
}

async function piiUpdatedAt(env: VnRestoreEnv, u: TeamUser): Promise<string | undefined> {
  const tenant = env.team.tenants[u.app];
  if (!tenant) return undefined;
  const rows = await env.db.piiQuery<Record<string, unknown>>('nameRows', [[...env.db.suite], [tenant]]);
  const r = rows.find((x) => String(x.user_id) === u.userId);
  if (!r) return undefined;
  return r.updated_at instanceof Date ? r.updated_at.toISOString() : String(r.updated_at);
}

async function rename(env: VnRestoreEnv, o: Original, name: string): Promise<number> {
  const res = await env.client.call(VN.cmsUpdateProfile, {
    app: o.app,
    auth: await env.admin(),
    body: editBody(o, name),
  });
  return res.status;
}

export interface NameRestoreResult {
  ok: boolean;
  plan: RestoreStep;
  /** Labels only (never names): what was checked and what failed. */
  detail: string;
}

/** Put the original name back (plan above) and verify it with a fresh PII read. */
export async function restoreName(env: VnRestoreEnv, u: TeamUser, o: Original): Promise<NameRestoreResult> {
  const fresh = await freshPiiName(env, u);
  const plan = restorePlan({
    piiIsOriginal: fresh === o.firstName,
    dbIsOriginal: await dbIsName(env, u, o.firstName),
  });
  const problems: string[] = [];
  if (fresh === undefined) problems.push('fresh PII read before the restore not possible');
  const before = await piiUpdatedAt(env, u);
  if (plan === 'two-step') {
    const t = await rename(env, o, restoreTempName());
    if (t !== 200) problems.push(`temporary rename HTTP ${t}`);
  }
  if (plan !== 'none') {
    const r = await rename(env, o, o.firstName);
    if (r !== 200) problems.push(`rename to the original HTTP ${r}`);
    if (u.ref)
      await vnRedis(
        env.client,
        'delete',
        await env.admin(),
        vnProfileKey(env.scope.env, u.ref),
        env.scope,
        u.app,
      );
  }
  const after = await freshPiiName(env, u);
  if (after === undefined) problems.push('fresh PII read after the restore not possible (NOT verified)');
  else if (after !== o.firstName) problems.push('PII does NOT hold the original');
  if (!(await dbIsName(env, u, o.firstName))) problems.push('Postgres does NOT hold the original');
  if (plan !== 'none') {
    const at = await piiUpdatedAt(env, u);
    if (!at || at === before) problems.push('the PII row was not rewritten');
  }
  return { ok: problems.length === 0, plan, detail: problems.join('; ') || `verified (${plan})` };
}
