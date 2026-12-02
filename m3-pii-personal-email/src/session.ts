/**
 * Phone login of the suite’s synthetic accounts — the M5 session code (m5-pii-freetext/src/session.ts) reused as is:
 *
 *   1. POST /V1/sessions/login_with_phone_number {mobile_number}
 *   2. POST /V1/sessions/verify_number_login_v1 {mobile_number, otp: "1234"} with device-type, app-version,
 *      unique-identifier headers; phone_code_id is left out.
 *
 * Numbers: 10 digits starting 1071 ONLY (never the 106 series) — checked before anything is sent. Tokens are
 * registered with the scrubber at once and never logged; login calls use a client without an exchange recorder.
 * Changes here: this suite’s roles (owner / reader / viewer / throwaway), its own session cache and
 * unique-identifier, forget() after reset_profile, and resetPe(), which refuses the throwaway account.
 */
import type { Logger } from '../../core/utils/logger';
import type { ApiResponse } from '../../core/http/api-response';
import { FtSessions, PhoneGuardError, SessionError, type FtSession } from '../../m5-pii-freetext/src/session';
import type { Device, FtClientSettings, Platform } from '../../m5-pii-freetext/src/client';
import { M5_ROLE_OF, sessionConfigOf, type M3peConfig, type PeRole } from './config';

export {
  assertAllowedNumber,
  PhoneGuardError,
  phoneRefusal,
  SessionError,
  TEST_OTP,
  USER_TOKEN_PLACEHOLDER,
  userAuth,
} from '../../m5-pii-freetext/src/session';
export type { FtSession as PeSession } from '../../m5-pii-freetext/src/session';

export class PeSessions extends FtSessions {
  /** This suite’s own session cache, keyed by its roles (the M5 cache is not used). */
  private readonly mine = new Map<PeRole, FtSession>();

  constructor(
    private readonly peConfig: M3peConfig,
    settings: FtClientSettings,
    log: Logger,
    private readonly peRunId: string,
  ) {
    super(sessionConfigOf(peConfig), settings, log, peRunId);
  }

  /** Device headers of a suite role (unique-identifier "<run>-m3pe-<role>-<platform>"). */
  peDevice(role: PeRole, platform: Platform): Device {
    return {
      deviceType: platform,
      appVersion: platform === 'ios' ? this.peConfig.appVersion.ios : this.peConfig.appVersion.android,
      uniqueIdentifier: `${this.peRunId}-m3pe-${role}-${platform}`,
    };
  }

  /** The configured number of a suite role. */
  numberOfPe(role: PeRole): string | undefined {
    return this.peConfig.numbers[role];
  }

  /** User ids of every account this run is logged into (all 1071 numbers). */
  override suiteUserIds(): Set<string> {
    return new Set([...this.mine.values()].map((s) => s.userId).filter((x): x is string => !!x));
  }

  /** The app session of a suite role on a platform (logs in again when the platform changes). */
  async pe(role: PeRole, platform: 'android' | 'ios'): Promise<FtSession> {
    const have = this.mine.get(role);
    if (have && have.platform === platform) return have;
    const n = this.numberOfPe(role);
    if (!n) throw new SessionError(`no number configured for the ${role} account`);
    const s = await this.login(M5_ROLE_OF[role], n, this.peDevice(role, platform));
    this.mine.set(role, s);
    return s;
  }

  /** A web JWT session of a suite role (undefined when staging issued none; not cached). */
  async peWeb(role: PeRole): Promise<FtSession | undefined> {
    const n = this.numberOfPe(role);
    if (!n) return undefined;
    try {
      return await this.login(M5_ROLE_OF[role], n, this.peDevice(role, 'web'));
    } catch (e) {
      if (e instanceof PhoneGuardError) throw e;
      return undefined;
    }
  }

  /** Drop the cached session of a role (its user was replaced, e.g. by reset_profile). */
  forget(role: PeRole): void {
    this.mine.delete(role);
  }

  /**
   * The pre-approved reset (POST /V1/user/delete as that user). Refused for the throwaway account (M3PE-WRT-008:
   * its email may be the real HARDCODED_EMAIL, and the delete mails it).
   */
  async resetPe(role: PeRole, s: FtSession): Promise<ApiResponse> {
    if (role === 'throwaway')
      throw new SessionError('the throwaway account is never reset or deleted by this suite');
    this.forget(role);
    return this.resetAccount(s);
  }
}
