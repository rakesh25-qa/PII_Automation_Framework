/**
 * Test text of the M5 free-text suite. Aisle moderates bios, icebreakers and chat (aisle_new, user notes 2026-12-01):
 * 10+ digits or number words disable a FEMALE profile, 5+ number tokens go to review, abuse words go to review, HTML
 * is refused. So every suite text is built only from:
 *   - a fixed vocabulary of plain words that contain no number word (none of zero … nine, oh, won, van, nan, ii, iv,
 *     vi, ten …) — so no banned word can appear either;
 *   - a run tag of CONSONANTS only (no vowel → no number word, no real word);
 *   - at most 4 digits in total (none by default), no HTML, no 10+ digit run;
 *   - over-length cases: one vocabulary prefix + a run of the letter "k".
 * textRuleViolation() checks this; the self-tests run it on every text the suite can send.
 */
import { createHash } from 'node:crypto';

export const VOCAB = [
  'ft',
  'story',
  'alpha',
  'bravo',
  'charlie',
  'delta',
  'echo',
  'golf',
  'kilo',
  'lima',
  'mike',
  'papa',
  'romeo',
  'sierra',
  'chat',
  'quote',
  'reply',
  'bio',
  'web',
  'cms',
  'icebreaker',
  'long',
  'android',
  'apple',
  'restore',
  'dummy',
  'plain',
  'hello',
  'from',
  'admin',
  'edit',
  'read',
  'check',
] as const;

/** Number words and Roman-numeral tokens the moderation counts (aisle_new spam_filter_banned_regexes, phone_number). */
export const NUMBER_WORDS = [
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'oh',
  'won',
  'van',
  'nan',
  'ii',
  'iv',
  'vi',
  'ix',
  'xi',
];

const NUL = String.fromCharCode(0);

const CONSONANTS = 'bcdfghjklmnpqrstvwxz';
const TAG_RE = /^[bcdfghjklmnpqrstvwxz]+$/;

/** A run tag of 6 consonants, stable per run id. */
export function runTag(runId: string): string {
  const d = createHash('sha256').update(runId).digest();
  return Array.from({ length: 6 }, (_, i) => CONSONANTS[d[i]! % CONSONANTS.length]!).join('');
}

/** Why `text` breaks the suite’s text rules, or undefined when it is fine. */
export function textRuleViolation(text: string, opts: { maxLength?: number } = {}): string | undefined {
  if (/[<>]/.test(text)) return 'HTML-like characters';
  if ([...text].some((ch) => ch.charCodeAt(0) < 32)) return 'control characters';
  const digits = (text.match(/\d/g) ?? []).length;
  if (digits > 4) return 'more than 4 digits';
  if (/\d[\d\s().,/+-]{8,}\d/.test(text)) return 'a 10+ digit run';
  const tokens = text.toLowerCase().split(/\s+/).filter(Boolean);
  const numberTokens = tokens.filter((t) => /^\d+$/.test(t)).length;
  if (numberTokens >= 5) return '5+ number tokens';
  for (const t of tokens) {
    if (/^\d+$/.test(t)) continue;
    if (!/^[a-z]+$/.test(t)) return 'a token that is not letters only';
    const vocab = (VOCAB as readonly string[]).includes(t);
    if (!vocab && !TAG_RE.test(t)) return 'a word outside the suite vocabulary';
    if (NUMBER_WORDS.some((w) => t.includes(w))) return 'a number word';
  }
  if (opts.maxLength && text.length > opts.maxLength) return 'too long';
  return undefined;
}

/** A normal suite text: "FT <words…> <run tag> <platform word>". */
export function ftText(runId: string, words: readonly string[], platform?: string): string {
  const p =
    platform === 'ios' ? 'apple' : platform === 'android' ? 'android' : platform ? platform : undefined;
  return ['FT', ...words, runTag(runId), ...(p ? [p] : [])].join(' ');
}

/** An over-length text of exactly `length` characters: "FT long <tag> " + "k" repeated. */
export function longText(runId: string, length: number, platform?: string): string {
  const head = `${ftText(runId, ['long'], platform)} `;
  if (head.length >= length) throw new Error('length too short for the long-text prefix');
  return head + 'k'.repeat(length - head.length);
}

/**
 * The text the server stores for a bio (Account::Story.trim_story!, from code — confirm with Dev): null bytes
 * removed, trimmed, 2+ newlines → one blank line, runs of spaces → one space. HTML → nil (the save is refused; NOTE
 * add_story then deletes the existing story — M5FTQ-05). The suite never sends HTML.
 */
export function expectedBio(typed: string): string | undefined {
  const s = typed.split(NUL).join('').trim();
  if (/<("[^"]*"|'[^']*'|[^'">])*>/.test(s)) return undefined;
  return s.replace(/\n{2,}/g, '\n\n').replace(/[ ]+/g, ' ');
}

/** Icebreaker answer as stored (Introduction::Answer.trim_answer!): null bytes removed, trimmed; HTML → nil. */
export function expectedIcebreaker(typed: string): string | undefined {
  const s = typed.split(NUL).join('');
  if (/<("[^"]*"|'[^']*'|[^'">])*>/.test(s)) return undefined;
  return s.trim();
}

/** Chat content as stored (Chat::Message.create_msg_entry_no_push): null bytes removed, otherwise unchanged. */
export const expectedChat = (typed: string) => typed.split(NUL).join('');
