import { App, applicationDefault, getApp, getApps, initializeApp } from 'firebase-admin/app';
import { config } from '../config';

/** One Firebase app, shared by Firestore and Cloud Messaging. */
export function firebaseApp(): App {
  if (getApps().length > 0) return getApp();
  // The emulator needs no key. A real project, or sending pushes, does.
  const needsKey = Boolean(process.env['GOOGLE_APPLICATION_CREDENTIALS']) || !process.env['FIRESTORE_EMULATOR_HOST'];
  return initializeApp({
    projectId: config.firebaseProjectId,
    ...(needsKey ? { credential: applicationDefault() } : {}),
  });
}
