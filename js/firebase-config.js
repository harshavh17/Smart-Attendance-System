// ============================================================
// FIREBASE CONFIGURATION & INITIALIZATION
// ============================================================

import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { 
  getAuth, 
  signInWithEmailAndPassword, 
  signOut, 
  onAuthStateChanged,
  createUserWithEmailAndPassword,
  deleteUser,
  sendPasswordResetEmail,
  updatePassword,
  EmailAuthProvider,
  reauthenticateWithCredential
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { 
  getFirestore, 
  collection, 
  doc, 
  setDoc, 
  addDoc, 
  getDoc, 
  getDocs, 
  query, 
  where, 
  orderBy, 
  onSnapshot, 
  serverTimestamp,
  Timestamp,
  deleteDoc,
  updateDoc
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { 
  getStorage, 
  ref, 
  uploadString, 
  getDownloadURL 
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-storage.js";

// Firebase credentials for smart-attendance-system-56aaf
const firebaseConfig = {
  apiKey: "AIzaSyCtTfvUk7N9Uf9FwyKHx1BiHIQU9pFSalA",
  authDomain: "smart-attendance-system-56aaf.firebaseapp.com",
  projectId: "smart-attendance-system-56aaf",
  storageBucket: "smart-attendance-system-56aaf.firebasestorage.app",
  messagingSenderId: "248947768469",
  appId: "1:248947768469:web:a9f0cdd18b102bb16caf9c",
  measurementId: "G-T97VYWLD1R"
};

// Initialize Firebase
const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const storage = getStorage(app);

// Secondary app instance so Admin can create Faculty Auth accounts without losing their own session
const secondaryApp = initializeApp(firebaseConfig, "AdminHelper");
const secondaryAuth = getAuth(secondaryApp);

export { 
  app, 
  auth, 
  secondaryAuth,
  db, 
  storage,
  // Auth methods
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  createUserWithEmailAndPassword,
  deleteUser,
  sendPasswordResetEmail,
  updatePassword,
  EmailAuthProvider,
  reauthenticateWithCredential,
  // Firestore methods
  collection,
  doc,
  setDoc,
  addDoc,
  getDoc,
  getDocs,
  query,
  where,
  orderBy,
  onSnapshot,
  serverTimestamp,
  Timestamp,
  deleteDoc,
  updateDoc,
  // Storage methods
  ref,
  uploadString,
  getDownloadURL
};
