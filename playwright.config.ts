import { defineConfig } from '@playwright/test';
import dotenv from 'dotenv';
import path from 'node:path';
import { generateRunId } from './m1/src/data/test-identifiers';

/**
 * Environment selection:
 *   - default: .env in the project root
 *   - ENV_FILE=.env.qa npm test   -> load a different file (e.g. per environment)
 *   - CI: variables come from CI secrets; a missing file is fine.
 * Real environment variables always win over file values (dotenv does not override by default).
 */
dotenv.config({ path: path.resolve(__dirname, process.env.ENV_FILE ?? '.env'), quiet: true });

/**
 * One run ID shared by ALL workers: the config file is evaluated in the main process first and workers
 * inherit its environment, so setting it here makes every worker tag data with the same run ID.
 */
process.env.PII_TEST_RUN_ID ??= generateRunId(process.env.PII_TEST_RUN_PREFIX || 'qa-auto');

/** Milestone 2 tags its synthetic data with its own run ID (qa-m2-…), shared by all workers the same way. */
process.env.M2_TEST_RUN_ID ??= generateRunId('qa-m2');

/**
 * Where reports go. M1 keeps `reports/`; the M2 scripts set REPORTS_DIR=reports/m2 so an M2 run never overwrites
 * M1's latest run data, HTML report or history.
 */
const reportsDir = process.env.REPORTS_DIR || 'reports';

const isCI = Boolean(process.env.CI);

export default defineConfig({
  testDir: '.',
  // Deletes the synthetic M2 accounts a run created (only when M2_CREATE_ACCOUNTS=true; no-op otherwise).
  globalTeardown: './m2/src/accounts/global-teardown.ts',
  outputDir: './test-results',
  fullyParallel: true,
  forbidOnly: isCI,
  // Retries hide flakiness and re-send writes; keep at 0 locally, 1 in CI for infrastructure blips only.
  retries: isCI ? 1 : 0,
  workers: isCI ? 4 : undefined,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [
    ['list'],
    ['html', { outputFolder: `${reportsDir}/html`, open: 'never' }],
    ['junit', { outputFile: `${reportsDir}/junit/results.xml` }],
    ['json', { outputFile: `${reportsDir}/json/results.json` }],
    // PII Sentinel collector: normalized, sanitized run data consumed by the QA dashboard (npm run report).
    ['./reporting/collector/pii-results-reporter.ts', { outputFile: `${reportsDir}/latest/run-data.json` }],
  ],
  use: {
    // API tests use Axios, not the browser. Tracing is OFF on purpose: Playwright traces capture request/
    // response bodies, which here would contain decrypted PII and raw keys. Diagnostics come from the
    // redacted per-test api-calls.log attachment instead.
    trace: 'off',
    screenshot: 'off',
    video: 'off',
  },
  projects: [
    // ---- Milestone 1: Aisle PII facade (m1/) ---------------------------------------------------------------
    // Project names stay "unit" / "api": the reporting layer, run history and demo data key on them.
    {
      // Framework self-tests: no network, no .env needed.
      name: 'unit',
      testDir: './m1/tests/unit',
    },
    {
      // Live PII facade tests. Requires .env / CI secrets (see docs/setup-guide.md).
      name: 'api',
      testDir: './m1/tests',
      testIgnore: ['unit/**'],
    },
    // ---- Milestone 2: Aisle business APIs (m2/) — tagged @m2, always run separately from M1 ------------------
    {
      // Live business-API tests (npm run m2:test). Requires .env (AISLE_TEST_TOKEN; optional M2_* values).
      name: 'm2-api',
      testDir: './m2/tests',
      testIgnore: ['unit/**'],
    },
    {
      // M2 framework self-tests: no network, no .env needed (part of npm run verify).
      name: 'm2-unit',
      testDir: './m2/tests/unit',
    },
    // ---- M2 PII First Name white-box suite (m2-pii-firstname/) — tagged @m2fn, kept apart from M2 -------------
    {
      // Live first-name white-box + Redis key API tests (npm run m2fn:test, one worker: M2FN-RDK-006 logs the CMS admin out and in).
      name: 'm2fn-api',
      testDir: './m2-pii-firstname/tests',
      testIgnore: ['unit/**', 'vernac/**'],
      fullyParallel: false,
    },
    {
      // Live vernac first-name tests on testapp.koode.co (npm run m2fn:vn:test, one worker): team accounts only, every
      // change restored in teardown; writes only with M2FN_VN_RUN=true.
      name: 'm2fn-vn-api',
      testDir: './m2-pii-firstname/tests/vernac',
      fullyParallel: false,
    },
    {
      // M2 PII First Name self-tests: no network, no .env needed (part of npm run verify).
      name: 'm2fn-unit',
      testDir: './m2-pii-firstname/tests/unit',
    },
    // ---- M5 PII free-text smoke suite (m5-pii-freetext/) — tagged @m5ft @smoke ----------------------------------
    {
      // Live free-text write / read checks on testa2 (npm run m5ft:test, one worker): QA's 1071 accounts only; the
      // READ cases' single dummy DB write runs only with M5FT_DB_DUMMY_WRITE=true.
      name: 'm5ft-api',
      testDir: './m5-pii-freetext/tests',
      testIgnore: ['unit/**'],
      fullyParallel: false,
    },
    {
      // M5 free-text self-tests: no network, no .env needed (part of npm run verify).
      name: 'm5ft-unit',
      testDir: './m5-pii-freetext/tests/unit',
    },
    // ---- M3 PII personal-email smoke suite (m3-pii-personal-email/) — tagged @m3pe @smoke ------------------------
    {
      // Live personal-email write / read checks on testa2 (npm run m3pe:test, one worker): QA's 1071 accounts only
      // (reset only with M3PE_ACCOUNT_RESET=true); the READ cases' dummy DB write runs only with M3PE_DB_DUMMY_WRITE=true.
      name: 'm3pe-api',
      testDir: './m3-pii-personal-email/tests',
      testIgnore: ['unit/**'],
      fullyParallel: false,
    },
    {
      // M3 personal-email self-tests: no network, no .env needed (part of npm run verify).
      name: 'm3pe-unit',
      testDir: './m3-pii-personal-email/tests/unit',
    },
  ],
});
