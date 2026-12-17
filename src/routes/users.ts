import { Router } from 'express';
import { z } from 'zod';
import { idSchema, nameSchema, parse } from '../lib/validation';
import { listUserChats } from '../services/chats';
import { registerDevice, unregisterDevice } from '../services/notifications';
import { assertUsersExist, createUser } from '../services/users';

export const userRouter = Router();

userRouter.post('/', async (req, res) => {
  const { id, name } = parse(z.object({ id: idSchema.optional(), name: nameSchema }), req.body);
  res.status(201).json(await createUser(name, id));
});

userRouter.get('/:userId/chats', async (req, res) => {
  const userId = parse(idSchema, req.params.userId);
  res.json({ chats: await listUserChats(userId) });
});

// ---- Devices that receive push notifications ----

const deviceBody = z.object({ token: z.string().regex(/^[\x21-\x7e]{1,512}$/, 'must be an FCM registration token') });

userRouter.post('/:userId/devices', async (req, res) => {
  const userId = parse(idSchema, req.params.userId);
  const { token } = parse(deviceBody, req.body);
  await assertUsersExist([userId]);
  await registerDevice(userId, token);
  res.status(204).end();
});

userRouter.delete('/:userId/devices', async (req, res) => {
  const userId = parse(idSchema, req.params.userId);
  const { token } = parse(deviceBody, req.body);
  await unregisterDevice(userId, token);
  res.status(204).end();
});
