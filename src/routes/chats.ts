import { Router } from 'express';
import { z } from 'zod';
import { idSchema, nameSchema, parse, textSchema } from '../lib/validation';
import * as chats from '../services/chats';
import * as messages from '../services/messages';
import { notifyNewMessage } from '../services/notifications';

export const chatRouter = Router();

const chatParams = z.object({ chatId: idSchema });
const messageParams = z.object({ chatId: idSchema, messageId: idSchema });
const memberParams = z.object({ chatId: idSchema, userId: idSchema });

chatRouter.post('/create', async (req, res) => {
  const { userAId, userBId } = parse(z.object({ userAId: idSchema, userBId: idSchema }), req.body);
  const { chatId, created } = await chats.createOrGetDirectChat(userAId, userBId);
  res.status(created ? 201 : 200).json({ chatId });
});

chatRouter.post('/:chatId/message/send', async (req, res) => {
  const { chatId } = parse(chatParams, req.params);
  const { senderId, text } = parse(z.object({ senderId: idSchema, text: textSchema }), req.body);
  await chats.assertMember(chatId, senderId);
  const message = await messages.sendMessage(chatId, senderId, text);
  res.status(201).json(message);
  // After the response: the sender does not wait for Firebase.
  void notifyNewMessage(chatId, message.messageId, senderId, message.text);
});

chatRouter.get('/:chatId/messages', async (req, res) => {
  const { chatId } = parse(chatParams, req.params);
  const { limit, before } = parse(
    z.object({ limit: z.coerce.number().int().min(1).max(200).default(50), before: idSchema.optional() }),
    req.query,
  );
  await chats.assertChatExists(chatId);
  res.json({ messages: await messages.getMessages(chatId, limit, before) });
});

chatRouter.post('/:chatId/message/:messageId/read', async (req, res) => {
  const { chatId, messageId } = parse(messageParams, req.params);
  const { userId } = parse(z.object({ userId: idSchema }), req.body);
  await chats.assertMember(chatId, userId);
  const readAt = await messages.markRead(chatId, messageId, userId);
  res.json({ messageId, userId, readAt });
});

chatRouter.post('/:chatId/lastseen', async (req, res) => {
  const { chatId } = parse(chatParams, req.params);
  const { userId, messageId } = parse(z.object({ userId: idSchema, messageId: idSchema }), req.body);
  await chats.assertMember(chatId, userId);
  res.json(await messages.updateLastSeen(chatId, userId, messageId));
});

chatRouter.get('/:chatId/lastseen', async (req, res) => {
  const { chatId } = parse(chatParams, req.params);
  await chats.assertChatExists(chatId);
  res.json({ lastSeen: await messages.getLastSeen(chatId) });
});

// ---- Bonus: group management ----

chatRouter.post('/group', async (req, res) => {
  const { creatorId, name, memberIds } = parse(
    z.object({ creatorId: idSchema, name: nameSchema, memberIds: z.array(idSchema).min(1).max(255) }),
    req.body,
  );
  res.status(201).json(await chats.createGroupChat(creatorId, name, memberIds));
});

chatRouter.patch('/:chatId', async (req, res) => {
  const { chatId } = parse(chatParams, req.params);
  const { actorId, name } = parse(z.object({ actorId: idSchema, name: nameSchema }), req.body);
  await chats.renameGroup(chatId, actorId, name);
  res.json({ chatId, name });
});

chatRouter.post('/:chatId/members', async (req, res) => {
  const { chatId } = parse(chatParams, req.params);
  const { actorId, userId } = parse(z.object({ actorId: idSchema, userId: idSchema }), req.body);
  await chats.addGroupMember(chatId, actorId, userId);
  res.status(201).json({ chatId, userId });
});

chatRouter.delete('/:chatId/members/:userId', async (req, res) => {
  const { chatId, userId } = parse(memberParams, req.params);
  const { actorId } = parse(z.object({ actorId: idSchema }), req.body);
  await chats.removeGroupMember(chatId, actorId, userId);
  res.status(204).end();
});

// ---- Bonus: edit / delete ----

chatRouter.patch('/:chatId/message/:messageId', async (req, res) => {
  const { chatId, messageId } = parse(messageParams, req.params);
  const { userId, text } = parse(z.object({ userId: idSchema, text: textSchema }), req.body);
  await chats.assertMember(chatId, userId);
  res.json(await messages.editMessage(chatId, messageId, userId, text));
});

chatRouter.delete('/:chatId/message/:messageId', async (req, res) => {
  const { chatId, messageId } = parse(messageParams, req.params);
  const { userId } = parse(z.object({ userId: idSchema }), req.body);
  await chats.assertMember(chatId, userId);
  res.json(await messages.deleteMessage(chatId, messageId, userId));
});
