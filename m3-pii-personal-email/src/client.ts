/**
 * Routes of the M3 personal-email suite. The HTTP client itself is the M5 one (m5-pii-freetext/src/client.ts:
 * hyphenated device headers, webcms for CMS routes, credentials only as Secrets, no redirects, no retries) — reused,
 * not copied. Paths from config/routes.rb (aisle_new origin/develop_new 972fa06) — from code, confirm with Dev.
 *
 * The PII copy is read through the M1 facade client (src/pii-reader.ts), not from here.
 * The PII key revocation route and any promote route are not in this list and must never be added (UT-M3PE-007).
 */
import type { HttpMethod } from '../../core/http/base-api-client';
import type { FtRoute } from '../../m5-pii-freetext/src/client';

export { bearer, bodyOf, dig, FtClient as PeClient, NO_AUTH } from '../../m5-pii-freetext/src/client';
export type {
  FtAuth as PeAuth,
  FtClientSettings as PeClientSettings,
} from '../../m5-pii-freetext/src/client';

const r = (key: string, method: HttpMethod, path: string, webcms = false): FtRoute => ({
  key,
  method,
  path,
  ...(webcms ? { webcms } : {}),
});

export const ROUTES = {
  // Account reset (pre-approved): delete the account as that user, then log in again (session.ts of M5)
  deleteAccount: r('userDelete', 'POST', '/V1/user/delete'),
  // M3PE-WRT-007 only: reset_profile (new user id; reply = the new user's login response — never recorded)
  resetProfile: r('resetProfile', 'POST', '/V1/user/reset_profile'),
  // M3PE-WRT-006: edit (personal_email ignored)
  userEdit: r('userEdit', 'POST', '/V1/user/edit'),
  // WRITE — onboarding (the only routes that write the email; only while profiles.email_id is NULL)
  submitProfile: r('submitProfile', 'POST', '/V1/user/submit_profile'),
  webUserUpdate: r('webUserUpdate', 'POST', '/web/user/update'),
  submitProfileWeb: r('submitProfileWeb', 'POST', '/V1/sessions/submit_profile_web'),
  communityAgreed: r('communityAgreed', 'POST', '/V1/account_journey/update_community_message_agreed'),
  // READ — own profile (own_detailed_v1 → general_information.personal_email)
  showOwn: r('usersShow', 'GET', '/V1/users/{ref}'),
  // No email expected (exposure checks)
  fetchOwnInfo: r('fetchOwnInfo', 'GET', '/V1/users/fetch_own_info'),
  fetchSettings: r('fetchSettings', 'GET', '/V1/users/fetch_settings'),
  profileInfo: r('profileInfo', 'GET', '/V1/users/profile_info'),
  // CMS (admin JWT + webcms)
  adminShowUser: r('adminShowUser', 'GET', '/admin/users/{ref}', true),
  adminUpdateProfile: r('adminUpdateProfile', 'POST', '/admin/update_profile', true),
  adminMemberSearch: r('adminMemberSearch', 'GET', '/admin/member/search', true),
  adminCompleteInfo: r('adminCompleteInfo', 'GET', '/admin/member/fetch_complete_info', true),
  adminProfileDetails: r('adminProfileDetails', 'GET', '/admin/members/download_profile_details', true),
  redisGet: r('redisGet', 'GET', '/admin/redis-keys', true),
  redisDelete: r('redisDelete', 'DELETE', '/admin/redis-keys', true),
} as const satisfies Record<string, FtRoute>;

export type PeRouteName = keyof typeof ROUTES;
