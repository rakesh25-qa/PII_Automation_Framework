/**
 * Playwright fixtures of the M5 PII free-text suite (project m5ft-api, live staging, one worker). Reuses by import:
 * the M2 settings (base URL, TEST_TOKEN, DB), the read-only aisleweb adapter with its suite guard (m2/src/db/app-db.ts),
 * the exchange recorder, and the M2FN CMS admin login (m2-pii-firstname/src/cms-admin.ts — same .env names, no new
 * secrets). Adds:
 *
 * - `client`   recording client (exact request + response of every app call in the report; tokens as placeholders).
 * - `sessions` phone logins of the suite’s 1071 accounts (src/session.ts).
 * - `keys`     free-text key reads (non-recording; src/key-reader.ts).
 * - `owned`    what the suite owns: refs, free-text row ids, the pair’s conversation — the Redis guard’s scope.
 * - `dummy`    the single allow-listed dummy write of the READ cases (src/db-dummy-writer.ts).
 *
 * Nothing in m1/, m2/ or m2-pii-firstname/ imports from here.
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
import { FtClient, type FtClientSettings } from './client';
import { loadM5ftConfig, type M5ftConfig } from './config';
import { DbDummyWriter } from './db-dummy-writer';
import { FT_FIELDS, type FtFieldName } from './free-text-crypto';
import { KeyReader } from './key-reader';
import type { FtKeyScope } from './redis-keys';
import { FtSessions } from './session';

export const M5FT_DB_QUERIES = 'm5-pii-freetext/config/db-queries.json';

/** The Redis guard’s scope, filled only from the suite’s own accounts and the rows the DB shows they own. */
export class Owned implements FtKeyScope {
  readonly refs = new Set<string>();
  readonly conversations = new Set<string>();
  readonly rows = Object.fromEntries(
    (Object.keys(FT_FIELDS) as FtFieldName[]).map((f) => [f, new Set<string>()]),
  ) as Record<FtFieldName, Set<string>>;
}

export interface M5ftTestFixtures {
  log: Logger;
  client: FtClient;
  observe: (label: string, res: ApiResponse) => void;
}
export interface M5ftWorkerFixtures {
  m2Config: M2Config;
  ftConfig: M5ftConfig;
  settings: FtClientSettings;
  sessions: FtSessions;
  keys: KeyReader;
  cms: CmsAdmins;
  owned: Owned;
  appDbWorker: AppDb | undefined;
  dummy: DbDummyWriter;
}

const workerLog = (c: M2Config) => new Logger({ level: c.logging.level, toConsole: c.logging.toConsole });

export const test = base.extend<M5ftTestFixtures, M5ftWorkerFixtures>({
  m2Config: [async ({}, use) => use(loadM2Config()), { scope: 'worker' }],
  ftConfig: [async ({}, use) => use(loadM5ftConfig()), { scope: 'worker' }],
  settings: [
    async ({ m2Config }, use) => use({ baseUrl: m2Config.baseUrl, timeoutMs: m2Config.http.timeoutMs }),
    { scope: 'worker' },
  ],
  sessions: [
    async ({ ftConfig, settings, m2Config }, use) =>
      use(new FtSessions(ftConfig, settings, workerLog(m2Config), m2Config.runId)),
    { scope: 'worker' },
  ],
  keys: [
    async ({ settings, m2Config }, use) =>
      use(new KeyReader(settings, workerLog(m2Config), m2Config.testToken)),
    { scope: 'worker' },
  ],
  cms: [
    // No logout at the end: logging out resets the admin’s OTP flag for every session of that admin.
    async ({ m2Config }, use) => use(new CmsAdmins(loadM2fnConfig(), m2Config, workerLog(m2Config))),
    { scope: 'worker' },
  ],
  owned: [async ({}, use) => use(new Owned()), { scope: 'worker' }],
  appDbWorker: [
    async ({ m2Config }, use) => {
      const db = AppDb.open({ ...m2Config, db: { ...m2Config.db, queriesFile: M5FT_DB_QUERIES } });
      await use(db);
      await db?.close();
    },
    { scope: 'worker' },
  ],
  dummy: [
    async ({ ftConfig, m2Config, sessions }, use) => {
      const w = new DbDummyWriter(ftConfig, { ...m2Config.db, database: m2Config.appDbName }, () =>
        sessions.suiteUserIds(),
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
    await use(new FtClient(settings, log, recorder));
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
