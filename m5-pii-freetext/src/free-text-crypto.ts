/**
 * Decrypts an Aisle free-text envelope in memory (Node crypto) — the same scheme as Pii::FreeTextEncryption
 * (app/services/pii/free_text_encryption.rb, aisle_new origin/develop_new 972fa06 — from code, confirm with Dev):
 *
 *   envelope (the encrypted_free_text_* column) = JSON {version: 1, free_text_key_id, nonce, ciphertext, auth_tag},
 *     nonce / ciphertext / auth_tag base64 (strict); an older envelope may carry key_id instead of free_text_key_id.
 *   cipher = AES-256-GCM, 12-byte nonce, key = the 32-byte key of free_text_key_id (POST …/free-text/keys/read).
 *   AAD    = JSON.generate of the context with keys sorted: {data_category: "free_text", field, resource_type}
 *            (Pii::FreeTextStore#context + FreeTextEncryption#auth_data), i.e. compact JSON, no spaces.
 *
 * Keys, envelopes and plaintexts are never logged, attached or put into an assertion message.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/** resource_type / field of each free-text column (models’ FreeTextStore.read/write calls). */
export const FT_FIELDS = {
  storyAbout: {
    table: 'account_stories',
    plain: 'about',
    encrypted: 'encrypted_free_text_about',
    resourceType: 'account_story',
    field: 'account_story_about',
  },
  icebreakerAnswer: {
    table: 'intro_answers',
    plain: 'answer',
    encrypted: 'encrypted_free_text_answer',
    resourceType: 'introduction_answer',
    field: 'introduction_answer_answer',
  },
  chatContent: {
    table: 'chat_messages',
    plain: 'content',
    encrypted: 'encrypted_free_text_content',
    resourceType: 'chat_message',
    field: 'chat_message_content',
  },
  chatPrevious: {
    table: 'chat_messages',
    plain: 'previous_message',
    encrypted: 'encrypted_free_text_previous_message',
    resourceType: 'chat_message',
    field: 'chat_message_previous_message',
  },
  conversationLast: {
    table: 'chat_conversations',
    plain: 'last_message',
    encrypted: 'encrypted_free_text_last_message',
    resourceType: 'chat_conversation',
    field: 'chat_conversation_last_message',
  },
} as const;
export type FtFieldName = keyof typeof FT_FIELDS;
export interface FtContext {
  resourceType: string;
  field: string;
}
export const contextOf = (f: FtFieldName): FtContext => ({
  resourceType: FT_FIELDS[f].resourceType,
  field: FT_FIELDS[f].field,
});

export const ENVELOPE_VERSION = 1;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

export class EnvelopeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EnvelopeError';
  }
}

/** The AAD bytes: compact JSON with sorted keys, byte-equal to Ruby JSON.generate for these ASCII values. */
export function aadFor(ctx: FtContext): Buffer {
  const obj: Record<string, string> = {
    data_category: 'free_text',
    field: ctx.field,
    resource_type: ctx.resourceType,
  };
  const sorted = Object.fromEntries(
    Object.keys(obj)
      .sort()
      .map((k) => [k, obj[k]!]),
  );
  return Buffer.from(JSON.stringify(sorted), 'utf8');
}

export interface Envelope {
  version: number;
  keyId: string;
  nonce: Buffer;
  ciphertext: Buffer;
  authTag: Buffer;
}

const B64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
function strictB64(v: unknown, name: string): Buffer {
  if (typeof v !== 'string' || !B64.test(v)) throw new EnvelopeError(`envelope ${name} is not strict base64`);
  return Buffer.from(v, 'base64');
}

/** Parse the encrypted column (never echoes its content in an error). */
export function parseEnvelope(raw: unknown): Envelope {
  let env: unknown = raw;
  if (typeof raw === 'string') {
    try {
      env = JSON.parse(raw);
    } catch {
      throw new EnvelopeError('envelope is not JSON');
    }
  }
  if (!env || typeof env !== 'object' || Array.isArray(env))
    throw new EnvelopeError('envelope is not an object');
  const e = env as Record<string, unknown>;
  if (Number(e.version) !== ENVELOPE_VERSION) throw new EnvelopeError('unsupported envelope version');
  const keyId = e.free_text_key_id ?? e.key_id;
  if (typeof keyId !== 'string' || !keyId) throw new EnvelopeError('envelope has no free_text_key_id');
  const nonce = strictB64(e.nonce, 'nonce');
  const authTag = strictB64(e.auth_tag, 'auth_tag');
  if (typeof e.ciphertext !== 'string') throw new EnvelopeError('envelope has no ciphertext');
  const ciphertext = e.ciphertext === '' ? Buffer.alloc(0) : strictB64(e.ciphertext, 'ciphertext');
  if (nonce.length !== NONCE_BYTES) throw new EnvelopeError('nonce is not 12 bytes');
  if (authTag.length !== TAG_BYTES) throw new EnvelopeError('auth_tag is not 16 bytes');
  return { version: ENVELOPE_VERSION, keyId, nonce, ciphertext, authTag };
}

/** Decrypt an envelope with its 32-byte key. Throws EnvelopeError (no content) on a wrong key, AAD or tamper. */
export function decryptEnvelope(env: Envelope, key: Buffer, ctx: FtContext): string {
  if (key.length !== 32) throw new EnvelopeError('free-text key is not 32 bytes');
  try {
    const d = createDecipheriv('aes-256-gcm', key, env.nonce, { authTagLength: TAG_BYTES });
    d.setAAD(aadFor(ctx));
    d.setAuthTag(env.authTag);
    return Buffer.concat([d.update(env.ciphertext), d.final()]).toString('utf8');
  } catch {
    throw new EnvelopeError('decryption failed (wrong key, wrong context or tampered envelope)');
  }
}

/** Build an envelope the way Aisle does (self-tests only: a vector made in-test, never a real key). */
export function encryptForTest(plaintext: string, key: Buffer, keyId: string, ctx: FtContext): string {
  const nonce = randomBytes(NONCE_BYTES);
  const c = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_BYTES });
  c.setAAD(aadFor(ctx));
  const ct = Buffer.concat([c.update(Buffer.from(plaintext, 'utf8')), c.final()]);
  return JSON.stringify({
    version: ENVELOPE_VERSION,
    free_text_key_id: keyId,
    nonce: nonce.toString('base64'),
    ciphertext: ct.toString('base64'),
    auth_tag: c.getAuthTag().toString('base64'),
  });
}
