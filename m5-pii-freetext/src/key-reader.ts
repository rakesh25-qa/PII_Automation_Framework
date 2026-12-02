/**
 * Free-text keys through the Aisle PII test proxy (TEST_TOKEN):
 *   POST /V1/api/v1/pii-test/free-text/keys/read {key_id} → 200 {key_id, key (32 bytes, base64), …}, no-store
 *   POST /V1/api/v1/pii-test/free-text/keys {}           → 201 (opt-in only, M5FT_KEY_CREATE=true)
 * Seen on staging 2026-10-01 (M1 AISLE-FT-001 / FT-002). The reply may sit under "data" (Pii::KeyManager reads both).
 *
 * Calls that can return a key go through a client WITHOUT an exchange recorder, and the base64 key is registered
 * with the scrubber ([FREE_TEXT_KEY]) before anything else happens, so it can never reach a report, a log line or an
 * assertion message. Callers get only the bytes (Buffer) plus status / key id / Cache-Control.
 *
 * Revocation is out of scope for this suite and is never called (no route for it exists here).
 */
import type { ApiResponse } from '../../core/http/api-response';
import type { Logger } from '../../core/utils/logger';
import { registerSecretValue } from '../../core/utils/redaction';
import type { Secret } from '../../core/utils/secret';
import { bearer, bodyOf, FtClient, ROUTES, type FtClientSettings } from './client';

export const KEY_PLACEHOLDER = '[FREE_TEXT_KEY]';

export interface KeyReply {
  status: number;
  keyId: string | undefined;
  /** The 32 raw key bytes (undefined when the reply has none). Never log. */
  key: Buffer | undefined;
  /** Length of the decoded key in bytes (0 when none) — safe to show. */
  keyBytes: number;
  cacheControl: string;
}

function keyReply(res: ApiResponse): KeyReply {
  const b = bodyOf(res);
  const d = b.data && typeof b.data === 'object' ? (b.data as Record<string, unknown>) : b;
  const encoded = d.key ?? d.key_base64;
  let key: Buffer | undefined;
  if (typeof encoded === 'string' && encoded) {
    registerSecretValue(encoded, KEY_PLACEHOLDER);
    key = Buffer.from(encoded, 'base64');
  }
  const id = d.free_text_key_id ?? d.key_id ?? d.id;
  return {
    status: res.status,
    keyId: typeof id === 'string' ? id : undefined,
    key,
    keyBytes: key?.length ?? 0,
    cacheControl: (res.header('cache-control') ?? '').toLowerCase(),
  };
}

export class KeyReader {
  private readonly client: FtClient;
  private readonly cache = new Map<string, Buffer>();

  constructor(
    settings: FtClientSettings,
    log: Logger,
    private readonly testToken: Secret | undefined,
  ) {
    this.client = new FtClient(settings, log); // no recorder: replies carry the raw key
  }

  get configured(): boolean {
    return !!this.testToken;
  }

  private auth() {
    if (!this.testToken) throw new Error('AISLE_TEST_TOKEN (TEST_TOKEN) is not configured');
    return bearer(this.testToken, 'TEST_TOKEN');
  }

  /** keys/read for one key id (not cached: the KEY cases look at the reply). */
  async read(keyId: string): Promise<KeyReply> {
    return keyReply(await this.client.call(ROUTES.readKey, { auth: this.auth(), body: { key_id: keyId } }));
  }

  /** The key bytes of `keyId` (cached per worker). Throws (value-free) when the proxy returns no 32-byte key. */
  async keyFor(keyId: string): Promise<Buffer> {
    const have = this.cache.get(keyId);
    if (have) return have;
    const r = await this.read(keyId);
    if (r.status !== 200 || !r.key || r.key.length !== 32)
      throw new Error(`free-text key read: HTTP ${r.status}, key bytes ${r.keyBytes}`);
    this.cache.set(keyId, r.key);
    return r.key;
  }

  /** POST …/free-text/keys (M5FT-KEY-002, opt-in only: a created key cannot be removed by this suite). */
  async create(): Promise<KeyReply> {
    return keyReply(await this.client.call(ROUTES.createKey, { auth: this.auth(), body: {} }));
  }
}
