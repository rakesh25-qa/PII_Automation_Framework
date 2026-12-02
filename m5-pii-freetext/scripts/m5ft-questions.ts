/**
 * Open points of the M5 PII free-text smoke suite (M5FTQ-xx), shown on the workbook’s "Dev Review - Questions" sheet
 * (npm run m5ft:docs). A case that cannot be established is Blocked with the question that would unblock it — never
 * guessed. Code-derived facts cite aisle_new origin/develop_new 972fa06 and are "from code — confirm with Dev".
 */
export type M5ftQuestionKind =
  'Access / environment' | 'Contract / expected behaviour' | 'Possible defect — confirm';

export interface M5ftQuestion {
  id: string;
  topic: string;
  question: string;
  why: string;
  evidence: string;
  kind: M5ftQuestionKind;
  /** Answer received (kept for traceability; no longer open). */
  answer?: { text: string; by: string; on: string };
}

const CODE = 'aisle_new origin/develop_new 972fa06';

export const M5FT_QUESTIONS: M5ftQuestion[] = [
  {
    id: 'M5FTQ-01',
    topic: 'Onboarded 1071 test accounts',
    question:
      'Which onboarded, approved synthetic accounts (10 digits starting 1071) may the suite use as owner (male), viewer and chat partner (female) on testa2?',
    why: 'Every free-text route needs an onboarded profile (account_exists, account_not_image_inappropriate). A new login creates an account without a profile, and a reset (POST /V1/user/delete + login) also leaves it un-onboarded — so the suite does not create or reset accounts itself.',
    evidence:
      'V1::UsersController / IntroductionController / MessagesController before_actions (' +
      CODE +
      '). Set M5FT_OWNER_NUMBER, M5FT_VIEWER_NUMBER, M5FT_PARTNER_NUMBER; a case whose account is missing is Blocked at run time.',
    kind: 'Access / environment',
  },
  {
    id: 'M5FTQ-02',
    topic: 'Web JWT for /web routes',
    question:
      'Does verify_number_login_v1 with device-type "web" issue a web JWT (ptfrm "web") for a 1071 account on testa2, without touching its app session?',
    why: 'M5FT-STY-002 and M5FT-CHT-006 (and the /web read of M5FT-STY-003) need a web JWT.',
    evidence: `From code (${CODE}; user.rb create_login_web_response, authenticatable.rb) — same flow as m2/src/auth/session.ts webToken. If staging issues none, the case is Blocked at run time with this question.`,
    kind: 'Contract / expected behaviour',
  },
  {
    id: 'M5FTQ-03',
    topic: 'Free-text read / write gates on testa2',
    question:
      'Are the free-text gates ON on testa2 for every field the suite covers (PII_FREE_TEXT_READ_ENABLED / _WRITE_ENABLED and PII_FREE_TEXT_<FIELD>_READ_ENABLED / _WRITE_ENABLED for account_story_about, introduction_answer_answer, chat_message_content, chat_message_previous_message, chat_conversation_last_message)?',
    why: 'With a write gate off the encrypted column is cleared (WRITE check fails); with a read gate off the read comes from the plain column (READ dummy check returns the dummy). Either would be configuration, not a defect.',
    evidence: `Pii::Config.free_text_encryption_enabled? and Pii::FreeTextStore.read / write (${CODE}).`,
    kind: 'Access / environment',
  },
  {
    id: 'M5FTQ-04',
    topic: 'Chat read field names',
    question:
      'Confirm the reply fields that carry chat free text: POST /V1/chat/chat_messages → [{message_id, content, content_v1, message, previous_message, …}], GET /V1/list_connected_profiles → conversations[].message (last message) with conversations[].conversation_id.',
    why: 'M5FT-CHT-003 / CHT-004 assert on these fields; they come from code and are to be confirmed on the first staging run.',
    evidence: `Chat::Message.fetch_chat_messages, Chat::Conversation.create_cached_response / create_response_data (${CODE}). A custom profile-state message can replace conversations[].message.`,
    kind: 'Contract / expected behaviour',
  },
  {
    id: 'M5FTQ-05',
    topic: 'Bio with HTML deletes the existing bio',
    question:
      'Account::Story.trim_story! returns nil for text with an HTML tag, and add_story then DELETES the existing story (about.present? is false) instead of keeping the old text. Is that intended?',
    why: 'The expected behaviour "HTML rejected, old text kept" does not match the code. The suite never sends HTML (test-text rules); this is recorded for Dev.',
    evidence: `app/models/account/story.rb add_story / trim_story! (${CODE}).`,
    kind: 'Possible defect — confirm',
  },
  {
    id: 'M5FTQ-06',
    topic: 'Bio re-save of the same text is a no-op',
    question:
      'add_story returns early when the decrypted current bio equals the new text (has_same_about?), so re-saving the same bio does not rewrite the plain column. Intended?',
    why: 'After the READ dummy check the plain column holds "FT dummy plain" while the encrypted copy still holds the real text, so re-saving the real text changes nothing. The suite then saves a distinct restore text ("… restore") so both columns hold real text again.',
    evidence: `app/models/account/story.rb add_story / has_same_about? (${CODE}).`,
    kind: 'Contract / expected behaviour',
  },
  {
    id: 'M5FTQ-07',
    topic: 'CMS admin access level for bio edits',
    question:
      'Is QA’s CMS admin (M2FN_CMS_ADMIN_*) a non-associate admin on testa2? update_profile_data ignores about (and phone / icebreakers) for associate-level admins.',
    why: 'M5FT-CMS-001 needs a non-associate admin; with an associate the bio is silently not saved.',
    evidence: `AdminUser#update_profile_data (Admin::AccessLevel.is_associate_level_access?) (${CODE}).`,
    kind: 'Access / environment',
  },
  {
    id: 'M5FTQ-08',
    topic: 'Side effects of POST /admin/update_profile on a suite account',
    question:
      'update_profile_data also re-applies the application fields, the phone number (phone_code_id + fetch_only_number), the icebreakers (when the key is sent), 2–4 photos, and marks the profile review_passed. With the full profile from GET /admin/users/:ref and only about changed, is this safe on a synthetic account?',
    why: 'A partial body would blank fields; the suite always sends the full profile it just read.',
    evidence: `AdminUser#update_profile_data, Profile.get_specific_user_for_admin (detailed_for_admin) (${CODE}).`,
    kind: 'Contract / expected behaviour',
  },
  {
    id: 'M5FTQ-09',
    topic: 'Creating free-text keys on testa2',
    question:
      'May QA create free-text keys on testa2? The suite does not revoke keys (out of scope), so a created key stays.',
    why: 'M5FT-KEY-002 is opt-in (M5FT_KEY_CREATE=true) until this is agreed.',
    evidence:
      'Seen on staging 2026-10-01 (M1 AISLE-FT-001): 201 with key_id + 32-byte key, Cache-Control no-store.',
    kind: 'Access / environment',
  },
  {
    id: 'M5FTQ-10',
    topic: 'DB login for the dummy write',
    question:
      'Which DB login may run the single allow-listed UPDATE of the READ cases (plain column of one suite row → "FT dummy plain") on aisleweb? QA’s DB_* login is read only.',
    why: 'The READ cases (STY-003, STY-004, ICE-003, CHT-003, CHT-004, CMS-002) need it; without M5FT_DB_DUMMY_WRITE=true they are Blocked.',
    evidence:
      'User-confirmed read method (2026-11-30): dummy in the plain column + clear both Redis keys + read.',
    kind: 'Access / environment',
  },
  {
    id: 'M5FTQ-11',
    topic: 'Connected pair by mutual like',
    question:
      'Does A POST /V1/like_sent {ref: B} + B POST /V1/like_accept {ref: A} (no reply_message) create a full connection between two suite accounts on testa2? Both must be approved, mutual age fit, and A needs likes left (no subscription).',
    why: 'Every CHT case needs the pair’s conversation; if setup fails the CHT cases are Blocked with this question.',
    evidence: `UserLike.send_request_or_like / accept_request_or_like → like_user (${CODE}).`,
    kind: 'Contract / expected behaviour',
  },
  {
    id: 'M5FTQ-12',
    topic: 'Chat rows are written by a background job',
    question:
      'POST /V1/messages/send updates chat_conversations at once but writes chat_messages in ChatMessageWorker (Sidekiq, queue chat). Is that queue running on testa2, and is 30 s enough?',
    why: 'M5FT-CHT-001 polls the chat_messages row for up to 30 s; a stopped queue would look like a missing write.',
    evidence: `Chat::Conversation.send_message, ChatMessageWorker, Chat::Message.create_msg_entry_no_push (${CODE}).`,
    kind: 'Contract / expected behaviour',
  },
  {
    id: 'M5FTQ-13',
    topic: 'list_connected_profiles path for test users',
    question:
      'all_active_conversations_v1 takes a different path for profile.is_test_user?. Are 1071 accounts test users, and does that path still return conversations[].message from the conversation cache?',
    why: 'M5FT-CHT-004 reads the last-message preview from this route.',
    evidence: `Chat::Conversation.all_active_conversations_v1 (${CODE}).`,
    kind: 'Contract / expected behaviour',
  },
];

export const M5FT_OPEN = new Set(M5FT_QUESTIONS.filter((q) => !q.answer).map((q) => q.id));
export const questionById = (id: string) => M5FT_QUESTIONS.find((q) => q.id === id);
