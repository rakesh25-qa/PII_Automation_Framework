/**
 * The HTTP client of the M5 free-text suite: the core client (redirects never followed, request ids, redacted
 * logging) with the headers the Aisle app sends for free-text testing on testa2 (QA, 2026-12-01):
 *   - device-type / app-version / unique-identifier (HYPHENATED) — the device a session is bound to;
 *   - webcms: true for CMS routes (no device headers needed there).
 * Credentials travel only as `Secret`s (Authorization: Bearer …) and appear in reports as their placeholder.
 *
 * Every route the suite may call is listed in ROUTES. The PII key revocation route and any promote route are not in
 * this list and must never be added (self-test UT-M5FT-NEVER).
 */
import type { ApiResponse } from '../../core/http/api-response';
import { BaseApiClient, type HttpMethod } from '../../core/http/base-api-client';
import type { ExchangeRecorder } from '../../core/utils/exchange-recorder';
import type { Logger } from '../../core/utils/logger';
import type { Secret } from '../../core/utils/secret';

export type Platform = 'android' | 'ios' | 'web';

export interface Device {
  readonly deviceType: Platform;
  readonly appVersion: string;
  readonly uniqueIdentifier: string;
}

export interface FtRoute {
  readonly key: string;
  readonly method: HttpMethod;
  readonly path: string;
  /** Send `webcms: true` (CMS routes). */
  readonly webcms?: boolean;
}

const r = (key: string, method: HttpMethod, path: string, webcms = false): FtRoute => ({
  key,
  method,
  path,
  ...(webcms ? { webcms } : {}),
});

/** Every route of the suite (routes.rb, aisle_new origin/develop_new 972fa06). */
export const ROUTES = {
  // Login (not recorded: replies carry the token)
  loginWithPhone: r('login', 'POST', '/V1/sessions/login_with_phone_number'),
  verifyLogin: r('verify', 'POST', '/V1/sessions/verify_number_login_v1'),
  deleteAccount: r('userDelete', 'POST', '/V1/user/delete'),
  // PII facade test proxy (TEST_TOKEN)
  health: r('ftHealth', 'GET', '/V1/api/v1/pii-test/health/ready'),
  createKey: r('ftKeyCreate', 'POST', '/V1/api/v1/pii-test/free-text/keys'),
  readKey: r('ftKeyRead', 'POST', '/V1/api/v1/pii-test/free-text/keys/read'),
  // Bio
  about: r('usersAbout', 'POST', '/V1/users/about'),
  webAbout: r('webUsersAbout', 'POST', '/web/users/about'),
  profileInfo: r('profileInfo', 'GET', '/V1/users/profile_info'),
  webProfileInfo: r('webProfileInfo', 'GET', '/web/users/profile_info'),
  // Icebreaker
  introduction: r('introduction', 'GET', '/V1/introduction'),
  editIcebreaker: r('editIcebreakerV1', 'POST', '/V1/introduction/edit_icebreaker_v1'),
  // Chat
  likeSent: r('likeSent', 'POST', '/V1/like_sent'),
  likeAccept: r('likeAccept', 'POST', '/V1/like_accept'),
  messagesSend: r('messagesSend', 'POST', '/V1/messages/send'),
  webMessagesSend: r('webMessagesSend', 'POST', '/web/messages/send'),
  chatMessages: r('chatMessages', 'POST', '/V1/chat/chat_messages'),
  listConnected: r('listConnectedProfiles', 'GET', '/V1/list_connected_profiles'),
  // CMS (admin JWT + webcms)
  adminShowUser: r('adminShowUser', 'GET', '/admin/users/{ref}', true),
  adminUpdateProfile: r('adminUpdateProfile', 'POST', '/admin/update_profile', true),
  redisGet: r('redisGet', 'GET', '/admin/redis-keys', true),
  redisDelete: r('redisDelete', 'DELETE', '/admin/redis-keys', true),
} as const satisfies Record<string, FtRoute>;

export type RouteName = keyof typeof ROUTES;

/** How a call authenticates. `none` = no Authorization header at all. */
export type FtAuth = { kind: 'none' } | { kind: 'secret'; label: string; secret: Secret };
export const NO_AUTH: FtAuth = { kind: 'none' };
export const bearer = (secret: Secret, label: string): FtAuth => ({ kind: 'secret', label, secret });

export interface FtCall {
  auth: FtAuth;
  device?: Device;
  body?: unknown;
  query?: Record<string, string>;
  pathParams?: Record<string, string>;
}

export interface FtClientSettings {
  baseUrl: string;
  timeoutMs: number;
}

/** The headers a call sends (offline self-tests use this). Never includes a credential. */
export function headersFor(route: FtRoute, device: Device | undefined): Record<string, string> {
  const h: Record<string, string> = { Accept: 'application/json' };
  if (device) {
    h['device-type'] = device.deviceType;
    h['app-version'] = device.appVersion;
    h['unique-identifier'] = device.uniqueIdentifier;
  }
  if (route.webcms) h.webcms = 'true';
  return h;
}

const RATE_LIMIT_RETRIES = 3;
let lastCallAt = 0;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** Pause between m5 API calls (M5FT_CALL_DELAY_MS, default 1000 ms; 0 = off). */
export function callDelayMs(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.M5FT_CALL_DELAY_MS ?? '1000');
  return Number.isFinite(n) && n >= 0 ? n : 1000;
}

export class FtClient {
  private readonly http: BaseApiClient;

  /** `recorder` undefined = nothing of the exchange is kept (login, key reads). */
  constructor(settings: FtClientSettings, logger: Logger, recorder?: ExchangeRecorder) {
    this.http = new BaseApiClient({
      baseUrl: settings.baseUrl,
      timeoutMs: settings.timeoutMs,
      retryPolicy: { maxRetries: 0, baseDelayMs: 0 },
      logger,
      ...(recorder ? { recorder } : {}),
    });
  }

  /**
   * Every call waits until M5FT_CALL_DELAY_MS (default 1000 ms) has passed since the previous m5 call (shared by
   * all m5 clients), so testa2 is not hit in bursts. A 429 (edge rate limit — the app's own limiter is off,
   * app/middleware/rate_limiting.rb) means the request was not processed, so it is sent again after 10 / 20 / 30 s.
   */
  async call(route: FtRoute, o: FtCall): Promise<ApiResponse> {
    let res = await this.paced(route, o);
    for (let i = 1; i <= RATE_LIMIT_RETRIES && res.status === 429; i++) {
      await sleep(i * 10_000);
      res = await this.paced(route, o);
    }
    return res;
  }

  private async paced(route: FtRoute, o: FtCall): Promise<ApiResponse> {
    const wait = lastCallAt + callDelayMs() - Date.now();
    if (wait > 0) await sleep(wait);
    lastCallAt = Date.now();
    return this.send(route, o);
  }

  private send(route: FtRoute, o: FtCall): Promise<ApiResponse> {
    const payload = o.body !== undefined ? o.body : route.method === 'GET' ? undefined : {};
    return this.http.request(
      { key: route.key, method: route.method, path: route.path, authenticated: false, retrySafe: false },
      payload,
      {
        headers: headersFor(route, o.device),
        retry: false,
        ...(o.pathParams ? { pathParams: o.pathParams } : {}),
        ...(o.query ? { query: o.query } : {}),
        ...(o.auth.kind === 'none' ? { tamper: { authorization: null } } : { credential: o.auth.secret }),
      },
    );
  }
}

/** The JSON body as an object (empty object when not an object). */
export function bodyOf(res: ApiResponse): Record<string, unknown> {
  const b = res.json();
  return b && typeof b === 'object' && !Array.isArray(b) ? (b as Record<string, unknown>) : {};
}

/** A nested object property (undefined when any step is missing). */
export function dig(v: unknown, ...keys: (string | number)[]): unknown {
  let cur: unknown = v;
  for (const k of keys) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string | number, unknown>)[k];
  }
  return cur;
}
