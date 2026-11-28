import type { TestCaseCatalog } from './types';

export const NORMALIZATION_CASES: TestCaseCatalog = {
  'AISLE-NRM-001': {
    what: 'Saves a fake name twice, for two new fake users: once with one space before it and once with one space after it. Reads each back.',
    why: 'People often type a stray space before or after their name. Removing it keeps names tidy and lets an exact search find the person.',
    steps: [
      'Save the fake name with one space before it for a new fake user',
      'Save it with one space after it for another new fake user',
      'Read both names back',
    ],
    expected:
      'Both saves succeed (201 Created). Both reads (200 OK) return the name without the extra space; capital letters are kept exactly as typed. Seen on staging on 2026-11-26 and 2026-11-27.',
    request:
      'POST /api/v1/pii-test {"user_id":"<new fake user>","field":"NAME","value":" Qa<letters>"} and {"value":"Qa<letters> "} · POST /api/v1/pii-test/read {"user_id":"<same user>","field_names":["NAME"]}',
    validation: ['Both saves succeed', 'Both reads return the name without the outer space'],
    type: 'Positive',
    priority: 'High',
  },
  'AISLE-NRM-002': {
    what: 'Saves approved test phone 1 (a number the team confirmed is nobody’s real phone) for a new fake user, once written with “+”, spaces, brackets and dashes, and once as “+” plus digits. Reads each back.',
    why: 'People type phone numbers in many styles. The service must store one clean form, or searches and comparisons fail.',
    steps: [
      'Save approved test phone 1 written as “+NN (NNN) NNN-NNNN” for a new fake user',
      'Save it written as “+” and digits for another new fake user',
      'Read each phone back',
    ],
    expected:
      'Both saves succeed and both reads return the phone as digits only. Seen on staging on 2026-10-01.',
    request:
      'POST /api/v1/pii-test {"user_id":"<new fake user>","field":"PHONE","value":"<approved test phone 1, formatted>"} · POST /api/v1/pii-test/read {"field_names":["PHONE"]}',
    validation: ['Both saves succeed', 'Both reads return digits only'],
    type: 'Positive',
    priority: 'High',
    preconditions:
      'Needs the team-approved test phone numbers in AISLE_TEST_PHONES (never a real person’s number). Without them the test is marked Blocked (CONFIG).',
  },
  'AISLE-NRM-003': {
    what: 'Tries to save made-up invalid phone values for new fake users: 5 digits, 7 digits, 16 digits, and only symbols (no digits).',
    why: 'A phone that is too short, too long or empty after clean-up can never reach anyone; storing it would be wrong data.',
    steps: [
      'Send each invalid value as a PHONE save for a new fake user',
      'Check each reply',
      'Read each user',
    ],
    expected:
      'Each save gets 400 VALIDATION_ERROR (the value breaks a rule) with no data, never a server error, and nothing is saved (404 on read). Seen on staging on 2026-10-01. Only made-up values are used, never a number that could be someone’s.',
    request:
      'POST /api/v1/pii-test {"user_id":"<new fake user>","field":"PHONE","value":"12345"} · {"value":"1234567"} · {"value":"1234567890123456"} · {"value":"+-() "}',
    validation: [
      'Each save is 400 VALIDATION_ERROR with no data',
      'No server error (5xx)',
      'Nothing saved (404)',
    ],
    type: 'Negative',
    priority: 'High',
  },
  'AISLE-NRM-004': {
    what: 'Saves five fake names that each hide one invisible character between two words: a tab, a line break, a carriage return (another kind of line break), a non-breaking space (a space that stops a line from wrapping) and a zero-width space (a character you cannot see at all). Reads each back.',
    why: 'Names copied from documents often carry hidden characters. They decide whether two names look equal and whether an exact search finds the person, so QA must know exactly what the service stores.',
    steps: [
      'Save a fake name with one hidden character between two words for a new fake user',
      'Read it back and compare it with what was sent',
      'Repeat for each of the five hidden characters',
    ],
    expected:
      'Each save is 201 Created (a new value was saved). Each read is 200 OK and returns exactly what was sent — the hidden character is kept, not turned into a normal space. Seen on staging on 2026-11-27 (probe P-1). NAME has no character rule since the 26-Nov revert; before that (until 23 Nov) the first four became a normal space. Keeping them is intended (user decision for Dev/product, 2026-11-27).',
    request:
      'POST /api/v1/pii-test {"user_id":"<new fake user>","field":"NAME","value":"Qa<letters>\\tQaword"} (one per hidden character) · POST /api/v1/pii-test/read {"field_names":["NAME"]}',
    validation: ['Each save is 201', 'Each read returns exactly the sent text, hidden character included'],
    type: 'Positive',
    priority: 'Medium',
  },
  'AISLE-NRM-005': {
    what: 'Saves a fake name ending in “José” with é written as one character, and reads it back. Then searches the NAME field with exactly that form, and with é written as “e” plus a separate accent mark (another way computers store the same letter; it looks identical on screen).',
    why: 'Phones and keyboards store accented letters in either of these two ways. QA must know whether a person is found however their phone stored the accent.',
    steps: [
      'Save a fake name with é written as one character for a new fake user',
      'Read the name back',
      'Search NAME with the same one-character form',
      'Search NAME with e + accent mark',
    ],
    expected:
      'The save is 201 Created and the read (200 OK) returns the name unchanged, still with é as one character. Both searches are 200 OK with count 1 and return the fake user — the search treats the two forms as the same letter. Seen on staging on 2026-11-27 (probe P-1). This replaces the 19 Nov decision: a NAME search now finds é however it is typed (user decision for Dev/product, 2026-11-27).',
    request:
      'POST /api/v1/pii-test {"field":"NAME","value":"Qa<letters>José"} · POST /api/v1/pii-test/read · POST /api/v1/pii-test/NAME/search {"value":"<same name, é as one character>"} and {"value":"<same name, e + accent mark>"}',
    validation: [
      'Read returns the one-character form unchanged',
      'Search with the same form → 200, count 1, the fake user',
      'Search with e + accent mark → 200, count 1, the same fake user',
    ],
    type: 'Positive',
    priority: 'Low',
    endpoint: 'crossEndpoint',
  },
  'AISLE-NRM-006': {
    what: 'Saves a fake two-word name with three spaces between the words for a new fake user, then reads it back.',
    why: 'Extra spaces typed by mistake change how a name looks and whether an exact search finds it, so QA must know whether the service merges them.',
    steps: [
      'Save a fake name with three spaces between its two words for a new fake user',
      'Read the NAME back',
      'Compare it with what was sent',
    ],
    expected:
      '201 Created (a new value was saved). The read is 200 OK and returns exactly what was sent — all three spaces are kept, not merged into one. Capital letters are kept. Seen on staging on 2026-11-27 (probe P-1). NAME has no character rule since the 26-Nov revert; before that (until 23 Nov) the spaces were merged into one. Keeping all the spaces is intended (user decision for Dev/product, 2026-11-27).',
    request:
      'POST /api/v1/pii-test {"user_id":"<new fake user>","field":"NAME","value":"Qa<letters>   Qaword"} · POST /api/v1/pii-test/read {"field_names":["NAME"]}',
    validation: ['The save is 201', 'The read returns the name with all three spaces'],
    type: 'Positive',
    priority: 'Medium',
  },
};
