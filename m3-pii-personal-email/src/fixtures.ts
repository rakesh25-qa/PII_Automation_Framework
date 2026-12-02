/**
 * Playwright fixtures of the M3 PII personal-email suite (project m3pe-api, live staging, one worker). Reuses by
 * import: the M2 settings (base URL, TEST_TOKEN, DB), the read-only aisleweb adapter with its suite guard
 * (m2/src/db/app-db.ts), the exchange recorder, the M2FN CMS admin login (same .env names, no new secrets), the M5
 * HTTP client and phone login, and the M1 facade client for the PII copy. Adds:
 *
 * - `client`   recording client (exact request + response of every app call in the report; tokens and the
 *              suite’s synthetic emails as placeholders).
 * - `sessions` phone logins of the suite’s 1071 accounts (src/session.ts).
 * - `pii`      the PII copy of an email (non-recording; src/pii-reader.ts).
 * - `owned`    the user ids / refs the suite owns this run — the Redis guard’s scope.
 * - `state`    per-worker state (the reader account prepared once per run).
 * - `dummy`    the guarded dummy write of the READ cases (src/db-dummy-writer.ts).
 *
 * Nothing in m1/, m2/, m2-pii-firstname/ or m5-pii-freetext/ imports from here.
 */
import { test as base, expect } from '@playwright/test';
import type { ApiResponse } from '../../core/http/api-response';
import { ExchangeRecorder } from '../../core/utils/exchange-recorder';
import { Logger } from '../../core/utils/logger';
import { shapeOf } from '../../m2/src/assertions/pii.assertions';
import { loadM2Config, type M2Config } from '../../m2/src/config/m2-config';
import { AppDb } from '../../m2/src/db/app-db';
import { CmsAdmins } from '../../m2-pii-firstname/src/cms-admin';
import { loadM2fnConfig } from '../../m2-pii-firstname/src/config';
import { PeClient, type PeClientSettings } from './client';
import { loadM3peConfig, type M3peConfig } from './config';
import { DbDummyWriter } from './db-dummy-writer';
import { PiiEmailReader } from './pii-reader';
import type { PeKeyScope } from './redis-keys';
import { PeSessions, type PeSession } from './session';

export const M3PE_DB_QUERIES = 'm3-pii-personal-email/config/db-queries.json';

/** The Redis guard’s scope, filled only from the suite’s own accounts (ids confirmed by a suite-filtered SELECT). */
export class Owned implements PeKeyScope {
  readonly userIds = new Set<string>();
  readonly refs = new Set<string>();
}

/** The reader account, written once per run and reused by the READ / CMS cases. */
export interface Reader {
  session: PeSession;
  userId: string;
  ref: string;
  email: string;
  rowId: string;
}

export interface WorkerState {
  reader?: Reader;
  /** Set when preparing the reader failed after its reset (the next cases block instead of resetting again). */
  readerError?: string;
}

export interface M3peTestFixtures {
  log: Logger;
  client: PeClient;
  observe: (label: string, res: ApiResponse) => void;
}
export interface M3peWorkerFixtures {
  m2Config: M2Config;
  peConfig: M3peConfig;
  settings: PeClientSettings;
  sessions: PeSessions;
  pii: PiiEmailReader;
  cms: CmsAdmins;
  owned: Owned;
  state: WorkerState;
  appDbWorker: AppDb | undefined;
  dummy: DbDummyWriter;
}

const workerLog = (c: M2Config) => new Logger({ level: c.logging.level, toConsole: c.logging.toConsole });

export const test = base.extend<M3peTestFixtures, M3peWorkerFixtures>({
  m2Config: [async ({}, use) => use(loadM2Config()), { scope: 'worker' }],
  peConfig: [async ({}, use) => use(loadM3peConfig()), { scope: 'worker' }],
  settings: [
    async ({ m2Config }, use) => use({ baseUrl: m2Config.baseUrl, timeoutMs: m2Config.http.timeoutMs }),
    { scope: 'worker' },
  ],
  sessions: [
    async ({ peConfig, settings, m2Config }, use) =>
      use(new PeSessions(peConfig, settings, workerLog(m2Config), m2Config.runId)),
    { scope: 'worker' },
  ],
  pii: [
    async ({ settings, m2Config }, use) =>
      use(new PiiEmailReader(settings, workerLog(m2Config), m2Config.testToken)),
    { scope: 'worker' },
  ],
  cms: [
    // No logout at the end: logging out resets the admin’s OTP flag for every session of that admin.
    async ({ m2Config }, use) => use(new CmsAdmins(loadM2fnConfig(), m2Config, workerLog(m2Config))),
    { scope: 'worker' },
  ],
  owned: [async ({}, use) => use(new Owned()), { scope: 'worker' }],
  state: [async ({}, use) => use({}), { scope: 'worker' }],
  appDbWorker: [
    async ({ m2Config }, use) => {
      const db = AppDb.open({ ...m2Config, db: { ...m2Config.db, queriesFile: M3PE_DB_QUERIES } });
      await use(db);
      await db?.close();
    },
    { scope: 'worker' },
  ],
  dummy: [
    async ({ peConfig, m2Config, owned }, use) => {
      const w = new DbDummyWriter(
        peConfig,
        { ...m2Config.db, database: m2Config.appDbName },
        () => owned.userIds,
      );
      await use(w);
      await w.close();
    },
    { scope: 'worker' },
  ],

  log: async ({ m2Config }, use, testInfo) => {
    const logger = new Logger({
      level: m2Config.logging.level,
      toConsole: m2Config.logging.toConsole,
      context: { test: testInfo.title.split(' ')[0] },
    });
    await use(logger);
    await testInfo.attach('api-calls.log', { body: logger.lines().join('\n'), contentType: 'text/plain' });
  },
  client: async ({ settings, log }, use, testInfo) => {
    const recorder = new ExchangeRecorder();
    await use(new PeClient(settings, log, recorder));
    const exchanges = recorder.exchanges();
    if (exchanges.length > 0)
      await testInfo.attach('api-exchanges.json', {
        body: JSON.stringify(exchanges, null, 2),
        contentType: 'application/json',
      });
  },
  observe: async ({}, use, testInfo) => {
    await use((label, res) => {
      testInfo.annotations.push({ type: 'observed', description: `${label}: ${shapeOf(res)}` });
    });
  },
});

export { expect };
