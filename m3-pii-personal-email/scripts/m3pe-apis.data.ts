/**
 * Every Aisle API that writes or reads the user’s personal email through the PII integration, with the code path
 * (aisle_new origin/develop_new 972fa06 — from code, confirm with Dev), the cases that cover it, and why the rest are
 * excluded from this smoke suite. Shown on the workbook’s "APIs" sheet and in docs/PERSONAL-EMAIL-APIS.md.
 */
export interface M3peApi {
  kind: 'WRITE' | 'READ' | 'NO EMAIL' | 'EXCLUDED';
  method: string;
  path: string;
  auth: string;
  /** What carries the email in or out. */
  field: string;
  code: string;
  /** Case ids, or why it is excluded. */
  cases: string;
}

export const M3PE_APIS: M3peApi[] = [
  // ---- writes ----
  {
    kind: 'WRITE',
    method: 'POST',
    path: '/V1/user/submit_profile',
    auth: 'user JWT (android / ios)',
    field: 'in: data.general_information.personal_email',
    code: 'V1::SessionsController#update_profile → User#submit_profile (validate_email: strip; invalid → HARDCODED_EMAIL) → Profile#update_application_information! (only if email_id nil; profile nil or pending_not_verified) → Account::Email.add_email(email, user_id:) → Pii::FieldStore.set_email + account_emails row',
    cases:
      'M3PE-WRT-001, WRT-004, WRT-005, WRT-008 (malformed → HARDCODED_EMAIL, throwaway account), NEG-001; reader setup',
  },
  {
    kind: 'WRITE',
    method: 'POST',
    path: '/web/user/update',
    auth: 'web JWT',
    field: 'in: data.general_information.personal_email',
    code: 'Web::SessionsController#update_profile → User#submit_profile (same path as the app submit)',
    cases: 'M3PE-WRT-002',
  },
  {
    kind: 'WRITE',
    method: 'POST',
    path: '/V1/sessions/submit_profile_web',
    auth: 'user / web JWT',
    field: 'in: data.general_information.personal_email',
    code: 'V1::SessionsController#update_profile_web → User#submit_profile_web (profile nil only; no validate_email) → Profile#update_application_information_web! → Account::Email.add_email(email, user_id:)',
    cases: 'M3PE-WRT-003, WRT-009 (malformed value stored as sent)',
  },
  {
    kind: 'WRITE',
    method: 'POST',
    path: '/V1/user/reset_profile',
    auth: 'user JWT',
    field: 'copies profiles.email_id to the new user (no PII write)',
    code: 'User#reset_profile → create_new_user_and_profile (copy_attributes)',
    cases: 'M3PE-WRT-007 (expected to fail: PII copy missing for the new user, M3PEQ-15)',
  },
  {
    kind: 'WRITE',
    method: 'POST',
    path: '/admin/update_profile (and /admin/approve_and_edit)',
    auth: 'CMS admin JWT + webcms',
    field: 'in: personal_email — ignored',
    code: 'Admin::UpdatedController#update_profile → AdminUser#update_profile_data → Profile#update_application_by_admin! (no email)',
    cases: 'M3PE-CMS-001 (no change)',
  },
  {
    kind: 'WRITE',
    method: 'POST',
    path: '/V1/user/edit (and /web/user/edit)',
    auth: 'user / web JWT',
    field: 'in: general_information.personal_email — ignored; out: own_detailed_v1',
    code: 'V1::UsersController#edit_profile → Profile#edit_profile_details (no email)',
    cases: 'M3PE-WRT-006 (V1 only, no change; /web/user/edit needs an approved profile)',
  },
  // ---- reads ----
  {
    kind: 'READ',
    method: 'GET',
    path: '/V1/users/:ref',
    auth: 'user JWT (own profile; :ref is not used)',
    field: 'out: general_information.personal_email',
    code: 'V1::UsersController#show → Profile#get_specific_user → own_detailed_v1 → own_general_information → fetch_email → Account::Email.fetch_for_user (ALLOW_PII_EMAIL_READ ? Pii::FieldStore.get_email : profile.email.name)',
    cases: 'M3PE-RD-001, RD-002, NEG-002',
  },
  {
    kind: 'READ',
    method: 'GET',
    path: '/admin/users/:ref',
    auth: 'CMS admin JWT + webcms',
    field: 'out: user.personal_email',
    code: 'Admin::PendingController#show → Profile.get_specific_user_for_admin → detailed_for_admin (fetch_email as personal_email)',
    cases: 'M3PE-CMS-002 (also the CMS-001 setup)',
  },
  {
    kind: 'READ',
    method: 'GET',
    path: '/admin/member/search',
    auth: 'CMS admin JWT + webcms',
    field: 'out: profile_list[].email (search by email uses the PII search)',
    code: 'Admin::MembersController#search → Profile.search_user_by_params → email: profile.fetch_email',
    cases: 'M3PE-CMS-003',
  },
  {
    kind: 'READ',
    method: 'GET',
    path: '/admin/member/fetch_complete_info',
    auth: 'CMS admin JWT + webcms',
    field: 'out: profile_data.personal_email',
    code: 'Admin::MembersController#fetch_complete_info → User.fetch_complete_details → admin_complete_details',
    cases: 'M3PE-CMS-004',
  },
  {
    kind: 'READ',
    method: 'GET',
    path: '/admin/members/download_profile_details',
    auth: 'CMS admin JWT + webcms',
    field: 'out: personal_email',
    code: 'Admin::MembersController#download_profile_details → Profile.fetch_profile_data_cms → create_profile_json_for_cyber_cell',
    cases: 'M3PE-CMS-005',
  },
  // ---- no email (exposure checks) ----
  {
    kind: 'NO EMAIL',
    method: 'GET',
    path: '/V1/users/fetch_own_info, /V1/users/fetch_settings',
    auth: 'user JWT',
    field: 'none (observed for fetch_own_info 2026-10-23; settings from code)',
    code: 'Account::Timer.fetch_own_info; Profile#settings',
    cases: 'M3PE-RD-003',
  },
  {
    kind: 'NO EMAIL',
    method: 'GET',
    path: '/V1/users/profile_info',
    auth: 'user JWT (another member)',
    field: 'none — personal_email is only in own / admin serializers',
    code: 'Profile#fetch_profile_info → profile_details',
    cases: 'M3PE-RD-004',
  },
  // ---- excluded ----
  {
    kind: 'EXCLUDED',
    method: 'POST',
    path: '/V1/users/about, update_interests(_v2), update_traits, mail_subscription, sms_subscription, update_settle_info, update_relationship_goal_info, update_philosophy_info, update_audio_prompt; /V1/images/edit_images; /V1/introduction/edit_icebreaker_v1; /web/users/about',
    auth: 'user / web JWT',
    field: 'out: user.general_information.personal_email (own_detailed_v1)',
    code: 'same serializer as GET /V1/users/:ref (own_detailed_v1)',
    cases: 'Excluded: same read path as M3PE-RD-001, and each one writes other profile data',
  },
  {
    kind: 'EXCLUDED',
    method: 'GET',
    path: '/web/users/show, /web/users/profile_info',
    auth: 'web JWT',
    field: 'own_profile_web has no personal_email (from code)',
    code: 'Web::UsersController (account_approved_or_deactivated)',
    cases: 'Excluded: needs an APPROVED profile; the suite’s accounts are fresh (pending)',
  },
  {
    kind: 'EXCLUDED',
    method: 'POST',
    path: '/V1/user/delete, /web/user/delete, /V1/users/delete_older_account, /V1/users/delete_current_account',
    auth: 'user / web JWT',
    field: 'read for the account-deleted mail (fetch_email)',
    code: 'User#delete_all_account_info → send_account_deleted_email (delayed job)',
    cases:
      'Excluded as cases; POST /V1/user/delete is only the pre-approved reset helper (test-domain addresses only)',
  },
  {
    kind: 'EXCLUDED',
    method: 'POST',
    path: '/V1/payment/get_cashfree_request_params, get_cashfree_web_request_params, get_payu_request_params, send_collect_request, get_payment_link; /V1/paint_bar_mixer/update_personal_details',
    auth: 'user JWT',
    field: 'customer email sent to the payment provider',
    code: 'Payment::Cashfree / PayU / Open APIs (profile.fetch_email)',
    cases: 'Excluded: real payment providers are never called (CLAUDE.md M2 rule)',
  },
  {
    kind: 'EXCLUDED',
    method: 'POST',
    path: '/V1/sessions/verify_number_login_v1, /V1/sessions/fetch_login_response, /V1/user/app_launch, /V1/images/upload_images_v2',
    auth: 'none / user JWT',
    field: 'only the email DOMAIN, for the banned-domain moderation check',
    code: 'send_for_aws_moderation → check_for_scammer_before_moderation! → fetch_email_domain',
    cases: 'Excluded: the email itself is not returned',
  },
  {
    kind: 'EXCLUDED',
    method: 'POST',
    path: '/users/send_misuse_email, /admin/reviews/save, /admin/reviews/update_multiple',
    auth: 'user / CMS admin',
    field: 'recipient of a warning mail',
    code: 'send_about_warning → fetch_email',
    cases: 'Excluded: sends mail',
  },
  {
    kind: 'EXCLUDED',
    method: 'GET',
    path: '/admin/members/download_account_data, /admin/stories, /admin/member/fetch_bait_profile_info, /admin/members/correct_profile_location, /bangalore745/irl, ActiveAdmin cyber_crime',
    auth: 'CMS admin / ActiveAdmin',
    field: 'personal_email in exports / lists',
    code: 'AccountDataExportWorker (async Sidekiq); admin_complete_details; ActiveAdmin pages',
    cases: 'Excluded: async export, writes (location), HTML admin pages, or the same serializer as CMS-004',
  },
  {
    kind: 'EXCLUDED',
    method: 'POST',
    path: '/V1/api/v1/pii-test, /read, /batch/read, /EMAIL/search',
    auth: 'TEST_TOKEN',
    field: 'the PII facade itself',
    code: 'PiiTestController → ProxyClient',
    cases: 'Covered by M1; /read is used here only to read the PII copy',
  },
];
