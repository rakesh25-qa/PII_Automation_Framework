/**
 * The ONLY database writes of the M3 personal-email suite: the "dummy" step of the READ cases (user-confirmed method)
 * and its restore. core/db stays READ ONLY — this is a separate helper with its own guard. It can run exactly:
 *
 *   UPDATE account_emails SET name = $1 WHERE id = $2 AND name = $3
 *     AND (SELECT count(*) FROM profiles p WHERE p.email_id = account_emails.id) = 1
 *     AND EXISTS (SELECT 1 FROM profiles p WHERE p.email_id = account_emails.id AND p.user_id = ANY($4))
 *
 * i.e. one account_emails row, by id, whose CURRENT name is the expected suite value, referenced by exactly one
 * profile, and that profile belongs to a suite 1071 account. Only two transitions are allowed:
 *   dummy:   <the suite’s real synthetic email>  →  qa-dummy-plain-…@<test domain>
 *   restore: qa-dummy-plain-…@<test domain>      →  <the suite’s real synthetic email>
 * (account_emails is a lookup table: one row per address, profiles.email_id points to it — db/schema.rb and
 * app/models/account/email.rb, aisle_new origin/develop_new 972fa06; from code, confirm with Dev.)
 *
 * Before anything is sent: M3PE_DB_DUMMY_WRITE=true, both values on the patterns above (test domain only), a numeric
 * row id and a non-empty list of suite user ids (each one an id the suite logged into with a 1071 number). The UPDATE
 * runs in its own transaction and must affect EXACTLY one row, otherwise it is rolled back and throws. Errors never
 * carry connection details, SQL values or row data.
 */
import { createRequire } from 'node:module';
import type { DbSettings } from '../../core/db/db-client';
import type { M3peConfig } from './config';
import { dummyPattern, realPattern } from './emails';

export const DUMMY_DISABLED_REASON = 'needs dummy write — set M3PE_DB_DUMMY_WRITE=true';

export const DUMMY_SQL =
  'UPDATE account_emails SET name = $1 WHERE id = $2::bigint AND name = $3 ' +
  'AND (SELECT count(*) FROM profiles p WHERE p.email_id = account_emails.id) = 1 ' +
  'AND EXISTS (SELECT 1 FROM profiles p WHERE p.email_id = account_emails.id AND p.user_id = ANY($4::bigint[]))';

export class DummyWriteGuardError extends Error {
  constructor(message: string) {
    super(`Dummy DB write refused (not sent): ${message}`);
    this.name = 'DummyWriteGuardError';
  }
}

export interface EmailRowWrite {
  /** account_emails.id of the suite’s row. */
  rowId: string;
  /** The value the row must hold now. */
  from: string;
  /** The value to write. */
  to: string;
  suiteUserIds: readonly string[];
}

/** Why a write may not run, or undefined when it may. Never echoes values or ids. */
export function dummyRefusal(
  w: EmailRowWrite,
  enabled: boolean,
  suite: ReadonlySet<string>,
  domain: string,
): string | undefined {
  if (!enabled) return DUMMY_DISABLED_REASON;
  if (!/^\d+$/.test(w.rowId)) return 'row id is not numeric';
  const real = realPattern(domain);
  const dummy = dummyPattern(domain);
  const toDummy = real.test(w.from) && dummy.test(w.to);
  const restore = dummy.test(w.from) && real.test(w.to);
  if (!toDummy && !restore)
    return 'only suite email → dummy email, or dummy email → suite email, on the test domain';
  if (w.suiteUserIds.length === 0) return 'no suite user ids';
  for (const id of w.suiteUserIds)
    if (!/^\d+$/.test(id) || !suite.has(id)) return 'a user id is not a suite-created 1071 account';
  return undefined;
}

interface PgClient {
  query(sql: string, params?: unknown[]): Promise<{ rowCount: number | null }>;
  release(): void;
}
interface PgPool {
  connect(): Promise<PgClient>;
  end(): Promise<void>;
}

export class DbDummyWriter {
  private pool: PgPool | undefined;

  constructor(
    private readonly config: M3peConfig,
    private readonly db: DbSettings,
    /** The suite’s own 1071 account user ids, read fresh for every write. */
    private readonly suiteIds: () => ReadonlySet<string>,
  ) {}

  get enabled(): boolean {
    return this.config.dbDummyWrite;
  }

  /** Change one suite account_emails row (dummy or restore). Throws unless exactly one row changed. */
  async write(w: EmailRowWrite): Promise<void> {
    const why = dummyRefusal(w, this.enabled, this.suiteIds(), this.config.emailDomain);
    if (why) throw new DummyWriteGuardError(why);
    const client = await this.connect();
    try {
      await client.query('BEGIN');
      const res = await client.query(DUMMY_SQL, [w.to, w.rowId, w.from, [...w.suiteUserIds]]);
      if (res.rowCount !== 1) {
        await client.query('ROLLBACK');
        throw new DummyWriteGuardError(`expected exactly 1 row, got ${String(res.rowCount)} (rolled back)`);
      }
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      if (e instanceof DummyWriteGuardError) throw e;
      const code = (e as { code?: unknown }).code;
      throw new Error(`dummy DB write failed (driver code: ${typeof code === 'string' ? code : 'unknown'})`);
    } finally {
      client.release();
    }
  }

  private async connect(): Promise<PgClient> {
    if (!this.pool) {
      if (this.db.engine !== 'postgres' || !this.db.host)
        throw new DummyWriteGuardError('the app DB is not a configured PostgreSQL database');
      const pg = createRequire(__filename)('pg') as { Pool: new (c: Record<string, unknown>) => PgPool };
      const login = this.config.dbWriteLogin;
      this.pool = new pg.Pool({
        host: this.db.host,
        port: this.db.port ?? 5432,
        database: this.db.database,
        user: login.user ?? this.db.user,
        password: (login.password ?? this.db.password)?.reveal(),
        ssl: this.db.ssl ? { rejectUnauthorized: true } : false,
        max: 1,
        connectionTimeoutMillis: this.db.connectTimeoutMs,
        application_name: 'pii-api-automation-m3pe-dummy',
      });
    }
    return this.pool.connect();
  }

  async close(): Promise<void> {
    await this.pool?.end();
  }
}
