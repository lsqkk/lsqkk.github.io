import admin from 'firebase-admin';
import { getSqliteDatabase } from './_sqlite-rtdb.js';

export function getDatabase() {
  const mode = String(process.env.QUARK_DB_BACKEND || '').trim().toLowerCase();
  if (mode === 'sqlite' || (mode !== 'firebase' && process.env.QUARK_API_SERVER === '1')) {
    return getSqliteDatabase();
  }
  if (!admin.apps.length) {
    const raw = process.env.FIREBASE_SERVICE_ACCOUNT || process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    if (!raw) throw new Error('Missing FIREBASE_SERVICE_ACCOUNT');

    let serviceAccount;
    try {
      serviceAccount = JSON.parse(raw);
    } catch {
      throw new Error('Invalid FIREBASE_SERVICE_ACCOUNT JSON');
    }
    if (typeof serviceAccount.private_key === 'string') {
      serviceAccount.private_key = serviceAccount.private_key.replace(/\\n/g, '\n');
    }
    admin.initializeApp({
      credential: admin.credential.cert(serviceAccount),
      databaseURL: process.env.FIREBASE_DATABASE_URL
    });
  }
  return admin.database();
}
