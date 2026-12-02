/**
 * M5FT-KEY-xxx — free-text keys through the Aisle PII test proxy (TEST_TOKEN). Key bytes never leave memory: the
 * reads that return a key use the non-recording KeyReader; only status, key id presence, key length and
 * Cache-Control are asserted.
 */
import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { bearer, bodyOf, dig, NO_AUTH, ROUTES } from '../../src/client';
import { db, note, requireTestToken, saveBio, session, storyRow, textFor } from '../../src/checks';
import { ftCase } from '../../src/define';
import { parseEnvelope } from '../../src/free-text-crypto';

ftCase('M5FT-KEY-001', async (fx) => {
  requireTestToken(fx);
  const res = await fx.client.call(ROUTES.health, { auth: bearer(fx.m2Config.testToken!, 'TEST_TOKEN') });
  fx.observe('health/ready', res);
  expect(res.status).toBe(200);
  expect(bodyOf(res).status, 'status is true').toBe(true);
  expect(dig(res.json(), 'data', 'status'), 'data.status is "ready"').toBe('ready');
});

ftCase('M5FT-KEY-002', async (fx) => {
  requireTestToken(fx);
  const r = await fx.keys.create();
  note(
    'observed',
    `keys create: HTTP ${r.status}, key ${r.keyBytes} bytes, Cache-Control "${r.cacheControl}"`,
  );
  expect(r.status).toBe(201);
  expect(!!r.keyId, 'a key_id is returned').toBe(true);
  expect(r.keyBytes, 'the key is 32 bytes').toBe(32);
  expect(r.cacheControl).toContain('no-store');
});

ftCase('M5FT-KEY-003', async (fx) => {
  requireTestToken(fx);
  let keyId: string | undefined;
  let created: Buffer | undefined;
  if (fx.ftConfig.keyCreate) {
    const c = await fx.keys.create();
    expect(c.status, 'create (opt-in)').toBe(201);
    keyId = c.keyId;
    created = c.key;
    note('observed', 'key id: a key created by this test (M5FT_KEY_CREATE=true)');
  } else {
    // No create: the key id of the owner’s bio envelope (saving a bio first when the owner has none).
    const app = await db(fx);
    const owner = await session(fx, 'owner', 'android');
    let row = await storyRow(fx, app, owner, '');
    if (!row?.envelope) {
      await saveBio(fx, owner, textFor(fx, ['story', 'check']));
      row = await storyRow(fx, app, owner, '');
    }
    expect(!!row?.envelope, 'the owner’s bio has an encrypted copy').toBe(true);
    keyId = parseEnvelope(row!.envelope).keyId;
    note('observed', 'key id: free_text_key_id of the owner’s bio envelope (no key created)');
  }
  expect(!!keyId, 'a key id is available').toBe(true);
  const first = await fx.keys.read(keyId!);
  const second = await fx.keys.read(keyId!);
  note('observed', `keys/read: HTTP ${first.status}/${second.status}, key ${first.keyBytes} bytes`);
  expect(first.status).toBe(200);
  expect(second.status).toBe(200);
  expect(first.keyBytes, 'the key is 32 bytes').toBe(32);
  expect(!!first.key && !!second.key && first.key.equals(second.key), 'both reads return the same key').toBe(
    true,
  );
  if (created) expect(first.key!.equals(created), 'the read key equals the created key').toBe(true);
  expect(first.cacheControl).toContain('no-store');
});

ftCase('M5FT-KEY-004', async (fx) => {
  requireTestToken(fx);
  const r = await fx.keys.read(randomUUID());
  note('observed', `keys/read unknown id: HTTP ${r.status}`);
  expect(r.status).toBe(404);
  expect(r.keyBytes, 'no key in the reply').toBe(0);
});

ftCase('M5FT-KEY-005', async (fx) => {
  requireTestToken(fx);
  const res = await fx.client.call(ROUTES.readKey, {
    auth: bearer(fx.m2Config.testToken!, 'TEST_TOKEN'),
    body: { key_id: 'not-a-uuid' },
  });
  fx.observe('keys/read not-a-uuid', res);
  expect(res.status).toBe(422);
  expect(res.rawText(), 'the reply names key_id').toContain('key_id');
  expect(dig(res.json(), 'data', 'key') ?? bodyOf(res).key, 'no key in the reply').toBeUndefined();
});

ftCase('M5FT-KEY-006', async (fx) => {
  const res = await fx.client.call(ROUTES.readKey, { auth: NO_AUTH, body: { key_id: randomUUID() } });
  fx.observe('keys/read without Authorization', res);
  expect(res.status).toBe(401);
  expect(bodyOf(res).key, 'no key in the reply').toBeUndefined();
});
