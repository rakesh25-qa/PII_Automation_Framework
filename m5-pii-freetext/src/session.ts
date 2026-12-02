/**
 * Phone login of the suite’s synthetic accounts on testa2 (QA, 2026-12-01):
 *
 *   1. POST /V1/sessions/login_with_phone_number {mobile_number}
 *   2. POST /V1/sessions/verify_number_login_v1 {mobile_number, otp: "1234"}
 *      with the headers device-type, app-version, unique-identifier — phone_code_id is LEFT OUT (1 is not India on
 *      Aisle and errors; the default is +91).
 *
 * Numbers: 10 digits starting 1071 ONLY (never the 106 series, never another number) — checked before anything is
 * sent (assertAllowedNumber). The token (an RS256 JWT bound to the device) is registered with the scrubber at once
 * ($M5FT_USER_TOKEN / $M5FT_WEB_TOKEN), held as a Secret and never logged; login calls use a client WITHOUT an
 * exchange recorder.
 *
 * A session is bound to its device, so the [android] and [ios] variants log in again with that platform’s device
 * (FtSessions keeps the last session per role and logs in again when the platform changes).
 *
 * Reset of an account (fresh user id for the same number): POST /V1/user/delete {id: <ref>, reason_id: 1} as that
 * user, then log in again (pre-approved by the user, 2026-11-18). Not run automatically: a reset account is not
 * onboarded, so the suite’s cases would be Blocked afterwards (M5FTQ-01).
 */
import type { ApiResponse } from '../../core/http/api-response';
import type { Logger } from '../../core/utils/logger';
import { registerSecretValue } from '../../core/utils/redaction';
import { Secret } from '../../core/utils/secret';
import {
  bearer,
  bodyOf,
  FtClient,
  NO_AUTH,
  ROUTES,
  type Device,
  type FtClientSettings,
  type Platform,
} from './client';
import type { M5ftConfig, Role } from './config';

export const TEST_OTP = '1234';
export const USER_TOKEN_PLACEHOLDER = '$M5FT_USER_TOKEN';
export const WEB_TOKEN_PLACEHOLDER = '$M5FT_WEB_TOKEN';

export class PhoneGuardError extends Error {
  constructor(message: string) {
    super(`Phone number refused (not sent): ${message}`);
    this.name = 'PhoneGuardError';
  }
}

/** Why `n` may not be used to log in, or undefined when it may. Never echoes the number. */
export function phoneRefusal(n: unknown): string | undefined {
  if (typeof n !== 'string') return 'not a string';
  if (!/^\d{10}$/.test(n)) return 'not exactly 10 digits';
  if (n.startsWith('106')) return 'the 106 series is reserved by the team';
  if (!n.startsWith('1071')) return 'only numbers starting 1071 are allowed';
  return undefined;
}

export function assertAllowedNumber(n: unknown): asserts n is string {
  const why = phoneRefusal(n);
  if (why) throw new PhoneGuardError(why);
}

export interface FtSession {
  readonly role: Role;
  readonly mobileNumber: string;
  readonly platform: Platform;
  readonly device: Device;
  readonly token: Secret;
  readonly userId: string | undefined;
  readonly ref: string | undefined;
}

const str = (v: unknown) => (v === undefined || v === null || v === '' ? undefined : String(v));
/** A field of the verify reply: top level or under "data". */
const field = (body: Record<string, unknown>, key: string): unknown =>
  body[key] !== undefined ? body[key] : (body.data as Record<string, unknown> | undefined)?.[key];

export class SessionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SessionError';
  }
}

export class FtSessions {
  private readonly client: FtClient;
  private readonly current = new Map<Role, FtSession>();

  constructor(
    private readonly config: M5ftConfig,
    settings: FtClientSettings,
    log: Logger,
    private readonly runId: string,
  ) {
    this.client = new FtClient(settings, log); // no recorder: replies carry the token
  }

  /** The configured number of a role (undefined when not configured). */
  numberOf(role: Role): string | undefined {
    return this.config.numbers[role];
  }

  device(role: Role, platform: Platform): Device {
    return {
      deviceType: platform,
      appVersion: platform === 'ios' ? this.config.appVersion.ios : this.config.appVersion.android,
      uniqueIdentifier: `${this.runId}-m5ft-${role}-${platform}`,
    };
  }

  /**
   * A device id that NO account is logged in on, for the no-token cases. A call without a token makes the app run
   * DeviceInfo::UserDetail.mark_device_logged_out! for the device id in the headers (v1/api_controller.rb:19-24),
   * which would log a suite account out of that device.
   */
  anonDevice(platform: Exclude<Platform, 'web'>): Device {
    return { ...this.device('owner', platform), uniqueIdentifier: `${this.runId}-m5ft-notoken-${platform}` };
  }

  /** User ids of every account this run logged into (all 1071 numbers — the DB guards’ scope). */
  suiteUserIds(): Set<string> {
    return new Set([...this.current.values()].map((s) => s.userId).filter((x): x is string => !!x));
  }
  suiteRefs(): Set<string> {
    return new Set([...this.current.values()].map((s) => s.ref).filter((x): x is string => !!x));
  }

  /** The session of `role` on `platform` (logs in again when the last one was another platform). */
  async session(role: Role, platform: Exclude<Platform, 'web'>): Promise<FtSession> {
    const have = this.current.get(role);
    if (have && have.platform === platform) return have;
    const n = this.numberOf(role);
    if (!n) throw new SessionError(`no number configured for the ${role} account`);
    const s = await this.login(role, n, this.device(role, platform));
    this.current.set(role, s);
    return s;
  }

  /** Log in (creates the account when the number is new). Throws PhoneGuardError before sending a bad number. */
  async login(role: Role, mobileNumber: string, device: Device): Promise<FtSession> {
    assertAllowedNumber(mobileNumber);
    const otp = await this.client.call(ROUTES.loginWithPhone, {
      auth: NO_AUTH,
      device,
      body: { mobile_number: mobileNumber },
    });
    if (otp.status !== 200) throw new SessionError(`OTP request refused: HTTP ${otp.status}`);
    const verify = await this.client.call(ROUTES.verifyLogin, {
      auth: NO_AUTH,
      device,
      body: {
        mobile_number: mobileNumber,
        otp: TEST_OTP,
        ...(device.deviceType === 'web'
          ? { device_type: 'web', unique_identifier: device.uniqueIdentifier }
          : {}),
      },
    });
    const body = bodyOf(verify);
    const token = field(body, 'auth_token');
    if (verify.status !== 200 || typeof token !== 'string' || !token)
      throw new SessionError(`OTP verification did not return a token: HTTP ${verify.status}`);
    registerSecretValue(token, device.deviceType === 'web' ? WEB_TOKEN_PLACEHOLDER : USER_TOKEN_PLACEHOLDER);
    return {
      role,
      mobileNumber,
      platform: device.deviceType,
      device,
      token: new Secret(token),
      userId: str(field(body, 'id')),
      ref: str(field(body, 'ref')),
    };
  }

  /**
   * A WEB JWT (ptfrm "web") for a role, from verify_number_login_v1 with device-type web (from code — confirm with
   * Dev, M5FTQ-02; same flow as m2/src/auth/session.ts webToken). undefined = staging issued none.
   */
  async web(role: Role): Promise<FtSession | undefined> {
    const n = this.numberOf(role);
    if (!n) return undefined;
    try {
      return await this.login(role, n, this.device(role, 'web'));
    } catch (e) {
      if (e instanceof PhoneGuardError) throw e;
      return undefined;
    }
  }

  /** Reset (delete) the account of a session; log in again afterwards for a fresh user id. Not used by the cases. */
  resetAccount(s: FtSession): Promise<ApiResponse> {
    assertAllowedNumber(s.mobileNumber);
    if (!s.ref) throw new SessionError('no ref to delete');
    this.current.delete(s.role);
    return this.client.call(ROUTES.deleteAccount, {
      auth: bearer(s.token, 'user JWT'),
      device: s.device,
      body: { id: s.ref, reason_id: 1, note: 'Synthetic QA account' },
    });
  }
}

export const userAuth = (s: FtSession) =>
  bearer(s.token, s.platform === 'web' ? 'web JWT' : `user JWT (${s.platform})`);
