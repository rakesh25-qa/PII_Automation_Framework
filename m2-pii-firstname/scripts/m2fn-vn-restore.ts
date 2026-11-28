/**
 * Finish an interrupted vernac run: restore every team account still listed in the local restore journal
 * (reports/m2fn-vn/restore-journal.json) — the hide setting through the user’s own toggle, the name with the SAME
 * shared restore as the test teardown (src/vn/restore.ts restoreName: fresh PII read, one rename or a two-step rename,
 * verified with a second fresh PII read, Postgres and the PII row update time) — then drop the entry.
 *
 *   npm run m2fn:vn:restore
 *
 * Same guards as the tests: team numbers only, testapp.koode.co only, read-only DB. Prints only labels (…<digit>),
 * apps and outcomes — never names or tokens.
 */
import path from 'node:path';
import dotenv from 'dotenv';
import { Logger } from '../../core/utils/logger';
import { loadM2Config } from '../../m2/src/config/m2-config';
import { CmsAdmins } from '../src/cms-admin';
import { VN, VnClient } from '../src/vn/client';
import { loadVnConfig } from '../src/vn/config';
import { VnDb } from '../src/vn/db';
import { journalDone, readJournal, restoreName } from '../src/vn/restore';
import { discoverTeam, TeamSessions } from '../src/vn/team';

dotenv.config({ path: path.resolve(__dirname, '../..', process.env.ENV_FILE ?? '.env'), quiet: true });

async function main() {
  const entries = readJournal();
  if (!entries.length) {
    console.log('Restore journal is empty — nothing to restore.');
    return;
  }
  const cfg = loadVnConfig();
  const m2 = loadM2Config();
  const log = new Logger({ level: 'error', toConsole: false });
  const db = VnDb.open(m2, cfg.dbName, cfg.piiDbName);
  if (!db) throw new Error('The read-only vernac DB is not configured');
  const team = await discoverTeam(db, cfg.apps);
  const sessions = new TeamSessions(cfg, log, () => team);
  const cms = new CmsAdmins(
    {
      admin: cfg.admin,
      associate: cfg.associate,
      nonStringKey: undefined,
      redisOutageWindow: false,
      flagWindow: undefined,
      piiOutageWindow: false,
      batchAccounts: false,
    },
    { ...m2, baseUrl: cfg.baseUrl },
    log,
  );
  const auth = await cms.admin();
  if (auth.kind !== 'secret') throw new Error('no CMS admin token');
  const admin = auth.secret;
  const client = new VnClient(cfg.baseUrl, log);
  const env = {
    client,
    admin: async () => admin,
    db,
    team,
    scope: {
      runId: m2.runId,
      env: cfg.redisEnv,
      callerId: cfg.piiCallerId,
      tenants: new Set(Object.values(team.tenants)),
      userIds: new Set(team.users.map((u) => u.userId)),
      refs: new Set(team.users.flatMap((u) => (u.ref ? [u.ref] : []))),
      conversations: new Set(team.conversations.map((c) => c.id)),
    },
  };
  let failed = 0;
  for (const o of entries) {
    const u = team.users.find((x) => x.app === o.app && x.userId === o.userId);
    if (!u) {
      console.log(`${o.app} ${o.label}: user not found in the team lookup — left in the journal`);
      failed++;
      continue;
    }
    const st = (await db.appQuery<Record<string, unknown>>('profileState', [[...db.suite], u.userId]))[0];
    if ((st?.hide_first_name === true) !== o.hide)
      await client.call(VN.toggleHide, { app: u.app, auth: await sessions.token(u), body: {} });
    const name = await restoreName(env, u, o);
    const okHide =
      ((await db.appQuery<Record<string, unknown>>('profileState', [[...db.suite], u.userId]))[0]
        ?.hide_first_name ===
        true) ===
      o.hide;
    if (name.ok && okHide) {
      journalDone(o.key);
      console.log(`${o.app} ${o.label}: restored and verified with a fresh PII read (${name.plan})`);
    } else {
      failed++;
      console.log(
        `${o.app} ${o.label}: NOT restored / verified (name: ${name.detail}; hide ${okHide}) — left in the journal`,
      );
    }
  }
  await db.close();
  if (failed) process.exit(1);
}

main().catch((e) => {
  console.error(String(e));
  process.exit(1);
});
