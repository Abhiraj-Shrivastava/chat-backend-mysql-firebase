import { DocumentSnapshot, FieldPath, FieldValue, Timestamp } from 'firebase-admin/firestore';
import { db } from '../db/firestore';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors';

/*
 * Firestore layout
 *   chats/{chatId}/messages/{messageId}  message, with readBy.{userId} = read time
 *   chats/{chatId}/members/{userId}      that user's last seen message
 */
const messagesOf = (chatId: string) => db.collection('chats').doc(chatId).collection('messages');
const memberStatesOf = (chatId: string) => db.collection('chats').doc(chatId).collection('members');

interface MessageDoc {
  senderId: string;
  text: string;
  createdAt: Timestamp;
  editedAt: Timestamp | null;
  deletedAt: Timestamp | null;
  readBy: Record<string, Timestamp>;
}

export interface Message {
  messageId: string;
  senderId: string;
  text: string;
  createdAt: string;
  editedAt: string | null;
  deleted: boolean;
  readBy: Record<string, string>;
}

export interface LastSeen {
  userId: string;
  lastSeenMessageId: string;
  updatedAt: string;
}

const iso = (timestamp: Timestamp) => timestamp.toDate().toISOString();

function read(snapshot: DocumentSnapshot): MessageDoc {
  if (!snapshot.exists) throw notFound('Message not found');
  return snapshot.data() as MessageDoc;
}

function toMessage(messageId: string, doc: MessageDoc): Message {
  return {
    messageId,
    senderId: doc.senderId,
    text: doc.text,
    createdAt: iso(doc.createdAt),
    editedAt: doc.editedAt ? iso(doc.editedAt) : null,
    deleted: doc.deletedAt !== null,
    readBy: Object.fromEntries(Object.entries(doc.readBy).map(([userId, at]) => [userId, iso(at)])),
  };
}

export async function sendMessage(chatId: string, senderId: string, text: string): Promise<Message> {
  const ref = messagesOf(chatId).doc();
  // Server timestamp: ordering does not depend on the clock of any app instance.
  await ref.create({
    senderId,
    text,
    createdAt: FieldValue.serverTimestamp(),
    editedAt: null,
    deletedAt: null,
    readBy: {},
  });
  return toMessage(ref.id, read(await ref.get()));
}

/**
 * Returns the newest `limit` messages, oldest first. Pass `before` (a message id)
 * to page back through older history. Ties on timestamp are broken by message id.
 */
export async function getMessages(chatId: string, limit: number, before?: string): Promise<Message[]> {
  let query = messagesOf(chatId).orderBy('createdAt', 'desc').orderBy(FieldPath.documentId(), 'desc');
  if (before !== undefined) {
    const cursor = await messagesOf(chatId).doc(before).get();
    if (!cursor.exists) throw badRequest('"before" does not match a message in this chat');
    query = query.startAfter(cursor);
  }
  const snapshot = await query.limit(limit).get();
  return snapshot.docs.map((doc) => toMessage(doc.id, doc.data() as MessageDoc)).reverse();
}

/** Idempotent: the first read time is kept. */
export async function markRead(chatId: string, messageId: string, userId: string): Promise<string> {
  const ref = messagesOf(chatId).doc(messageId);
  return db.runTransaction(async (tx) => {
    const message = read(await tx.get(ref));
    if (message.senderId === userId) throw badRequest('A sender cannot mark their own message as read');
    const existing = message.readBy[userId];
    if (existing) return iso(existing);
    const now = Timestamp.now();
    tx.update(ref, new FieldPath('readBy', userId), now);
    return iso(now);
  });
}

/**
 * The marker only moves forward: a late or out-of-order request for an older
 * message leaves the stored value unchanged and returns it.
 */
export async function updateLastSeen(chatId: string, userId: string, messageId: string): Promise<LastSeen> {
  const messageRef = messagesOf(chatId).doc(messageId);
  const stateRef = memberStatesOf(chatId).doc(userId);
  return db.runTransaction(async (tx) => {
    const message = read(await tx.get(messageRef));
    const state = (await tx.get(stateRef)).data();
    if (state) {
      const seenAt = state['lastSeenMessageCreatedAt'] as Timestamp;
      const seenId = state['lastSeenMessageId'] as string;
      const older =
        message.createdAt.valueOf() < seenAt.valueOf() ||
        (message.createdAt.isEqual(seenAt) && messageId <= seenId);
      if (older) {
        return { userId, lastSeenMessageId: seenId, updatedAt: iso(state['updatedAt'] as Timestamp) };
      }
    }
    const now = Timestamp.now();
    tx.set(stateRef, {
      lastSeenMessageId: messageId,
      lastSeenMessageCreatedAt: message.createdAt,
      updatedAt: now,
    });
    return { userId, lastSeenMessageId: messageId, updatedAt: iso(now) };
  });
}

export async function getLastSeen(chatId: string): Promise<LastSeen[]> {
  const snapshot = await memberStatesOf(chatId).get();
  return snapshot.docs.map((doc) => ({
    userId: doc.id,
    lastSeenMessageId: doc.get('lastSeenMessageId') as string,
    updatedAt: iso(doc.get('updatedAt') as Timestamp),
  }));
}

// ---- Edit / delete (sender only) ----

async function changeOwnMessage(
  chatId: string,
  messageId: string,
  userId: string,
  change: (current: MessageDoc) => Partial<MessageDoc>,
): Promise<Message> {
  const ref = messagesOf(chatId).doc(messageId);
  return db.runTransaction(async (tx) => {
    const current = read(await tx.get(ref));
    if (current.senderId !== userId) throw forbidden('Only the sender can change this message');
    const patch = change(current);
    if (Object.keys(patch).length > 0) tx.update(ref, patch);
    return toMessage(messageId, { ...current, ...patch });
  });
}

export function editMessage(chatId: string, messageId: string, userId: string, text: string): Promise<Message> {
  return changeOwnMessage(chatId, messageId, userId, (current) => {
    if (current.deletedAt) throw conflict('A deleted message cannot be edited');
    return { text, editedAt: Timestamp.now() };
  });
}

/** Soft delete: the text is erased but the message keeps its place in the order. */
export function deleteMessage(chatId: string, messageId: string, userId: string): Promise<Message> {
  return changeOwnMessage(chatId, messageId, userId, (current) =>
    current.deletedAt ? {} : { text: '', deletedAt: Timestamp.now() },
  );
}
