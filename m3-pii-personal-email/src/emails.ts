/**
 * Synthetic email addresses of the M3 personal-email suite. Every address:
 *   - is on the non-deliverable test domain (AISLE_TEST_EMAIL_DOMAIN, default example.test — the domain the M2
 *     onboarding uses); a domain that could receive mail is refused before anything is sent;
 *   - is lowercase, unique per run + case + variant (account_emails.name is UNIQUE, and add_email REUSES an existing
 *     row with the same name, which would link a second profile to it);
 *   - passes EMAIL_REGEX_PATTERN (config/initializers/constants.rb): alphanumeric segments joined by . _ % + -,
 *     no "..", "@." or ".@" — from code, confirm with Dev.
 *
 *   real:      qa-m3pe-<run>-<case>-<variant>@<domain>        (what the suite saves through the APIs)
 *   dummy:     qa-dummy-plain-<run>-<case>-<variant>@<domain>  (what the READ cases put into the plain column)
 *   malformed: qa-bad-email-<run>-<case>-<variant>.<domain>    (no "@": fails the app pattern, cannot be mailed)
 *
 * Each address is registered with the scrubber at creation, so reports and logs show [M3PE_EMAIL] /
 * [M3PE_DUMMY_EMAIL] instead of the value. Assertion messages never carry an address.
 */
import { registerSecretValue } from '../../core/utils/redaction';

export const EMAIL_PLACEHOLDER = '[M3PE_EMAIL]';
export const DUMMY_PLACEHOLDER = '[M3PE_DUMMY_EMAIL]';
export const MALFORMED_PLACEHOLDER = '[M3PE_BAD_EMAIL]';
export const REAL_PREFIX = 'qa-m3pe-';
export const MALFORMED_PREFIX = 'qa-bad-email-';
export const DUMMY_PREFIX = 'qa-dummy-plain-';

/** The address pattern of the Aisle app (constants.rb EMAIL_REGEX_PATTERN, Ruby ^…$ on one line). */
export const AISLE_EMAIL_PATTERN =
  /^(?!.*\.\.)(?!.*\.@)(?!.*@\.)(?!\.)[a-zA-Z0-9]+([._%+-][a-zA-Z0-9]+)*@[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)*\.[a-zA-Z]{1,}$/;

export class EmailGuardError extends Error {
  constructor(message: string) {
    super(`Synthetic email refused (not sent): ${message}`);
    this.name = 'EmailGuardError';
  }
}

/** Why `domain` may not be used, or undefined: only reserved, non-deliverable test domains (RFC 2606 / 6761). */
export function domainRefusal(domain: unknown): string | undefined {
  if (typeof domain !== 'string' || !domain) return 'no domain';
  if (domain !== domain.toLowerCase()) return 'domain must be lowercase';
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(domain)) return 'not a plain domain name';
  if (/\.(test|invalid|example)$/.test(domain) || /^example\.(com|net|org)$/.test(domain)) return undefined;
  return 'only reserved non-deliverable test domains (.test, .invalid, .example, example.com/net/org) are allowed';
}

/** "qa-m2-20261201T101010-AbCd" → "qa-m2-20261201t101010-abcd" (alphanumerics joined by single hyphens). */
export const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The suite’s real addresses on `domain`. */
export const realPattern = (domain: string) =>
  new RegExp(`^${escape(REAL_PREFIX)}[a-z0-9]+(-[a-z0-9]+)*@${escape(domain)}$`);
/** The dummy addresses on `domain`. */
export const dummyPattern = (domain: string) =>
  new RegExp(`^${escape(DUMMY_PREFIX)}[a-z0-9]+(-[a-z0-9]+)*@${escape(domain)}$`);

function build(prefix: string, runId: string, parts: string[], domain: string, placeholder: string): string {
  const why = domainRefusal(domain);
  if (why) throw new EmailGuardError(why);
  const local = slug([prefix, runId, ...parts].join('-'));
  const email = `${local}@${domain}`;
  if (!AISLE_EMAIL_PATTERN.test(email)) throw new EmailGuardError('does not pass the app’s email pattern');
  if (local.length > 64) throw new EmailGuardError('local part longer than 64 characters');
  registerSecretValue(email, placeholder);
  return email;
}

/** A real synthetic address unique to this run, case and variant. */
export const realEmail = (runId: string, caseId: string, variant: string, domain: string) =>
  build(REAL_PREFIX, runId, [caseId.replace(/^M3PE-/, ''), variant], domain, EMAIL_PLACEHOLDER);

/** The dummy address of the READ cases (unique too: account_emails.name is UNIQUE). */
export const dummyEmail = (runId: string, caseId: string, variant: string, domain: string) =>
  build(DUMMY_PREFIX, runId, [caseId.replace(/^M3PE-/, ''), variant], domain, DUMMY_PLACEHOLDER);

/**
 * A malformed (no "@") value ending in the test domain: fails EMAIL_REGEX_PATTERN, and no mail can be delivered to it.
 * Used only by M3PE-WRT-008 / WRT-009.
 */
export function malformedEmail(runId: string, caseId: string, variant: string, domain: string): string {
  const why = domainRefusal(domain);
  if (why) throw new EmailGuardError(why);
  const value = `${slug([MALFORMED_PREFIX, runId, caseId.replace(/^M3PE-/, ''), variant].join('-'))}.${domain}`;
  if (value.includes('@') || AISLE_EMAIL_PATTERN.test(value)) throw new EmailGuardError('not malformed');
  registerSecretValue(value, MALFORMED_PLACEHOLDER);
  return value;
}

/** The app’s hard-coded fallback for an invalid email (config/initializers/constants.rb:34) — a REAL address. */
export const HARDCODED_EMAIL = 'abc@gmail.com';

/**
 * Whether mail to `address` can only end on the test domain (or nowhere): an address on `domain`, or a value without
 * "@" ending in ".<domain>". The SQL of m3peEmailRow (mail_safe) computes the same; a reset (which sends the
 * account-deleted mail) runs only when this holds or there is no email at all.
 */
export function isMailSafeAddress(address: string, domain: string): boolean {
  const a = address.toLowerCase();
  if (a.includes('@')) return a.split('@')[1] === domain;
  return a.endsWith(`.${domain}`);
}
