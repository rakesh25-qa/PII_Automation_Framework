/**
 * Test design of the M5 PII free-text smoke / sanity suite (M5FT-<AREA>-NNN), approved by the user on 2026-12-01.
 *
 * Expected results come only from staging observations ("observed …"), Dev’s lists, or the Aisle code
 * ("from code — confirm with Dev", aisle_new origin/develop_new 972fa06). Anything that cannot be established is
 * Blocked with an M5FTQ-xx question (m5ft-questions.ts). The workbook m5-pii-freetext/docs/m5ft-test-cases.xlsx is
 * built from this file (npm run m5ft:docs); every case has exactly one test per variant (self-test UT-M5FT-001).
 *
 * WRITE check (both copies, same save): (1) save via the real API; (2) read-only SELECT of that row: plain column ==
 * expected text (boolean), encrypted column present and changed by this save; (3) keys/read with the envelope’s
 * key_id and decrypt in memory == expected text exactly.
 * READ check (dummy proof, user-confirmed order): (1) save the real text via API; (2) DB UPDATE only the plain column of
 * that one row to "FT dummy plain"; (3) DELETE the old cache key and the pii:v1 key(s) via the admin Redis key API;
 * (4) call the read API: real text = PASS, "FT dummy plain" = FAIL (read came from plain column); (5) re-save the real
 * text via API to leave the account clean.
 */
export type FtStatus = 'Runnable' | 'Opt-in' | 'Blocked';
export type FtArea = 'KEY' | 'STY' | 'ICE' | 'CHT' | 'CMS';
/** One test per variant: app platforms (device-type header), the web JWT, the CMS admin, or a single TEST_TOKEN run. */
export type FtVariant = 'android' | 'ios' | 'web' | 'cms' | 'proxy';
export type FtCheck = 'WRITE' | 'READ (dummy)' | 'API' | 'REDIS' | 'DB + decrypt';

export interface M5ftCase {
  id: string;
  area: FtArea;
  name: string;
  /** "METHOD path" of every route the case calls (setup included). */
  apis: string[];
  auth: string;
  variants: FtVariant[];
  check: FtCheck;
  pre: string;
  steps: string[];
  expected: string;
  /** Where the expected result comes from. */
  source: string;
  status: FtStatus;
  /** Opt-in cases: the env flag that switches them on. */
  optIn?: { env: string; reason: string };
  /** Blocked cases: why (with its M5FTQ). */
  blockedReason?: string;
  /** Open points the case depends on (recorded on the test; they do not block a Runnable case). */
  questions: string[];
}

const CODE = 'aisle_new origin/develop_new 972fa06';
const FROM_CODE = `from code — confirm with Dev (${CODE})`;
const APP = ['android', 'ios'] as FtVariant[];
const OWNER = 'Owner: QA’s onboarded synthetic account (10 digits starting 1071, male preferred), OTP 1234.';
const PAIR =
  'Owner (A) and partner (B): onboarded, approved 1071 accounts with mutual age fit; connected by the suite’s setup (A POST /V1/like_sent {ref: B}; B POST /V1/like_accept {ref: A}, no reply_message).';
const WRITE =
  'WRITE check: SELECT the row (plain == expected, encrypted present and changed), keys/read, decrypt == expected.';
const DUMMY_Q = ['M5FTQ-03', 'M5FTQ-10'];

export const M5FT_CASES: M5ftCase[] = [
  // ---- KEY (TEST_TOKEN) ------------------------------------------------------------------------------------
  {
    id: 'M5FT-KEY-001',
    area: 'KEY',
    name: 'PII facade health is ready',
    apis: ['GET /V1/api/v1/pii-test/health/ready'],
    auth: 'TEST_TOKEN',
    variants: ['proxy'],
    check: 'API',
    pre: 'AISLE_TEST_TOKEN configured.',
    steps: ['GET /V1/api/v1/pii-test/health/ready with TEST_TOKEN'],
    expected: '200; status true, data.status "ready".',
    source: 'Observed on staging 2026-09-29 (M1 health case).',
    status: 'Runnable',
    questions: [],
  },
  {
    id: 'M5FT-KEY-002',
    area: 'KEY',
    name: 'Create a free-text key',
    apis: ['POST /V1/api/v1/pii-test/free-text/keys'],
    auth: 'TEST_TOKEN',
    variants: ['proxy'],
    check: 'API',
    pre: 'AISLE_TEST_TOKEN configured; M5FT_KEY_CREATE=true (a created key cannot be removed by this suite).',
    steps: ['POST …/free-text/keys {} with TEST_TOKEN', 'Check status, key_id, key length, Cache-Control'],
    expected:
      '201 with a key_id and a 32-byte key (base64); Cache-Control: no-store. The key is never printed.',
    source: 'Observed on staging 2026-10-01 (M1 AISLE-FT-001).',
    status: 'Opt-in',
    optIn: {
      env: 'M5FT_KEY_CREATE',
      reason: 'opt-in only — set M5FT_KEY_CREATE=true (keys cannot be revoked by this suite; M5FTQ-09)',
    },
    questions: ['M5FTQ-09'],
  },
  {
    id: 'M5FT-KEY-003',
    area: 'KEY',
    name: 'Read an existing free-text key',
    apis: [
      'POST /V1/users/about',
      'POST /V1/api/v1/pii-test/free-text/keys/read',
      'POST /V1/api/v1/pii-test/free-text/keys',
    ],
    auth: 'TEST_TOKEN (+ owner user JWT for the bio save)',
    variants: ['proxy'],
    check: 'API',
    pre: `AISLE_TEST_TOKEN configured. Key id choice: with M5FT_KEY_CREATE=true the key id of a key created in this test (create → read → same key); otherwise the free_text_key_id of the owner’s bio envelope (no key is created). ${OWNER} App DB reachable for the envelope.`,
    steps: [
      'Get a key id (created, or from the owner’s account_stories envelope after a bio save)',
      'POST …/free-text/keys/read {key_id} twice',
      'Compare the two keys (and the created one); check Cache-Control',
    ],
    expected:
      '200 with the same 32-byte key every time (equal to the created key when one was created); Cache-Control: no-store.',
    source: 'Observed on staging 2026-10-01 (M1 AISLE-FT-002).',
    status: 'Runnable',
    questions: [],
  },
  {
    id: 'M5FT-KEY-004',
    area: 'KEY',
    name: 'Read an unknown key id',
    apis: ['POST /V1/api/v1/pii-test/free-text/keys/read'],
    auth: 'TEST_TOKEN',
    variants: ['proxy'],
    check: 'API',
    pre: 'AISLE_TEST_TOKEN configured.',
    steps: ['POST …/keys/read {key_id: <random UUID>}'],
    expected: '404 (key not found); no key in the reply.',
    source: 'Observed on staging 2026-10-01 (M1 AISLE-FT-003).',
    status: 'Runnable',
    questions: [],
  },
  {
    id: 'M5FT-KEY-005',
    area: 'KEY',
    name: 'Read with a malformed key id',
    apis: ['POST /V1/api/v1/pii-test/free-text/keys/read'],
    auth: 'TEST_TOKEN',
    variants: ['proxy'],
    check: 'API',
    pre: 'AISLE_TEST_TOKEN configured.',
    steps: ['POST …/keys/read {key_id: "not-a-uuid"}'],
    expected: '422 naming key_id; no key in the reply.',
    source: 'Observed on staging 2026-10-01 (M1 AISLE-FT-006).',
    status: 'Runnable',
    questions: [],
  },
  {
    id: 'M5FT-KEY-006',
    area: 'KEY',
    name: 'Read a key without Authorization',
    apis: ['POST /V1/api/v1/pii-test/free-text/keys/read'],
    auth: 'none',
    variants: ['proxy'],
    check: 'API',
    pre: '—',
    steps: ['POST …/keys/read {key_id: <random UUID>} with no Authorization header'],
    expected: '401; no key in the reply.',
    source: `V1::ApiController#authenticate_testing_token → head(:unauthorized) — ${FROM_CODE}.`,
    status: 'Runnable',
    questions: [],
  },
  // ---- STORY (bio) -----------------------------------------------------------------------------------------
  {
    id: 'M5FT-STY-001',
    area: 'STY',
    name: 'Save a bio — both copies written',
    apis: ['POST /V1/users/about', 'POST /V1/api/v1/pii-test/free-text/keys/read'],
    auth: 'user JWT',
    variants: APP,
    check: 'WRITE',
    pre: OWNER,
    steps: [
      'POST /V1/users/about {about: <letters-only text>}',
      'Check 200 {user, ref}: user.about and user.story.about = expected text',
      WRITE,
    ],
    expected:
      '200 {user, ref}; user.about = user.story.about = expected text (trimmed, spaces collapsed). account_stories.about = expected text; encrypted_free_text_about present, changed by this save, decrypts to the expected text exactly.',
    source: `Staging 2026-12-01 (QA, bio saved through the app) + ${FROM_CODE}: Account::Story add_story / trim_story!, Pii::FreeTextStore.write.`,
    status: 'Runnable',
    questions: ['M5FTQ-03'],
  },
  {
    id: 'M5FT-STY-002',
    area: 'STY',
    name: 'Save a bio from web — both copies written',
    apis: [
      'POST /V1/sessions/verify_number_login_v1',
      'POST /web/users/about',
      'POST /V1/api/v1/pii-test/free-text/keys/read',
    ],
    auth: 'web JWT',
    variants: ['web'],
    check: 'WRITE',
    pre: `${OWNER} Web JWT from verify_number_login_v1 with device-type web (M5FTQ-02).`,
    steps: ['POST /web/users/about {about} with the web JWT', 'Check 200 {user, ref}', WRITE],
    expected: 'Same as M5FT-STY-001.',
    source: `Dev free-text list 2026-10-23 (m2/docs/free-text-apis.md) + ${FROM_CODE}: Web::UsersController#about.`,
    status: 'Runnable',
    questions: ['M5FTQ-02', 'M5FTQ-03'],
  },
  {
    id: 'M5FT-STY-003',
    area: 'STY',
    name: 'Owner reads own bio from the encrypted copy',
    apis: [
      'POST /V1/users/about',
      'GET /V1/users/profile_info',
      'GET /web/users/profile_info',
      'DELETE /admin/redis-keys',
    ],
    auth: 'user JWT / web JWT; CMS admin JWT for Redis',
    variants: ['android', 'web'],
    check: 'READ (dummy)',
    pre: `${OWNER} M5FT_DB_DUMMY_WRITE=true; CMS admin (M2FN_CMS_ADMIN_*).`,
    steps: [
      'Save the real bio (POST /V1/users/about)',
      'UPDATE account_stories.about of that row := "FT dummy plain"',
      'DELETE AISLE_staging_profile_<ref> and pii:v1:account_story:<id>:account_story_about',
      'GET /V1/users/profile_info?ref=<own ref> ([web]: GET /web/users/profile_info?ref=…) → user.story.about (and user.about when present)',
      'Re-save the real bio',
    ],
    expected: 'The read returns the real text (PASS); "FT dummy plain" = FAIL (read came from plain column).',
    source: `${FROM_CODE}: Profile#fetch_profile_info → profile_details (profile cache) → Account::Story.fetch_story_hash → free_text_about. Method: user-confirmed dummy check (2026-11-30).`,
    status: 'Runnable',
    questions: [...DUMMY_Q, 'M5FTQ-02', 'M5FTQ-06'],
  },
  {
    id: 'M5FT-STY-004',
    area: 'STY',
    name: 'Another user reads the bio from the encrypted copy',
    apis: ['POST /V1/users/about', 'GET /V1/users/profile_info', 'DELETE /admin/redis-keys'],
    auth: 'viewer user JWT; CMS admin JWT for Redis',
    variants: ['android'],
    check: 'READ (dummy)',
    pre: `${OWNER} Viewer: a second onboarded 1071 account (M5FT_VIEWER_NUMBER). The viewer may need the owner approved / visible. M5FT_DB_DUMMY_WRITE=true.`,
    steps: [
      'Owner saves the real bio',
      'UPDATE account_stories.about := "FT dummy plain"',
      'DELETE AISLE_staging_profile_<owner ref> and pii:v1:account_story:<id>:account_story_about',
      'Viewer: GET /V1/users/profile_info?ref=<owner ref> (NOT /V1/users/:ref — that returns the caller’s own profile) → user.story.about',
      'Owner re-saves the real bio',
    ],
    expected: 'The viewer sees the real text (PASS); "FT dummy plain" = FAIL (read came from plain column).',
    source: `${FROM_CODE}: Profile#fetch_profile_info (other profile branch) → profile_details. Method: user-confirmed dummy check.`,
    status: 'Runnable',
    questions: [...DUMMY_Q, 'M5FTQ-01'],
  },
  {
    id: 'M5FT-STY-005',
    area: 'STY',
    name: 'Redis PII key holds the bio after save and read',
    apis: [
      'POST /V1/users/about',
      'GET /V1/users/profile_info',
      'GET /admin/redis-keys',
      'DELETE /admin/redis-keys',
    ],
    auth: 'user JWT; CMS admin JWT for Redis',
    variants: ['android'],
    check: 'REDIS',
    pre: `${OWNER} CMS admin (M2FN_CMS_ADMIN_*).`,
    steps: [
      'Save the bio; DELETE AISLE_staging_profile_<ref> so the next read decrypts',
      'GET /V1/users/profile_info?ref=<own ref>',
      'GET pii:v1:account_story:<story id>:account_story_about',
    ],
    expected: 'The Redis value equals the saved text (plain text in Redis is by design).',
    source: `${FROM_CODE}: Pii::FieldCache.fetch_resource_field (decrypt_with_cache). User decision 2026-12-01: plain text in Redis is by design.`,
    status: 'Runnable',
    questions: ['M5FTQ-03'],
  },
  {
    id: 'M5FT-STY-006',
    area: 'STY',
    name: 'Save a bio without a token',
    apis: ['POST /V1/users/about'],
    auth: 'none',
    variants: ['android'],
    check: 'API',
    pre: '—',
    steps: ['POST /V1/users/about {about} with no Authorization header'],
    expected: '401 {unauthorized_request}.',
    source:
      'Observed on staging 2026-10-23 for the other free-text user routes (m2/docs/free-text-apis.md); same authenticate_token before_action — from code.',
    status: 'Runnable',
    questions: [],
  },
  {
    id: 'M5FT-STY-007',
    area: 'STY',
    name: 'Save a 501-character bio — saved in full',
    apis: ['POST /V1/users/about', 'POST /V1/api/v1/pii-test/free-text/keys/read'],
    auth: 'user JWT',
    variants: APP,
    check: 'WRITE',
    pre: OWNER,
    steps: ['POST /V1/users/about with a 501-character letters-only text', 'Check 200', WRITE],
    expected:
      'Saved in full: no server limit (the 500-character limit is the app’s), account_stories.about is text. Plain and decrypted copies = the 501 characters.',
    source: `${FROM_CODE}: db/schema.rb account_stories.about text; no length validation in Account::Story.`,
    status: 'Runnable',
    questions: ['M5FTQ-03'],
  },
  // ---- ICEBREAKER ------------------------------------------------------------------------------------------
  {
    id: 'M5FT-ICE-001',
    area: 'ICE',
    name: 'Save an icebreaker answer — both copies written',
    apis: [
      'GET /V1/introduction',
      'POST /V1/introduction/edit_icebreaker_v1',
      'POST /V1/api/v1/pii-test/free-text/keys/read',
    ],
    auth: 'user JWT',
    variants: APP,
    check: 'WRITE',
    pre: OWNER,
    steps: [
      'GET /V1/introduction → intro_questions[0].question_id',
      'POST /V1/introduction/edit_icebreaker_v1 {question_id, answer}',
      'Check 200 {status: true, icebreakers, user, ref}; icebreakers[0].answer = text',
      WRITE.replace('the row', 'the intro_answers row'),
    ],
    expected:
      '200 {status: true, icebreakers, user, ref}; intro_answers.answer = text (trimmed); encrypted_free_text_answer present, new, decrypts to the text.',
    source: `${FROM_CODE}: V1::IntroductionController#edit_icebreaker_v1, Introduction::Answer (resource_type introduction_answer, field introduction_answer_answer).`,
    status: 'Runnable',
    questions: ['M5FTQ-03'],
  },
  {
    id: 'M5FT-ICE-002',
    area: 'ICE',
    name: 'Save a 201-character icebreaker answer — saved in full',
    apis: [
      'GET /V1/introduction',
      'POST /V1/introduction/edit_icebreaker_v1',
      'POST /V1/api/v1/pii-test/free-text/keys/read',
    ],
    auth: 'user JWT',
    variants: APP,
    check: 'WRITE',
    pre: OWNER,
    steps: ['Save a 201-character letters-only answer', 'Check 200', WRITE],
    expected:
      'Saved in full (the 200-character limit is the app’s); plain and decrypted copies = the 201 characters.',
    source: `${FROM_CODE}: intro_answers.answer is a string column without limit; no length validation in Introduction::Answer.`,
    status: 'Runnable',
    questions: ['M5FTQ-03'],
  },
  {
    id: 'M5FT-ICE-003',
    area: 'ICE',
    name: 'Owner reads the icebreaker from the encrypted copy',
    apis: [
      'POST /V1/introduction/edit_icebreaker_v1',
      'GET /V1/users/profile_info',
      'DELETE /admin/redis-keys',
    ],
    auth: 'user JWT; CMS admin JWT for Redis',
    variants: ['android'],
    check: 'READ (dummy)',
    pre: `${OWNER} M5FT_DB_DUMMY_WRITE=true; CMS admin.`,
    steps: [
      'Save the real answer',
      'UPDATE intro_answers.answer := "FT dummy plain"',
      'DELETE AISLE_staging_profile_<ref> and pii:v1:introduction_answer:<id>:introduction_answer_answer',
      'GET /V1/users/profile_info?ref=<own ref> → user.icebreakers[0].answer',
      'Re-save the real answer',
    ],
    expected:
      'The read returns the real answer (PASS); "FT dummy plain" = FAIL (read came from plain column).',
    source: `${FROM_CODE}: create_profile_response icebreakers → Introduction::Answer.fetch_user_selected → free_text_answer.`,
    status: 'Runnable',
    questions: DUMMY_Q,
  },
  // ---- CHAT ------------------------------------------------------------------------------------------------
  {
    id: 'M5FT-CHT-001',
    area: 'CHT',
    name: 'Send a chat message with a quote — both copies written',
    apis: [
      'POST /V1/like_sent',
      'POST /V1/like_accept',
      'GET /V1/list_connected_profiles',
      'POST /V1/messages/send',
      'POST /V1/api/v1/pii-test/free-text/keys/read',
    ],
    auth: 'user JWT (A, B)',
    variants: APP,
    check: 'WRITE',
    pre: PAIR,
    steps: [
      'Connect the pair (setup) and find the conversation id',
      'A: POST /V1/messages/send {ref: B, text, previous_message}',
      'Poll (≤ 30 s) the newest chat_messages row of A in that conversation',
      'WRITE check on content and previous_message (both encrypted columns decrypt to the typed texts)',
    ],
    expected:
      '{status: true}; chat_messages.content = text, previous_message = quote; encrypted_free_text_content / _previous_message present, new, decrypt to text / quote.',
    source: `${FROM_CODE}: Chat::Conversation.send_message → ChatMessageWorker → Chat::Message.create_msg_entry_no_push; encrypt_free_text_fields.`,
    status: 'Runnable',
    questions: ['M5FTQ-03', 'M5FTQ-11', 'M5FTQ-12'],
  },
  {
    id: 'M5FT-CHT-002',
    area: 'CHT',
    name: 'Conversation last message — both copies written',
    apis: ['POST /V1/messages/send', 'POST /V1/api/v1/pii-test/free-text/keys/read'],
    auth: 'user JWT (A)',
    variants: APP,
    check: 'DB + decrypt',
    pre: PAIR,
    steps: [
      'A sends a message',
      'SELECT chat_conversations row of the pair: last_message = text',
      'encrypted_free_text_last_message present, changed, decrypts to the text',
    ],
    expected: 'last_message = text; the encrypted copy decrypts to the text exactly.',
    source: `${FROM_CODE}: Chat::Conversation#update_message_sent_info, encrypt_free_text_last_message (resource_type chat_conversation, field chat_conversation_last_message).`,
    status: 'Runnable',
    questions: ['M5FTQ-03', 'M5FTQ-11'],
  },
  {
    id: 'M5FT-CHT-003',
    area: 'CHT',
    name: 'Receiver reads the chat message from the encrypted copy',
    apis: ['POST /V1/messages/send', 'POST /V1/chat/chat_messages', 'DELETE /admin/redis-keys'],
    auth: 'user JWT (A sends, B reads); CMS admin JWT for Redis',
    variants: ['android'],
    check: 'READ (dummy)',
    pre: `${PAIR} M5FT_DB_DUMMY_WRITE=true; CMS admin.`,
    steps: [
      'A sends text + quote; wait for the chat_messages row',
      'UPDATE chat_messages.content and .previous_message of that row := "FT dummy plain"',
      'DELETE AISLE_staging_conversation_<id>, pii:v1:chat_message:<id>:chat_message_content and …:chat_message_previous_message',
      'B: POST /V1/chat/chat_messages {conversation_id, created_at: now + 1 min, page: 1} → the message by message_id: content (content_v1, message) and previous_message',
      'A re-sends the text (a new row; the dummy row stays — chat history cannot be edited by API)',
    ],
    expected:
      'content and previous_message are the real texts (PASS); "FT dummy plain" = FAIL (read came from plain column). Field names to confirm on the first staging run.',
    source: `${FROM_CODE}: Chat::Message.fetch_chat_messages → free_text_content / free_text_previous_message.`,
    status: 'Runnable',
    questions: [...DUMMY_Q, 'M5FTQ-04', 'M5FTQ-11', 'M5FTQ-12'],
  },
  {
    id: 'M5FT-CHT-004',
    area: 'CHT',
    name: 'Connection list preview from the encrypted copy',
    apis: ['POST /V1/messages/send', 'GET /V1/list_connected_profiles', 'DELETE /admin/redis-keys'],
    auth: 'user JWT (A sends, B reads); CMS admin JWT for Redis',
    variants: ['android'],
    check: 'READ (dummy)',
    pre: `${PAIR} M5FT_DB_DUMMY_WRITE=true; CMS admin.`,
    steps: [
      'A sends the text',
      'UPDATE chat_conversations.last_message := "FT dummy plain"',
      'DELETE AISLE_staging_conversation_<id> and pii:v1:chat_conversation:<id>:chat_conversation_last_message',
      'B: GET /V1/list_connected_profiles?page=1&items_per_page=20 → conversations[conversation_id].message',
      'A re-sends the text',
    ],
    expected:
      'The preview is the real text (PASS); "FT dummy plain" = FAIL (read came from plain column). Field names to confirm on the first staging run.',
    source: `${FROM_CODE}: all_active_conversations_v1 → fetch_cached_conversations → create_cached_response (message: conv.free_text_last_message).`,
    status: 'Runnable',
    questions: [...DUMMY_Q, 'M5FTQ-04', 'M5FTQ-11', 'M5FTQ-13'],
  },
  {
    id: 'M5FT-CHT-005',
    area: 'CHT',
    name: 'Chat routes without a token',
    apis: ['POST /V1/messages/send', 'POST /V1/chat/chat_messages', 'GET /V1/list_connected_profiles'],
    auth: 'none',
    variants: ['android'],
    check: 'API',
    pre: '—',
    steps: ['Call each route with no Authorization header'],
    expected: '401 {unauthorized_request} for each.',
    source: 'Observed on staging 2026-10-23 (m2/docs/free-text-apis.md).',
    status: 'Runnable',
    questions: [],
  },
  {
    id: 'M5FT-CHT-006',
    area: 'CHT',
    name: 'Send a chat message from web — both copies written',
    apis: [
      'POST /V1/sessions/verify_number_login_v1',
      'POST /web/messages/send',
      'POST /V1/api/v1/pii-test/free-text/keys/read',
    ],
    auth: 'web JWT (A)',
    variants: ['web'],
    check: 'WRITE',
    pre: `${PAIR} Web JWT for A (M5FTQ-02).`,
    steps: [
      'A (web JWT): POST /web/messages/send {ref: B, text, previous_message}',
      'Poll the chat_messages row',
      'WRITE check on content and previous_message',
    ],
    expected: 'Same as M5FT-CHT-001.',
    source: `${FROM_CODE}: Web::MessagesController#create → Chat::Conversation.send_message.`,
    status: 'Runnable',
    questions: ['M5FTQ-02', 'M5FTQ-03', 'M5FTQ-11', 'M5FTQ-12'],
  },
  // ---- CMS -------------------------------------------------------------------------------------------------
  {
    id: 'M5FT-CMS-001',
    area: 'CMS',
    name: 'CMS admin edits the bio — both copies written',
    apis: [
      'GET /admin/users/:ref',
      'POST /admin/update_profile',
      'POST /V1/api/v1/pii-test/free-text/keys/read',
    ],
    auth: 'CMS admin JWT + webcms',
    variants: ['cms'],
    check: 'WRITE',
    pre: `${OWNER} QA’s non-associate CMS admin (M2FN_CMS_ADMIN_*, M5FTQ-07).`,
    steps: [
      'GET /admin/users/<owner ref> → user (the full profile)',
      'POST /admin/update_profile with that full profile, ref, and only about changed (never a partial body)',
      'Check 200 {status: true}',
      WRITE,
    ],
    expected: '{status: true}; account_stories.about = text; the encrypted copy decrypts to the text.',
    source: `${FROM_CODE}: Admin::UpdatedController#update_profile → AdminUser#update_profile_data → Account::Story.add_story.`,
    status: 'Runnable',
    questions: ['M5FTQ-03', 'M5FTQ-07', 'M5FTQ-08'],
  },
  {
    id: 'M5FT-CMS-002',
    area: 'CMS',
    name: 'CMS member view shows the bio from the encrypted copy',
    apis: ['POST /V1/users/about', 'GET /admin/users/:ref', 'DELETE /admin/redis-keys'],
    auth: 'user JWT (save); CMS admin JWT + webcms',
    variants: ['cms'],
    check: 'READ (dummy)',
    pre: `${OWNER} M5FT_DB_DUMMY_WRITE=true; CMS admin.`,
    steps: [
      'Owner saves the real bio',
      'UPDATE account_stories.about := "FT dummy plain"',
      'DELETE AISLE_staging_profile_<ref> and pii:v1:account_story:<id>:account_story_about',
      'GET /admin/users/<ref> → user.about (NOT reviews/fetch_individual — that only lists the moderation queue)',
      'Re-save the real bio',
    ],
    expected: 'user.about is the real text (PASS); "FT dummy plain" = FAIL (read came from plain column).',
    source: `${FROM_CODE}: Admin::PendingController#show → get_specific_user_for_admin (detailed_for_admin: fetch_my_story as about).`,
    status: 'Runnable',
    questions: DUMMY_Q,
  },
];

export const caseById = (id: string): M5ftCase => {
  const c = M5FT_CASES.find((x) => x.id === id);
  if (!c) throw new Error(`Unknown M5FT case ${id}`);
  return c;
};

/** Test title of one variant: "<id> <name>" plus " [variant]" when the case has more than one. */
export const titleOf = (c: M5ftCase, v: FtVariant) =>
  `${c.id} ${c.name}${c.variants.length > 1 ? ` [${v}]` : ''}`;
export const allTitles = () => M5FT_CASES.flatMap((c) => c.variants.map((v) => titleOf(c, v)));
