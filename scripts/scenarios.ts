// Runs every test scenario against a running server and prints PASS or FAIL.
// Usage: npm run scenarios   (set BASE_URL to target another address)
import { randomUUID } from 'node:crypto';

const BASE = process.env['BASE_URL'] ?? 'http://localhost:3000';
const run = randomUUID().slice(0, 6);
const [a, b, c] = [`alice_${run}`, `bob_${run}`, `carol_${run}`];
let passed = 0;
let failed = 0;

async function check(label: string, method: string, path: string, expected: number, body?: unknown, verify?: (data: any) => boolean): Promise<any> {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  });
  const text = await res.text();
  const data: any = text ? JSON.parse(text) : null;
  const ok = res.status === expected && (verify ? verify(data) : true);
  ok ? passed++ : failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label} (HTTP ${res.status})${ok ? '' : `  expected ${expected}, got ${text}`}`);
  return data;
}

const texts = (data: any): string => data.messages.map((m: any) => m.text).join(',');

async function main(): Promise<void> {
  console.log('\n-- Setup --');
  for (const id of [a, b, c]) await check(`create user ${id}`, 'POST', '/users', 201, { id, name: id });
  await check('duplicate user is rejected', 'POST', '/users', 409, { id: a, name: 'again' });

  console.log('\n-- 1. Create or get chat --');
  const { chatId } = await check('new chat', 'POST', '/chat/create', 201, { userAId: a, userBId: b });
  await check('same pair returns same chat', 'POST', '/chat/create', 200, { userAId: a, userBId: b }, (d) => d.chatId === chatId);
  await check('reversed pair returns same chat', 'POST', '/chat/create', 200, { userAId: b, userBId: a }, (d) => d.chatId === chatId);
  await check('chat with yourself is rejected', 'POST', '/chat/create', 400, { userAId: a, userBId: a });
  await check('unknown user is rejected', 'POST', '/chat/create', 404, { userAId: a, userBId: `nobody_${run}` });
  await check('missing field is rejected', 'POST', '/chat/create', 400, { userAId: a });
  await check('broken JSON is rejected', 'POST', '/chat/create', 400, '{bad');

  console.log('\n-- 2. Send message --');
  const send = `/chat/${chatId}/message/send`;
  const ids: string[] = [];
  for (const text of ['one', 'two', 'three']) {
    ids.push((await check(`send "${text}"`, 'POST', send, 201, { senderId: a, text })).messageId);
  }
  await check('blank text is rejected', 'POST', send, 400, { senderId: a, text: '   ' });
  await check('text over 4000 characters is rejected', 'POST', send, 400, { senderId: a, text: 'x'.repeat(4001) });
  await check('non-member cannot send', 'POST', send, 403, { senderId: c, text: 'hi' });
  await check('unknown chat is rejected', 'POST', `/chat/${randomUUID()}/message/send`, 404, { senderId: a, text: 'hi' });

  console.log('\n-- 3. Get messages --');
  const list = `/chat/${chatId}/messages`;
  await check('oldest first', 'GET', `${list}?limit=50`, 200, undefined, (d) => texts(d) === 'one,two,three');
  await check('limit returns the newest', 'GET', `${list}?limit=2`, 200, undefined, (d) => texts(d) === 'two,three');
  await check('"before" pages back', 'GET', `${list}?limit=2&before=${ids[1]}`, 200, undefined, (d) => texts(d) === 'one');
  await check('limit=0 is rejected', 'GET', `${list}?limit=0`, 400);
  await check('limit=500 is rejected', 'GET', `${list}?limit=500`, 400);

  console.log('\n-- 4. Mark message read --');
  const readPath = `/chat/${chatId}/message/${ids[0]}/read`;
  const first = await check('receiver marks read', 'POST', readPath, 200, { userId: b });
  await check('marking again keeps first time', 'POST', readPath, 200, { userId: b }, (d) => d.readAt === first.readAt);
  await check('receipt appears on the message', 'GET', list, 200, undefined, (d) => d.messages[0].readBy[b] === first.readAt);
  await check('sender cannot mark own message', 'POST', readPath, 400, { userId: a });
  await check('non-member cannot mark', 'POST', readPath, 403, { userId: c });
  await check('unknown message is rejected', 'POST', `/chat/${chatId}/message/missing/read`, 404, { userId: b });

  console.log('\n-- 5. Last seen --');
  const seen = `/chat/${chatId}/lastseen`;
  await check('set to message 2', 'POST', seen, 200, { userId: b, messageId: ids[1] }, (d) => d.lastSeenMessageId === ids[1]);
  await check('older message does not move it back', 'POST', seen, 200, { userId: b, messageId: ids[0] }, (d) => d.lastSeenMessageId === ids[1]);
  await check('newer message moves it forward', 'POST', seen, 200, { userId: b, messageId: ids[2] }, (d) => d.lastSeenMessageId === ids[2]);
  await check('stored per user', 'GET', seen, 200, undefined, (d) => d.lastSeen.some((s: any) => s.userId === b && s.lastSeenMessageId === ids[2]));
  await check('unknown message is rejected', 'POST', seen, 404, { userId: b, messageId: 'missing' });
  await check('non-member is rejected', 'POST', seen, 403, { userId: c, messageId: ids[0] });

  console.log('\n-- 6. List user chats --');
  await check('chat listed with both members', 'GET', `/user/${a}/chats`, 200, undefined,
    (d) => d.chats.some((x: any) => x.chatId === chatId && [...x.memberIds].sort().join() === [a, b].sort().join()));
  await check('user without chats gets empty list', 'GET', `/user/${c}/chats`, 200, undefined, (d) => d.chats.length === 0);
  await check('unknown user is rejected', 'GET', `/user/nobody_${run}/chats`, 404);

  console.log('\n-- Notification devices --');
  await check('register device', 'POST', `/users/${b}/devices`, 204, { token: `token_${run}` });
  await check('empty token is rejected', 'POST', `/users/${b}/devices`, 400, { token: '' });
  await check('unknown user is rejected', 'POST', `/users/nobody_${run}/devices`, 404, { token: `t2_${run}` });
  await check('message still sends with a device registered', 'POST', send, 201, { senderId: a, text: 'ping' });
  await check('remove device', 'DELETE', `/users/${b}/devices`, 204, { token: `token_${run}` });

  console.log('\n-- Bonus: edit and delete --');
  const msg = `/chat/${chatId}/message/${ids[2]}`;
  await check('other user cannot edit', 'PATCH', msg, 403, { userId: b, text: 'x' });
  await check('sender edits', 'PATCH', msg, 200, { userId: a, text: 'THREE' }, (d) => d.text === 'THREE' && d.editedAt !== null);
  await check('other user cannot delete', 'DELETE', msg, 403, { userId: b });
  await check('sender deletes', 'DELETE', msg, 200, { userId: a }, (d) => d.deleted === true && d.text === '');
  await check('deleted message cannot be edited', 'PATCH', msg, 409, { userId: a, text: 'x' });

  console.log('\n-- Bonus: group chat --');
  const group = await check('create group', 'POST', '/chat/group', 201, { creatorId: a, name: 'Team', memberIds: [b] });
  const members = `/chat/${group.chatId}/members`;
  await check('member cannot add people', 'POST', members, 403, { actorId: b, userId: c });
  await check('admin adds a member', 'POST', members, 201, { actorId: a, userId: c });
  await check('adding twice is rejected', 'POST', members, 409, { actorId: a, userId: c });
  await check('member cannot rename', 'PATCH', `/chat/${group.chatId}`, 403, { actorId: b, name: 'No' });
  await check('admin renames', 'PATCH', `/chat/${group.chatId}`, 200, { actorId: a, name: 'Crew' });
  await check('member cannot remove others', 'DELETE', `${members}/${c}`, 403, { actorId: b });
  await check('only admin leaves', 'DELETE', `${members}/${a}`, 204, { actorId: a });
  await check('next member became admin', 'DELETE', `${members}/${c}`, 204, { actorId: b });
  await check('group shows new name and members', 'GET', `/user/${b}/chats`, 200, undefined,
    (d) => d.chats.some((x: any) => x.chatId === group.chatId && x.name === 'Crew' && x.memberIds.join() === b));
  await check('1:1 chat cannot be managed', 'POST', members.replace(group.chatId, chatId), 400, { actorId: a, userId: c });

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(`Could not run the scenarios. Is the server running at ${BASE}?`, error);
  process.exitCode = 1;
});
