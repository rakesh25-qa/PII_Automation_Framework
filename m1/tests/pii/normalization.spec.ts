/** Value clean-up (normalization) through the Aisle facade: save a messy value, read the clean one back. */
import { expectError, expectNoData, expectSuccess } from '../../src/assertions/response.assertions';
import { expectSecretEquals } from '../../src/assertions/security.assertions';
import { formattedPhone, withOuterSpace } from '../../src/data/test-data-factory';
import { expectNotPersisted, readValue, seedField } from '../../src/fixtures/steps';
import {
  expect,
  noteObserved,
  onlyIfInScope,
  requireApprovedPhones,
  test,
} from '../../src/fixtures/test-fixtures';
import { ERROR_CODES } from '../../src/models/common.models';
import { PII_FIELDS, searchIdsOnlyDataSchema } from '../../src/models/pii.models';

test.describe('Aisle facade — normalization', () => {
  onlyIfInScope('writePii', 'readPii');

  test('AISLE-NRM-001 A fake name sent with one space before it or one space after it is saved without that space', async ({
    aisle,
    data,
    cleanup,
  }) => {
    noteObserved(
      '2026-11-26',
      'NAME " Qaprobelead" and "Qaprobetrail " → 201; read returns "Qaprobelead" and "Qaprobetrail" (outer spaces trimmed)',
    );
    const name = data.name();
    const { leading, trailing } = withOuterSpace(name);
    for (const sent of [leading, trailing]) {
      const userId = data.userId('nrm1');
      await seedField(aisle, cleanup, { userId, field: PII_FIELDS.NAME, value: sent });
      expectSecretEquals(
        await readValue(aisle, { userId, field: PII_FIELDS.NAME }),
        name,
        'NAME saved without the outer space',
      );
    }
  });

  test('AISLE-NRM-002 An approved test phone written with “+”, spaces, brackets and dashes is saved as digits only', async ({
    aisle,
    data,
    cleanup,
    config,
  }) => {
    requireApprovedPhones(config);
    noteObserved('2026-10-01', 'PHONE "+NN (NNN) NNN-NNNN" and "+digits" → 201, read back as digits only');
    const phone = data.phone(0);
    for (const written of [formattedPhone(phone.normalized), `+${phone.normalized}`]) {
      const userId = data.userId('nrm2');
      await seedField(aisle, cleanup, { userId, field: PII_FIELDS.PHONE, value: written });
      expectSecretEquals(
        await readValue(aisle, { userId, field: PII_FIELDS.PHONE }),
        phone.normalized,
        'PHONE saved as digits only',
      );
    }
  });

  test('AISLE-NRM-003 A phone that is too short or too long after clean-up, or has no digits, is rejected (400) and nothing is saved', async ({
    aisle,
    data,
  }) => {
    noteObserved('2026-10-01', 'PHONE of 5 / 7 / 16 digits or with no digits → 400 VALIDATION_ERROR');
    // Made-up invalid values only — never a number that could belong to a real person.
    for (const invalid of ['12345', '1234567', '1234567890123456', '+-() ']) {
      const userId = data.userId('nrm3');
      const res = await aisle.call('writePii', { user_id: userId, field: PII_FIELDS.PHONE, value: invalid });
      expectError(res, 400, ERROR_CODES.VALIDATION_ERROR);
      expectNoData(res);
      await expectNotPersisted(aisle, { userId, field: PII_FIELDS.PHONE });
    }
  });

  test('AISLE-NRM-004 A fake name with a hidden character between two words (tab, line break, carriage return, non-breaking space, zero-width space) is accepted (201) and read back exactly as sent', async ({
    aisle,
    data,
    cleanup,
  }) => {
    noteObserved(
      '2026-11-27',
      'NAME with \\t, \\n, \\r, U+00A0 or U+200B between two words → 201, read back unchanged (probe P-1, e.g. requestId 2147d0eb-44a3-42cd-8a91-9f93c0f8493c). Before the rule (2026-10-01 … 11-23) the first four became a normal space; kept exactly as sent — intended (user decision for Dev/product, 2026-11-27)',
    );
    for (const hidden of ['\t', '\n', '\r', '\u00a0', '\u200b']) {
      const userId = data.userId('nrm4');
      const sent = `${data.name()}${hidden}Qaword`;
      await seedField(aisle, cleanup, { userId, field: PII_FIELDS.NAME, value: sent });
      expectSecretEquals(
        await readValue(aisle, { userId, field: PII_FIELDS.NAME }),
        sent,
        `NAME with hidden U+${hidden.codePointAt(0)?.toString(16).padStart(4, '0')}`,
      );
    }
  });

  test('AISLE-NRM-005 A fake name with é is read back exactly as sent, and a NAME search finds it whether é is typed as one character or as e plus a separate accent mark', async ({
    aisle,
    data,
    cleanup,
  }) => {
    noteObserved(
      '2026-11-27',
      'NAME with U+00E9 → 201, read back unchanged; exact NAME search with U+00E9 → 200 count 1; with U+0065 U+0301 → 200 count 1, the same user (probe P-1, requestIds c7e82195-2f42-42d5-b5ae-369f9897351e, dcf4c1d7-f184-420c-b81f-e4a47c709c70, f2de43bf-957f-4352-812e-3351d7550292). On 2026-11-19 the second search found nobody; both forms finding the user is intended (user decision for Dev/product, 2026-11-27)',
    );
    const userId = data.userId('nrm5');
    const composed = `${data.name()}Jos\u00e9`;
    const decomposed = composed.replace('\u00e9', 'e\u0301');
    expect(composed === decomposed, 'the two forms are different strings').toBe(false);
    await seedField(aisle, cleanup, { userId, field: PII_FIELDS.NAME, value: composed });

    expectSecretEquals(
      await readValue(aisle, { userId, field: PII_FIELDS.NAME }),
      composed,
      'NAME read back in the one-character form',
    );
    for (const [form, value] of [
      ['same one-character form', composed],
      ['e + accent mark', decomposed],
    ] as const) {
      const found = expectSuccess(
        await aisle.call(
          'searchPii',
          { value, limit: 10, include_values: false },
          { pathParams: { field: PII_FIELDS.NAME } },
        ),
        200,
        searchIdsOnlyDataSchema,
      );
      expect(found.count, `NAME search with the ${form}`).toBe(1);
      expect(found.matches.map((m) => m.user_id)).toEqual([userId]);
    }
  });

  test('AISLE-NRM-006 Several spaces between the words of a fake name are kept exactly as sent (not merged into one)', async ({
    aisle,
    data,
    cleanup,
  }) => {
    noteObserved(
      '2026-11-27',
      'NAME "<letters>   Qaword" (three spaces) → 201, read back unchanged (probe P-1, requestId dbd7c4c6-d0b1-4e50-9558-1ecf5c03e992). Before the rule (2026-11-23) runs of spaces became one space; intended (user decision for Dev/product, 2026-11-27)',
    );
    const userId = data.userId('nrm6');
    const sent = `${data.name()}   Qaword`;
    await seedField(aisle, cleanup, { userId, field: PII_FIELDS.NAME, value: sent });
    expectSecretEquals(
      await readValue(aisle, { userId, field: PII_FIELDS.NAME }),
      sent,
      'NAME with three inner spaces',
    );
  });
});
