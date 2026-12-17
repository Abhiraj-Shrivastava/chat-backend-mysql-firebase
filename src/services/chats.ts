import { randomUUID } from 'node:crypto';
import { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { pool, withTransaction } from '../db/mysql';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { assertUsersExist } from './users';

export type ChatType = 'direct' | 'group';
export type Role = 'admin' | 'member';

export interface ChatSummary {
  chatId: string;
  type: ChatType;
  name: string | null;
  memberIds: string[];
  createdAt: string;
}

interface ChatRow extends RowDataPacket {
  id: string;
  type: ChatType;
  name: string | null;
  created_at: Date;
}

interface MemberRow extends RowDataPacket {
  chat_id: string;
  user_id: string;
  role: Role;
}

export async function createOrGetDirectChat(
  userAId: string,
  userBId: string,
): Promise<{ chatId: string; created: boolean }> {
  if (userAId === userBId) throw badRequest('userAId and userBId must be different');
  await assertUsersExist([userAId, userBId]);
  const directKey = [userAId, userBId].sort().join(':');

  return withTransaction(async (conn) => {
    const newId = randomUUID();
    // A concurrent insert of the same pair blocks here until the other transaction
    // commits, then becomes a no-op, so both callers read the same row below.
    await conn.execute(
      `INSERT INTO chats (id, type, direct_key) VALUES (?, 'direct', ?)
       ON DUPLICATE KEY UPDATE id = id`,
      [newId, directKey],
    );
    const [rows] = await conn.execute<ChatRow[]>('SELECT id FROM chats WHERE direct_key = ?', [directKey]);
    const chatId = rows[0]!.id;
    const created = chatId === newId;
    if (created) {
      await conn.query('INSERT INTO chat_members (chat_id, user_id) VALUES ?', [
        [
          [chatId, userAId],
          [chatId, userBId],
        ],
      ]);
    }
    return { chatId, created };
  });
}

/** Throws 404 for an unknown chat and 403 for a user who is not in it. */
export async function assertMember(chatId: string, userId: string): Promise<void> {
  const [rows] = await pool.execute<RowDataPacket[]>(
    `SELECT m.user_id FROM chats c
     LEFT JOIN chat_members m ON m.chat_id = c.id AND m.user_id = ?
     WHERE c.id = ?`,
    [userId, chatId],
  );
  if (rows.length === 0) throw notFound('Chat not found');
  if (rows[0]!['user_id'] === null) throw forbidden(`User ${userId} is not a member of this chat`);
}

export async function assertChatExists(chatId: string): Promise<void> {
  const [rows] = await pool.execute<RowDataPacket[]>('SELECT 1 FROM chats WHERE id = ?', [chatId]);
  if (rows.length === 0) throw notFound('Chat not found');
}

export async function listUserChats(userId: string): Promise<ChatSummary[]> {
  await assertUsersExist([userId]);
  const [chats] = await pool.execute<ChatRow[]>(
    `SELECT c.id, c.type, c.name, c.created_at
     FROM chats c JOIN chat_members m ON m.chat_id = c.id
     WHERE m.user_id = ?
     ORDER BY c.created_at DESC, c.id`,
    [userId],
  );
  if (chats.length === 0) return [];

  const [members] = await pool.query<MemberRow[]>(
    'SELECT chat_id, user_id FROM chat_members WHERE chat_id IN (?) ORDER BY joined_at, user_id',
    [chats.map((chat) => chat.id)],
  );
  const byChat = new Map<string, string[]>();
  for (const member of members) {
    const list = byChat.get(member.chat_id) ?? [];
    list.push(member.user_id);
    byChat.set(member.chat_id, list);
  }
  return chats.map((chat) => ({
    chatId: chat.id,
    type: chat.type,
    name: chat.name,
    memberIds: byChat.get(chat.id) ?? [],
    createdAt: chat.created_at.toISOString(),
  }));
}

// ---- Group chats ----

export async function createGroupChat(
  creatorId: string,
  name: string,
  memberIds: string[],
): Promise<{ chatId: string; memberIds: string[] }> {
  const allMembers = [...new Set([creatorId, ...memberIds])];
  await assertUsersExist(allMembers);
  const chatId = randomUUID();
  await withTransaction(async (conn) => {
    await conn.execute(`INSERT INTO chats (id, type, name) VALUES (?, 'group', ?)`, [chatId, name]);
    await conn.query('INSERT INTO chat_members (chat_id, user_id, role) VALUES ?', [
      allMembers.map((id) => [chatId, id, id === creatorId ? 'admin' : 'member']),
    ]);
  });
  return { chatId, memberIds: allMembers };
}

/** Locks the group row so that membership changes to one group run one at a time. */
async function lockGroup(conn: PoolConnection, chatId: string, actorId: string): Promise<Role> {
  const [chats] = await conn.execute<ChatRow[]>('SELECT type FROM chats WHERE id = ? FOR UPDATE', [chatId]);
  if (!chats[0]) throw notFound('Chat not found');
  if (chats[0].type !== 'group') throw badRequest('Only group chats can be managed');
  const [members] = await conn.execute<MemberRow[]>(
    'SELECT role FROM chat_members WHERE chat_id = ? AND user_id = ? FOR UPDATE',
    [chatId, actorId],
  );
  if (!members[0]) throw forbidden(`User ${actorId} is not a member of this chat`);
  return members[0].role;
}

export async function renameGroup(chatId: string, actorId: string, name: string): Promise<void> {
  await withTransaction(async (conn) => {
    if ((await lockGroup(conn, chatId, actorId)) !== 'admin') throw forbidden('Only an admin can rename the group');
    await conn.execute('UPDATE chats SET name = ? WHERE id = ?', [name, chatId]);
  });
}

export async function addGroupMember(chatId: string, actorId: string, userId: string): Promise<void> {
  await assertUsersExist([userId]);
  await withTransaction(async (conn) => {
    if ((await lockGroup(conn, chatId, actorId)) !== 'admin') throw forbidden('Only an admin can add members');
    const [result] = await conn.execute<ResultSetHeader>(
      'INSERT IGNORE INTO chat_members (chat_id, user_id) VALUES (?, ?)',
      [chatId, userId],
    );
    if (result.affectedRows === 0) throw conflict(`User ${userId} is already a member`);
  });
}

/** Admins can remove anyone; members can remove themselves (leave). */
export async function removeGroupMember(chatId: string, actorId: string, userId: string): Promise<void> {
  await withTransaction(async (conn) => {
    const role = await lockGroup(conn, chatId, actorId);
    if (actorId !== userId && role !== 'admin') throw forbidden('Only an admin can remove other members');
    const [result] = await conn.execute<ResultSetHeader>(
      'DELETE FROM chat_members WHERE chat_id = ? AND user_id = ?',
      [chatId, userId],
    );
    if (result.affectedRows === 0) throw notFound(`User ${userId} is not a member of this chat`);

    // Never leave a non-empty group without an admin.
    const [remaining] = await conn.execute<MemberRow[]>(
      'SELECT user_id, role FROM chat_members WHERE chat_id = ? ORDER BY joined_at, user_id FOR UPDATE',
      [chatId],
    );
    const next = remaining[0];
    if (next && !remaining.some((member) => member.role === 'admin')) {
      await conn.execute(`UPDATE chat_members SET role = 'admin' WHERE chat_id = ? AND user_id = ?`, [
        chatId,
        next.user_id,
      ]);
    }
  });
}
