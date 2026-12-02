/**
 * The PII copy of a user’s email, read through the M1 Aisle PII facade client (m1/src/clients/aisle-pii-client.ts):
 *
 *   POST /V1/api/v1/pii-test/read {user_id, field_names: ["EMAIL"]}  (Bearer AISLE_TEST_TOKEN)
 *   → 200 {message, data: {tenant_id, user_id, items: [{field, value, …}], count}}   (M1, observed 2026-09-29)
 *
 * The email write of the app (Pii::FieldStore.set_email) stores it for the user_id in the PII service; this is the
 * QA-side view of that copy. The client has NO exchange recorder (the reply carries the value) and the value is only
 * compared in memory: callers get a boolean plus status / count, never the value in a message.
 */
import { AislePiiClient } from '../../m1/src/clients/aisle-pii-client';
import type { Logger } from '../../core/utils/logger';
import type { Secret } from '../../core/utils/secret';

export interface PiiEmailRead {
  status: number;
  /** Number of EMAIL items in the reply (0 when none). */
  count: number;
  /** The value — compare only, never log. */
  value: string | undefined;
}

/** Pull the EMAIL value out of a read reply (top-level or under `data`). */
export function emailOf(body: unknown): { count: number; value: string | undefined } {
  const b = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const d = b.data && typeof b.data === 'object' ? (b.data as Record<string, unknown>) : b;
  const items = Array.isArray(d.items) ? (d.items as Record<string, unknown>[]) : [];
  const email = items.filter((i) => String(i.field ?? '').toUpperCase() === 'EMAIL');
  const v = email[0]?.value;
  return { count: email.length, value: typeof v === 'string' ? v : undefined };
}

export class PiiEmailReader {
  private readonly client: AislePiiClient | undefined;

  constructor(settings: { baseUrl: string; timeoutMs: number }, log: Logger, testToken: Secret | undefined) {
    this.client = testToken
      ? new AislePiiClient({
          // The M1 facade paths are relative to …/V1 (AISLE_BASE_URL); the M2 base URL is the bare origin.
          baseUrl: `${settings.baseUrl.replace(/\/+$/, '')}/V1`,
          timeoutMs: settings.timeoutMs,
          retryPolicy: { maxRetries: 0, baseDelayMs: 0 },
          logger: log,
          token: testToken,
        })
      : undefined;
  }

  get configured(): boolean {
    return !!this.client;
  }

  async read(userId: string): Promise<PiiEmailRead> {
    if (!this.client) throw new Error('AISLE_TEST_TOKEN (TEST_TOKEN) is not configured');
    if (!/^\d+$/.test(userId)) throw new Error('user id is not numeric');
    const res = await this.client.readPii({ user_id: userId, field_names: ['EMAIL'] });
    return { status: res.status, ...emailOf(res.json()) };
  }
}
