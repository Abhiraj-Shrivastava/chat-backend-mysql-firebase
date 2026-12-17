import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { createApp } from '../src/app';
import { pool } from '../src/db/mysql';
import { PushNotification, setPushSender } from '../src/services/notifications';

// Needs MySQL (after `npm run db:init`) and Firestore. Push sending is replaced by a fake.
let server: Server;
let base: string;

const run = randomUUID().slice(0, 8);
const alice = `alice_${run}`;
const bob = `bob_${run}`;
const carol = `carol_${run}`;

interface Reply {
  status: number;
  body: any;
}

async function call(method: string, path: string, body?: unknown): Promise<Reply> {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

before(async () => {
  server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  for (const id of [alice, bob, carol]) {
    assert.equal((await call('POST', '/users', { id, name: id })).status, 201);
  }
});

after(async () => {
  server.close();
  await pool.end();
});

describe('1:1 chat', () => {
  let chatId: string;
  const ids: string[] = [];

  it('creates one chat per pair, in either order and under concurrency', async () => {
    const replies = await Promise.all(
      [0, 1, 2, 3, 4, 5].map((i) =>
        call('POST', '/chat/create', i % 2 ? { userAId: alice, userBId: bob } : { userAId: bob, userBId: alice }),
      ),
    );
    chatId = replies[0]!.body.chatId;
    assert.ok(chatId);
    assert.ok(replies.every((r) => r.body.chatId === chatId));
    assert.equal(replies.filter((r) => r.status === 201).length, 1);
  });

  it('rejects bad input', async () => {
    assert.equal((await call('POST', '/chat/create', { userAId: alice, userBId: alice })).status, 400);
    assert.equal((await call('POST', '/chat/create', { userAId: alice, userBId: 'nobody' })).status, 404);
    assert.equal((await call('POST', `/chat/${chatId}/message/send`, { senderId: carol, text: 'hi' })).status, 403);
    assert.equal((await call('POST', `/chat/${chatId}/message/send`, { senderId: alice, text: '  ' })).status, 400);
    assert.equal((await call('GET', `/chat/${randomUUID()}/messages`)).status, 404);
    assert.equal((await call('GET', `/chat/${chatId}/messages?limit=0`)).status, 400);
  });

  it('returns messages oldest first, with limit and paging', async () => {
    for (const text of ['one', 'two', 'three']) {
      const reply = await call('POST', `/chat/${chatId}/message/send`, { senderId: alice, text });
      assert.equal(reply.status, 201);
      ids.push(reply.body.messageId);
    }
    const all = await call('GET', `/chat/${chatId}/messages?limit=50`);
    assert.deepEqual(all.body.messages.map((m: any) => m.text), ['one', 'two', 'three']);
    const latest = await call('GET', `/chat/${chatId}/messages?limit=2`);
    assert.deepEqual(latest.body.messages.map((m: any) => m.text), ['two', 'three']);
    const older = await call('GET', `/chat/${chatId}/messages?limit=2&before=${ids[1]}`);
    assert.deepEqual(older.body.messages.map((m: any) => m.text), ['one']);
  });

  it('records a read receipt once', async () => {
    const path = `/chat/${chatId}/message/${ids[0]}/read`;
    const first = await call('POST', path, { userId: bob });
    const second = await call('POST', path, { userId: bob });
    assert.equal(first.status, 200);
    assert.equal(second.body.readAt, first.body.readAt);
    const all = await call('GET', `/chat/${chatId}/messages`);
    assert.equal(all.body.messages[0].readBy[bob], first.body.readAt);
    assert.equal((await call('POST', path, { userId: alice })).status, 400);
    assert.equal((await call('POST', `/chat/${chatId}/message/missing/read`, { userId: bob })).status, 404);
  });

  it('never moves last seen backwards', async () => {
    const path = `/chat/${chatId}/lastseen`;
    assert.equal((await call('POST', path, { userId: bob, messageId: ids[1] })).body.lastSeenMessageId, ids[1]);
    assert.equal((await call('POST', path, { userId: bob, messageId: ids[0] })).body.lastSeenMessageId, ids[1]);
    assert.equal((await call('POST', path, { userId: bob, messageId: ids[2] })).body.lastSeenMessageId, ids[2]);
    const state = await call('GET', path);
    assert.equal(state.body.lastSeen[0].lastSeenMessageId, ids[2]);
    assert.equal((await call('POST', path, { userId: bob, messageId: 'missing' })).status, 404);
  });

  it('lets only the sender edit and delete', async () => {
    const path = `/chat/${chatId}/message/${ids[2]}`;
    assert.equal((await call('PATCH', path, { userId: bob, text: 'x' })).status, 403);
    const edited = await call('PATCH', path, { userId: alice, text: 'THREE' });
    assert.equal(edited.body.text, 'THREE');
    assert.ok(edited.body.editedAt);
    const deleted = await call('DELETE', path, { userId: alice });
    assert.equal(deleted.body.deleted, true);
    assert.equal(deleted.body.text, '');
    assert.equal((await call('PATCH', path, { userId: alice, text: 'again' })).status, 409);
  });

  it('lists chats with member ids', async () => {
    const reply = await call('GET', `/user/${alice}/chats`);
    const chat = reply.body.chats.find((c: any) => c.chatId === chatId);
    assert.deepEqual([...chat.memberIds].sort(), [alice, bob].sort());
    assert.equal((await call('GET', '/user/nobody/chats')).status, 404);
  });
});

describe('push notifications', () => {
  it('notifies the other members and drops dead tokens', async () => {
    const sent: PushNotification[] = [];
    setPushSender(async (notification) => {
      sent.push(notification);
      return [`dead_${run}`];
    });
    for (const [user, token] of [[alice, `a_${run}`], [bob, `b_${run}`], [bob, `dead_${run}`]]) {
      assert.equal((await call('POST', `/users/${user}/devices`, { token })).status, 204);
    }
    const { chatId } = (await call('POST', '/chat/create', { userAId: alice, userBId: bob })).body;
    const send = () => call('POST', `/chat/${chatId}/message/send`, { senderId: alice, text: 'ping' });
    // The push runs after the response, so give it a moment.
    const settle = () => new Promise((resolve) => setTimeout(resolve, 500));

    await send();
    await settle();
    assert.deepEqual([...sent[0]!.tokens].sort(), [`b_${run}`, `dead_${run}`]);
    assert.equal(sent[0]!.body, 'ping');

    await send();
    await settle();
    assert.deepEqual(sent[1]!.tokens, [`b_${run}`]);

    assert.equal((await call('DELETE', `/users/${bob}/devices`, { token: `b_${run}` })).status, 204);
    await send();
    await settle();
    assert.equal(sent.length, 2);
  });
});

describe('group chat', () => {
  it('manages members and keeps an admin', async () => {
    const created = await call('POST', '/chat/group', { creatorId: alice, name: 'Team', memberIds: [bob] });
    assert.equal(created.status, 201);
    const { chatId } = created.body;
    const members = `/chat/${chatId}/members`;

    assert.equal((await call('POST', members, { actorId: bob, userId: carol })).status, 403);
    assert.equal((await call('POST', members, { actorId: alice, userId: carol })).status, 201);
    assert.equal((await call('POST', members, { actorId: alice, userId: carol })).status, 409);
    assert.equal((await call('PATCH', `/chat/${chatId}`, { actorId: alice, name: 'Crew' })).status, 200);

    // The only admin leaves, so the longest-standing member is promoted.
    assert.equal((await call('DELETE', `${members}/${alice}`, { actorId: alice })).status, 204);
    assert.equal((await call('DELETE', `${members}/${carol}`, { actorId: bob })).status, 204);
    const chats = await call('GET', `/user/${bob}/chats`);
    const group = chats.body.chats.find((c: any) => c.chatId === chatId);
    assert.equal(group.name, 'Crew');
    assert.deepEqual(group.memberIds, [bob]);
  });
});
