/**
 * Open points of the M3 PII personal-email smoke suite (M3PEQ-xx), shown on the workbook’s "Dev Review - Questions"
 * sheet (npm run m3pe:docs). A case that cannot be established is Blocked with the question that would unblock it —
 * never guessed. Code-derived facts cite aisle_new origin/develop_new 972fa06 and are "from code — confirm with Dev".
 */
export type M3peQuestionKind =
  'Access / environment' | 'Contract / expected behaviour' | 'Possible defect — confirm';

export interface M3peQuestion {
  id: string;
  topic: string;
  question: string;
  why: string;
  evidence: string;
  kind: M3peQuestionKind;
  /** Answer received (kept for traceability; no longer open). */
  answer?: { text: string; by: string; on: string };
}

const CODE = 'aisle_new origin/develop_new 972fa06';

export const M3PE_QUESTIONS: M3peQuestion[] = [
  {
    id: 'M3PEQ-01',
    topic: '1071 test accounts',
    question:
      'Which synthetic accounts (10 digits starting 1071) may the suite use on testa2: an owner for the WRITE cases and a reader for the READ / CMS cases (both reset and re-onboarded by the suite), and an onboarded, approved viewer?',
    why: 'Every case needs at least one of them. A missing number blocks the case at run time.',
    evidence:
      'Set M3PE_OWNER_NUMBER (docs suggestion 1071000014), M3PE_READER_NUMBER, M3PE_VIEWER_NUMBER, and M3PE_THROWAWAY_NUMBER (a never-used account for M3PE-WRT-008 only, never reset afterwards). Never the 106 series.',
    kind: 'Access / environment',
  },
  {
    id: 'M3PEQ-02',
    topic: 'Reset of the owner / reader accounts',
    question:
      'The email is written only while the profile has no email (profiles.email_id NULL), i.e. on the first onboarding submit. To save a new email the suite resets the account (POST /V1/user/delete as that user, then log in again → a fresh user id). Confirm this reset is allowed for the M3PE accounts on testa2.',
    why: 'Without a reset an account that already has a profile cannot be written again; such cases are Blocked (M3PE_ACCOUNT_RESET not true). The delete sends the account-deleted mail to the current address — the suite resets only when that address is on the test domain (or there is none).',
    evidence: `User#submit_profile, Profile#update_application_information! (\`if email_id.nil?\`), User#delete_all_account_info → send_account_deleted_email (${CODE}). Reset flow pre-approved by the user for PII testing (2026-11-18).`,
    kind: 'Access / environment',
  },
  {
    id: 'M3PEQ-03',
    topic: 'No API changes the email after onboarding',
    question:
      'Is it intended that no API can change a user’s email after onboarding? submit_profile / web user update / submit_profile_web skip the email when profiles.email_id is set; POST /V1/user/edit and the CMS update_profile ignore personal_email; Profile#update_email_address and #correct_email! have no callers.',
    why: 'M3PE-WRT-005 and M3PE-CMS-001 assert “not changed” from code; if an edit path exists or is planned, they change.',
    evidence: `profile.rb update_application_information! / update_application_information_web! / update_email_address / correct_email!, admin_user.rb update_profile_data (${CODE}).`,
    kind: 'Contract / expected behaviour',
  },
  {
    id: 'M3PEQ-04',
    topic: 'Email PII flags on testa2',
    question:
      'What are ALLOW_PII_EMAIL_WRITE (default true when missing) and ALLOW_PII_EMAIL_READ (default false when missing) on testa2?',
    why: 'Write off → the PII copy is not written (only the plain row) and the WRITE check fails as configuration, not as a defect. Read off → every email read comes from the plain column by design; the READ cases check the read flag first (read-only SELECT) and are Blocked when it is off.',
    evidence: `Pii::Config.direct_field_write_enabled?, Account::Email.can_read_email_from_pii?, Configuration::Constant.fetch_allow_pii_email_read (${CODE}); docs/architecture/aisle-pii-integration.md.`,
    kind: 'Access / environment',
  },
  {
    id: 'M3PEQ-05',
    topic: 'DB login for the dummy write',
    question:
      'Which DB login may run the guarded UPDATE of account_emails.name (one suite row → qa-dummy-plain-…@<test domain>, then back) on aisleweb? QA’s DB_* login is read only.',
    why: 'The READ (dummy) cases need it; without M3PE_DB_DUMMY_WRITE=true they are Blocked.',
    evidence: 'User-confirmed read method: dummy in the plain column + clear both Redis keys + read.',
    kind: 'Access / environment',
  },
  {
    id: 'M3PEQ-06',
    topic: 'CMS email edit is silently dropped',
    question:
      'The CMS sends personal_email on POST /admin/update_profile (and approve_and_edit), but AdminUser#update_profile_data → Profile#update_application_by_admin! never writes it: the call answers {status: true} and nothing changes. Remove the field from the CMS, or wire it to Account::Email.add_email(…, user_id:)?',
    why: 'M3PE-CMS-001 asserts the code behaviour (no store changes). If Dev wires it, the case becomes a WRITE check.',
    evidence: `admin_user.rb update_profile_data, profile.rb update_application_by_admin! (${CODE}); PII email audit card AC1 (code review, not run).`,
    kind: 'Possible defect — confirm',
  },
  {
    id: 'M3PEQ-07',
    topic: 'Web onboarding routes',
    question:
      'For a fresh 1071 account: does a web JWT (verify_number_login_v1 with device-type web) work for POST /web/user/update and POST /V1/sessions/submit_profile_web, and is the submit_profile_web body {data: {general_information: {first_name, gender, date_of_birth, personal_email}, photos: []}} enough?',
    why: 'M3PE-WRT-002 / WRT-003 use these; the body of submit_profile_web is built from code, not seen on staging.',
    evidence: `Web::SessionsController#update_profile → User#submit_profile; V1::SessionsController#update_profile_web → User#submit_profile_web → Profile#update_application_information_web! / update_age_info (${CODE}).`,
    kind: 'Contract / expected behaviour',
  },
  {
    id: 'M3PEQ-08',
    topic: 'Malformed email on the app submit (likely defect)',
    question:
      'User#validate_email replaces an address that fails EMAIL_REGEX_PATTERN with HARDCODED_EMAIL ("abc@gmail.com", a real, deliverable address) and saves THAT in account_emails (one shared row for every such profile) and in the PII copy of each user. Likely defect: every such user’s mail (e.g. the account-deleted mail) goes to a third party. Should the submit be refused, or a non-deliverable fallback be used?',
    why: 'M3PE-WRT-008 asserts the requirement (neither copy is abc@gmail.com) and is expected to FAIL from code; it runs only on a dedicated throwaway account (M3PE_THROWAWAY_NUMBER) that the suite never resets or deletes afterwards, and the dummy writer refuses that shared row and any non-test-domain value (UT-M3PE-012).',
    evidence: `user.rb submit_profile / validate_email, config/initializers/constants.rb HARDCODED_EMAIL (${CODE}).`,
    kind: 'Possible defect — confirm',
  },
  {
    id: 'M3PEQ-09',
    topic: 'Web sign-up email validation (expected behaviour)',
    question: 'What does POST /V1/sessions/submit_profile_web do with a malformed personal_email?',
    why: 'M3PE-WRT-009 needed an expected result.',
    evidence: `user.rb submit_profile_web (${CODE}).`,
    kind: 'Possible defect — confirm',
    answer: {
      text: 'No validate_email on this path: update_application_information_web! → Account::Email.add_email (strip only) stores the value as sent; a PII write error is only logged. WRT-009 asserts the plain copy and records the PII outcome. Open part → M3PEQ-16.',
      by: 'Aisle codebase (origin/develop_new 972fa06) — from code, confirm with Dev',
      on: '2026-12-01',
    },
  },
  {
    id: 'M3PEQ-10',
    topic: 'Reset profile on a suite account',
    question:
      'May the suite call POST /V1/user/reset_profile on a 1071 account, and what does it do to the email?',
    why: 'M3PE-WRT-007 needed the flow and its limits.',
    evidence: `user.rb reset_profile / should_reset_profile? / last_reset_check / create_new_user_and_profile / copy_attributes / create_user_copy (${CODE}).`,
    kind: 'Access / environment',
    answer: {
      text: 'Approved by the user (2026-12-01) behind M3PE_ACCOUNT_RESET=true, once per run on a freshly onboarded owner. Needs a profile that is not banned/disabled and last_reset nil or > 6 months (else 406 {status:false}); the new user copies email_id (copy_attributes excludes only id, user_id, created_at, updated_at, ref) and gets last_reset = now; no PII email write for the new user. Open part → M3PEQ-15.',
      by: 'Aisle codebase (origin/develop_new 972fa06) — from code, confirm with Dev',
      on: '2026-12-01',
    },
  },
  {
    id: 'M3PEQ-11',
    topic: 'Safe body for POST /V1/user/edit',
    question: 'What body can POST /V1/user/edit take on a suite account without changing its photos?',
    why: 'M3PE-WRT-006 needed a safe body.',
    evidence: `V1::UsersController#edit_profile, Profile#edit_profile_details (profile.rb:3531), Image.edit_images_by_user / isValidCount? (image.rb:191, 319), Philosophy::Answer.applyAnswers (${CODE}).`,
    kind: 'Contract / expected behaviour',
    answer: {
      text: '{data: {general_information: {personal_email}}} only: each general_information field is applied only when present (no email handling), images are skipped unless the photo count is valid, preferences and user_traits only when present. Approved by the user (2026-12-01).',
      by: 'Aisle codebase (origin/develop_new 972fa06) — from code, confirm with Dev',
      on: '2026-12-01',
    },
  },
  {
    id: 'M3PEQ-12',
    topic: 'CMS admin permissions for member routes',
    question:
      'Does QA’s CMS admin (M2FN_CMS_ADMIN_*) have access to GET /admin/member/search, /admin/member/fetch_complete_info and /admin/members/download_profile_details on testa2?',
    why: 'A 401 / 403 blocks M3PE-CMS-003..005 at run time with this question.',
    evidence: `Admin::ApiController verify_access_level (${CODE}).`,
    kind: 'Access / environment',
  },
  {
    id: 'M3PEQ-13',
    topic: 'Moderation of a freshly onboarded profile',
    question:
      'A freshly submitted profile can turn image_inappropriate within ~30 s (M2Q-36); GET /V1/users/:ref then answers 403 (account_not_image_inappropriate). Is the gender-matched male photo set still safe on testa2?',
    why: 'A 403 blocks the own-profile READ case at run time with this question.',
    evidence: `V1::ApiController#account_not_image_inappropriate (${CODE}); M2 observation 2026-10-23 (male set stayed pending_not_verified >60 s).`,
    kind: 'Contract / expected behaviour',
  },
  {
    id: 'M3PEQ-14',
    topic: 'Side effects of POST /admin/update_profile on a suite account',
    question:
      'update_profile_data re-applies the application fields, phone, icebreakers (when sent), 2–4 photos and the review state. With the full profile from GET /admin/users/:ref and only personal_email changed, is this safe on a synthetic pending profile?',
    why: 'M3PE-CMS-001 always sends the full profile it just read, never a partial body.',
    evidence: `AdminUser#update_profile_data, Profile.get_specific_user_for_admin (detailed_for_admin) (${CODE}).`,
    kind: 'Contract / expected behaviour',
  },
  {
    id: 'M3PEQ-15',
    topic: 'Reset profile does not write the PII email (likely defect)',
    question:
      'After POST /V1/user/reset_profile the new user’s profile points at the same account_emails row, but nothing calls Pii::FieldStore.set_email for the NEW user id, so its PII copy is missing (and reads with ALLOW_PII_EMAIL_READ on return blank). Is a fix planned (add_email(…, user_id: new_user.id) in create_new_user_and_profile)?',
    why: 'M3PE-WRT-007 asserts the requirement (PII copy = the email for the new user id) and is expected to FAIL until this is fixed; it stays failing.',
    evidence: `user.rb reset_profile / create_new_user_and_profile (${CODE}); QA staging observation pii-email-issues AA8.`,
    kind: 'Possible defect — confirm',
  },
  {
    id: 'M3PEQ-16',
    topic: 'Web sign-up stores a malformed email (validation gap)',
    question:
      'submit_profile_web stores a malformed personal_email as sent (no validate_email, unlike the app submit). Does the PII service accept such a value (the first staging run records it), and should the route validate like the app path?',
    why: 'M3PE-WRT-009 asserts the plain copy from code and only records the PII outcome.',
    evidence: `user.rb submit_profile_web, account/email.rb write_pii_email_for_user (rescues Pii::Error) (${CODE}); PII audit AA14.`,
    kind: 'Possible defect — confirm',
  },
];

export const M3PE_OPEN = new Set(M3PE_QUESTIONS.filter((q) => !q.answer).map((q) => q.id));
export const questionById = (id: string) => M3PE_QUESTIONS.find((q) => q.id === id);
