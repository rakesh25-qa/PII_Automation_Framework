/**
 * The admin Redis key APIs (GET / DELETE /admin/redis-keys?key=…, CMS admin JWT + webcms; seen on staging 2026-11-09,
 * m2-pii-firstname/docs/redis-key-apis.md) behind a key guard. The routes reach ANY key of the shared staging Redis,
 * so the suite sends only the free-text cache keys of rows / profiles / conversations its OWN accounts own:
 *
 *   old caches (RedisHelper / Cache::Key.create_key: "AISLE_" + Rails.env + "_" + data; staging):
 *     AISLE_staging_profile_<ref>            profile cache (holds the bio and the icebreaker in plain text)
 *     AISLE_staging_conversation_<id>        conversation cache (holds the last message in plain text)
 *   new PII field cache (Pii::FieldCache#resource_field_key, no prefix):
 *     pii:v1:<resource_type>:<resource_id>:<field>
 *       account_story:<story id>:account_story_about
 *       introduction_answer:<answer id>:introduction_answer_answer
 *       chat_message:<message id>:chat_message_content | chat_message_previous_message
 *       chat_conversation:<conversation id>:chat_conversation_last_message
 * (from code, aisle_new origin/develop_new 972fa06: field_cache.rb, cache/key.rb, redis_helper.rb, the models.)
 * Plain text in these keys is by design (user, 2026-12-01). Everything else is refused before anything is sent.
 */
import type { ApiResponse } from '../../core/http/api-response';
import { bodyOf, ROUTES, type FtAuth, type FtClient } from './client';
import { FT_FIELDS, type FtFieldName } from './free-text-crypto';

export const REDIS_ENV_PREFIX = 'AISLE_staging_';
export const profileKey = (ref: string) => `${REDIS_ENV_PREFIX}profile_${ref}`;
export const conversationKey = (id: string) => `${REDIS_ENV_PREFIX}conversation_${id}`;
export const piiKey = (f: FtFieldName, id: string) =>
  `pii:v1:${FT_FIELDS[f].resourceType}:${id}:${FT_FIELDS[f].field}`;

/** What the suite owns (filled only from its own 1071 accounts and the rows the DB shows they own). */
export interface FtKeyScope {
  refs: ReadonlySet<string>;
  /** Row ids per free-text field, e.g. storyAbout → account_stories ids of suite accounts. */
  rows: Readonly<Record<FtFieldName, ReadonlySet<string>>>;
  conversations: ReadonlySet<string>;
}

export class RedisKeyGuardError extends Error {
  constructor(message: string) {
    super(`Redis key refused (not sent): ${message}`);
    this.name = 'RedisKeyGuardError';
  }
}

const PROFILE = /^AISLE_staging_profile_([A-Za-z0-9_-]+)$/;
const CONVERSATION = /^AISLE_staging_conversation_(\d+)$/;
const PII = /^pii:v1:([a-z_]+):(\d+):([a-z_]+)$/;

/** Why `key` may not be sent, or undefined when it may (GET and DELETE alike). Never echoes the key. */
export function redisRefusal(key: unknown, scope: FtKeyScope): string | undefined {
  if (typeof key !== 'string' || !key) return 'empty or not a string';
  if (/[\s*?[\]\\]/.test(key)) return 'spaces or glob characters are never sent';
  const p = PROFILE.exec(key);
  if (p) return scope.refs.has(p[1]!) ? undefined : 'not a suite account’s ref';
  const c = CONVERSATION.exec(key);
  if (c) return scope.conversations.has(c[1]!) ? undefined : 'not the suite pair’s conversation';
  const m = PII.exec(key);
  if (m) {
    const f = (Object.keys(FT_FIELDS) as FtFieldName[]).find(
      (n) => FT_FIELDS[n].resourceType === m[1] && FT_FIELDS[n].field === m[3],
    );
    if (!f) return 'not a free-text field key';
    return scope.rows[f].has(m[2]!) ? undefined : 'not a row the suite’s accounts own';
  }
  return 'not a free-text cache key of the suite';
}

export function assertSafeRedisKey(key: unknown, scope: FtKeyScope): asserts key is string {
  const why = redisRefusal(key, scope);
  if (why) throw new RedisKeyGuardError(why);
}

export interface RedisFx {
  client: FtClient;
  observe: (label: string, res: ApiResponse) => void;
}

export async function redisGet(
  fx: RedisFx,
  auth: FtAuth,
  key: string,
  scope: FtKeyScope,
): Promise<ApiResponse> {
  assertSafeRedisKey(key, scope);
  const res = await fx.client.call(ROUTES.redisGet, { auth, query: { key } });
  fx.observe('Redis GET', res);
  return res;
}

export async function redisDelete(
  fx: RedisFx,
  auth: FtAuth,
  key: string,
  scope: FtKeyScope,
): Promise<ApiResponse> {
  assertSafeRedisKey(key, scope);
  const res = await fx.client.call(ROUTES.redisDelete, { auth, query: { key } });
  fx.observe('Redis DELETE', res);
  return res;
}

/** The `value` of a GET reply (undefined when there is none). */
export const redisValue = (res: ApiResponse): unknown => bodyOf(res).value;
