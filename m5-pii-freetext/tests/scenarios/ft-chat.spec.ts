/**
 * M5FT-CHT-xxx — chat (chat_messages: content / encrypted_free_text_content, previous_message /
 * encrypted_free_text_previous_message; chat_conversations: last_message / encrypted_free_text_last_message).
 * The pair is the owner (A) and the partner (B), connected by the suite’s setup (src/checks.ts pair()).
 * messages/send updates the conversation at once; the chat_messages row is written by ChatMessageWorker (async).
 */
import { expect } from '@playwright/test';
import { bodyOf, NO_AUTH, ROUTES } from '../../src/client';
import {
  admin,
  chatCursor,
  chatRole,
  chatLatest,
  clearKeys,
  connectedList,
  conversationRow,
  db,
  decryptText,
  dummyWrite,
  expectCachesAfterWrite,
  expectBothCopies,
  expectOk,
  expectReadEqualsDecrypted,
  note,
  pair,
  requireDummy,
  requireTestToken,
  sendMessage,
  textFor,
  waitForNewChatRow,
  webSession,
} from '../../src/checks';
import { ftCase, type Fx } from '../../src/define';
import { conversationKey, piiKey } from '../../src/redis-keys';
import { userAuth, type FtSession } from '../../src/session';
import { expectedChat } from '../../src/texts';

/**
 * Send as `sender` and run the WRITE check on the new chat_messages row (content + previous_message). `rowOwner` is
 * the same account’s app session (its user id scopes the read-only SELECT; a web login reply may not carry it).
 */
async function writeChat(
  fx: Fx,
  sender: FtSession,
  rowOwner: FtSession,
  toRef: string,
  conv: string,
  text: string,
  quote: string,
) {
  requireTestToken(fx);
  const app = await db(fx);
  const before = await chatLatest(fx, app, rowOwner, conv, text, quote);
  const lastBefore = await conversationRow(fx, app, rowOwner, conv, expectedChat(text));
  const res = await sendMessage(fx, sender, toRef, text, quote);
  fx.observe('messages/send', res);
  expectOk(res, 'messages/send');
  if (sender.platform !== 'web') expect(bodyOf(res).status, 'reply status is true').toBe(true);
  const row = await waitForNewChatRow(
    fx,
    app,
    rowOwner,
    conv,
    expectedChat(text),
    expectedChat(quote),
    before?.id,
  );
  expect(row, 'a new chat_messages row within 30 s (ChatMessageWorker)').toBeTruthy();
  await expectBothCopies(
    fx,
    'chat_messages.content',
    'chatContent',
    undefined,
    row!.content,
    expectedChat(text),
  );
  await expectBothCopies(
    fx,
    'chat_messages.previous_message',
    'chatPrevious',
    undefined,
    row!.previous,
    expectedChat(quote),
  );
  await expectCachesAfterWrite(fx, {
    label: 'chat message',
    oldKey: conversationKey(conv),
    pii: [
      { field: 'chatContent', rowId: row!.id, expected: expectedChat(text) },
      { field: 'chatPrevious', rowId: row!.id, expected: expectedChat(quote) },
    ],
    current: expectedChat(text),
    previous: await decryptText(fx, lastBefore?.envelope, 'conversationLast'),
    readBack: () =>
      fx.client.call(ROUTES.chatMessages, {
        auth: userAuth(rowOwner),
        device: rowOwner.device,
        body: { conversation_id: conv, created_at: chatCursor(), page: 1 },
      }),
  });
}

ftCase('M5FT-CHT-001', async (fx, v) => {
  const { a, b, conv } = await pair(fx, v as 'android' | 'ios');
  await writeChat(
    fx,
    a,
    a,
    b.ref!,
    conv,
    textFor(fx, ['chat', 'alpha'], v),
    textFor(fx, ['quote', 'alpha'], v),
  );
});

ftCase('M5FT-CHT-002', async (fx, v) => {
  requireTestToken(fx);
  const app = await db(fx);
  const { a, b, conv } = await pair(fx, v as 'android' | 'ios');
  const text = textFor(fx, ['chat', 'bravo'], v);
  const before = await conversationRow(fx, app, a, conv, text);
  const res = await sendMessage(fx, a, b.ref!, text, textFor(fx, ['quote', 'bravo'], v));
  fx.observe('messages/send', res);
  expectOk(res, 'messages/send');
  const after = await conversationRow(fx, app, a, conv, text);
  await expectBothCopies(
    fx,
    'chat_conversations.last_message',
    'conversationLast',
    before?.envelope,
    after,
    text,
  );
  await expectCachesAfterWrite(fx, {
    label: 'conversation last message',
    oldKey: conversationKey(conv),
    pii: [{ field: 'conversationLast', rowId: conv, expected: text }],
    current: text,
    previous: await decryptText(fx, before?.envelope, 'conversationLast'),
    readBack: () =>
      fx.client.call(ROUTES.listConnected, {
        auth: userAuth(a),
        device: a.device,
        query: { page: '1', items_per_page: '20' },
      }),
  });
});

ftCase('M5FT-CHT-003', async (fx) => {
  requireDummy(fx);
  requireTestToken(fx);
  const app = await db(fx);
  const auth = await admin(fx);
  const { a, b, conv } = await pair(fx, 'android');
  const text = textFor(fx, ['chat', 'charlie'], 'android');
  const quote = textFor(fx, ['quote', 'charlie'], 'android');
  const before = await chatLatest(fx, app, a, conv, text, quote);
  expectOk(await sendMessage(fx, a, b.ref!, text, quote), 'messages/send');
  const row = await waitForNewChatRow(fx, app, a, conv, text, quote, before?.id);
  expect(row?.content.plainMatches && row.previous.plainMatches, 'the real message is saved').toBe(true);
  try {
    await dummyWrite(fx, 'chat_messages', 'content', row!.id, a);
    await dummyWrite(fx, 'chat_messages', 'previous_message', row!.id, a);
    await clearKeys(fx, auth, [
      conversationKey(conv),
      piiKey('chatContent', row!.id),
      piiKey('chatPrevious', row!.id),
    ]);
    const res = await fx.client.call(ROUTES.chatMessages, {
      auth: userAuth(b),
      device: b.device,
      body: { conversation_id: conv, created_at: chatCursor(), page: 1 },
    });
    fx.observe('chat/chat_messages (receiver)', res);
    expectOk(res, 'chat/chat_messages');
    const list = res.json();
    const msg = (Array.isArray(list) ? list : []).find(
      (m) => String((m as Record<string, unknown>).message_id) === row!.id,
    ) as Record<string, unknown> | undefined;
    expect(msg, 'the message is in the receiver’s chat_messages page (M5FTQ-04: field names)').toBeTruthy();
    await expectReadEqualsDecrypted(
      fx,
      row!.content.envelope,
      'chatContent',
      [msg!.content, msg!.content_v1, msg!.message],
      text,
      'chat_messages content',
    );
    await expectReadEqualsDecrypted(
      fx,
      row!.previous.envelope,
      'chatPrevious',
      msg!.previous_message,
      quote,
      'chat_messages previous_message',
    );
  } finally {
    // Chat history cannot be edited by API: re-send the text (a new row); the dummy row stays on the suite pair.
    const again = await sendMessage(fx, a, b.ref!, text, quote).catch(() => undefined);
    note(again?.status === 200 ? 'observed' : 'warning', `chat re-send: HTTP ${again?.status ?? 'none'}`);
  }
});

ftCase('M5FT-CHT-004', async (fx) => {
  requireDummy(fx);
  requireTestToken(fx);
  const app = await db(fx);
  const auth = await admin(fx);
  const { a, b, conv } = await pair(fx, 'android');
  const text = textFor(fx, ['chat', 'delta'], 'android');
  expectOk(
    await sendMessage(fx, a, b.ref!, text, textFor(fx, ['quote', 'delta'], 'android')),
    'messages/send',
  );
  const row = await conversationRow(fx, app, a, conv, text);
  expect(row?.plainMatches, 'the real last message is saved').toBe(true);
  try {
    await dummyWrite(fx, 'chat_conversations', 'last_message', row!.id, a);
    await clearKeys(fx, auth, [conversationKey(conv), piiKey('conversationLast', conv)]);
    const res = await fx.client.call(ROUTES.listConnected, {
      auth: userAuth(b),
      device: b.device,
      query: { page: '1', items_per_page: '20' },
    });
    fx.observe('list_connected_profiles (receiver)', res);
    expectOk(res, 'list_connected_profiles');
    const list = connectedList(res);
    note('observed', `list_connected_profiles (receiver): ${list.length} conversation(s) listed`);
    const item = list.find((c) => String(c.conversation_id) === conv);
    expect(item, 'the pair’s conversation is listed (M5FTQ-04 / M5FTQ-13)').toBeTruthy();
    await expectReadEqualsDecrypted(
      fx,
      row!.envelope,
      'conversationLast',
      item!.message,
      text,
      'list_connected_profiles message',
    );
  } finally {
    const again = await sendMessage(fx, a, b.ref!, text, textFor(fx, ['quote', 'delta'], 'android')).catch(
      () => undefined,
    );
    note(again?.status === 200 ? 'observed' : 'warning', `chat re-send: HTTP ${again?.status ?? 'none'}`);
  }
});

ftCase('M5FT-CHT-005', async (fx) => {
  const device = fx.sessions.anonDevice('android');
  const calls = [
    {
      name: 'messages/send',
      route: ROUTES.messagesSend,
      body: { ref: 'none', text: textFor(fx, ['chat', 'echo']) },
    },
    {
      name: 'chat/chat_messages',
      route: ROUTES.chatMessages,
      body: { conversation_id: '0', created_at: chatCursor(), page: 1 },
    },
    {
      name: 'list_connected_profiles',
      route: ROUTES.listConnected,
      query: { page: '1', items_per_page: '20' },
    },
  ];
  for (const c of calls) {
    const res = await fx.client.call(c.route, {
      auth: NO_AUTH,
      device,
      ...(c.body ? { body: c.body } : {}),
      ...(c.query ? { query: c.query } : {}),
    });
    fx.observe(`${c.name} without token`, res);
    expect.soft(res.status, `${c.name}: HTTP status`).toBe(401);
    expect.soft(res.rawText(), `${c.name}: body`).toContain('unauthorized_request');
  }
});

ftCase('M5FT-CHT-006', async (fx) => {
  const { a, b, conv } = await pair(fx, 'android');
  const aWeb = await webSession(fx, chatRole(fx));
  await writeChat(
    fx,
    aWeb,
    a,
    b.ref!,
    conv,
    textFor(fx, ['chat', 'web', 'alpha'], 'web'),
    textFor(fx, ['quote', 'web'], 'web'),
  );
});
