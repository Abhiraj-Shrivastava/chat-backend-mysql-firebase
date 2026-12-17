import { getFirestore } from 'firebase-admin/firestore';
import { firebaseApp } from '../lib/firebase';

export const db = getFirestore(firebaseApp());
