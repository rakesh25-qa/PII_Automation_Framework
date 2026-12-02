/**
 * Settings of the M5 PII free-text smoke suite (on top of the Milestone 2 settings it reuses: base URL, TEST_TOKEN
 * (AISLE_TEST_TOKEN), the read-only aisleweb DB settings, and the M2FN CMS admin login). Names only are documented in
 * .env.example; values live in .env / CI secrets.
 *
 * - M5FT_OWNER_NUMBER / M5FT_VIEWER_NUMBER / M5FT_PARTNER_NUMBER — QA’s onboarded synthetic accounts (10 digits,
 *   starting 1071 only; never the 106 series). Owner = the profile the writes go to (prefer a male profile); viewer =
 *   another profile that reads the owner’s bio; partner = the other side of the chat pair (M5FTQ-01).
 * - M5FT_ANDROID_APP_VERSION / M5FT_IOS_APP_VERSION — app-version header of the [android] / [ios] variants.
 * - M5FT_DB_DUMMY_WRITE=true — allows the one dummy UPDATE of the READ cases (src/db-dummy-writer.ts). Off: the READ
 *   cases are Blocked. Optional M5FT_DB_WRITE_USER / M5FT_DB_WRITE_PASSWORD: a DB login with UPDATE rights on the
 *   allow-listed columns (default: DB_USER / DB_PASSWORD) — M5FTQ-10.
 * - M5FT_KEY_CREATE=true — opt-in for M5FT-KEY-002 (a created free-text key cannot be removed by this suite).
 *
 * Every password and DB login is registered with the scrubber, so reports and logs show only its placeholder.
 */
import { registerSecretValue } from '../../core/utils/redaction';
import { Secret } from '../../core/utils/secret';

/** sender + partner = the chat pair (two accounts used only for chat); owner + viewer = bio / icebreaker / CMS. */
export type Role = 'owner' | 'viewer' | 'partner' | 'sender';
export const ROLES: readonly Role[] = ['owner', 'viewer', 'partner', 'sender'];

export interface M5ftConfig {
  readonly numbers: Readonly<Record<Role, string | undefined>>;
  readonly appVersion: { readonly android: string; readonly ios: string };
  readonly dbDummyWrite: boolean;
  readonly dbWriteLogin: { readonly user: string | undefined; readonly password: Secret | undefined };
  readonly keyCreate: boolean;
}

export const DEFAULT_ANDROID_APP_VERSION = '10.0.0';
export const DEFAULT_IOS_APP_VERSION = '7.9.15';

const ENV_OF: Record<Role, string> = {
  owner: 'M5FT_OWNER_NUMBER',
  viewer: 'M5FT_VIEWER_NUMBER',
  partner: 'M5FT_PARTNER_NUMBER',
  sender: 'M5FT_SENDER_NUMBER',
};
export const numberEnvName = (r: Role) => ENV_OF[r];

export function loadM5ftConfig(env: NodeJS.ProcessEnv = process.env): M5ftConfig {
  const pw = env.M5FT_DB_WRITE_PASSWORD?.trim() || undefined;
  if (pw) registerSecretValue(pw, '$M5FT_DB_WRITE_PASSWORD');
  const user = env.M5FT_DB_WRITE_USER?.trim() || undefined;
  if (user) registerSecretValue(user, '$M5FT_DB_WRITE_USER');
  const num = (r: Role) => env[ENV_OF[r]]?.trim() || undefined;
  return {
    numbers: { owner: num('owner'), viewer: num('viewer'), partner: num('partner'), sender: num('sender') },
    appVersion: {
      android: env.M5FT_ANDROID_APP_VERSION?.trim() || DEFAULT_ANDROID_APP_VERSION,
      ios: env.M5FT_IOS_APP_VERSION?.trim() || DEFAULT_IOS_APP_VERSION,
    },
    dbDummyWrite: env.M5FT_DB_DUMMY_WRITE === 'true',
    dbWriteLogin: { user, password: pw ? new Secret(pw) : undefined },
    keyCreate: env.M5FT_KEY_CREATE === 'true',
  };
}
