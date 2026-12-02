# M5 free text: APIs, tables and caches

This is the reference for the M5 PII free-text smoke suite (`m5-pii-freetext/`). It lists where each free-text value
is written, where it is read from, and which cache keys hold it. Unless a line says "observed", every fact comes from
the Aisle code (`aisle_new`, ref `origin/develop_new` @ `972fa06`) and is **from code: confirm with Dev**. Open points
are `M5FTQ-xx` in `scripts/m5ft-questions.ts` and on the workbook's "Dev Review - Questions" sheet.

## How a free-text value is stored

Each free-text column has a **plain** (legacy) column and an **encrypted** copy in the same row. Both are written on
every save while the field's write gate is on (`Pii::FreeTextStore.write`, called from the model's `before_validation`).

- **Encrypted copy:** a JSON envelope `{version: 1, free_text_key_id, nonce, ciphertext, auth_tag}`, with base64 values
  (`app/services/pii/free_text_encryption.rb`). Older envelopes may use `key_id` in place of `free_text_key_id`.
- **Cipher:** AES-256-GCM with a 12-byte nonce. The key is the 32-byte key named by `free_text_key_id`
  (`Pii::KeyManager`). QA reads that key with `POST /V1/api/v1/pii-test/free-text/keys/read {key_id}` (TEST_TOKEN).
- **AAD:** `JSON.generate` of `{data_category: "free_text", field, resource_type}` with the keys sorted, which gives
  compact JSON such as `{"data_category":"free_text","field":"account_story_about","resource_type":"account_story"}`.
  See `Pii::FreeTextStore#context` and `FreeTextEncryption#auth_data`.
- **Read path:** `Pii::FreeTextStore.read` returns the plain column when the read gate is off or the encrypted copy is
  blank. Otherwise it decrypts, going through the `pii:v1` cache (`decrypt_with_cache` → `FieldCache.fetch_resource_field`).
  A decrypt error falls back to the plain column.
- **Gates:** `Pii::Config.free_text_encryption_enabled?(field, mode:)` checks `PII_FREE_TEXT_READ_ENABLED` /
  `PII_FREE_TEXT_WRITE_ENABLED`, then `PII_FREE_TEXT_<FIELD>_READ_ENABLED` / `_WRITE_ENABLED`. It falls back to the
  legacy `PII_FREE_TEXT_ENCRYPTION_ENABLED` and `PII_FREE_TEXT_<FIELD>_ENABLED`. QA does not know the testa2 values
  (M5FTQ-03).

## Field map

| Data                  | Table (`db/schema.rb`) | Plain column       | Encrypted column                       | resource_type         | field                            | Model (code ref)                                                             |
| --------------------- | ---------------------- | ------------------ | -------------------------------------- | --------------------- | -------------------------------- | ---------------------------------------------------------------------------- |
| Bio ("about")         | `account_stories`      | `about` (text)     | `encrypted_free_text_about`            | `account_story`       | `account_story_about`            | `app/models/account/story.rb` (`free_text_about`, `encrypt_free_text_about`) |
| Icebreaker answer     | `intro_answers`        | `answer` (string)  | `encrypted_free_text_answer`           | `introduction_answer` | `introduction_answer_answer`     | `app/models/introduction/answer.rb` (`free_text_answer`)                     |
| Chat message          | `chat_messages`        | `content` (text)   | `encrypted_free_text_content`          | `chat_message`        | `chat_message_content`           | `app/models/chat/message.rb` (`free_text_content`)                           |
| Chat quoted message   | `chat_messages`        | `previous_message` | `encrypted_free_text_previous_message` | `chat_message`        | `chat_message_previous_message`  | `app/models/chat/message.rb` (`free_text_previous_message`)                  |
| Conversation last msg | `chat_conversations`   | `last_message`     | `encrypted_free_text_last_message`     | `chat_conversation`   | `chat_conversation_last_message` | `app/models/chat/conversation.rb` (`free_text_last_message`)                 |

`account_stories.user_id` is unique, so each user has one bio row. `chat_conversations` has no `user_id` column; its
members are in `chat_members (conversation_id, user_id)`.

## Redis keys

Plain text in these keys is by design (user decision, 2026-12-01).

| Key                                            | Holds                                                           | Code                                                                                                         |
| ---------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `AISLE_staging_profile_<ref>`                  | Profile cache JSON, including `story.about` and `icebreakers`   | `Cache::Key.profile_redis_key`, `Cache::DataStore.fill_profile_data`, `Profile#fill_cache!`                  |
| `AISLE_staging_conversation_<id>`              | Conversation cache JSON, including `message` (the last message) | `Chat::Conversation.create_cached_response` / `update_last_message_in_cache` (`RedisHelper` adds the prefix) |
| `pii:v1:<resource_type>:<resource_id>:<field>` | The decrypted value of one row's field                          | `Pii::FieldCache#resource_field_key` (no environment prefix)                                                 |

Examples are `pii:v1:account_story:<story id>:account_story_about` and
`pii:v1:chat_conversation:<conversation id>:chat_conversation_last_message`. A save calls `invalidate` on the row's
`pii:v1` key, but only when the row already has an id.

## Write APIs

| API                                                              | Auth                   | Writes                                                                                                  | Code path                                                                                                                         |
| ---------------------------------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `POST /V1/users/about {about}`                                   | user JWT               | `account_stories` (create / update / delete)                                                            | `V1::UsersController#about` → `Profile#update_about_section` → `Account::Story.add_story`; replies `{user: own_detailed_v1, ref}` |
| `POST /web/users/about {about}`                                  | web JWT                | same                                                                                                    | `Web::UsersController#about`                                                                                                      |
| `POST /V1/introduction/edit_icebreaker_v1 {question_id, answer}` | user JWT               | `intro_answers` (all of the user's rows deleted, then one created)                                      | `Introduction::Answer.edit_icebreaker_v1`; replies `{status, icebreakers, intro_questions, user, ref, …}`                         |
| `POST /V1/messages/send {ref, text, previous_message}`           | user JWT               | `chat_conversations.last_message` at once; `chat_messages` row via `ChatMessageWorker` (Sidekiq, async) | `Chat::Conversation.send_message`; replies `{status: true}`                                                                       |
| `POST /web/messages/send`                                        | web JWT                | same                                                                                                    | `Web::MessagesController#create` (replies with whatever `send_message` returns)                                                   |
| `POST /admin/update_profile` (full profile)                      | CMS admin JWT + webcms | bio (and the application fields, phone, icebreakers, photos, review state)                              | `Admin::UpdatedController` → `AdminUser#update_profile_data`; `about` is ignored for associate admins                             |

**Normalisation:**

- **Bio** (`Account::Story.trim_story!`): null bytes are removed, the text is trimmed, two or more newlines become one
  blank line, and runs of spaces become one space. A text with an HTML tag gives `nil`, and `add_story` then **deletes**
  the existing bio (M5FTQ-05). Saving the same text as the decrypted current bio does nothing (M5FTQ-06).
- **Icebreaker** (`trim_answer!`): null bytes are removed and the text is trimmed. HTML gives `nil`, so no row is created.
- **Chat:** null bytes are removed in `chat_messages`. `last_message` stores the raw `text`.

None of the three applies a server-side length limit. The 500 / 200 / 1,000-character limits are in the app.

## Read APIs

| API                                                               | Returns the text in                                                   | Code path                                                                                                                                               |
| ----------------------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /V1/users/profile_info?ref=<ref>` (and `/web/…`)             | `user.story.about`, `user.icebreakers[0].answer`                      | `Profile#fetch_profile_info` → `profile_details` (profile cache, or `fill_cache!` → `create_profile_response`)                                          |
| `POST /V1/chat/chat_messages {conversation_id, created_at, page}` | `[ {message_id, content, content_v1, message, previous_message, …} ]` | `Chat::Message.fetch_chat_messages`; `created_at` is the upper bound, `YYYY-MM-DDTHH:MM:SSZ`; 10 per page                                               |
| `GET /V1/list_connected_profiles?page=1&items_per_page=20`        | `conversations[].message` (+ `conversation_id`, `ref_id`)             | `all_active_conversations_v1` → `fetch_cached_conversations` (conversation cache, or `create_cached_response`); test users take another path (M5FTQ-13) |
| `GET /admin/users/:ref` (CMS)                                     | `user.about`, `user.icebreakers`                                      | `Admin::PendingController#show` → `Profile.get_specific_user_for_admin` (`detailed_for_admin`)                                                          |

`GET /V1/users/:ref` returns the **caller's own** profile (`users#show` → `current_profile.get_specific_user`), so it
cannot show another user's bio. Another user's bio is read with `profile_info?ref=`. The viewer may need the owner to
be approved and visible. Reviews `fetch_individual` lists only the moderation queue.

## Test proxy (TEST_TOKEN)

| API                                            | Observed                                                                                              |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `GET /V1/api/v1/pii-test/health/ready`         | 200, `status: true`, `data.status: "ready"` (observed 2026-09-29, M1)                                 |
| `POST /V1/api/v1/pii-test/free-text/keys`      | 201, `key_id` + 32-byte key, `Cache-Control: no-store` (observed 2026-10-01). Opt-in only.            |
| `POST /V1/api/v1/pii-test/free-text/keys/read` | 200 with the same key + no-store; 404 for an unknown id; 422 for `"not-a-uuid"` (observed 2026-10-01) |
| No Authorization                               | 401 (`authenticate_testing_token` → `head(:unauthorized)`, from code)                                 |

Key revocation and every promote route are out of scope. The suite never calls them, and self-test UT-M5FT-007 fails
if their paths appear in the suite's code.

## Connected pair

A `POST /V1/like_sent {ref: B}` followed by B `POST /V1/like_accept {ref: A}` creates the conversation by mutual like
(`UserLike.send_request_or_like` / `accept_request_or_like` → `like_user`; both calls send no `reply_message`). For
this to work:

- both accounts must be approved, with a mutual age fit;
- A needs likes left, unless A has a subscription.

If staging does not connect the pair, the CHT cases are Blocked (M5FTQ-11).

## How the suite checks it

- **WRITE:** save through the API. A read-only `SELECT` returns `plain == expected` as a boolean, plus the envelope.
  The envelope must be present and must differ from the one before the save. `keys/read` gets its key, and the copy is
  decrypted in memory and compared with the expected text.
- **READ (dummy):** save the real text, then set the plain column of that one row to `FT dummy plain`. This is the
  only DB write, it is allow-listed, and it runs only with `M5FT_DB_DUMMY_WRITE=true`. Then delete the old cache key
  and the `pii:v1` key(s), read through the API, and re-save. A read that returns the real text passes; a read that
  returns `FT dummy plain` fails because the read came from the plain column.
