/**
 * One Playwright test per case variant, titled "<M3PE id> <name> [variant]" (m3pe-cases.data.ts), tagged @m3pe @smoke
 * and the area, and gated by the design status:
 *  - Runnable: runs; the open M3PEQ-xx points it cites are recorded as annotations, not asserted.
 *  - Opt-in:   skipped with the opt-in reason unless its env flag is "true".
 *  - Blocked:  skipped (fixme) with the reason and its M3PEQ-xx — never a pass or a failure.
 * Run-time prerequisites (accounts, reset flag, CMS admin, DB, dummy-write flag, read flag, web JWT) block inside the
 * test with blockPrereq (annotation "blocked").
 */
import { test as pwTest } from '@playwright/test';
import { caseById, titleOf, type M3peCase, type PeVariant } from '../scripts/m3pe-cases.data';
import { M3PE_OPEN, questionById } from '../scripts/m3pe-questions';
import { blockPrereq } from '../../m2/src/prereq';
import { DUMMY_DISABLED_REASON } from './db-dummy-writer';
import { test, type M3peTestFixtures, type M3peWorkerFixtures } from './fixtures';

export type Fx = M3peTestFixtures & M3peWorkerFixtures;

export const tagsOf = (c: M3peCase) => ['@m3pe', '@smoke', `@${c.area.toLowerCase()}`];

export function gate(c: M3peCase, env: NodeJS.ProcessEnv = process.env): void {
  for (const q of c.questions)
    if (M3PE_OPEN.has(q))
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
export function peCase(id: string, run: (fx: Fx, v: PeVariant, c: M3peCase) => Promise<void>): void {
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
        peConfig,
        settings,
        sessions,
        pii,
        cms,
        owned,
        state,
        appDbWorker,
        dummy,
      }) => {
        gate(c);
        // READ cases block before any call when the dummy write is not allowed here.
        if (c.check === 'READ (dummy)' && !dummy.enabled) blockPrereq('M3PEQ-05', DUMMY_DISABLED_REASON);
        await run(
          {
            log,
            client,
            observe,
            m2Config,
            peConfig,
            settings,
            sessions,
            pii,
            cms,
            owned,
            state,
            appDbWorker,
            dummy,
          },
          v,
          c,
        );
      },
    );
}
