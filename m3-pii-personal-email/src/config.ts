/**
 * Settings of the M3 PII personal-email smoke suite (on top of the Milestone 2 settings it reuses: base URL,
 * TEST_TOKEN (AISLE_TEST_TOKEN), the read-only aisleweb DB settings, AISLE_TEST_EMAIL_DOMAIN and the M2FN CMS admin
 * login). Names only are documented in .env.example; values live in .env / CI secrets.
 *
 * - M3PE_OWNER_NUMBER  — the account the WRITE cases save emails on (10 digits starting 1071 only; never the 106
 *   series). Every WRITE needs a profile without an email (from code: submit_profile writes the email only while
 *   profiles.email_id is NULL), so the account is reset before each write (M3PE_ACCOUNT_RESET=true).
 * - M3PE_READER_NUMBER — the account the READ / CMS / Redis cases use (written once per run, then reused).
 * - M3PE_VIEWER_NUMBER — another onboarded 1071 account that looks at the reader’s profile (privacy check).
 * - M3PE_THROWAWAY_NUMBER — a never-used 1071 account for M3PE-WRT-008 only (its email may become the real
 *   HARDCODED_EMAIL abc@gmail.com, so the suite NEVER resets or deletes it).
 * - M3PE_ACCOUNT_RESET=true — allows the pre-approved reset (POST /V1/user/delete as that user, then log in again →
 *   a fresh user id with no profile). Off: an account that already has a profile blocks the case (M3PEQ-02).
 * - M3PE_ANDROID_APP_VERSION / M3PE_IOS_APP_VERSION — app-version header of the [android] / [ios] variants.
 * - M3PE_DB_DUMMY_WRITE=true — allows the dummy UPDATE of the READ cases (src/db-dummy-writer.ts). Off: the READ
 *   cases are Blocked. Optional M3PE_DB_WRITE_USER / M3PE_DB_WRITE_PASSWORD: a DB login with UPDATE rights on
 *   account_emails.name (default: DB_USER / DB_PASSWORD, which is read only for QA) — M3PEQ-05.
 *
 * Every password and DB login is registered with the scrubber, so reports and logs show only its placeholder.
 */
import { registerSecretValue } from '../../core/utils/redaction';
import { Secret } from '../../core/utils/secret';
import type { M5ftConfig } from '../../m5-pii-freetext/src/config';

export type PeRole = 'owner' | 'reader' | 'viewer' | 'throwaway';
export const PE_ROLES: readonly PeRole[] = ['owner', 'reader', 'viewer', 'throwaway'];

export interface M3peConfig {
  readonly numbers: Readonly<Record<PeRole, string | undefined>>;
  readonly appVersion: { readonly android: string; readonly ios: string };
  readonly accountReset: boolean;
  readonly dbDummyWrite: boolean;
  readonly dbWriteLogin: { readonly user: string | undefined; readonly password: Secret | undefined };
  /** Domain of every synthetic email (AISLE_TEST_EMAIL_DOMAIN, default example.test — never deliverable). */
  readonly emailDomain: string;
}

export const DEFAULT_ANDROID_APP_VERSION = '10.0.0';
export const DEFAULT_IOS_APP_VERSION = '7.9.15';
export const DEFAULT_EMAIL_DOMAIN = 'example.test';

const ENV_OF: Record<PeRole, string> = {
  owner: 'M3PE_OWNER_NUMBER',
  reader: 'M3PE_READER_NUMBER',
  viewer: 'M3PE_VIEWER_NUMBER',
  throwaway: 'M3PE_THROWAWAY_NUMBER',
};
export const numberEnvName = (r: PeRole) => ENV_OF[r];

export function loadM3peConfig(env: NodeJS.ProcessEnv = process.env): M3peConfig {
  const pw = env.M3PE_DB_WRITE_PASSWORD?.trim() || undefined;
  if (pw) registerSecretValue(pw, '$M3PE_DB_WRITE_PASSWORD');
  const user = env.M3PE_DB_WRITE_USER?.trim() || undefined;
  if (user) registerSecretValue(user, '$M3PE_DB_WRITE_USER');
  const num = (r: PeRole) => env[ENV_OF[r]]?.trim() || undefined;
  return {
    numbers: {
      owner: num('owner'),
      reader: num('reader'),
      viewer: num('viewer'),
      throwaway: num('throwaway'),
    },
    appVersion: {
      android: env.M3PE_ANDROID_APP_VERSION?.trim() || DEFAULT_ANDROID_APP_VERSION,
      ios: env.M3PE_IOS_APP_VERSION?.trim() || DEFAULT_IOS_APP_VERSION,
    },
    accountReset: env.M3PE_ACCOUNT_RESET === 'true',
    dbDummyWrite: env.M3PE_DB_DUMMY_WRITE === 'true',
    dbWriteLogin: { user, password: pw ? new Secret(pw) : undefined },
    emailDomain: (env.AISLE_TEST_EMAIL_DOMAIN?.trim() || DEFAULT_EMAIL_DOMAIN).toLowerCase(),
  };
}

/**
 * The M5 session code (m5-pii-freetext/src/session.ts) is reused as is; its roles map onto this suite’s:
 * owner → owner, partner → reader, viewer → viewer. Only `numbers` and `appVersion` are read by it.
 */
export const M5_ROLE_OF = {
  owner: 'owner',
  reader: 'partner',
  viewer: 'viewer',
  throwaway: 'owner',
} as const;

export function sessionConfigOf(c: M3peConfig): M5ftConfig {
  return {
    numbers: {
      owner: c.numbers.owner,
      partner: c.numbers.reader,
      viewer: c.numbers.viewer,
      sender: undefined,
    },
    appVersion: c.appVersion,
    dbDummyWrite: false,
    dbWriteLogin: { user: undefined, password: undefined },
    keyCreate: false,
  };
}
