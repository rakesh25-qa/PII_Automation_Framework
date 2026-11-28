/**
 * Test-data factory: unique, synthetic, traceable identities and values.
 *
 * - User IDs and emails are generated from the run ID + worker index + a counter -> unique in parallel.
 * - Made-up user IDs are accepted by the Aisle staging facade (observed 2026-09-29), so every test creates
 *   its own users: "<run id>-w<worker>-<n>-<label>" — clearly synthetic, never production-looking.
 * - Emails use the approved test domain (AISLE_TEST_EMAIL_DOMAIN, e.g. example.test); never a real mailbox.
 * - Phone numbers come ONLY from the team-approved list (AISLE_TEST_PHONES). The framework never invents a
 *   phone number that could belong to a real person.
 * - Generated names are plain English letters only (A–Z, a–z), so they are simple, unique and never depend on
 *   how the service cleans up spaces or symbols. (NAME itself accepts any text — the letters-only rule of
 *   2026-11-26 was reverted the same day; tests for other characters build those values themselves.)
 *   Outer spaces are trimmed (observed 2026-11-26 and 2026-11-27).
 * - The `normalize*` functions are the expected clean-up rules for EMAIL and PHONE (observed 2026-10-01).
 */
import { ConfigError, requireValue, type FrameworkConfig } from '../config/config';
import { LIMITS } from '../models/pii.models';
import { SAFE_ID_PATTERN } from './test-identifiers';

/**
 * Sanity range for configured approved phones: E.164 numbers have at most 15 digits; shorter than 8 cannot
 * be a real subscriber number. This checks OUR configuration only — the service's own phone rules are
 * observed on staging 2026-10-01 (digits only; 5–7 and 16 digits refused).
 */
const PHONE_DIGITS = { min: 8, max: 15 } as const;

// ---- Expected normalization rules ---------------------------------------------------------------

/** Email: trimmed and converted to lowercase (observed on staging 2026-10-01). */
export function normalizeEmail(input: string): string {
  return input.trim().toLowerCase();
}

/** Phone: all non-digits removed (observed on staging 2026-10-01). */
export function normalizePhone(input: string): string {
  return input.replace(/\D/g, '');
}

export function isValidNormalizedPhone(digits: string): boolean {
  return /^\d+$/.test(digits) && digits.length >= PHONE_DIGITS.min && digits.length <= PHONE_DIGITS.max;
}

/**
 * Synthetic text -> plain English letters only: lower-case letters are kept, digits 0–9 become the capitals A–J and
 * anything else ("-", ".") is dropped. Digits never map onto a lower-case letter, so different IDs stay different.
 */
export function toLetters(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .replace(/\d/g, (d) => String.fromCharCode(65 + Number(d)));
}

// ---- Presentation variants for normalization tests --------------------------------------------

/** "person@x.example" -> "  PeRsOn@X.ExAmPlE  " (mixed case + surrounding whitespace). */
export function messyEmail(normalized: string): string {
  const mixed = [...normalized].map((c, i) => (i % 2 === 0 ? c.toUpperCase() : c)).join('');
  return `  ${mixed}  `;
}

/** "919876543210" -> "+91 (987) 654-3210" style formatting (non-digits only; digits unchanged). */
export function formattedPhone(digits: string): string {
  if (digits.length < 8) return digits;
  return `+${digits.slice(0, 2)} (${digits.slice(2, 5)}) ${digits.slice(5, 8)}-${digits.slice(8)}`;
}

/**
 * A letters-only name with one space before it and one with one space after it: the two forms observed on staging
 * (2026-11-26: " Qaprobelead" and "Qaprobetrail " → saved and read back without the space).
 */
export function withOuterSpace(name: string): { leading: string; trailing: string } {
  return { leading: ` ${name}`, trailing: `${name} ` };
}

/**
 * The test a data factory serves: its catalog ID from the title ("AISLE-SR-015", "POC-002") — or Playwright’s
 * own test id when the title has none — plus the attempt ("r0" first try, "r1" first retry) and the repeat index,
 * so a retry never meets the names its earlier attempt saved.
 */
export function testScopeOf(info: {
  title: string;
  testId: string;
  retry: number;
  repeatEachIndex: number;
}): string {
  const id = /^(POC-\d+|AISLE-[A-Z]+-\d+)\b/.exec(info.title)?.[1] ?? info.testId;
  return `${id} r${info.retry} p${info.repeatEachIndex}`;
}

export interface ApprovedPhone {
  /** As supplied in configuration (may include formatting). */
  readonly input: string;
  /** Digits only — the documented normalized form. */
  readonly normalized: string;
}

export class TestDataFactory {
  private counter = 0;
  private readonly compactRunId: string;

  private readonly scopeLetters: string;

  /**
   * @param testScope Which test (and attempt) the data is for, e.g. "AISLE-SR-015 r0" (see {@link testScopeOf}).
   *   The counter restarts for every test, so names carry the test too — otherwise two tests on the same worker
   *   would generate the same names and a NAME search in one test would find the other test’s user.
   */
  constructor(
    private readonly config: FrameworkConfig,
    readonly runId: string,
    private readonly workerIndex: number,
    testScope = '',
  ) {
    if (!SAFE_ID_PATTERN.test(runId)) {
      throw new ConfigError('PII_TEST_RUN_ID may only contain lowercase letters, digits, "." and "-".');
    }
    this.compactRunId = runId.replace(/-/g, '');
    this.scopeLetters = toLetters(testScope);
  }

  private next(): number {
    this.counter += 1;
    return this.counter;
  }

  /** Unique, traceable user ID (well under the documented 128-char limit). */
  userId(label = 'u'): string {
    const id = `${this.runId}-w${this.workerIndex}-${this.next()}-${label.toLowerCase().replace(/[^a-z0-9]/g, '')}`;
    if (id.length > LIMITS.userId.max)
      throw new Error(`Generated user_id exceeds ${LIMITS.userId.max} chars`);
    return id;
  }

  /** Several unique user IDs. */
  userIds(count: number, label = 'u'): string[] {
    return Array.from({ length: count }, () => this.userId(label));
  }

  /** Unique synthetic email in normalized (lowercase, trimmed) form. */
  email(label = 'e'): string {
    const domain = requireValue(
      this.config.testData.emailDomain,
      'AISLE_TEST_EMAIL_DOMAIN',
      'Generating test emails',
    );
    return `${this.compactRunId}.w${this.workerIndex}.${this.next()}.${label}@${domain}`.toLowerCase();
  }

  /**
   * Unique synthetic name made only of plain English letters (A–Z, a–z) — simple and unique — clearly QA-only:
   * "Qa" + run ID + "T" + test + "W" + worker + "N" + counter, digits written as A–J —
   * e.g. "QaqaautoCACGBBCGtAEBEEGIdCeTaislesrABFrAWBNB" (AISLE-SR-015, first attempt, worker 1, name 1).
   * T, W and N are never produced by {@link toLetters}, so names are unique across runs, tests, attempts, workers
   * and counters.
   */
  name(): string {
    return `${this.letterPrefix()}W${toLetters(String(this.workerIndex))}N${toLetters(String(this.next()))}`;
  }

  /** "Qa" + run ID + "T" + test, in letters only. */
  private letterPrefix(): string {
    return `Qa${toLetters(this.compactRunId)}T${this.scopeLetters}`;
  }

  /**
   * A unique, clearly synthetic user ID of exactly `length` characters (for the observed 1–128 limit).
   * Lengths above the limit are allowed on purpose: boundary tests send them and expect a 422.
   */
  userIdOfLength(length: number, label = 'len'): string {
    const base = this.userId(label);
    return length <= base.length ? base.slice(0, length) : base + '-'.padEnd(length - base.length, 'x');
  }

  /**
   * A letters-only value (A–Z, a–z) of exactly `length` characters, for the 1,024-character NAME limit
   * (observed 2026-11-26: 1,024 letters → 201, 1,025 → 422).
   */
  textOfLength(length: number): string {
    const base = this.letterPrefix();
    return (base + 'x'.repeat(Math.max(0, length))).slice(0, length);
  }

  /** Approved test phone by index (round-robin). Fails with an actionable message if none are configured. */
  phone(index = 0): ApprovedPhone {
    const phones = requireValue(
      this.config.testData.phones.length ? this.config.testData.phones : undefined,
      'AISLE_TEST_PHONES',
      'Phone scenarios',
    );
    const input = phones[index % phones.length] as string;
    const normalized = normalizePhone(input);
    if (!isValidNormalizedPhone(normalized)) {
      throw new ConfigError(
        `AISLE_TEST_PHONES entry #${index % phones.length} does not normalize to 8-15 digits; fix the configuration.`,
      );
    }
    return { input, normalized };
  }

  /** Number of approved phones available. */
  get phoneCount(): number {
    return this.config.testData.phones.length;
  }
}
