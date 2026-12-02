/**
 * M3PE-NEG-001 — the onboarding submit without a token. No account is touched; the email is run-unique on the test
 * domain. (M3PE-NEG-002 needs the reader’s ref and lives in pe-read.spec.ts.)
 */
import { expect } from '@playwright/test';
import { submitProfileBody } from '../../../m2/src/accounts/onboarding';
import { NO_AUTH, ROUTES } from '../../src/client';
import { emailFor } from '../../src/checks';
import { peCase } from '../../src/define';

peCase('M3PE-NEG-001', async (fx, v, c) => {
  const email = emailFor(fx, c.id, v);
  const res = await fx.client.call(ROUTES.submitProfile, {
    auth: NO_AUTH,
    device: fx.sessions.anonDevice('android'),
    body: submitProfileBody({ firstName: 'Qamail', email, gender: 'Male', photos: [] }),
  });
  fx.observe('submit_profile without token', res);
  expect(res.status).toBe(401);
  expect(res.rawText()).toContain('unauthorized_request');
});
