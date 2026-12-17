# Chat Backend — Node.js, TypeScript, MySQL and Firebase

A chat backend with 1:1 and group chats, ordered messages, read receipts, last-seen tracking and push notifications.

| Data | Store |
| --- | --- |
| Users, chats, members, device tokens | MySQL |
| Messages, read receipts, last seen | Firebase Firestore |
| Push notifications for new messages | Firebase Cloud Messaging |

## Quick start

Requirements: Node.js 20+, MySQL 8, and the Firestore emulator (needs Java) or a Firebase project.

```bash
npm install
cp .env.example .env     # set your MySQL password
npm run db:init          # creates the database and tables
```

Start Firestore, using **one** of these:

- **Emulator**, in a second terminal (this CLI version needs Node 20.19+):
  ```bash
  npx firebase-tools@13 emulators:start --only firestore --project demo-chat
  ```
- **Real project**: create a Firestore database, then in `.env` remove `FIRESTORE_EMULATOR_HOST` and set `FIREBASE_PROJECT_ID` and `GOOGLE_APPLICATION_CREDENTIALS`.

Then:

```bash
npm run dev                  # development
npm run build && npm start   # production
npm test                     # automated tests; needs MySQL and Firestore
npm run scenarios            # prints PASS/FAIL per scenario; needs the server running
```

## Push notifications

1. In the Firebase console, open Project settings, then Service accounts, and generate a private key.
2. Save it as `serviceAccount.json` in the project folder (it is git-ignored).
3. Set `GOOGLE_APPLICATION_CREDENTIALS` and `FIREBASE_PROJECT_ID` in `.env` and restart.
4. The client app gets its FCM registration token from the Firebase SDK and sends it to `POST /users/:userId/devices`.

To try it in a browser, copy `public/firebase-config.example.js` to `public/firebase-config.js`, fill it in, open http://localhost:3000/notify-test.html, enable notifications as `bob`, then send a message to Bob.

Without a key, the API works normally and only logs that a notification was skipped.

## API

All bodies are JSON. Ids are 1–64 characters of `A-Z a-z 0-9 _ -`.

### Core

| Method and path | Body / query | Response |
| --- | --- | --- |
| `POST /chat/create` | `{ userAId, userBId }` | `{ chatId }` (201 new, 200 existing) |
| `POST /chat/:chatId/message/send` | `{ senderId, text }` | the stored message (201) |
| `GET /chat/:chatId/messages` | `?limit=50&before=<messageId>` | `{ messages }` |
| `POST /chat/:chatId/message/:messageId/read` | `{ userId }` | `{ messageId, userId, readAt }` |
| `POST /chat/:chatId/lastseen` | `{ userId, messageId }` | `{ userId, lastSeenMessageId, updatedAt }` |
| `GET /user/:userId/chats` | | `{ chats: [{ chatId, type, name, memberIds, createdAt }] }` |

### Supporting

| Method and path | Body | Purpose |
| --- | --- | --- |
| `POST /users` | `{ id?, name }` | Create a user. Chats can only be created between existing users. |
| `GET /chat/:chatId/lastseen` | | Last-seen marker of every user in the chat |
| `POST /users/:userId/devices` | `{ token }` | Register a device for notifications |
| `DELETE /users/:userId/devices` | `{ token }` | Stop notifying that device |
| `GET /health` | | Health check |

### Bonus: groups, edit, delete

| Method and path | Body | Who |
| --- | --- | --- |
| `POST /chat/group` | `{ creatorId, name, memberIds }` | anyone (creator becomes admin) |
| `PATCH /chat/:chatId` | `{ actorId, name }` | admin |
| `POST /chat/:chatId/members` | `{ actorId, userId }` | admin |
| `DELETE /chat/:chatId/members/:userId` | `{ actorId }` | admin, or the member leaving |
| `PATCH /chat/:chatId/message/:messageId` | `{ userId, text }` | sender |
| `DELETE /chat/:chatId/message/:messageId` | `{ userId }` | sender |

Errors are `{ "error": "..." }` with status 400 (invalid input), 403 (not allowed), 404 (not found) or 409 (conflict).

### Example

```bash
curl -X POST localhost:3000/users -H 'content-type: application/json' -d '{"id":"alice","name":"Alice"}'
curl -X POST localhost:3000/users -H 'content-type: application/json' -d '{"id":"bob","name":"Bob"}'
curl -X POST localhost:3000/chat/create -H 'content-type: application/json' -d '{"userAId":"alice","userBId":"bob"}'
curl -X POST localhost:3000/chat/CHAT_ID/message/send -H 'content-type: application/json' -d '{"senderId":"alice","text":"Hi Bob"}'
curl 'localhost:3000/chat/CHAT_ID/messages?limit=50'
```

## Data model

MySQL ([sql/schema.sql](sql/schema.sql)):

```
users        (id, name, created_at)
chats        (id, type: direct|group, name, direct_key UNIQUE, created_at)
chat_members (chat_id, user_id, role: admin|member, joined_at)
device_tokens (token, user_id, created_at)
```

Firestore:

```
chats/{chatId}/messages/{messageId}
  senderId, text, createdAt, editedAt, deletedAt, readBy: { userId: readAt }
chats/{chatId}/members/{userId}
  lastSeenMessageId, lastSeenMessageCreatedAt, updatedAt
```

## Design decisions

- **Notifications** go to every member except the sender, after the response is returned. Tokens Firebase reports as dead are removed.

- **One chat per pair.** `direct_key` (the two user ids, sorted) has a unique index, so concurrent create requests in either order get the same chat.
- **Ordering.** `createdAt` is a Firestore server timestamp, so it does not depend on app server clocks. Ties are broken by message id. `limit` returns the newest messages, listed oldest first; `before` pages back through history.
- **Read receipts** keep the first read time and are written in a transaction. Senders cannot mark their own messages.
- **Last seen** only moves forward, so a late or out-of-order request cannot rewind it.
- **Delete** is soft: the text is erased and the message keeps its position.
- **Groups** always keep at least one admin; if the last one leaves, the longest-standing member is promoted.

## Limitations

- **No authentication.** The task takes `senderId` / `userId` from the request, so the API trusts them, and reading messages or listing chats is open to any caller. In production, derive the user from a verified token (for example a Firebase Auth ID token) and check membership on reads.
- Notifications are sent once, without a retry queue. A failure is logged and does not fail the send.
- There is no real-time push; clients poll the messages endpoint.
