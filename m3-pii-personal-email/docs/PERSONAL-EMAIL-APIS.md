# M3 personal email: APIs, stores and caches

This is the reference for the M3 PII personal-email smoke suite (`m3-pii-personal-email/`). It lists where the user's
personal email is written, where it is read from, and which cache keys hold it. Unless a line says "observed", every
fact comes from the Aisle code (`aisle_new`, ref `origin/develop_new` @ `972fa06`; `origin/saurabh/pii-changes` has the
same email code) and is **from code: confirm with Dev**. Open points are `M3PEQ-xx` in `scripts/m3pe-questions.ts` and
on the workbook's "Dev Review - Questions" sheet. The full API list (with exclusions) is the workbook's "APIs" sheet,
built from `scripts/m3pe-apis.data.ts`.

## Where the email lives

| Copy      | Store                                                                                                                                             | Code                                                                                                              |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Plain     | `aisleweb.account_emails` (`name` UNIQUE, `is_valid`, `encrypted_name` binary — no longer written). One row per address; `profiles.email_id` → it | `app/models/account/email.rb` (`add_email`, `create_entry`; `after_save :add_encrypted_email_data` commented out) |
| Protected | The PII service, field `EMAIL`, keyed by `user_id`                                                                                                | `Pii::FieldStore.set_email` / `get_email` (`app/services/pii/field_store.rb`)                                     |
| Cache     | `pii:v1:user:<user_id>:email` (plain value, TTL `Pii::Config.decrypted_cache_ttl`, no env prefix)                                                 | `Pii::FieldCache#user_field_key` (`field_cache.rb`), cache name `email` (`field_registry.rb`)                     |
| Old cache | `AISLE_staging_profile_<ref>` (profile cache) and `AISLE_staging_profile_submission_data_<user_id>` (submit payload, 7 days)                      | `Cache::Key.profile_redis_key` / `profile_submission_redis_key` (`app/models/cache/key.rb`)                       |

QA reads the protected copy through the M1 facade: `POST /V1/api/v1/pii-test/read {user_id, field_names: ["EMAIL"]}`
with the test token (`src/pii-reader.ts`).

## Write path

`Account::Email.add_email(email, user_id:)`:

1. returns when the email is blank; normalises with `to_s.strip` only (no lowercasing);
2. `write_pii_email_for_user` → `Pii::FieldStore.set_email` → `write`: when `ALLOW_PII_EMAIL_WRITE` (configuration
   constant, then ENV, default **true**) is on, `client.set_field` and then `FieldCache.write_user_field`; when off,
   the cache key is invalidated and nothing is written. A `Pii::Error` is only sent to Airbrake and logged — **the plain
   save still happens and the API answers 200**, so the PII copy is the real write check;
3. finds or creates the `account_emails` row by name and returns its id (stored in `profiles.email_id`).

Who calls it:

| API                                                          | Auth           | When the email is written                                                                                                |
| ------------------------------------------------------------ | -------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `POST /V1/user/submit_profile`                               | user JWT       | `User#submit_profile`: only when the profile is nil or `pending_not_verified` **and** `profiles.email_id` is NULL        |
| `POST /web/user/update`                                      | web JWT        | same method (`Web::SessionsController#update_profile`)                                                                   |
| `POST /V1/sessions/submit_profile_web`                       | user / web JWT | `User#submit_profile_web`: only when the user has no profile; **no** `validate_email`                                    |
| `POST /V1/user/reset_profile`                                | user JWT       | copies `profiles.email_id` to the new user; the PII copy for the new user id is **not** written (QA saw this on staging) |
| `POST /admin/update_profile`, `POST /admin/approve_and_edit` | CMS admin      | never: `update_application_by_admin!` ignores `personal_email`                                                           |
| `POST /V1/user/edit`, `POST /web/user/edit`                  | user / web JWT | never: `edit_profile_details` has no email                                                                               |

`Profile#update_email_address` and `Profile#correct_email!` also call the write, but nothing calls them. So **an email
can only be written once per user** (the first onboarding submit). The suite therefore resets an account
(`POST /V1/user/delete` as that user, then log in again → a fresh user id) before each write.

`User#validate_email` (app submit only) strips the value and replaces one that fails `EMAIL_REGEX_PATTERN` with
`HARDCODED_EMAIL` = `abc@gmail.com`, a real, deliverable address shared by every such profile (likely defect,
M3PEQ-08). M3PE-WRT-008 checks this with a non-deliverable malformed value (no `@`) on a dedicated throwaway account
(`M3PE_THROWAWAY_NUMBER`) that the suite never resets or deletes afterwards. `POST /V1/sessions/submit_profile_web` has
no validation at all and stores a malformed value as sent (M3PE-WRT-009, M3PEQ-16).

`POST /V1/user/reset_profile` needs a profile that is not banned / disabled and `last_reset` nil or older than 6 months
(else 406). It creates a NEW user (with `last_reset` = now) whose profile copies `email_id` (`copy_attributes` excludes
only `id`, `user_id`, `created_at`, `updated_at`, `ref`) and marks the old profile deleted — but never writes the PII
copy for the new user id (likely defect, M3PEQ-15; M3PE-WRT-007 is expected to fail).

## Read path

`Profile#fetch_email` → `Account::Email.fetch_for_user(user_id)`:

- `ALLOW_PII_EMAIL_READ` true (constant value `true` / `"true"`, default **false**) → `Pii::FieldStore.get_email`:
  `pii:v1:user:<user_id>:email` first, then the PII service (and the value is written back to that key);
- otherwise → `profiles.email.name` (the plain row).

| API                                           | Email in the reply                        | Code                                                                               |
| --------------------------------------------- | ----------------------------------------- | ---------------------------------------------------------------------------------- |
| `GET /V1/users/:ref` (own; `:ref` not used)   | `general_information.personal_email`      | `users#show` → `get_specific_user` → `own_detailed_v1` → `own_general_information` |
| Any V1 route answering `own_detailed_v1`      | `user.general_information.personal_email` | `about`, `update_interests`, `edit_images`, `edit_icebreaker_v1`, `user/edit` …    |
| `GET /admin/users/:ref`                       | `user.personal_email`                     | `Profile.get_specific_user_for_admin` → `detailed_for_admin`                       |
| `GET /admin/member/search`                    | `profile_list[].email`                    | `Admin::MembersController#search`                                                  |
| `GET /admin/member/fetch_complete_info`       | `profile_data.personal_email`             | `User.fetch_complete_details` → `admin_complete_details`                           |
| `GET /admin/members/download_profile_details` | `personal_email`                          | `Profile.fetch_profile_data_cms` → `create_profile_json_for_cyber_cell`            |
| `GET /admin/members/download_account_data`    | `account_information.personal_email`      | async (`Admin::AccountDataExportWorker`)                                           |

No email: `GET /V1/users/fetch_own_info` (observed 2026-10-23), `GET /V1/users/fetch_settings`, another member's
`GET /V1/users/profile_info`. Moderation (`fetch_email_domain`) and payment / mail routes read the email internally only.

## How the suite checks it

- **WRITE:** save a run-unique `qa-m3pe-<run>-<case>-<variant>@example.test` on a fresh account; then a read-only SELECT
  (`config/db-queries.json`) compares `account_emails.name` (via `profiles.email_id`) with it in SQL, and the facade
  read of the PII copy must equal it exactly.
- **READ (dummy):** precondition `ALLOW_PII_EMAIL_READ` true (read-only SELECT, else Blocked). Then
  `UPDATE account_emails SET name = 'qa-dummy-plain-…@example.test'` on the reader's single row (guarded:
  `src/db-dummy-writer.ts`), DELETE `pii:v1:user:<user_id>:email` and `AISLE_staging_profile_<ref>`, call the read API
  (real email = PASS, dummy = FAIL "read came from plain column"), then restore the row to the real email (guarded DB
  write — no API can change an email after onboarding) and clear the profile key.
- **Mail side effects:** the reset sends the account-deleted mail to the account's current address — the suite resets
  only when that address is on the test domain (or there is none). No mail call was found in `Profile` / the submit path (`mark_application_submitted!`) — from code, confirm with Dev.
