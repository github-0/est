// The Firebase JS SDK 13.0.0, served from vendor/ (source, checksums and how to update: vendor/README.md).
// Every module imports Firebase from here, so a version bump is a change to this file (and sw.js's APP_FILES).
export { initializeApp } from "../vendor/firebase-13.0.0/firebase-app.js";
export {
  initializeAuth, indexedDBLocalPersistence, browserLocalPersistence, browserSessionPersistence, signInAnonymously, onAuthStateChanged, connectAuthEmulator,
} from "../vendor/firebase-13.0.0/firebase-auth.js";
export {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager, connectFirestoreEmulator,
  collection, doc, getDoc, getDocs, onSnapshot, writeBatch, setDoc, updateDoc, deleteDoc, deleteField,
  serverTimestamp, query, where,
} from "../vendor/firebase-13.0.0/firebase-firestore.js";
