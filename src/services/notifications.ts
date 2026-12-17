import { getMessaging } from 'firebase-admin/messaging';
import { RowDataPacket } from 'mysql2/promise';
import { pool } from '../db/mysql';
import { firebaseApp } from '../lib/firebase';

export interface PushNotification {
  tokens: string[];
  title: string;
  body: string;
  data: Record<string, string>;
}

/** Sends one notification and returns the tokens that Firebase says are no longer valid. */
export type PushSender = (notification: PushNotification) => Promise<string[]>;

const DEAD_TOKEN_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
]);

const firebaseSender: PushSender = async ({ tokens, title, body, data }) => {
  const dead: string[] = [];
  // Firebase accepts at most 500 tokens per call.
  for (let i = 0; i < tokens.length; i += 500) {
    const batch = tokens.slice(i, i + 500);
    const result = await getMessaging(firebaseApp()).sendEachForMulticast({ tokens: batch, notification: { title, body }, data });
    result.responses.forEach((response, index) => {
      if (response.error && DEAD_TOKEN_CODES.has(response.error.code)) dead.push(batch[index]!);
      else if (response.error) console.warn(`Push failed: ${response.error.code}`);
    });
  }
  return dead;
};

// Without a service account key the API still works; notifications are only logged.
const logSender: PushSender = async ({ tokens }) => {
  console.log(`Push skipped (Firebase not configured): ${tokens.length} device(s)`);
  return [];
};

let sender: PushSender = process.env['GOOGLE_APPLICATION_CREDENTIALS'] ? firebaseSender : logSender;

/** Lets tests capture notifications without calling Firebase. */
export function setPushSender(next: PushSender): void {
  sender = next;
}

export async function registerDevice(userId: string, token: string): Promise<void> {
  // A token belongs to one device, so signing in as another user moves it.
  await pool.query(
    'INSERT INTO device_tokens (token, user_id) VALUES (?, ?) ON DUPLICATE KEY UPDATE user_id = VALUES(user_id)',
    [token, userId],
  );
}

export async function unregisterDevice(userId: string, token: string): Promise<void> {
  await pool.query('DELETE FROM device_tokens WHERE token = ? AND user_id = ?', [token, userId]);
}

/** Notifies every member except the sender. Never throws: a push failure must not fail the send. */
export async function notifyNewMessage(
  chatId: string,
  messageId: string,
  senderId: string,
  text: string,
): Promise<void> {
  try {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT d.token FROM chat_members m JOIN device_tokens d ON d.user_id = m.user_id
       WHERE m.chat_id = ? AND m.user_id <> ?`,
      [chatId, senderId],
    );
    if (rows.length === 0) return;
    const [users] = await pool.query<RowDataPacket[]>('SELECT name FROM users WHERE id = ?', [senderId]);
    const dead = await sender({
      tokens: rows.map((row) => String(row['token'])),
      title: String(users[0]?.['name'] ?? senderId),
      body: text.length > 100 ? `${text.slice(0, 99)}…` : text,
      data: { chatId, messageId, senderId },
    });
    if (dead.length > 0) await pool.query('DELETE FROM device_tokens WHERE token IN (?)', [dead]);
  } catch (error) {
    console.error('Push notification failed', error);
  }
}
