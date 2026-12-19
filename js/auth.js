// ============================================================
// AUTHENTICATION & VIEW ROUTER MODULE (ENTERPRISE EDITION)
// ============================================================

import { 
  auth, 
  secondaryAuth,
  signInWithEmailAndPassword, 
  signOut, 
  onAuthStateChanged,
  createUserWithEmailAndPassword,
  deleteUser,
  sendPasswordResetEmail,
  updatePassword,
  EmailAuthProvider,
  reauthenticateWithCredential,
  db,
  doc,
  setDoc,
  getDoc,
  getDocs,
  collection,
  query,
  where,
  updateDoc,
  serverTimestamp
} from "./firebase-config.js";
import { escapeHtml } from "./utils.js";

// Web Audio API Chime & Feedback Generator
export function playSoundFeedback(type = "success") {
  try {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) return;
    const ctx = new AudioContext();

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);

    if (type === "success") {
      osc.type = "sine";
      osc.frequency.setValueAtTime(587.33, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(880.00, ctx.currentTime + 0.15);
      gain.gain.setValueAtTime(0.15, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.25);
      osc.start(ctx.currentTime);
      osc.stop(ctx.currentTime + 0.25);
    } else if (type === "error") {
      osc.type = "sawtooth";
      osc.frequency.setValueAtTime(220, ctx.currentTime);
      osc.frequency.linearRampToValueAtTime(130, ctx.currentTime + 0.22);
      gain.gain.setValueAtTime(0.2, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.22);
      osc.start(ctx.currentTime);
      osc.stop(ctx.currentTime + 0.22);
    } else if (type === "scan") {
      osc.type = "triangle";
      osc.frequency.setValueAtTime(1200, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(1600, ctx.currentTime + 0.08);
      gain.gain.setValueAtTime(0.1, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.08);
      osc.start(ctx.currentTime);
      osc.stop(ctx.currentTime + 0.08);
    }
  } catch (e) {
    // Audio context may be restricted until user gesture
  }
}

// Global Toast Notification Helper
export function showToast(message, type = "info") {
  const container = document.getElementById("toast-container");
  if (!container) return;

  const toast = document.createElement("div");
  toast.className = `toast ${type}`;
  
  let icon = "fa-info-circle";
  if (type === "success") icon = "fa-check-circle";
  if (type === "error") icon = "fa-triangle-exclamation";
  if (type === "warning") icon = "fa-exclamation-circle";

  toast.innerHTML = `
    <i class="fas ${icon}" style="font-size: 1.2rem; color: ${type === 'success' ? '#34D399' : type === 'error' ? '#F87171' : '#60A5FA'};"></i>
    <div style="flex: 1; font-weight: 500;">${escapeHtml(message)}</div>
  `;

  container.appendChild(toast);
  playSoundFeedback(type);

  setTimeout(() => {
    toast.style.opacity = "0";
    toast.style.transform = "translateX(100%)";
    toast.style.transition = "all 0.3s ease";
    setTimeout(() => toast.remove(), 300);
  }, 4200);
}

// Current User & Profile State
export let currentUser = null;
export let userRole = null; // 'student' | 'faculty' | 'admin' | null
export let studentProfile = null;
export let facultyProfile = null;
let suppressAuthStateChange = false;

// View Switching Helper
export function switchView(viewId) {
  document.querySelectorAll(".view-container").forEach(view => {
    view.classList.remove("active");
  });

  const target = document.getElementById(viewId);
  if (target) {
    target.classList.add("active");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  updateNavbar();
}

export function updateNavbar() {
  const userBadge = document.getElementById("navUserBadge");
  const userEmail = document.getElementById("navUserEmail");
  const logoutBtn = document.getElementById("navLogoutBtn");

  if (currentUser) {
    if (userBadge) userBadge.style.display = "flex";
    if (userEmail) userEmail.textContent = currentUser.email || "User";
    if (logoutBtn) logoutBtn.style.display = "inline-flex";
  } else {
    if (userBadge) userBadge.style.display = "none";
    if (logoutBtn) logoutBtn.style.display = "none";
  }
}

// Read user role strictly from users/{uid}
export async function fetchUserRole(uid) {
  if (!uid) return null;
  try {
    const snap = await getDoc(doc(db, "users", uid));
    if (snap.exists()) {
      const role = snap.data()?.role;
      if (role === "admin" || role === "faculty" || role === "student") {
        return role;
      }
    }
    return null;
  } catch (e) {
    console.warn("Could not read user role:", e);
    return null;
  }
}

// Student Login (Registered Students Only, role stored in users/{uid})
export async function loginStudent(email, password) {
  if (!email || !password) {
    showToast("Please enter both email and password.", "error");
    return false;
  }

  const cleanEmail = email.trim().toLowerCase();
  suppressAuthStateChange = true;

  try {
    const userCredential = await signInWithEmailAndPassword(auth, cleanEmail, password);
    const user = userCredential.user;

    const role = await fetchUserRole(user.uid);
    const hasProfile = role === "student" ? await fetchStudentProfile(user.email || cleanEmail, user.uid) : false;

    if (role !== "student" || !hasProfile) {
      await signOut(auth);
      currentUser = null;
      userRole = null;
      studentProfile = null;
      updateNavbar();
      showToast("Access denied: This account is not registered as a student.", "error");
      return false;
    }

    currentUser = user;
    userRole = "student";
    updateNavbar();
    showToast("Welcome back! Logged in successfully.", "success");
    switchView("studentDashboardView");
    return true;
  } catch (error) {
    let msg = "Login failed: " + error.message;
    if (error.code === "auth/user-not-found" || error.code === "auth/invalid-credential") {
      msg = "Invalid email or password, or account is not registered. Please create an account first.";
    } else if (error.code === "auth/wrong-password") {
      msg = "Incorrect password.";
    } else if (error.code === "auth/invalid-email") {
      msg = "Invalid email address format.";
    }
    showToast(msg, "error");
    return false;
  } finally {
    suppressAuthStateChange = false;
  }
}

// Student Account Activation (Strictly ONLY for Admin-pre-enrolled students without an Auth login yet)
export async function registerStudentAccount(data) {
  if (!data.email || !data.password || !data.usn) {
    showToast("Please fill in your USN, email, and password.", "error");
    return false;
  }

  if (data.password.length < 6) {
    showToast("Password must be at least 6 characters long.", "error");
    return false;
  }

  const cleanEmail = data.email.trim().toLowerCase();
  const usnKey = data.usn.toUpperCase().trim();
  if (!/^[A-Z0-9_-]{3,32}$/.test(usnKey)) {
    showToast("USN must be 3–32 characters (letters, numbers, '-' or '_').", "error");
    return false;
  }

  suppressAuthStateChange = true;
  let createdUser = null;

  try {
    const userCredential = await createUserWithEmailAndPassword(auth, cleanEmail, data.password);
    createdUser = userCredential.user;

    let existingSnap = null;
    try {
      existingSnap = await getDoc(doc(db, "students", usnKey));
    } catch (readErr) {
      await deleteUser(createdUser);
      createdUser = null;
      currentUser = null;
      userRole = null;
      studentProfile = null;
      updateNavbar();
      showToast(`USN [${usnKey}] is already registered to another student.`, "error");
      return false;
    }

    if (!existingSnap.exists()) {
      await deleteUser(createdUser);
      createdUser = null;
      currentUser = null;
      userRole = null;
      studentProfile = null;
      updateNavbar();
      showToast(`Self-registration disabled: USN [${usnKey}] is not enrolled by Admin. Contact your Administrator.`, "error");
      return false;
    }

    const existing = existingSnap.data();
    const existingEmail = (existing.email || "").trim().toLowerCase();

    if (existing.uid && existing.uid !== createdUser.uid) {
      await deleteUser(createdUser);
      createdUser = null;
      currentUser = null;
      userRole = null;
      studentProfile = null;
      updateNavbar();
      showToast(`USN [${usnKey}] has already been claimed by another account.`, "error");
      return false;
    }

    if (existingEmail !== cleanEmail) {
      await deleteUser(createdUser);
      createdUser = null;
      currentUser = null;
      userRole = null;
      studentProfile = null;
      updateNavbar();
      showToast(`USN [${usnKey}] is registered to a different email address.`, "error");
      return false;
    }

    await setDoc(doc(db, "users", createdUser.uid), {
      uid: createdUser.uid,
      email: cleanEmail,
      role: "student",
      usn: usnKey,
      createdAt: serverTimestamp()
    });

    await updateDoc(doc(db, "students", usnKey), {
      uid: createdUser.uid,
      activatedAt: serverTimestamp()
    });

    currentUser = createdUser;
    userRole = "student";
    studentProfile = {
      id: existingSnap.id,
      ...existing,
      uid: createdUser.uid
    };

    updateNavbar();
    showToast("Student login activated successfully! Welcome to Smart Attendance.", "success");
    switchView("studentDashboardView");
    return true;
  } catch (error) {
    if (createdUser) {
      try {
        await deleteUser(createdUser);
      } catch (cleanupErr) {
        await signOut(auth).catch(() => {});
      }
      currentUser = null;
      userRole = null;
      studentProfile = null;
      updateNavbar();
    }

    let msg = "Registration failed: " + error.message;
    if (error.code === "auth/email-already-in-use") {
      msg = "An account with this email already exists. Please sign in.";
    } else if (error.code === "auth/weak-password") {
      msg = "Password is too weak.";
    } else if (error.code === "permission-denied") {
      msg = `USN [${usnKey}] cannot be claimed because it belongs to another student.`;
    }
    showToast(msg, "error");
    return false;
  } finally {
    suppressAuthStateChange = false;
  }
}

// Faculty Login (Registered Faculty Only, role stored in users/{uid})
export async function loginFaculty(email, password) {
  if (!email || !password) {
    showToast("Please enter faculty email and password.", "error");
    return false;
  }

  const cleanEmail = email.trim().toLowerCase();
  suppressAuthStateChange = true;

  try {
    const userCredential = await signInWithEmailAndPassword(auth, cleanEmail, password);
    const user = userCredential.user;

    const role = await fetchUserRole(user.uid);
    const hasProfile = role === "faculty" ? await fetchFacultyProfile(user.email || cleanEmail, user.uid) : false;

    if (role !== "faculty" || !hasProfile) {
      await signOut(auth);
      currentUser = null;
      userRole = null;
      facultyProfile = null;
      updateNavbar();
      showToast("Access denied: Only faculty accounts created by Admin can sign in here.", "error");
      return false;
    }

    currentUser = user;
    userRole = "faculty";
    updateNavbar();
    showToast("Faculty Authentication verified. Welcome Professor!", "success");
    switchView("facultyDashboardView");
    return true;
  } catch (error) {
    let msg = "Faculty login failed: " + error.message;
    if (error.code === "auth/invalid-credential" || error.code === "auth/user-not-found") {
      msg = "Invalid faculty email or password.";
    } else if (error.code === "auth/wrong-password") {
      msg = "Incorrect password. Please verify and try again.";
    } else if (error.code === "auth/invalid-email") {
      msg = "Invalid faculty email address format.";
    }
    showToast(msg, "error");
    return false;
  } finally {
    suppressAuthStateChange = false;
  }
}

// Admin-Only Student Creation (Uses secondaryAuth so Admin stays logged in & student gets login password immediately)
export async function adminCreateStudentAccount(studentData, photoDataUrl = "") {
  if (userRole !== "admin" || !currentUser) {
    showToast("Unauthorized: Only an Administrator can add students.", "error");
    return false;
  }
  if (!studentData.name || !studentData.usn || !studentData.email || !studentData.department || !studentData.password) {
    showToast("Please fill all required student details including an initial password.", "error");
    return false;
  }
  if (studentData.password.length < 6) {
    showToast("Student password must be at least 6 characters long.", "error");
    return false;
  }

  const cleanEmail = studentData.email.trim().toLowerCase();
  const usnKey = studentData.usn.toUpperCase().trim();
  if (!/^[A-Z0-9_-]{3,32}$/.test(usnKey)) {
    showToast("USN must be 3–32 characters (letters, numbers, '-' or '_').", "error");
    return false;
  }

  let secondaryUser = null;
  try {
    const existingSnap = await getDoc(doc(db, "students", usnKey));
    if (existingSnap.exists()) {
      showToast(`Student with USN [${usnKey}] already exists. Remove or edit the existing record instead.`, "error");
      return false;
    }

    const userCredential = await createUserWithEmailAndPassword(secondaryAuth, cleanEmail, studentData.password);
    secondaryUser = userCredential.user;
    const newUid = secondaryUser.uid;
    await signOut(secondaryAuth);
    secondaryUser = null;

    await setDoc(doc(db, "users", newUid), {
      uid: newUid,
      email: cleanEmail,
      role: "student",
      usn: usnKey,
      createdBy: currentUser.uid,
      createdAt: serverTimestamp()
    });

    await setDoc(doc(db, "students", usnKey), {
      uid: newUid,
      studentName: studentData.name.trim(),
      usn: usnKey,
      email: cleanEmail,
      department: studentData.department.trim(),
      semester: String(studentData.semester || "1").trim(),
      section: String(studentData.section || "A").trim().toUpperCase(),
      collegeName: (studentData.college || "Smart Attendance University").trim(),
      photoDataUrl: photoDataUrl || "",
      faceIdLocked: !!photoDataUrl,
      createdBy: currentUser.uid,
      createdAt: serverTimestamp()
    });

    showToast(`Student ${studentData.name.trim()} (${usnKey}) registered with login credentials!`, "success");
    return true;
  } catch (error) {
    if (secondaryUser) {
      try {
        await deleteUser(secondaryUser);
      } catch (cleanupErr) {
        await signOut(secondaryAuth).catch(() => {});
      }
    }
    let msg = "Failed to register student: " + error.message;
    if (error.code === "auth/email-already-in-use") {
      msg = "An account with this email already exists in Firebase Auth.";
    }
    showToast(msg, "error");
    return false;
  }
}

// Admin-Only Faculty Creation (Uses secondaryAuth so Admin stays logged in)
export async function adminCreateFacultyAccount(data) {
  if (userRole !== "admin" || !currentUser) {
    showToast("Unauthorized: Only an Administrator can create faculty accounts.", "error");
    return false;
  }
  if (!data.email || !data.password || !data.name || !data.facultyId) {
    showToast("Please fill all required faculty fields.", "error");
    return false;
  }
  if (data.password.length < 6) {
    showToast("Password must be at least 6 characters long.", "error");
    return false;
  }

  const cleanEmail = data.email.trim().toLowerCase();
  const facId = data.facultyId.toUpperCase().trim();

  try {
    const userCredential = await createUserWithEmailAndPassword(secondaryAuth, cleanEmail, data.password);
    const newUid = userCredential.user.uid;
    await signOut(secondaryAuth);

    await setDoc(doc(db, "users", newUid), {
      uid: newUid,
      email: cleanEmail,
      role: "faculty",
      facultyId: facId,
      createdBy: currentUser.uid,
      createdAt: serverTimestamp()
    });

    await setDoc(doc(db, "faculty", facId), {
      uid: newUid,
      name: data.name.trim(),
      facultyId: facId,
      email: cleanEmail,
      department: data.department || "Computer Science",
      designation: data.designation || "Faculty",
      createdBy: currentUser.uid,
      createdAt: serverTimestamp()
    });

    showToast(`Faculty account created for ${data.name.trim()} (${facId}).`, "success");
    return true;
  } catch (error) {
    let msg = "Failed to create faculty account: " + error.message;
    if (error.code === "auth/email-already-in-use") {
      msg = "An account with this email already exists in Firebase Auth.";
    }
    showToast(msg, "error");
    return false;
  }
}

// Admin Login (Role strictly verified from users/{uid})
export async function loginAdmin(email, password) {
  if (!email || !password) {
    showToast("Please enter admin email and password.", "error");
    return false;
  }

  const cleanEmail = email.trim().toLowerCase();
  suppressAuthStateChange = true;

  try {
    const userCredential = await signInWithEmailAndPassword(auth, cleanEmail, password);
    const user = userCredential.user;

    const userSnap = await getDoc(doc(db, "users", user.uid));
    const role = userSnap.exists() ? userSnap.data()?.role : null;

    if (role !== "admin") {
      await signOut(auth);
      currentUser = null;
      userRole = null;
      updateNavbar();
      if (!userSnap.exists()) {
        showToast(`Access denied: Firestore document users/${user.uid} does not exist. Create it with role: "admin".`, "error");
      } else {
        showToast(`Access denied: users/${user.uid} has role "${role || "none"}", expected "admin".`, "error");
      }
      return false;
    }

    currentUser = user;
    userRole = "admin";
    updateNavbar();
    showToast("Admin access granted. Welcome to Command Center.", "success");
    switchView("adminDashboardView");
    return true;
  } catch (error) {
    let msg = "Admin login failed: " + error.message;
    if (error.code === "auth/invalid-credential" || error.code === "auth/user-not-found") {
      msg = "Invalid admin email or password.";
    }
    showToast(msg, "error");
    return false;
  } finally {
    suppressAuthStateChange = false;
  }
}

// Fetch student profile details from Firestore
export async function fetchStudentProfile(email, uid = null) {
  if (!email && !uid) return false;
  const rawEmail = email ? email.trim() : "";
  const lowerEmail = rawEmail.toLowerCase();

  try {
    if (uid) {
      const uidSnap = await getDocs(query(collection(db, "students"), where("uid", "==", uid)));
      if (!uidSnap.empty) {
        const docSnap = uidSnap.docs[0];
        studentProfile = { id: docSnap.id, ...docSnap.data() };
        return true;
      }
    }

    if (lowerEmail) {
      let querySnap = await getDocs(query(collection(db, "students"), where("email", "==", lowerEmail)));
      if (querySnap.empty && rawEmail !== lowerEmail) {
        querySnap = await getDocs(query(collection(db, "students"), where("email", "==", rawEmail)));
      }
      if (!querySnap.empty) {
        const docSnap = querySnap.docs[0];
        studentProfile = { id: docSnap.id, ...docSnap.data() };
        return true;
      }
    }

    studentProfile = null;
    return false;
  } catch (e) {
    console.warn("Could not fetch student profile document:", e);
    studentProfile = null;
    return false;
  }
}

// Fetch faculty profile details from Firestore
export async function fetchFacultyProfile(email, uid = null) {
  if (!email && !uid) return false;
  const rawEmail = email ? email.trim() : "";
  const lowerEmail = rawEmail.toLowerCase();

  try {
    if (uid) {
      const uidSnap = await getDocs(query(collection(db, "faculty"), where("uid", "==", uid)));
      if (!uidSnap.empty) {
        const docSnap = uidSnap.docs[0];
        facultyProfile = { id: docSnap.id, ...docSnap.data() };
        return true;
      }
    }

    if (lowerEmail) {
      let querySnap = await getDocs(query(collection(db, "faculty"), where("email", "==", lowerEmail)));
      if (querySnap.empty && rawEmail !== lowerEmail) {
        querySnap = await getDocs(query(collection(db, "faculty"), where("email", "==", rawEmail)));
      }
      if (!querySnap.empty) {
        const docSnap = querySnap.docs[0];
        facultyProfile = { id: docSnap.id, ...docSnap.data() };
        return true;
      }
    }

    facultyProfile = null;
    return false;
  } catch (e) {
    console.warn("Could not fetch faculty profile:", e);
    facultyProfile = null;
    return false;
  }
}

// Official Face ID Biometric Enrollment for current student
export async function enrollStudentFace(photoDataUrl) {
  if (!currentUser || !photoDataUrl) {
    showToast("Please sign in and capture a clear face photo.", "error");
    return false;
  }

  // Security Check: If Face ID is already enrolled and user is not admin, prevent change!
  if (studentProfile?.photoDataUrl && studentProfile?.faceIdLocked !== false && userRole !== "admin") {
    showToast("Face ID is locked! It cannot be changed by the student. Only an Administrator can reset or change your Face ID.", "error");
    return false;
  }

  try {
    const usnKey = (studentProfile?.usn || studentProfile?.id || currentUser.email.split("@")[0]).toUpperCase();
    
    await updateDoc(doc(db, "students", usnKey), {
      photoDataUrl: photoDataUrl,
      faceIdLocked: true,
      faceEnrolledAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });

    if (!studentProfile) {
      studentProfile = { usn: usnKey, email: currentUser.email };
    }
    studentProfile.photoDataUrl = photoDataUrl;
    studentProfile.faceIdLocked = true;

    showToast("Official Face ID registered and locked! Only an Administrator can reset or modify your biometric ID.", "success");
    playSoundFeedback("success");
    return true;
  } catch (e) {
    console.error("Error enrolling face:", e);
    showToast("Failed to register Face ID: " + e.message, "error");
    return false;
  }
}

// Admin-Only Function: Reset and unlock a student's Face ID
export async function adminResetStudentFace(studentId) {
  if (userRole !== "admin") {
    showToast("Unauthorized: Admin privilege required.", "error");
    return false;
  }
  try {
    await updateDoc(doc(db, "students", studentId), {
      photoDataUrl: "",
      faceIdLocked: false,
      faceResetAt: serverTimestamp(),
      faceResetBy: currentUser?.email || "Admin"
    });
    showToast(`Face ID for student [${studentId}] unlocked & reset successfully.`, "success");
    return true;
  } catch (e) {
    console.error("Admin face reset error:", e);
    showToast("Failed to reset Face ID: " + e.message, "error");
    return false;
  }
}

// Admin-Only Function: Update / replace official Face ID photo for a student
export async function adminUpdateStudentFace(studentId, photoDataUrl) {
  if (userRole !== "admin") {
    showToast("Unauthorized: Admin privilege required.", "error");
    return false;
  }
  try {
    await updateDoc(doc(db, "students", studentId), {
      photoDataUrl: photoDataUrl,
      faceIdLocked: true,
      faceUpdatedAt: serverTimestamp(),
      faceUpdatedBy: currentUser?.email || "Admin"
    });
    showToast(`Official Face ID for student [${studentId}] updated and locked by Admin!`, "success");
    return true;
  } catch (e) {
    console.error("Admin face update error:", e);
    showToast("Failed to update Face ID: " + e.message, "error");
    return false;
  }
}

// Self-service Password Change (for logged-in Student/User after Admin creates initial password)
export async function changeCurrentUserPassword(currentPassword, newPassword) {
  if (!currentUser || !currentUser.email) {
    showToast("Please sign in first to change your password.", "error");
    return false;
  }
  if (!currentPassword || !newPassword) {
    showToast("Please enter both your current password and new password.", "error");
    return false;
  }
  if (newPassword.length < 6) {
    showToast("New password must be at least 6 characters long.", "error");
    return false;
  }
  if (currentPassword === newPassword) {
    showToast("New password must be different from your current password.", "warning");
    return false;
  }

  try {
    const credential = EmailAuthProvider.credential(currentUser.email, currentPassword);
    await reauthenticateWithCredential(currentUser, credential);
    await updatePassword(currentUser, newPassword);
    showToast("Password updated successfully! Use your new password next time you sign in.", "success");
    playSoundFeedback("success");
    return true;
  } catch (error) {
    let msg = "Failed to change password: " + error.message;
    if (error.code === "auth/wrong-password" || error.code === "auth/invalid-credential") {
      msg = "Current password is incorrect.";
    } else if (error.code === "auth/weak-password") {
      msg = "New password is too weak. Choose at least 6 characters.";
    } else if (error.code === "auth/too-many-requests") {
      msg = "Too many attempts. Please wait a moment and try again.";
    }
    showToast(msg, "error");
    playSoundFeedback("error");
    return false;
  }
}

// Send Password Reset Email (for students who forgot their password on the Sign In screen)
export async function requestStudentPasswordReset(email) {
  const cleanEmail = (email || "").trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes("@")) {
    showToast("Enter your registered student email address first, then click Forgot Password.", "warning");
    return false;
  }

  try {
    await sendPasswordResetEmail(auth, cleanEmail);
    showToast(`Password reset link sent to ${cleanEmail}. Check your inbox (and spam folder).`, "success");
    return true;
  } catch (error) {
    let msg = "Could not send reset email: " + error.message;
    if (error.code === "auth/invalid-email") {
      msg = "Please enter a valid email address.";
    } else if (error.code === "auth/user-not-found") {
      msg = "No login account found for that email. Ask Admin to enroll your account or use Activate Account.";
    }
    showToast(msg, "error");
    return false;
  }
}

// Global Sign Out
export async function handleSignOut() {
  try {
    await signOut(auth);
    currentUser = null;
    userRole = null;
    studentProfile = null;
    facultyProfile = null;
    showToast("Logged out successfully.", "info");
    switchView("roleSelectionView");
  } catch (error) {
    showToast("Logout failed: " + error.message, "error");
  }
}

// Theme Switching Support (Dark Obsidian vs Crisp Light Enterprise)
export function initTheme() {
  const savedTheme = localStorage.getItem("smart_attendance_theme") || "dark";
  if (savedTheme === "light") {
    document.body.classList.add("light-theme");
  } else {
    document.body.classList.remove("light-theme");
  }
  updateThemeButton();
}

export function toggleTheme() {
  document.body.classList.toggle("light-theme");
  const isLight = document.body.classList.contains("light-theme");
  localStorage.setItem("smart_attendance_theme", isLight ? "light" : "dark");
  updateThemeButton();
  showToast(`Theme switched to ${isLight ? "Light Mode" : "Dark Obsidian Mode"}`, "info");
}

function updateThemeButton() {
  const btn = document.getElementById("navThemeToggleBtn");
  if (!btn) return;
  const isLight = document.body.classList.contains("light-theme");
  btn.innerHTML = isLight ? `<i class="fas fa-moon"></i>` : `<i class="fas fa-sun"></i>`;
  btn.setAttribute("title", isLight ? "Switch to Dark Mode" : "Switch to Light Mode");
}

// Live Clock in Navbar
export function startLiveNavbarClock() {
  const clockEl = document.getElementById("navLiveClock");
  if (!clockEl) return;

  function update() {
    const now = new Date();
    clockEl.textContent = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }
  update();
  setInterval(update, 1000);
}

// Setup Auth State Listener
export function initAuthListener(onUserChanged) {
  startLiveNavbarClock();
  initTheme();

  onAuthStateChanged(auth, async (user) => {
    if (suppressAuthStateChange) return;

    currentUser = user;
    if (user) {
      const role = await fetchUserRole(user.uid);
      if (role === "admin") {
        userRole = "admin";
      } else if (role === "faculty" && await fetchFacultyProfile(user.email, user.uid)) {
        userRole = "faculty";
      } else if (role === "student" && await fetchStudentProfile(user.email, user.uid)) {
        userRole = "student";
      } else {
        // Missing/invalid users/{uid} role or profile: sign out immediately
        await signOut(auth);
        currentUser = null;
        userRole = null;
        studentProfile = null;
        facultyProfile = null;
      }
    } else {
      userRole = null;
      studentProfile = null;
      facultyProfile = null;
    }
    updateNavbar();
    if (onUserChanged) onUserChanged(currentUser, userRole);
  });
}
