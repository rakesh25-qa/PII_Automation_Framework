/**
 * Test design of the M3 PII personal-email smoke / sanity suite (M3PE-<AREA>-NNN).
 *
 * Expected results come only from staging observations ("observed …"), Dev’s lists, or the Aisle code ("from code —
 * confirm with Dev", aisle_new origin/develop_new 972fa06). Anything that cannot be established is Blocked with an
 * M3PEQ-xx question (m3pe-questions.ts). The workbook m3-pii-personal-email/docs/m3pe-test-cases.xlsx is built from
 * this file (npm run m3pe:docs); every case has exactly one test per variant (self-test UT-M3PE-001).
 *
 * Where the email lives (from code):
 *   plain copy     aisleweb.account_emails.name (lookup table, UNIQUE name; profiles.email_id → account_emails.id)
 *   protected copy the PII service, keyed by user_id (Pii::FieldStore.set_email) — read by QA through the M1 facade
 *                  POST /V1/api/v1/pii-test/read {user_id, field_names: ["EMAIL"]} (TEST_TOKEN)
 *   caches         pii:v1:user:<user_id>:email (new), AISLE_staging_profile_<ref> (old profile cache)
 *
 * WRITE check (both copies, same save): (1) save a synthetic, unique-per-run email on the test domain through the real
 * API; (2) read-only SELECT: profiles.email_id → the account_emails row whose name equals the sent email (boolean);
 * (3) the PII copy read through the facade equals the sent email exactly. The account is fresh (no profile) before
 * the save, so both copies were filled by that save. A failed PII write is only logged by the app (Airbrake) and
 * the plain save still happens, so (3) is the real write check.
 * READ check (dummy proof, user-confirmed): (1) the email is saved through the API (the reader account, once per
 * run); (2) DB UPDATE account_emails.name of that one suite row to qa-dummy-plain-…@<test domain>; (3) DELETE the
 * pii:v1 email key and the old profile key via the admin Redis key API; (4) call the read API: real email = PASS,
 * dummy = FAIL (read came from plain column); (5) restore the row to the real email (guarded DB write — no API can
 * change an email after onboarding, M3PEQ-03) and clear the profile key. Precondition: ALLOW_PII_EMAIL_READ is true
 * (read-only SELECT), else Blocked.
 */
export type PeStatus = 'Runnable' | 'Opt-in' | 'Blocked';
export type PeArea = 'WRT' | 'RD' | 'CMS' | 'NEG';
export type PeVariant = 'android' | 'ios' | 'web' | 'cms';
export type PeCheck = 'WRITE' | 'NO CHANGE' | 'READ (dummy)' | 'REDIS' | 'EXPOSURE' | 'API';

export interface M3peCase {
  id: string;
  area: PeArea;
  name: string;
  /** "METHOD path" of every route the case calls (setup included). */
  apis: string[];
  auth: string;
  variants: PeVariant[];
  check: PeCheck;
  pre: string;
  steps: string[];
  expected: string;
  /** Where the expected result comes from. */
  source: string;
  status: PeStatus;
  optIn?: { env: string; reason: string };
  /** Blocked cases: why (with its M3PEQ). */
  blockedReason?: string;
  /** Open points the case depends on (recorded on the test; they do not block a Runnable case). */
  questions: string[];
}

const CODE = 'aisle_new origin/develop_new 972fa06';
const FROM_CODE = `from code — confirm with Dev (${CODE})`;
const APP: PeVariant[] = ['android', 'ios'];
const FRESH =
  'Owner (M3PE_OWNER_NUMBER, 1071 only, OTP 1234) without a profile: when it has one, the suite resets it first (M3PE_ACCOUNT_RESET=true: POST /V1/user/delete + login → fresh user id; only when its current address is on the test domain or empty).';
const READER =
  'Reader (M3PE_READER_NUMBER): reset if needed and onboarded ONCE per run by the suite through POST /V1/user/submit_profile with a run-unique synthetic email (WRITE-checked), then reused by every READ / CMS case.';
const DUMMY_PRE =
  'M3PE_DB_DUMMY_WRITE=true; AISLE_TEST_TOKEN; app DB reachable; CMS admin (Redis key API); ALLOW_PII_EMAIL_READ true (read-only SELECT, else Blocked).';
const WRITE_STEPS = [
  'SELECT profiles → account_emails of the account: account_emails.name = sent email (boolean)',
  'PII facade read {user_id, field_names: ["EMAIL"]} → value = sent email exactly',
];
const WRITE_EXPECTED =
  '200; account_emails.name (via profiles.email_id) = the sent email; the PII copy for the user_id = the sent email exactly.';
const DUMMY_STEPS = (read: string) => [
  'Precondition: ALLOW_PII_EMAIL_READ true (read-only SELECT)',
  'UPDATE the reader’s account_emails row (name = the real email, referenced only by the reader’s profile) → qa-dummy-plain-…@<test domain> (exactly 1 row)',
  'DELETE pii:v1:user:<user_id>:email and AISLE_staging_profile_<ref> (admin Redis key API)',
  read,
  'Restore: UPDATE the row back to the real email (guarded) and DELETE AISLE_staging_profile_<ref>',
];
const DUMMY_EXPECTED = (field: string) =>
  `${field} = the real email (PASS); the dummy address = FAIL (read came from plain column).`;
const DUMMY_Q = ['M3PEQ-04', 'M3PEQ-05'];

export const M3PE_CASES: M3peCase[] = [
  // ---- WRITE -----------------------------------------------------------------------------------------------
  {
    id: 'M3PE-WRT-001',
    area: 'WRT',
    name: 'App onboarding submit saves the email — both copies written',
    apis: ['POST /V1/user/submit_profile', 'POST /V1/api/v1/pii-test/read'],
    auth: 'user JWT (device-type android / ios); TEST_TOKEN for the PII read',
    variants: APP,
    check: 'WRITE',
    pre: FRESH,
    steps: [
      'Owner logs in (platform device headers); reset first if the account has a profile',
      'POST /V1/user/submit_profile with the M2 onboarding body (gender-matched male photo set) and general_information.personal_email = qa-m3pe-<run>-wrt-001-<platform>@<test domain>',
      ...WRITE_STEPS,
    ],
    expected: WRITE_EXPECTED,
    source: `Observed 2026-10-23 (M2): this body → 200, profile_state pending_not_verified. Write path ${FROM_CODE}: User#submit_profile → validate_email (strip) → Profile#update_application_information! → Account::Email.add_email(email, user_id:) → Pii::FieldStore.set_email + account_emails row.`,
    status: 'Runnable',
    questions: ['M3PEQ-01', 'M3PEQ-02', 'M3PEQ-04'],
  },
  {
    id: 'M3PE-WRT-002',
    area: 'WRT',
    name: 'Web onboarding update saves the email — both copies written',
    apis: [
      'POST /V1/sessions/verify_number_login_v1',
      'POST /web/user/update',
      'POST /V1/api/v1/pii-test/read',
    ],
    auth: 'web JWT (device-type web)',
    variants: ['web'],
    check: 'WRITE',
    pre: `${FRESH} Web JWT for the fresh owner (M3PEQ-07).`,
    steps: [
      'Owner fresh (reset if needed); web login',
      'POST /web/user/update with the same onboarding body and a run-unique email',
      ...WRITE_STEPS,
    ],
    expected: WRITE_EXPECTED,
    source: `${FROM_CODE}: Web::SessionsController#update_profile → User#submit_profile (same path as the app submit).`,
    status: 'Runnable',
    questions: ['M3PEQ-01', 'M3PEQ-02', 'M3PEQ-04', 'M3PEQ-07'],
  },
  {
    id: 'M3PE-WRT-003',
    area: 'WRT',
    name: 'Web sign-up submit_profile_web saves the email — both copies written',
    apis: [
      'POST /V1/sessions/verify_number_login_v1',
      'POST /V1/sessions/submit_profile_web',
      'POST /V1/api/v1/pii-test/read',
    ],
    auth: 'web JWT (device-type web)',
    variants: ['web'],
    check: 'WRITE',
    pre: `${FRESH} Web JWT (M3PEQ-07). The account then has a WEB-state profile; the next write case resets it again.`,
    steps: [
      'Owner fresh (reset if needed); web login',
      'POST /V1/sessions/submit_profile_web {data: {general_information: {first_name, gender: "male", date_of_birth: "1996-01-15", personal_email}, photos: []}}',
      'Check 200 {status: true}',
      ...WRITE_STEPS,
    ],
    expected: `{status: true}; ${WRITE_EXPECTED}`,
    source: `${FROM_CODE}: User#submit_profile_web (profile nil) → Profile#update_application_information_web! → Account::Email.add_email(email, user_id:). Body built from code (M3PEQ-07).`,
    status: 'Runnable',
    questions: ['M3PEQ-01', 'M3PEQ-02', 'M3PEQ-04', 'M3PEQ-07'],
  },
  {
    id: 'M3PE-WRT-004',
    area: 'WRT',
    name: 'Email with surrounding spaces is saved trimmed in both copies',
    apis: ['POST /V1/user/submit_profile', 'POST /V1/api/v1/pii-test/read'],
    auth: 'user JWT (android)',
    variants: ['android'],
    check: 'WRITE',
    pre: FRESH,
    steps: [
      'Owner fresh; POST /V1/user/submit_profile with personal_email = "  <run-unique email> " (2 leading, 1 trailing space)',
      'WRITE check against the TRIMMED email',
    ],
    expected: 'Both copies hold the email without the spaces (exact match on the trimmed value).',
    source: `${FROM_CODE}: User#validate_email (email.strip) and Account::Email.normalize_email (to_s.strip).`,
    status: 'Runnable',
    questions: ['M3PEQ-02', 'M3PEQ-04'],
  },
  {
    id: 'M3PE-WRT-005',
    area: 'WRT',
    name: 'A second onboarding submit does not change the saved email',
    apis: ['POST /V1/user/submit_profile', 'POST /V1/api/v1/pii-test/read'],
    auth: 'user JWT (android)',
    variants: ['android'],
    check: 'NO CHANGE',
    pre: FRESH,
    steps: [
      'Owner fresh; submit_profile with email A → WRITE check (A in both copies)',
      'submit_profile again (profile still pending_not_verified) with a different email B',
      'SELECT: account_emails.name of the profile is still A; B has no row for this profile',
      'PII copy is still A',
    ],
    expected: 'Both copies still hold A (the email is written only while profiles.email_id is NULL).',
    source: `${FROM_CODE}: Profile#update_application_information! (\`if email_id.nil?\`).`,
    status: 'Runnable',
    questions: ['M3PEQ-02', 'M3PEQ-03'],
  },
  {
    id: 'M3PE-WRT-006',
    area: 'WRT',
    name: 'Profile edit does not change the email',
    apis: ['POST /V1/user/edit', 'POST /V1/api/v1/pii-test/read'],
    auth: 'user JWT (android / ios)',
    variants: APP,
    check: 'NO CHANGE',
    pre: `${READER} (/web/user/edit is not covered: it needs an APPROVED profile.)`,
    steps: [
      'POST /V1/user/edit as the reader with ONLY {data: {general_information: {personal_email: <new run-unique test-domain email>}}} (no photos, preferences or traits — nothing else is re-applied)',
      'Check 200 and the reply general_information.personal_email = the reader’s original email',
      'SELECT: account_emails.name (via profiles.email_id) still the original; the new email is not on the profile',
      'PII copy still the original email',
    ],
    expected:
      '200; the reply shows the original email; both copies unchanged = the original email (edit_profile has no email handling).',
    source: `${FROM_CODE}: V1::UsersController#edit_profile → Profile#edit_profile_details (profile.rb:3531, each general_information field only if present; no email); Image.edit_images_by_user returns unless Image.isValidCount? (image.rb:191); Philosophy::Answer.applyAnswers returns when preferences are blank; user_traits only if present.`,
    status: 'Runnable',
    questions: ['M3PEQ-03', 'M3PEQ-13'],
  },
  {
    id: 'M3PE-WRT-007',
    area: 'WRT',
    name: 'Reset profile keeps the email for the new user id — both copies',
    apis: [
      'POST /V1/user/submit_profile',
      'POST /V1/user/reset_profile',
      'POST /V1/sessions/verify_number_login_v1',
      'POST /V1/api/v1/pii-test/read',
    ],
    auth: 'user JWT (android); TEST_TOKEN for the PII read',
    variants: ['android'],
    check: 'WRITE',
    pre: `${FRESH} Once per run; the owner is freshly onboarded in this test (its current email is a suite test-domain address). The NEW user gets last_reset = now (User.create_user_copy), so it cannot use reset_profile again for 6 months; the owner’s later resets use POST /V1/user/delete, which has no such limit.`,
    steps: [
      'Owner fresh; submit_profile with a run-unique email → WRITE check (both copies, old user id)',
      'POST /V1/user/reset_profile (reply = login response of the NEW user; not recorded — it carries a token)',
      'Log in again with the owner number → the NEW user id (≠ old)',
      'SELECT: the new profile’s email_id = the old email_id and account_emails.name = the email (plain copied)',
      'PII facade read for the NEW user id → EMAIL = the email',
    ],
    expected:
      'Requirement: the new user’s PII copy exists and equals the email, and the plain copy is the same account_emails row. From code the PII copy is MISSING (no Pii::FieldStore.set_email for the new user) → this case is expected to FAIL as a likely defect (M3PEQ-15); it stays failing.',
    source: `${FROM_CODE}: User#reset_profile (user.rb:563) → should_reset_profile? / last_reset_check (else 406 {status:false}) → create_new_user_and_profile → copy_attributes (excludes only id, user_id, created_at, updated_at, ref; email_id copied) → older_profile.mask_personal_info (sets deleted); no PII email write. PII rule: every create writes both copies. QA saw the missing PII row on staging (pii-email-issues AA8).`,
    status: 'Runnable',
    questions: ['M3PEQ-02', 'M3PEQ-15'],
  },
  {
    id: 'M3PE-WRT-008',
    area: 'WRT',
    name: 'Malformed email on the app submit is not replaced by the hard-coded address',
    apis: ['POST /V1/user/submit_profile', 'POST /V1/api/v1/pii-test/read'],
    auth: 'user JWT (android); TEST_TOKEN for the PII read',
    variants: ['android'],
    check: 'WRITE',
    pre: 'A dedicated, never-used throwaway account (M3PE_THROWAWAY_NUMBER, 1071 only; Blocked when unset or when it already has a profile). After this case its email may be the real abc@gmail.com, so the suite NEVER resets or deletes it (a reset sends the account-deleted mail).',
    steps: [
      'Throwaway logs in (fresh, no profile)',
      'POST /V1/user/submit_profile with personal_email = "qa-bad-email-<run>-wrt-008-android.<test domain>" (no @, non-deliverable)',
      'SELECT: is account_emails.name (via profiles.email_id) = "abc@gmail.com"? (boolean)',
      'PII facade read: is the EMAIL copy = "abc@gmail.com"? (boolean)',
    ],
    expected:
      'Requirement: neither copy is HARDCODED_EMAIL "abc@gmail.com" (e.g. the request is refused or the email left empty). Either copy = abc@gmail.com → FAIL "malformed email was replaced by the hardcoded abc@gmail.com". From code it is replaced → expected to FAIL as a likely defect (M3PEQ-08); it stays failing.',
    source: `${FROM_CODE}: User#submit_profile → User#validate_email (user.rb:811) → HARDCODED_EMAIL (config/initializers/constants.rb:34) → Account::Email.add_email(…, user_id:) writes it to both copies.`,
    status: 'Runnable',
    questions: ['M3PEQ-08'],
  },
  {
    id: 'M3PE-WRT-009',
    area: 'WRT',
    name: 'Malformed email on the web sign-up is saved as sent (validation gap)',
    apis: [
      'POST /V1/sessions/verify_number_login_v1',
      'POST /V1/sessions/submit_profile_web',
      'POST /V1/api/v1/pii-test/read',
    ],
    auth: 'web JWT (device-type web)',
    variants: ['web'],
    check: 'WRITE',
    pre: `${FRESH} Web JWT (M3PEQ-07). The value has no "@" and ends in the test domain, so no mail can be delivered to it.`,
    steps: [
      'Owner fresh; web login',
      'POST /V1/sessions/submit_profile_web with personal_email = "qa-bad-email-<run>-wrt-009-web.<test domain>" (no @)',
      'Check 200 {status: true}',
      'SELECT: account_emails.name (via profiles.email_id) = the malformed value as sent',
      'PII facade read: record whether an EMAIL copy exists and equals the value (observation only)',
    ],
    expected:
      '{status: true}; the plain copy = the malformed value (no validation on this path — validation gap, M3PEQ-16). The PII copy is recorded, not asserted: if the PII service refuses the value, Account::Email.write_pii_email_for_user only logs the Pii::Error and the copy is absent. Fails only if the plain copy differs.',
    source: `${FROM_CODE}: User#submit_profile_web (user.rb:646, no validate_email) → Profile#update_application_information_web! (profile.rb ~3503) → Account::Email.add_email (strip only); write_pii_email_for_user rescues Pii::Error.`,
    status: 'Runnable',
    questions: ['M3PEQ-07', 'M3PEQ-16'],
  },
  // ---- READ ------------------------------------------------------------------------------------------------
  {
    id: 'M3PE-RD-001',
    area: 'RD',
    name: 'Own profile shows the email from the PII copy',
    apis: ['GET /V1/users/:ref', 'DELETE /admin/redis-keys', 'POST /V1/api/v1/pii-test/read'],
    auth: 'user JWT (android / ios); CMS admin JWT + webcms (Redis)',
    variants: APP,
    check: 'READ (dummy)',
    pre: `${READER} ${DUMMY_PRE}`,
    steps: DUMMY_STEPS('GET /V1/users/<ref> as the reader → general_information.personal_email'),
    expected: DUMMY_EXPECTED('general_information.personal_email'),
    source: `Observed 2026-10-23 (M2): GET /V1/users/:ref → 200 for a freshly onboarded account. Read path ${FROM_CODE}: users#show → get_specific_user → own_detailed_v1 → own_general_information → fetch_email → Account::Email.fetch_for_user → Pii::FieldStore.get_email (cache, then PII service).`,
    status: 'Runnable',
    questions: [...DUMMY_Q, 'M3PEQ-13'],
  },
  {
    id: 'M3PE-RD-002',
    area: 'RD',
    name: 'An email read refills the pii:v1 email key',
    apis: ['DELETE /admin/redis-keys', 'GET /V1/users/:ref', 'GET /admin/redis-keys'],
    auth: 'user JWT (android); CMS admin JWT + webcms',
    variants: ['android'],
    check: 'REDIS',
    pre: `${READER} CMS admin; ALLOW_PII_EMAIL_READ true (else Blocked).`,
    steps: [
      'DELETE pii:v1:user:<user_id>:email',
      'GET /V1/users/<ref> as the reader (200)',
      'GET pii:v1:user:<user_id>:email (admin Redis key API)',
    ],
    expected: 'The key holds the reader’s email (plain value in the cache, as written by FieldStore).',
    source: `${FROM_CODE}: Pii::FieldStore.get_email → FieldCache.write_user_field on a cache miss; key from FieldCache#user_field_key.`,
    status: 'Runnable',
    questions: ['M3PEQ-04'],
  },
  {
    id: 'M3PE-RD-003',
    area: 'RD',
    name: 'Own info and settings do not carry the email',
    apis: ['GET /V1/users/fetch_own_info', 'GET /V1/users/fetch_settings'],
    auth: 'user JWT (android)',
    variants: ['android'],
    check: 'EXPOSURE',
    pre: READER,
    steps: ['GET fetch_own_info and fetch_settings as the reader', 'Neither reply contains the email'],
    expected: '200 each; the reply text does not contain the reader’s email.',
    source: `Observed 2026-10-23 (M2): fetch_own_info → {user_id, first_name, profile_state, gender, hide_first_name, …} (no email). fetch_settings ${FROM_CODE} (Profile#settings has no email).`,
    status: 'Runnable',
    questions: [],
  },
  {
    id: 'M3PE-RD-004',
    area: 'RD',
    name: 'Another member’s view of the profile does not carry the email',
    apis: ['GET /V1/users/profile_info'],
    auth: 'viewer user JWT (android)',
    variants: ['android'],
    check: 'EXPOSURE',
    pre: `${READER} Viewer: QA’s onboarded 1071 account (M3PE_VIEWER_NUMBER).`,
    steps: [
      'Viewer GET /V1/users/profile_info?ref=<reader ref>',
      'Reply does not contain the reader’s email',
    ],
    expected:
      'Whatever the status (the reader is a pending profile), the reply text does not contain the reader’s email.',
    source: `${FROM_CODE}: personal_email is only in own_general_information (own_detailed_v1) and the admin serializers.`,
    status: 'Runnable',
    questions: ['M3PEQ-01'],
  },
  // ---- CMS -------------------------------------------------------------------------------------------------
  {
    id: 'M3PE-CMS-001',
    area: 'CMS',
    name: 'CMS profile edit of the email is not saved',
    apis: ['GET /admin/users/:ref', 'POST /admin/update_profile', 'POST /V1/api/v1/pii-test/read'],
    auth: 'CMS admin JWT + webcms',
    variants: ['cms'],
    check: 'NO CHANGE',
    pre: `${READER} QA’s CMS admin (M2FN_CMS_ADMIN_*).`,
    steps: [
      'GET /admin/users/<reader ref> → user (the full profile)',
      'POST /admin/update_profile with that full profile, ref, and only personal_email changed to a new run-unique email (never a partial body)',
      'Check 200 {status: true}',
      'SELECT: account_emails.name is still the reader’s email; PII copy still the reader’s email',
    ],
    expected:
      '{status: true}; both copies unchanged (personal_email is ignored by the CMS update — from code).',
    source: `${FROM_CODE}: Admin::UpdatedController#update_profile → AdminUser#update_profile_data → Profile#update_application_by_admin! (no email); PII audit AC1.`,
    status: 'Runnable',
    questions: ['M3PEQ-03', 'M3PEQ-06', 'M3PEQ-14'],
  },
  {
    id: 'M3PE-CMS-002',
    area: 'CMS',
    name: 'CMS member view shows the email from the PII copy',
    apis: ['GET /admin/users/:ref', 'DELETE /admin/redis-keys'],
    auth: 'CMS admin JWT + webcms',
    variants: ['cms'],
    check: 'READ (dummy)',
    pre: `${READER} ${DUMMY_PRE}`,
    steps: DUMMY_STEPS('GET /admin/users/<ref> → user.personal_email'),
    expected: DUMMY_EXPECTED('user.personal_email'),
    source: `${FROM_CODE}: Admin::PendingController#show → Profile.get_specific_user_for_admin → detailed_for_admin (fetch_email as personal_email).`,
    status: 'Runnable',
    questions: DUMMY_Q,
  },
  {
    id: 'M3PE-CMS-003',
    area: 'CMS',
    name: 'CMS member search shows the email from the PII copy',
    apis: ['GET /admin/member/search', 'DELETE /admin/redis-keys'],
    auth: 'CMS admin JWT + webcms',
    variants: ['cms'],
    check: 'READ (dummy)',
    pre: `${READER} ${DUMMY_PRE}`,
    steps: DUMMY_STEPS('GET /admin/member/search?ref=<ref>&page=1 → profile_list[ref].email'),
    expected: DUMMY_EXPECTED('profile_list[<ref>].email'),
    source: `${FROM_CODE}: Admin::MembersController#search → Profile.search_user_by_params (by_ref) → email: profile.fetch_email.`,
    status: 'Runnable',
    questions: [...DUMMY_Q, 'M3PEQ-12'],
  },
  {
    id: 'M3PE-CMS-004',
    area: 'CMS',
    name: 'CMS complete info shows the email from the PII copy',
    apis: ['GET /admin/member/fetch_complete_info', 'DELETE /admin/redis-keys'],
    auth: 'CMS admin JWT + webcms',
    variants: ['cms'],
    check: 'READ (dummy)',
    pre: `${READER} ${DUMMY_PRE}`,
    steps: DUMMY_STEPS('GET /admin/member/fetch_complete_info?ref=<ref> → profile_data.personal_email'),
    expected: DUMMY_EXPECTED('profile_data.personal_email'),
    source: `${FROM_CODE}: Admin::MembersController#fetch_complete_info → User.fetch_complete_details → admin_complete_details (fetch_email as personal_email).`,
    status: 'Runnable',
    questions: [...DUMMY_Q, 'M3PEQ-12'],
  },
  {
    id: 'M3PE-CMS-005',
    area: 'CMS',
    name: 'CMS profile details export shows the email from the PII copy',
    apis: ['GET /admin/members/download_profile_details', 'DELETE /admin/redis-keys'],
    auth: 'CMS admin JWT + webcms',
    variants: ['cms'],
    check: 'READ (dummy)',
    pre: `${READER} ${DUMMY_PRE}`,
    steps: DUMMY_STEPS('GET /admin/members/download_profile_details?ref=<ref> → personal_email'),
    expected: DUMMY_EXPECTED('personal_email'),
    source: `${FROM_CODE}: Admin::MembersController#download_profile_details → Profile.fetch_profile_data_cms → create_profile_json_for_cyber_cell (personal_email: fetch_email).`,
    status: 'Runnable',
    questions: [...DUMMY_Q, 'M3PEQ-12'],
  },
  // ---- NEGATIVE --------------------------------------------------------------------------------------------
  {
    id: 'M3PE-NEG-001',
    area: 'NEG',
    name: 'Onboarding submit without a token is refused',
    apis: ['POST /V1/user/submit_profile'],
    auth: 'none',
    variants: ['android'],
    check: 'API',
    pre: 'None (no account is touched).',
    steps: ['POST /V1/user/submit_profile with a run-unique email and NO Authorization header'],
    expected: '401 {unauthorized_request: true}; nothing is saved.',
    source: `${FROM_CODE}: V1::SessionsController before_action authenticate_token → unauthorized_request; the same filter answered 401 {unauthorized_request} on GET /V1/users/fetch_own_info (observed 2026-10-19).`,
    status: 'Runnable',
    questions: [],
  },
  {
    id: 'M3PE-NEG-002',
    area: 'NEG',
    name: 'Own profile without a token is refused',
    apis: ['GET /V1/users/:ref'],
    auth: 'none',
    variants: ['android'],
    check: 'API',
    pre: `${READER} (only its ref is used).`,
    steps: ['GET /V1/users/<reader ref> with NO Authorization header'],
    expected: '401 {unauthorized_request: true}; the reply does not contain the email.',
    source: `${FROM_CODE}: V1::UsersController before_action authenticate_token; same filter observed 401 on fetch_own_info (2026-10-19).`,
    status: 'Runnable',
    questions: [],
  },
];

export const caseById = (id: string): M3peCase => {
  const c = M3PE_CASES.find((x) => x.id === id);
  if (!c) throw new Error(`Unknown M3PE case ${id}`);
  return c;
};

/** Test title of one variant: "<id> <name>" plus " [variant]" when the case has more than one. */
export const titleOf = (c: M3peCase, v: PeVariant) =>
  `${c.id} ${c.name}${c.variants.length > 1 ? ` [${v}]` : ''}`;
export const allTitles = () => M3PE_CASES.flatMap((c) => c.variants.map((v) => titleOf(c, v)));
