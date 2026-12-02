/**
 * One Playwright test per case variant, titled "<M5FT id> <name> [variant]" (m5ft-cases.data.ts), tagged @m5ft @smoke
 * and the area, and gated by the design status:
 *  - Runnable: runs; the open M5FTQ-xx points it cites are recorded as annotations, not asserted.
 *  - Opt-in:   skipped with the opt-in reason unless its env flag is "true".
 *  - Blocked:  skipped (fixme) with the reason and its M5FTQ-xx — never a pass or a failure.
 * Run-time prerequisites (accounts, CMS admin, DB, dummy-write flag, web JWT, connected pair) block inside the test
 * with blockPrereq (annotation "blocked").
 */
import { test as pwTest } from '@playwright/test';
import { caseById, titleOf, type FtVariant, type M5ftCase } from '../scripts/m5ft-cases.data';
import { M5FT_OPEN, questionById } from '../scripts/m5ft-questions';
import { blockPrereq } from '../../m2/src/prereq';
import { DUMMY_DISABLED_REASON } from './db-dummy-writer';
import { test, type M5ftTestFixtures, type M5ftWorkerFixtures } from './fixtures';

export type Fx = M5ftTestFixtures & M5ftWorkerFixtures;

export const tagsOf = (c: M5ftCase) => ['@m5ft', '@smoke', `@${c.area.toLowerCase()}`];

export function gate(c: M5ftCase, env: NodeJS.ProcessEnv = process.env): void {
  for (const q of c.questions)
    if (M5FT_OPEN.has(q))
      pwTest.info().annotations.push({
        type: 'assumption',
        description: `${q} (${questionById(q)?.topic ?? ''}) is open: recorded, not asserted`,
      });
  if (c.status === 'Opt-in' && c.optIn && env[c.optIn.env] !== 'true') pwTest.skip(true, c.optIn.reason);
  if (c.status === 'Blocked') {
    const why = c.blockedReason ?? 'blocked by design';
    pwTest.info().annotations.push({ type: 'blocked', description: why });
    pwTest.fixme(true, `BLOCKED: ${why}`);
  }
}

/** Register the tests of case `id`: one per variant. */
export function ftCase(id: string, run: (fx: Fx, v: FtVariant, c: M5ftCase) => Promise<void>): void {
  const c = caseById(id);
  for (const v of c.variants)
    test(
      titleOf(c, v),
      { tag: tagsOf(c) },
      async ({
        log,
        client,
        observe,
        m2Config,
        ftConfig,
        settings,
        sessions,
        keys,
        cms,
        owned,
        appDbWorker,
        dummy,
      }) => {
        gate(c);
        // READ cases block before any call when the dummy write is not allowed here.
        if (c.check === 'READ (dummy)' && !dummy.enabled) blockPrereq('M5FTQ-10', DUMMY_DISABLED_REASON);
        await run(
          {
            log,
            client,
            observe,
            m2Config,
            ftConfig,
            settings,
            sessions,
            keys,
            cms,
            owned,
            appDbWorker,
            dummy,
          },
          v,
          c,
        );
      },
    );
}
