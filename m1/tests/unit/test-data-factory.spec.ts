/** UNIT — test data factory and documented normalization oracles. */
import { expect, test } from '@playwright/test';
import { ConfigError, loadConfig } from '../../src/config/config';
import {
  TestDataFactory,
  formattedPhone,
  isValidNormalizedPhone,
  messyEmail,
  normalizeEmail,
  normalizePhone,
  testScopeOf,
  toLetters,
  withOuterSpace,
} from '../../src/data/test-data-factory';
import { generateRunId } from '../../src/data/test-identifiers';
import { LIMITS } from '../../src/models/pii.models';

const config = loadConfig({
  AISLE_TEST_EMAIL_DOMAIN: 'qa.example',
  AISLE_TEST_PHONES: '+10 (000) 000-000, 12345',
});

test.describe('UNIT test data factory', () => {
  test('UT-DAT-001 Run IDs have the prefix, a timestamp and a random part, and are safe to use as IDs', () => {
    const a = generateRunId('qa-auto', new Date('2026-09-26T10:15:00.000Z'));
    expect(a).toMatch(/^qa-auto-20260926t101500-[0-9a-f]{4}$/);
    expect(generateRunId('qa-auto')).not.toBe(generateRunId('qa-auto'));
  });

  test('UT-DAT-002 Generated user IDs and emails are unique across parallel workers and within length limits', () => {
    const runId = generateRunId('qa-auto');
    const w0 = new TestDataFactory(config, runId, 0);
    const w1 = new TestDataFactory(config, runId, 1);
    const ids = [...w0.userIds(50), ...w1.userIds(50)];
    expect(new Set(ids).size).toBe(100);
    ids.forEach((id) => expect(id.length).toBeLessThanOrEqual(LIMITS.userId.max));
    ids.forEach((id) => expect(id.startsWith(runId)).toBe(true));
    const emails = [w0.email(), w0.email(), w1.email()];
    expect(new Set(emails).size).toBe(3);
    emails.forEach((e) => expect(e).toBe(normalizeEmail(e)));
    emails.forEach((e) => expect(e.endsWith('@qa.example')).toBe(true));
  });

  test('UT-DAT-003 Generated fake names are simple (plain letters, no spaces or symbols) and unique across workers and runs', () => {
    const runId = 'qa-auto-20261126t041446-8d2e';
    const w1 = new TestDataFactory(config, runId, 1);
    const w11 = new TestDataFactory(config, runId, 11);
    const names = [
      ...Array.from({ length: 30 }, () => w1.name()),
      ...Array.from({ length: 30 }, () => w11.name()),
    ];
    names.forEach((n) => expect(n).toMatch(/^[A-Za-z]+$/));
    // worker 1 / name 12 and worker 11 / name 2 must differ (the old generator mixed them up)
    expect(new Set(names).size).toBe(60);
    const otherRun = new TestDataFactory(config, 'qa-auto-20261126t041446-8d2f', 1);
    expect(names).not.toContain(otherRun.name());
    // digits never turn into a lower-case letter, so "0" and "a" stay different
    expect(toLetters('qa-0a.9')).toBe('qaAaJ');
  });

  test('UT-DAT-009 Two tests on the same worker get different names, even with the same counter, and a retry gets new names', () => {
    const runId = 'qa-auto-20261126t050214-1d51';
    const scope = (title: string, retry = 0) =>
      testScopeOf({ title, testId: 'abc123-def', retry, repeatEachIndex: 0 });
    expect(scope('AISLE-SR-015 Search on other fields')).toBe('AISLE-SR-015 r0 p0');
    expect(scope('a title without an ID')).toBe('abc123-def r0 p0');

    const sr15 = new TestDataFactory(config, runId, 1, scope('AISLE-SR-015 Search on other fields'));
    const db2 = new TestDataFactory(config, runId, 1, scope('AISLE-DB-002 Replacing a name'));
    const sr15retry = new TestDataFactory(config, runId, 1, scope('AISLE-SR-015 Search on other fields', 1));
    const [a, b, c] = [sr15.name(), db2.name(), sr15retry.name()]; // all "counter 1" on worker 1
    expect(new Set([a, b, c]).size).toBe(3);
    [a, b, c].forEach((n) => expect(n).toMatch(/^[A-Za-z]+$/));
    // the bulk 1,024 / 1,025 boundary values stay letters only and carry the test too
    expect(sr15.textOfLength(1024)).toMatch(/^[A-Za-z]{1024}$/);
    expect(sr15.textOfLength(1025)).toHaveLength(1025);
    expect(sr15.textOfLength(1024)).not.toBe(db2.textOfLength(1024));
  });

  test('UT-DAT-004 Approved test phones are cleaned up, and invalid ones in .env are rejected', () => {
    const f = new TestDataFactory(config, generateRunId('qa-auto'), 0);
    expect(f.phone(0)).toEqual({ input: '+10 (000) 000-000', normalized: '10000000000' });
    expect(() => f.phone(1)).toThrow(ConfigError); // "12345" is too short -> config error, not a silent pass
    const noPhones = new TestDataFactory(
      loadConfig({ AISLE_TEST_EMAIL_DOMAIN: 'qa.example' }),
      'qa-auto-x',
      0,
    );
    expect(() => noPhones.phone()).toThrow(/AISLE_TEST_PHONES/);
  });

  test('UT-DAT-005 Expected clean-up results match the guide’s rules', () => {
    expect(normalizeEmail('  Person@Example.COM ')).toBe('person@example.com');
    expect(normalizePhone('+91 98765 43210')).toBe('919876543210');
    expect(isValidNormalizedPhone('1234567')).toBe(false);
    expect(isValidNormalizedPhone('12345678')).toBe(true);
    expect(isValidNormalizedPhone('123456789012345')).toBe(true);
    expect(isValidNormalizedPhone('1234567890123456')).toBe(false);
  });

  test('UT-DAT-006 Messy versions of a value clean up back to the original', () => {
    expect(normalizeEmail(messyEmail('abc.def@qa.example'))).toBe('abc.def@qa.example');
    expect(messyEmail('abc@qa.example')).not.toBe('abc@qa.example');
    expect(normalizePhone(formattedPhone('919876543210'))).toBe('919876543210');
    expect(formattedPhone('919876543210')).toMatch(/[^\d]/);
    expect(withOuterSpace('Qaname')).toEqual({ leading: ' Qaname', trailing: 'Qaname ' });
  });

  test('UT-DAT-007 Text of an exact length is generated correctly, made of plain letters so every character counts once', () => {
    const f = new TestDataFactory(config, generateRunId('qa-auto'), 0);
    expect(f.textOfLength(1024)).toHaveLength(1024);
    expect(f.textOfLength(1025)).toHaveLength(1025);
    expect(f.textOfLength(1024)).toMatch(/^[A-Za-z]+$/);
  });

  test('UT-DAT-008 User IDs of an exact length can be made for the 1–128 character boundary tests', () => {
    const f = new TestDataFactory(config, 'qa-auto-20260929t101500-ab12', 0);
    for (const n of [1, 40, 128, 129]) expect(f.userIdOfLength(n)).toHaveLength(n);
    expect(f.userIdOfLength(128)).not.toBe(f.userIdOfLength(128)); // still unique
    expect(f.userIdOfLength(128)).toMatch(/^qa-auto-/); // clearly synthetic
  });
});
