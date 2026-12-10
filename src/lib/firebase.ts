import { initializeApp, getApps, getApp } from "firebase/app";
import { initializeFirestore, memoryLocalCache, doc, getDocFromServer } from "firebase/firestore";
import { 
  initializeAuth, 
  browserLocalPersistence, 
  browserSessionPersistence, 
  indexedDBLocalPersistence, 
  inMemoryPersistence, 
  getAuth, 
  GoogleAuthProvider 
} from "firebase/auth";
import { getStorage } from "firebase/storage";
import firebaseConfig from "../../firebase-applet-config.json";
import { cleanupAndMigrateStorage } from "../utils/cleanupStorage";

// Purge any bloated keys from localStorage before initializing Firestore
cleanupAndMigrateStorage();

// Clean up any legacy persistent Firestore IndexedDB queues that could stall large uploads
if (typeof window !== 'undefined' && 'indexedDB' in window && typeof indexedDB.databases === 'function') {
  indexedDB.databases().then((dbs) => {
    for (const dbInfo of dbs) {
      if (dbInfo.name && dbInfo.name.startsWith('firestore/')) {
        try {
          indexedDB.deleteDatabase(dbInfo.name);
        } catch {}
      }
    }
  }).catch(() => {});
}

export const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
export const db = initializeFirestore(
  app,
  {
    localCache: memoryLocalCache(),
    experimentalForceLongPolling: true,
  },
  (firebaseConfig as any).firestoreDatabaseId
);

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error("Please check your Firebase configuration.");
    }
  }
}
testConnection();

export const auth = (() => {
  try {
    return initializeAuth(app, {
      persistence: [
        browserLocalPersistence,
        browserSessionPersistence,
        indexedDBLocalPersistence,
        inMemoryPersistence,
      ],
    });
  } catch {
    return getAuth(app);
  }
})();
export const storage = getStorage(app);
export const googleProvider = new GoogleAuthProvider();
export const removeUndefined = (obj: any): any => {
  if (Array.isArray(obj)) {
    return obj.map(removeUndefined);
  } else if (obj !== null && typeof obj === 'object') {
    const newObj: any = {};
    for (const key in obj) {
      if (obj[key] !== undefined) {
        newObj[key] = removeUndefined(obj[key]);
      }
    }
    return newObj;
  }
  return obj;
};
