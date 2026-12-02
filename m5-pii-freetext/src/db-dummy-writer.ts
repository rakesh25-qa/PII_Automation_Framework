/**
 * The ONE database write of the M5 free-text suite: the "dummy" step of the READ cases (user-confirmed method,
 * 2026-11-30): put the fixed text "FT dummy plain" into the PLAIN column of one row the suite just wrote, so a read
 * that still returns the real text can only have come from the encrypted column.
 *
 * core/db stays READ ONLY — this is a separate helper with its own guard, and it can run only:
 *
 *   UPDATE <allow-listed table> SET <its plain column> = 'FT dummy plain'
 *   WHERE id = $2 AND <the row belongs to a suite-created 1071 account>
 *
 * allow-list (db/schema.rb, aisle_new origin/develop_new 972fa06):
 *   account_stories.about · intro_answers.answer · chat_messages.content · chat_messages.previous_message
 *     → scoped by the row’s user_id = ANY(<suite user ids>)
 *   chat_conversations.last_message
 *     → the table has no user_id: scoped by a chat_members row of that conversation with user_id = ANY(<suite ids>)
 *
 * Before anything is sent: M5FT_DB_DUMMY_WRITE=true, table + column on the list, value exactly "FT dummy plain",
 * a numeric row id, and a non-empty list of suite user ids (each one an id the suite logged into with a 1071 number).
 * The UPDATE runs in its own transaction and must affect EXACTLY one row, otherwise it is rolled back and throws.
 * Errors never carry connection details, SQL values or row data.
 */
import { createRequire } from 'node:module';
import type { DbSettings } from '../../core/db/db-client';
import type { M5ftConfig } from './config';

export const DUMMY_TEXT = 'FT dummy plain';
export const DUMMY_DISABLED_REASON = 'needs dummy write — set M5FT_DB_DUMMY_WRITE=true';

export const DUMMY_COLUMNS = {
  account_stories: ['about'],
  intro_answers: ['answer'],
  chat_messages: ['content', 'previous_message'],
  chat_conversations: ['last_message'],
} as const;
export type DummyTable = keyof typeof DUMMY_COLUMNS;

export class DummyWriteGuardError extends Error {
  constructor(message: string) {
    super(`Dummy DB write refused (not sent): ${message}`);
    this.name = 'DummyWriteGuardError';
  }
}

export interface DummyWrite {
  table: string;
  column: string;
  value: string;
  rowId: string;
  suiteUserIds: readonly string[];
}

/** Why a dummy write may not run, or undefined when it may. Never echoes values or ids. */
export function dummyRefusal(
  w: DummyWrite,
  enabled: boolean,
  suite: ReadonlySet<string>,
): string | undefined {
  if (!enabled) return DUMMY_DISABLED_REASON;
  if (!Object.prototype.hasOwnProperty.call(DUMMY_COLUMNS, w.table)) return 'table is not on the allow-list';
  const cols = DUMMY_COLUMNS[w.table as DummyTable] as readonly string[];
  if (!cols.includes(w.column)) return 'column is not the allow-listed plain column of that table';
  if (w.value !== DUMMY_TEXT) return `only the fixed text "${DUMMY_TEXT}" may be written`;
  if (!/^\d+$/.test(w.rowId)) return 'row id is not numeric';
  if (w.suiteUserIds.length === 0) return 'no suite user ids';
  for (const id of w.suiteUserIds)
    if (!/^\d+$/.test(id) || !suite.has(id)) return 'a user id is not a suite-created 1071 account';
  return undefined;
}

/** The exact SQL of an allowed write (only identifiers from the allow-list are ever put into the text). */
export function dummySql(table: DummyTable, column: string): string {
  if (!(DUMMY_COLUMNS[table] as readonly string[]).includes(column))
    throw new DummyWriteGuardError('column is not the allow-listed plain column of that table');
  if (table === 'chat_conversations')
    return `UPDATE chat_conversations SET ${column} = $1 WHERE id = $2::bigint AND EXISTS (SELECT 1 FROM chat_members cm WHERE cm.conversation_id = chat_conversations.id AND cm.user_id = ANY($3::bigint[]))`;
  return `UPDATE ${table} SET ${column} = $1 WHERE id = $2::bigint AND user_id = ANY($3::bigint[])`;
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
    private readonly config: M5ftConfig,
    private readonly db: DbSettings,
    /** The suite’s own 1071 account user ids, read fresh for every write. */
    private readonly suiteIds: () => ReadonlySet<string>,
  ) {}

  get enabled(): boolean {
    return this.config.dbDummyWrite;
  }

  /** Write "FT dummy plain" into one row’s plain column. Throws unless exactly one row changed. */
  async write(w: Omit<DummyWrite, 'value'> & { value?: string }): Promise<void> {
    const full: DummyWrite = { ...w, value: w.value ?? DUMMY_TEXT };
    const why = dummyRefusal(full, this.enabled, this.suiteIds());
    if (why) throw new DummyWriteGuardError(why);
    const sql = dummySql(full.table as DummyTable, full.column);
    const client = await this.connect();
    try {
      await client.query('BEGIN');
      const res = await client.query(sql, [DUMMY_TEXT, full.rowId, [...full.suiteUserIds]]);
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
        application_name: 'pii-api-automation-m5ft-dummy',
      });
    }
    return this.pool.connect();
  }

  async close(): Promise<void> {
    await this.pool?.end();
  }
}
