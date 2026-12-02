/**
 * The admin Redis key APIs (GET / DELETE /admin/redis-keys?key=…, CMS admin JWT + webcms; seen on staging 2026-11-09,
 * m2-pii-firstname/docs/redis-key-apis.md) behind a key guard. The routes reach ANY key of the shared staging Redis,
 * so the suite sends only the email cache keys of its OWN accounts (user ids / refs it logged into this run):
 *
 *   pii:v1:user:<user_id>:email
 *       new PII field cache — Pii::FieldCache#user_field_key (NAMESPACE "pii:v1", cache_name "email" from
 *       Pii::FieldRegistry; no environment prefix). Written by FieldStore.set_email (after the PII write) and by
 *       FieldStore.get_email on a cache miss; read first by get_email.
 *   AISLE_staging_profile_<ref>
 *       old profile cache — Cache::Key.profile_redis_key ("AISLE_" + Rails.env + "_profile_" + ref).
 *   AISLE_staging_profile_submission_data_<user_id>
 *       old onboarding cache — Cache::Key.profile_submission_redis_key (holds the submit payload, email included).
 *
 * (from code, aisle_new origin/develop_new 972fa06: field_cache.rb, field_registry.rb, cache/key.rb.) Everything
 * else — another user’s key, a glob, a key with spaces — is refused before anything is sent.
 */
import type { ApiResponse } from '../../core/http/api-response';
import { bodyOf, ROUTES, type PeAuth, type PeClient } from './client';

export const REDIS_ENV_PREFIX = 'AISLE_staging_';
export const piiEmailKey = (userId: string) => `pii:v1:user:${userId}:email`;
export const profileKey = (ref: string) => `${REDIS_ENV_PREFIX}profile_${ref}`;
export const submissionKey = (userId: string) => `${REDIS_ENV_PREFIX}profile_submission_data_${userId}`;

/** What the suite owns (filled only from its own 1071 accounts). */
export interface PeKeyScope {
  userIds: ReadonlySet<string>;
  refs: ReadonlySet<string>;
}

export class RedisKeyGuardError extends Error {
  constructor(message: string) {
    super(`Redis key refused (not sent): ${message}`);
    this.name = 'RedisKeyGuardError';
  }
}

const PII_EMAIL = /^pii:v1:user:(\d+):email$/;
const SUBMISSION = /^AISLE_staging_profile_submission_data_(\d+)$/;
const PROFILE = /^AISLE_staging_profile_([A-Za-z0-9]+)$/;

/** Why `key` may not be sent, or undefined when it may (GET and DELETE alike). Never echoes the key. */
export function redisRefusal(key: unknown, scope: PeKeyScope): string | undefined {
  if (typeof key !== 'string' || !key) return 'empty or not a string';
  if (/[\s*?[\]\\]/.test(key)) return 'spaces or glob characters are never sent';
  const p = PII_EMAIL.exec(key);
  if (p) return scope.userIds.has(p[1]!) ? undefined : 'not a suite account’s user id';
  const s = SUBMISSION.exec(key);
  if (s) return scope.userIds.has(s[1]!) ? undefined : 'not a suite account’s user id';
  const r = PROFILE.exec(key);
  if (r) return scope.refs.has(r[1]!) ? undefined : 'not a suite account’s ref';
  return 'not an email cache key of the suite';
}

export function assertSafeRedisKey(key: unknown, scope: PeKeyScope): asserts key is string {
  const why = redisRefusal(key, scope);
  if (why) throw new RedisKeyGuardError(why);
}

export interface RedisFx {
  client: PeClient;
  observe: (label: string, res: ApiResponse) => void;
}

export async function redisGet(
  fx: RedisFx,
  auth: PeAuth,
  key: string,
  scope: PeKeyScope,
): Promise<ApiResponse> {
  assertSafeRedisKey(key, scope);
  const res = await fx.client.call(ROUTES.redisGet, { auth, query: { key } });
  fx.observe('Redis GET', res);
  return res;
}

export async function redisDelete(
  fx: RedisFx,
  auth: PeAuth,
  key: string,
  scope: PeKeyScope,
): Promise<ApiResponse> {
  assertSafeRedisKey(key, scope);
  const res = await fx.client.call(ROUTES.redisDelete, { auth, query: { key } });
  fx.observe('Redis DELETE', res);
  return res;
}

/** The `value` of a GET reply (undefined when there is none). */
export const redisValue = (res: ApiResponse): unknown => bodyOf(res).value;
