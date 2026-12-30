// ============================================================
// STUDENT PORTAL MODULE (ENTERPRISE BIOMETRICS, RADAR & ANALYTICS)
// ============================================================

import { 
  db, 
  collection, 
  doc,
  updateDoc,
  query, 
  where, 
  orderBy, 
  onSnapshot, 
  serverTimestamp,
  getDocs,
  setDoc,
  getDoc
} from "./firebase-config.js";
import { currentUser, showToast, studentProfile, playSoundFeedback, enrollStudentFace, fetchStudentProfile } from "./auth.js";
import { escapeHtml, safeImageUrl, isWithinScheduledWindow } from "./utils.js";

// Classroom Geofencing Configuration (Persisted & Synchronized via Firestore)
export let CLASSROOM_CONFIG = {
  lat: 12.734404,
  lng: 77.293375,
  radiusMeters: 120,
  maxAccuracyMeters: 150,
  name: "Classroom 101 - Main Academic Block"
};

const DEFAULT_MAX_GPS_ACCURACY_METERS = 150;
const LATE_AFTER_MINUTES = 5;

// Load saved config directly from Firestore so Admin calibration applies to everyone
export async function loadClassroomConfig() {
  try {
    const docRef = doc(db, "settings", "classroom_config");
    const docSnap = await getDoc(docRef);
    if (docSnap && docSnap.exists()) {
      const data = docSnap.data();
      if (typeof data.lat === "number") CLASSROOM_CONFIG.lat = data.lat;
      if (typeof data.lng === "number") CLASSROOM_CONFIG.lng = data.lng;
      if (typeof data.radiusMeters === "number") CLASSROOM_CONFIG.radiusMeters = data.radiusMeters;
      if (typeof data.maxAccuracyMeters === "number") CLASSROOM_CONFIG.maxAccuracyMeters = data.maxAccuracyMeters;
      if (typeof data.name === "string" && data.name) CLASSROOM_CONFIG.name = data.name;
    }
  } catch (e) {
    console.warn("Classroom geofence cloud sync notice:", e.message);
  }
  return CLASSROOM_CONFIG;
}

// Update and persist geofence settings to Firestore
export async function updateClassroomConfig(newConfig) {
  const nextConfig = {
    lat: typeof newConfig.lat === "number" ? newConfig.lat : CLASSROOM_CONFIG.lat,
    lng: typeof newConfig.lng === "number" ? newConfig.lng : CLASSROOM_CONFIG.lng,
    radiusMeters: typeof newConfig.radiusMeters === "number" ? newConfig.radiusMeters : CLASSROOM_CONFIG.radiusMeters,
    maxAccuracyMeters: typeof newConfig.maxAccuracyMeters === "number"
      ? newConfig.maxAccuracyMeters
      : (CLASSROOM_CONFIG.maxAccuracyMeters || DEFAULT_MAX_GPS_ACCURACY_METERS),
    name: newConfig.name || CLASSROOM_CONFIG.name
  };
  try {
    await setDoc(doc(db, "settings", "classroom_config"), {
      ...nextConfig,
      updatedAt: serverTimestamp()
    });
    Object.assign(CLASSROOM_CONFIG, nextConfig);
    return true;
  } catch (e) {
    console.warn("Could not write geofence to Firestore settings:", e.message);
    return false;
  }
}

// Listen to realtime geofence changes from Admin in Firestore
export function listenToClassroomConfig() {
  try {
    const docRef = doc(db, "settings", "classroom_config");
    return onSnapshot(docRef, (snap) => {
      if (snap && snap.exists()) {
        const data = snap.data();
        if (typeof data.lat === "number") CLASSROOM_CONFIG.lat = data.lat;
        if (typeof data.lng === "number") CLASSROOM_CONFIG.lng = data.lng;
        if (typeof data.radiusMeters === "number") CLASSROOM_CONFIG.radiusMeters = data.radiusMeters;
        if (typeof data.maxAccuracyMeters === "number") CLASSROOM_CONFIG.maxAccuracyMeters = data.maxAccuracyMeters;
        if (typeof data.name === "string" && data.name) CLASSROOM_CONFIG.name = data.name;
      }
    }, (err) => {
      console.warn("Realtime geofence listener notice:", err.message);
    });
  } catch (e) {
    console.warn("Realtime listener setup notice:", e.message);
  }
}

let cameraStream = null;
let capturedPhotoData = null;
let currentStudentPosition = null;
let lastGpsError = null;
let historyUnsubscribe = null;
let sessionsUnsubscribe = null;
let studentProfileUnsubscribe = null;
let studentLocationMap = null;
let latestFaceMatchScore = 0;
let latestFaceMatchSuccess = false;
let enrollCamStream = null;
let enrollCapturedPhoto = null;
let livenessVerified = false;
let singleFaceVisible = false;
let livenessDetectionLoop = null;
let livenessLoopToken = 0;
let studentMapRenderTimer = null;
let studentAttendanceDocs = [];
let studentHeldSessions = [];
let activeMatchingSessions = [];

// Calculate Distance using Haversine formula (in meters)
export function getHaversineDistance(lat1, lon1, lat2, lon2) {
  const R = 6371e3;
  const phi1 = (lat1 * Math.PI) / 180;
  const phi2 = (lat2 * Math.PI) / 180;
  const deltaPhi = ((lat2 - lat1) * Math.PI) / 180;
  const deltaLambda = ((lon2 - lon1) * Math.PI) / 180;

  const a =
    Math.sin(deltaPhi / 2) * Math.sin(deltaPhi / 2) +
    Math.cos(phi1) * Math.cos(phi2) *
    Math.sin(deltaLambda / 2) * Math.sin(deltaLambda / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  return R * c;
}

// Initialize Student Dashboard
export async function initStudentDashboard() {
  if (!currentUser) return;

  if (!studentProfile) {
    await fetchStudentProfile(currentUser.email);
  }

  const emailEl = document.getElementById("studentHeroEmail");
  const nameEl = document.getElementById("studentHeroName");
  const deptEl = document.getElementById("studentHeroDept");

  if (emailEl) emailEl.textContent = currentUser.email;
  if (nameEl) nameEl.textContent = studentProfile?.studentName || currentUser.email.split("@")[0].toUpperCase();
  if (deptEl) deptEl.textContent = studentProfile ? `${studentProfile.department} • Sem ${studentProfile.semester || "1"} (${studentProfile.section || "A"}) • USN: ${studentProfile.usn || studentProfile.id}` : "Enrolled Student";

  renderStudentFaceStatusUI();

  // Keep student Face ID lock/photo status synced live with Admin changes
  const stuDocId = studentProfile?.id || studentProfile?.usn;
  if (stuDocId) {
    if (studentProfileUnsubscribe) studentProfileUnsubscribe();
    studentProfileUnsubscribe = onSnapshot(doc(db, "students", stuDocId), (snap) => {
      if (snap.exists() && studentProfile) {
        Object.assign(studentProfile, { id: snap.id, ...snap.data() });
        renderStudentFaceStatusUI();
      }
    }, () => {});
  }

  loadActiveStudentSessions();
  listenToStudentHistory();

  // Preload face models & cache registered 128D face descriptor in background so scanner is instant
  if (studentProfile?.photoDataUrl) {
    precomputeRegisteredFaceDescriptor(studentProfile.photoDataUrl);
  } else {
    ensureFaceApiLoaded();
  }

  // Load geofencing & prefetch student GPS coordinates
  await loadClassroomConfig();
  listenToClassroomConfig();
  fetchStudentCurrentLocation();
}

function renderStudentFaceStatusUI() {
  const avatarContainer = document.getElementById("studentHeroAvatarContainer");
  const faceStatusEl = document.getElementById("studentFaceEnrollStatus");

  if (avatarContainer) {
    const safePhoto = safeImageUrl(studentProfile?.photoDataUrl);
    if (safePhoto) {
      avatarContainer.innerHTML = `<img src="${safePhoto}" style="width:100%;height:100%;object-fit:cover;" alt="Face ID" />`;
    } else {
      avatarContainer.innerHTML = `<i class="fas fa-user-graduate"></i>`;
    }
  }

  const hasPhoto = !!studentProfile?.photoDataUrl;
  const canEnrollSelf = studentProfile?.faceIdLocked === false;
  const enrollBtn = document.getElementById("btnEnrollFaceID");

  if (enrollBtn) {
    if (canEnrollSelf) {
      enrollBtn.innerHTML = `<i class="fas fa-camera"></i> Setup Face ID`;
      enrollBtn.style.background = "rgba(255,255,255,0.15)";
      enrollBtn.style.borderColor = "rgba(255,255,255,0.35)";
      enrollBtn.style.color = "#FFFFFF";
      enrollBtn.title = "Enroll your official biometric Face ID";
    } else if (hasPhoto) {
      enrollBtn.innerHTML = `<i class="fas fa-lock"></i> Face ID Locked (Admin Only)`;
      enrollBtn.style.background = "rgba(16, 185, 129, 0.15)";
      enrollBtn.style.borderColor = "rgba(16, 185, 129, 0.4)";
      enrollBtn.style.color = "#34D399";
      enrollBtn.title = "Face ID is permanently locked to prevent unauthorized changes. Only an Administrator can reset it.";
    } else {
      enrollBtn.innerHTML = `<i class="fas fa-lock"></i> Setup Face ID`;
      enrollBtn.style.background = "rgba(245, 158, 11, 0.15)";
      enrollBtn.style.borderColor = "rgba(245, 158, 11, 0.4)";
      enrollBtn.style.color = "#FCD34D";
      enrollBtn.title = "Face ID setup is locked until an Administrator enables access.";
    }
  }

  if (faceStatusEl) {
    if (canEnrollSelf) {
      faceStatusEl.innerHTML = `<div style="color: #F59E0B; font-weight: 700;"><i class="fas fa-camera"></i> Ready to Enroll</div><div style="font-size: 0.72rem; color: var(--text-dim); margin-top: 2px;">Setup Required Before Attendance</div>`;
    } else if (hasPhoto) {
      faceStatusEl.innerHTML = `<div style="color: #34D399; font-weight: 700;"><i class="fas fa-shield-halved"></i> Face ID Locked</div><div style="font-size: 0.72rem; color: var(--text-dim); margin-top: 2px;">Official Biometric • Admin Changes Only</div>`;
    } else {
      faceStatusEl.innerHTML = `<div style="color: #F59E0B; font-weight: 700;"><i class="fas fa-lock"></i> Not Enrolled</div><div style="font-size: 0.72rem; color: var(--text-dim); margin-top: 2px;">Requires Admin Permission</div>`;
    }
  }
}

// Load Active, Unexpired Faculty Sessions matching Student's Semester & Section
export async function loadActiveStudentSessions() {
  const selectModal = document.getElementById("scannerSubjectSelect");
  const studentSem = String(studentProfile?.semester || "").trim().toUpperCase();
  const studentSec = String(studentProfile?.section || "").trim().toUpperCase();

  try {
    const q = query(collection(db, "live_sessions"), where("status", "==", "ACTIVE"));
    const snap = await getDocs(q);
    const now = Date.now();

    activeMatchingSessions = snap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .filter(s => {
        const notExpired = typeof s.expiresAt === "number" && s.expiresAt > now;
        const sessSem = String(s.semester || "").trim().toUpperCase();
        const sessSec = String(s.section || "").trim().toUpperCase();
        if (!notExpired || sessSem !== studentSem || sessSec !== studentSec) return false;
        if (s.scheduleDay || s.scheduleStartTime || s.scheduleEndTime) {
          return isWithinScheduledWindow(s.scheduleDay, s.scheduleStartTime, s.scheduleEndTime).allowed;
        }
        return true;
      })
      .sort((a, b) => (b.startMillis || 0) - (a.startMillis || 0));

    if (selectModal) {
      if (activeMatchingSessions.length === 0) {
        selectModal.innerHTML = `<option value="">-- No active faculty session for Sem ${escapeHtml(studentSem || "?")} (${escapeHtml(studentSec || "?")}) --</option>`;
      } else {
        let html = "";
        activeMatchingSessions.forEach(s => {
          const minsLeft = Math.max(1, Math.ceil((s.expiresAt - now) / 60000));
          html += `<option value="${escapeHtml(s.id)}">${escapeHtml(s.subject)} (Sem ${escapeHtml(s.semester)}-${escapeHtml(s.section)} • Room ${escapeHtml(s.room || "101")} • ${minsLeft}m left)</option>`;
        });
        selectModal.innerHTML = html;
      }
    }
    return activeMatchingSessions;
  } catch (err) {
    console.warn("Could not load active sessions:", err);
    activeMatchingSessions = [];
    if (selectModal) {
      selectModal.innerHTML = `<option value="">-- Error loading active sessions --</option>`;
    }
    return [];
  }
}

// Realtime Attendance History, Held Sessions & Analytics Generation
function computeAttendanceStreak(records) {
  const dayKeys = new Set();
  records.forEach(r => {
    const isPresent = r.status === "Present" || r.status === "Late" || r.status === "On-Duty (OD)";
    if (isPresent && r.date && r.date.toDate) {
      dayKeys.add(r.date.toDate().toISOString().slice(0, 10));
    }
  });
  if (dayKeys.size === 0) return 0;

  const sortedDays = Array.from(dayKeys).sort().reverse();
  let streak = 1;
  for (let i = 1; i < sortedDays.length; i++) {
    const prev = new Date(sortedDays[i - 1] + "T00:00:00Z");
    const curr = new Date(sortedDays[i] + "T00:00:00Z");
    const diffDays = Math.round((prev - curr) / 86400000);
    if (diffDays === 1) streak++;
    else break;
  }
  return streak;
}

function updateStudentAnalyticsView() {
  const historyTbody = document.getElementById("studentHistoryTableBody");
  const emptyState = document.getElementById("studentHistoryEmpty");
  const tableContainer = document.getElementById("studentHistoryTableContainer");
  const studentTotalDays = document.getElementById("studentTotalDays");
  const studentStreak = document.getElementById("studentStreakCount");

  if (studentAttendanceDocs.length === 0) {
    if (emptyState) emptyState.style.display = "block";
    if (tableContainer) tableContainer.style.display = "none";
    if (studentTotalDays) studentTotalDays.textContent = "0";
    if (studentStreak) studentStreak.textContent = "0 Days";
    renderSubjectDefaulters([], studentHeldSessions);
    renderAttendanceHeatmap([]);
    return;
  }

  if (emptyState) emptyState.style.display = "none";
  if (tableContainer) tableContainer.style.display = "block";

  const sorted = [...studentAttendanceDocs].sort((a, b) => {
    const timeA = a.date?.toMillis ? a.date.toMillis() : 0;
    const timeB = b.date?.toMillis ? b.date.toMillis() : 0;
    return timeB - timeA;
  });

  let rowsHtml = "";
  let presentCount = 0;

  sorted.forEach(data => {
    const isPresent = data.status === "Present" || data.status === "Late" || data.status === "On-Duty (OD)";
    if (isPresent) presentCount++;

    let dateFormatted = "Just now";
    if (data.date && data.date.toDate) {
      const d = data.date.toDate();
      dateFormatted = `${d.toLocaleDateString()} ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
    }

    const hasCoords = data.latitude && data.longitude;
    const locText = hasCoords ? `${data.latitude.toFixed(4)}, ${data.longitude.toFixed(4)}` : "GPS Radar Verified";
    const badgeClass = data.status === "Present" ? "status-present" : data.status === "Late" ? "status-warning" : data.status === "On-Duty (OD)" ? "status-info" : "status-failed";
    const iconClass = isPresent ? "fa-circle-check" : "fa-circle-xmark";

    const safeStatus = escapeHtml(data.status || "Present");
    const safeSubj = escapeHtml(data.subject || "General Lecture");
    const safeDate = escapeHtml(dateFormatted);
    const safeLoc = escapeHtml(locText);
    const faceBadgeText = data.faceMatch !== undefined && data.faceMatch !== null ? `Match ${escapeHtml(data.faceMatch)}%` : "Biometrics";

    rowsHtml += `
      <tr>
        <td>
          <span class="status-badge ${badgeClass}">
            <i class="fas ${iconClass}"></i> ${safeStatus}
          </span>
        </td>
        <td>
          <strong>${safeSubj}</strong><br/>
          <small style="color:var(--text-muted);">${safeDate}</small>
        </td>
        <td><i class="fas fa-satellite-dish" style="color: #60A5FA;"></i> ${safeLoc}</td>
        <td>
          <span class="status-badge" style="background: rgba(96, 165, 250, 0.15); color: #60A5FA;">
            <i class="fas fa-face-smile"></i> ${faceBadgeText}
          </span>
        </td>
      </tr>
    `;
  });

  if (historyTbody) historyTbody.innerHTML = rowsHtml;
  if (studentTotalDays) studentTotalDays.textContent = presentCount.toString();
  if (studentStreak) studentStreak.textContent = `${computeAttendanceStreak(sorted)} Days`;

  renderSubjectDefaulters(sorted, studentHeldSessions);
  renderAttendanceHeatmap(sorted);
}

export function listenToStudentHistory() {
  if (!currentUser) return;

  if (historyUnsubscribe) historyUnsubscribe();
  if (sessionsUnsubscribe) sessionsUnsubscribe();

  const qAtt = query(
    collection(db, "attendance"),
    where("userId", "==", currentUser.uid)
  );

  historyUnsubscribe = onSnapshot(qAtt, (snapshot) => {
    studentAttendanceDocs = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
    updateStudentAnalyticsView();
  });

  const stuSem = String(studentProfile?.semester || "").trim().toUpperCase();
  const stuSec = String(studentProfile?.section || "").trim().toUpperCase();
  const qSess = query(collection(db, "live_sessions"));

  sessionsUnsubscribe = onSnapshot(qSess, (snapshot) => {
    studentHeldSessions = snapshot.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .filter(s => {
        const sessSem = String(s.semester || "").trim().toUpperCase();
        const sessSec = String(s.section || "").trim().toUpperCase();
        return sessSem === stuSem && sessSec === stuSec;
      });
    updateStudentAnalyticsView();
  }, (err) => {
    console.warn("Could not listen to held sessions:", err.message);
  });
}

// 75% Subject-Wise Defaulter Analytics & Calculator (Real Held Sessions + Attendance)
export function renderSubjectDefaulters(records, heldSessions = []) {
  const container = document.getElementById("studentSubjectDefaulterGrid");
  if (!container) return;

  const subjectStats = {};
  const recordedSessionIds = new Set();

  // 1. Count actual attendance records for this student
  records.forEach(r => {
    const s = r.subject || "General Lecture";
    if (!subjectStats[s]) subjectStats[s] = { total: 0, attended: 0 };
    subjectStats[s].total++;
    if (r.status === "Present" || r.status === "Late" || r.status === "On-Duty (OD)") {
      subjectStats[s].attended++;
    }
    if (r.sessionId) recordedSessionIds.add(r.sessionId);
  });

  // 2. Count concluded/expired held sessions for this student's sem & sec where the student has no record (absences)
  const now = Date.now();
  heldSessions.forEach(sess => {
    if (recordedSessionIds.has(sess.id)) return;
    const hasConcluded = sess.status === "CLOSED" || (typeof sess.expiresAt === "number" && sess.expiresAt <= now);
    if (!hasConcluded) return;

    const s = sess.subject || "General Lecture";
    if (!subjectStats[s]) subjectStats[s] = { total: 0, attended: 0 };
    subjectStats[s].total++;
  });

  const subjects = Object.keys(subjectStats);
  if (subjects.length === 0) {
    container.innerHTML = `<div style="grid-column: 1 / -1; text-align: center; color: var(--text-dim); padding: 1.5rem;">No class sessions conducted or attendance records yet.</div>`;
    return;
  }

  let html = "";
  subjects.forEach(subj => {
    const stat = subjectStats[subj];
    const total = stat.total;
    const attended = stat.attended;
    const percentage = total > 0 ? Math.round((attended / total) * 100) : 0;

    const isSafe = percentage >= 85;
    const isWarning = percentage >= 75 && percentage < 85;
    const isDefaulter = percentage < 75;

    const badgeColor = isSafe ? "#10B981" : isWarning ? "#F59E0B" : "#EF4444";
    const statusText = isSafe ? "Safe (On Track)" : isWarning ? "Warning (75-84%)" : "CRITICAL: Defaulter Alert (<75%)";

    let tipText = "";
    if (isDefaulter) {
      const needed = Math.ceil((0.75 * total - attended) / 0.25);
      tipText = `<span style="color:#FB7185;"><i class="fas fa-triangle-exclamation"></i> Must attend next <b>${Math.max(1, needed)}</b> classes to reach 75% cutoff</span>`;
    } else {
      const canMiss = Math.max(0, Math.floor((attended - 0.75 * total) / 0.75));
      tipText = `<span style="color:#34D399;"><i class="fas fa-circle-check"></i> Can safely miss <b>${canMiss}</b> class(es) while maintaining >75%</span>`;
    }

    html += `
      <div class="defaulter-card" style="border-left: 4px solid ${badgeColor}; background: var(--bg-card); padding: 1.25rem; border-radius: var(--radius-md); border-top: 1px solid var(--border-glass); border-right: 1px solid var(--border-glass); border-bottom: 1px solid var(--border-glass);">
        <div style="display:flex; justify-content:space-between; align-items:flex-start; margin-bottom:0.5rem;">
          <div>
            <h4 style="font-size:1.05rem; margin-bottom:2px;">${escapeHtml(subj)}</h4>
            <div style="font-size:0.8rem; color:var(--text-muted);">${attended} Attended / ${total} Conducted</div>
          </div>
          <div style="font-size:1.4rem; font-weight:800; color:${badgeColor};">${percentage}%</div>
        </div>
        
        <div class="progress-bar-container" style="height:6px; background: rgba(255,255,255,0.1); border-radius:3px; overflow:hidden; margin:0.75rem 0;">
          <div style="width:${percentage}%; height:100%; background:${badgeColor}; border-radius:3px; transition: width 0.5s ease;"></div>
        </div>

        <div style="display:flex; justify-content:space-between; align-items:center; font-size:0.82rem; margin-top:6px;">
          <span style="color:${badgeColor}; font-weight:600;"><i class="fas fa-shield"></i> ${statusText}</span>
        </div>
        <div style="font-size:0.8rem; margin-top:6px; padding-top:6px; border-top:1px solid rgba(255,255,255,0.05);">
          ${tipText}
        </div>
      </div>
    `;
  });

  container.innerHTML = html;
}

// Render Interactive GitHub-Style Attendance Heatmap
export function renderAttendanceHeatmap(records) {
  const container = document.getElementById("studentAttendanceHeatmap");
  if (!container) return;

  const dateMap = {};
  records.forEach(r => {
    if (r.date && r.date.toDate) {
      const key = r.date.toDate().toISOString().slice(0, 10);
      dateMap[key] = (dateMap[key] || 0) + 1;
    }
  });

  // Build grid for last 60 days
  let html = "";
  const now = new Date();
  for (let i = 59; i >= 0; i--) {
    const d = new Date();
    d.setDate(now.getDate() - i);
    const key = d.toISOString().slice(0, 10);
    const count = dateMap[key] || 0;

    let bgClass = "heatmap-0";
    if (count === 1) bgClass = "heatmap-1";
    else if (count === 2) bgClass = "heatmap-2";
    else if (count >= 3) bgClass = "heatmap-3";

    html += `<div class="heatmap-cell ${bgClass}" title="${key}: ${count} check-in(s)"></div>`;
  }

  container.innerHTML = html;
}

// ============================================================
// AI FACE BIOMETRICS & LIVENESS DETECTION ENGINE
// ============================================================

let faceApiInitialized = false;
let faceApiLoadingPromise = null;
let cachedRegisteredFaceUrl = null;
let cachedRegisteredDescriptor = null;
let precomputeDescriptorPromise = null;

export async function ensureFaceApiLoaded() {
  if (faceApiInitialized) return true;
  if (!faceApiLoadingPromise) {
    faceApiLoadingPromise = (async () => {
      try {
        if (typeof faceapi === "undefined") {
          console.error("FaceAPI library not loaded in window.");
          return false;
        }
        const MODEL_URL = "https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.15/model/";
        await Promise.all([
          faceapi.nets.tinyFaceDetector.loadFromUri(MODEL_URL),
          faceapi.nets.faceLandmark68Net.loadFromUri(MODEL_URL),
          faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_URL)
        ]);
        faceApiInitialized = true;
        console.log("✅ Deep Neural Face Recognition & Landmark Models loaded.");
        return true;
      } catch (err) {
        console.error("Failed to load face recognition models:", err);
        faceApiLoadingPromise = null;
        return false;
      }
    })();
  }
  return faceApiLoadingPromise;
}

function precomputeRegisteredFaceDescriptor(photoDataUrl) {
  if (!photoDataUrl) return Promise.resolve(null);
  if (cachedRegisteredFaceUrl === photoDataUrl && cachedRegisteredDescriptor) {
    return Promise.resolve({ descriptor: cachedRegisteredDescriptor, faceCount: 1, error: null });
  }
  cachedRegisteredFaceUrl = photoDataUrl;
  cachedRegisteredDescriptor = null;
  precomputeDescriptorPromise = getDeepFaceDescriptor(photoDataUrl).then((res) => {
    if (!res.error && res.descriptor && cachedRegisteredFaceUrl === photoDataUrl) {
      cachedRegisteredDescriptor = res.descriptor;
    }
    return res;
  });
  return precomputeDescriptorPromise;
}

if (typeof window !== "undefined") {
  setTimeout(ensureFaceApiLoaded, 400);
}

// Extract 128D Deep Neural Biometric Descriptor (requires exactly 1 face)
export async function getDeepFaceDescriptor(imageSrc) {
  const isLoaded = await ensureFaceApiLoaded();
  if (!isLoaded || typeof faceapi === "undefined") {
    return { descriptor: null, faceCount: 0, error: "FACE_MODELS_FAILED" };
  }

  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "Anonymous";
    img.onload = async () => {
      try {
        let detections = await faceapi
          .detectAllFaces(img, new faceapi.TinyFaceDetectorOptions({ inputSize: 256, scoreThreshold: 0.22 }))
          .withFaceLandmarks()
          .withFaceDescriptors();

        if (!detections || detections.length === 0) {
          detections = await faceapi
            .detectAllFaces(img, new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.14 }))
            .withFaceLandmarks()
            .withFaceDescriptors();
        }

        if (!detections || detections.length === 0) {
          resolve({ descriptor: null, faceCount: 0, error: "NO_FACE_DETECTED" });
          return;
        }
        if (detections.length > 1) {
          resolve({ descriptor: null, faceCount: detections.length, error: "MULTIPLE_FACES" });
          return;
        }
        resolve({ descriptor: detections[0].descriptor, faceCount: 1, error: null });
      } catch (e) {
        resolve({ descriptor: null, faceCount: 0, error: e.message || "DETECTION_FAILED" });
      }
    };
    img.onerror = () => resolve({ descriptor: null, faceCount: 0, error: "IMAGE_LOAD_FAILED" });
    img.src = imageSrc;
  });
}

// Compare Biometrics Strictly Using face-api.js Neural Models (Uses cached registered descriptor for speed)
export async function compareFaceBiometrics(liveDataUrl, registeredDataUrl) {
  if (!registeredDataUrl) {
    return { match: false, confidence: 0, error: "NO_REGISTERED_FACE" };
  }

  const isLoaded = await ensureFaceApiLoaded();
  if (!isLoaded || typeof faceapi === "undefined") {
    return { match: false, confidence: 0, error: "FACE_MODELS_FAILED" };
  }

  try {
    const regPromise = (cachedRegisteredFaceUrl === registeredDataUrl && cachedRegisteredDescriptor)
      ? Promise.resolve({ descriptor: cachedRegisteredDescriptor, faceCount: 1, error: null })
      : (cachedRegisteredFaceUrl === registeredDataUrl && precomputeDescriptorPromise)
        ? precomputeDescriptorPromise
        : precomputeRegisteredFaceDescriptor(registeredDataUrl);

    const [res1, res2] = await Promise.all([
      getDeepFaceDescriptor(liveDataUrl),
      regPromise
    ]);

    if (res1.error) {
      return { match: false, confidence: 0, error: `LIVE_${res1.error}` };
    }
    if (res2.error) {
      return { match: false, confidence: 0, error: `REGISTERED_${res2.error}` };
    }

    const distance = faceapi.euclideanDistance(res1.descriptor, res2.descriptor);
    const isMatch = distance < 0.48;

    let confidence = Math.max(5.0, Math.min(99.4, (1.0 - (distance * 0.95)) * 100));
    confidence = Math.round(confidence * 10) / 10;

    return {
      match: isMatch,
      confidence: confidence,
      euclideanDistance: Math.round(distance * 1000) / 1000,
      method: "Neural 128D FaceRecognitionNet",
      error: null
    };
  } catch (e) {
    return { match: false, confidence: 0, error: e.message || "BIOMETRIC_ERROR" };
  }
}

// ============================================================
// CAMERA & BIOMETRIC SCANNER HUD WITH ACTIVE LIVENESS DETECTION
// ============================================================

function computeEyeAspectRatio(eye) {
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const v1 = dist(eye[1], eye[5]);
  const v2 = dist(eye[2], eye[4]);
  const h = Math.max(1, dist(eye[0], eye[3]));
  return (v1 + v2) / (2 * h);
}

export async function openScannerModal() {
  if (!currentUser) {
    showToast("Please sign in first.", "error");
    return;
  }

  if (!studentProfile?.photoDataUrl) {
    await fetchStudentProfile(currentUser.email, currentUser.uid);
  }

  if (!studentProfile?.photoDataUrl) {
    playSoundFeedback("error");
    if (studentProfile?.faceIdLocked === false) {
      showToast("No Registered Face ID found! Complete your Face ID setup before marking attendance.", "warning");
      openEnrollFaceModal();
    } else {
      showToast("No Face ID registered yet. Ask your Administrator to upload your photo or enable Face ID setup.", "error");
    }
    return;
  }

  const modal = document.getElementById("scannerModal");
  if (!modal) return;

  modal.classList.add("active");
  capturedPhotoData = null;
  latestFaceMatchScore = 0;
  latestFaceMatchSuccess = false;
  livenessVerified = false;
  singleFaceVisible = false;

  const video = document.getElementById("cameraVideo");
  const previewImg = document.getElementById("previewImage");
  const hudOverlay = document.getElementById("scannerHudOverlay");
  const snapBtn = document.getElementById("snapPhotoBtn");
  const submitBtn = document.getElementById("confirmAttendanceBtn");
  const retryBtn = document.getElementById("retryPhotoBtn");
  const compareBox = document.getElementById("biometricCompareBox");
  const livenessStatusPill = document.getElementById("livenessStatusPill");
  const multiFaceWarn = document.getElementById("multiFaceAlertBox");
  const pinInput = document.getElementById("scannerSessionPinInput");

  if (previewImg) previewImg.style.display = "none";
  if (video) video.style.display = "block";
  if (hudOverlay) hudOverlay.style.display = "flex";
  if (snapBtn) {
    snapBtn.style.display = "inline-flex";
    snapBtn.disabled = true;
  }
  if (submitBtn) {
    submitBtn.style.display = "none";
    submitBtn.disabled = true;
  }
  if (retryBtn) retryBtn.style.display = "none";
  if (compareBox) compareBox.style.display = "none";
  if (multiFaceWarn) multiFaceWarn.style.display = "none";
  if (pinInput) pinInput.value = "";

  if (livenessStatusPill) {
    livenessStatusPill.innerHTML = `<i class="fas fa-spinner fa-spin"></i> Loading face detection models...`;
    livenessStatusPill.className = "liveness-pill pending";
  }

  // Start precomputing registered face descriptor right away while camera initializes
  precomputeRegisteredFaceDescriptor(studentProfile.photoDataUrl);

  // Request camera immediately within click gesture alongside loading session config
  const camPromise = (navigator.mediaDevices && navigator.mediaDevices.getUserMedia)
    ? navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: "user" },
        audio: false
      })
    : Promise.reject(new Error("Camera API unavailable"));

  await Promise.all([loadClassroomConfig(), loadActiveStudentSessions()]);
  fetchStudentCurrentLocation();

  try {
    cameraStream = await camPromise;
    if (video) {
      video.srcObject = cameraStream;
      await video.play();
      startLivenessDetectionLoop(video);
    }
  } catch (err) {
    console.error("Camera access error:", err);
    showToast("Unable to access camera. Please allow webcam permissions.", "error");
  }
}

// Active Real-Time Blink (Open -> Closed -> Open) & Single-Face Detection Loop
async function startLivenessDetectionLoop(video) {
  if (livenessDetectionLoop) {
    clearTimeout(livenessDetectionLoop);
    livenessDetectionLoop = null;
  }
  const myToken = ++livenessLoopToken;

  const statusPill = document.getElementById("livenessStatusPill");
  const multiFaceWarn = document.getElementById("multiFaceAlertBox");
  const snapBtn = document.getElementById("snapPhotoBtn");
  const submitBtn = document.getElementById("confirmAttendanceBtn");

  const modelsReady = await ensureFaceApiLoaded();
  if (myToken !== livenessLoopToken || !cameraStream) return;

  if (!modelsReady || typeof faceapi === "undefined") {
    livenessVerified = false;
    singleFaceVisible = false;
    if (snapBtn) snapBtn.disabled = true;
    if (submitBtn) submitBtn.disabled = true;
    if (statusPill) {
      statusPill.innerHTML = `<i class="fas fa-triangle-exclamation"></i> Face recognition models failed to load. Attendance blocked.`;
      statusPill.className = "liveness-pill error";
    }
    showToast("Error: Face recognition models failed to load. Please check your connection and reload.", "error");
    return;
  }

  if (statusPill) {
    statusPill.innerHTML = `<i class="fas fa-eye"></i> Look at camera (eyes open), then blink once`;
    statusPill.className = "liveness-pill pending";
  }

  let blinkState = "WAIT_OPEN"; // WAIT_OPEN -> WAIT_CLOSED -> WAIT_REOPEN -> VERIFIED
  let baselineEAR = 0;
  const frameCanvas = document.createElement("canvas");
  const frameCtx = frameCanvas.getContext("2d", { willReadFrequently: true });
  const tinyOptions = new faceapi.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.20 });

  const scheduleNextFrame = () => {
    if (myToken === livenessLoopToken && cameraStream) {
      livenessDetectionLoop = setTimeout(processFrame, 35);
    }
  };

  const processFrame = async () => {
    if (myToken !== livenessLoopToken || !cameraStream) return;

    if (video.paused || video.ended || video.readyState < 2 || !video.videoWidth) {
      scheduleNextFrame();
      return;
    }

    try {
      // Draw compact frame (320px wide) for fast real-time detection
      const targetW = Math.min(320, video.videoWidth || 320);
      const scale = targetW / (video.videoWidth || 320);
      const targetH = Math.max(1, Math.round((video.videoHeight || 240) * scale));
      if (frameCanvas.width !== targetW || frameCanvas.height !== targetH) {
        frameCanvas.width = targetW;
        frameCanvas.height = targetH;
      }
      frameCtx.drawImage(video, 0, 0, targetW, targetH);

      const detections = await faceapi
        .detectAllFaces(frameCanvas, tinyOptions)
        .withFaceLandmarks();

      if (myToken !== livenessLoopToken || !cameraStream || video.style.display === "none") {
        return;
      }

      if (detections.length > 1) {
        singleFaceVisible = false;
        if (multiFaceWarn) multiFaceWarn.style.display = "flex";
        if (snapBtn) snapBtn.disabled = true;
        if (submitBtn) submitBtn.disabled = true;
        if (statusPill) {
          statusPill.innerHTML = `<i class="fas fa-triangle-exclamation"></i> Multiple Faces Detected! Only 1 face permitted`;
          statusPill.className = "liveness-pill error";
        }
        scheduleNextFrame();
        return;
      }

      if (multiFaceWarn) multiFaceWarn.style.display = "none";

      if (detections.length === 0) {
        singleFaceVisible = false;
        if (snapBtn) snapBtn.disabled = true;
        if (statusPill && !livenessVerified) {
          statusPill.innerHTML = `<i class="fas fa-user-slash"></i> No face detected — align 1 face in frame`;
          statusPill.className = "liveness-pill pending";
        } else if (statusPill && livenessVerified) {
          statusPill.innerHTML = `<i class="fas fa-triangle-exclamation"></i> Blink verified, waiting for 1 face in frame`;
          statusPill.className = "liveness-pill pending";
        }
        scheduleNextFrame();
        return;
      }

      // Exactly 1 face detected
      singleFaceVisible = true;
      const landmarks = detections[0].landmarks;
      const leftEAR = computeEyeAspectRatio(landmarks.getLeftEye());
      const rightEAR = computeEyeAspectRatio(landmarks.getRightEye());
      const avgEAR = (leftEAR + rightEAR) / 2;

      if (blinkState === "WAIT_OPEN") {
        if (avgEAR >= 0.17) {
          baselineEAR = avgEAR;
          blinkState = "WAIT_CLOSED";
          if (statusPill) {
            statusPill.innerHTML = `<i class="fas fa-eye"></i> Eyes open detected — please blink once now`;
            statusPill.className = "liveness-pill pending";
          }
        }
      } else if (blinkState === "WAIT_CLOSED") {
        if (avgEAR >= baselineEAR * 0.92) {
          baselineEAR = baselineEAR * 0.75 + avgEAR * 0.25;
        }
        const closedThreshold = baselineEAR * 0.84;
        if (avgEAR < closedThreshold) {
          blinkState = "WAIT_REOPEN";
          if (statusPill) {
            statusPill.innerHTML = `<i class="fas fa-eye-slash"></i> Blink detected — open your eyes...`;
            statusPill.className = "liveness-pill pending";
          }
        }
      } else if (blinkState === "WAIT_REOPEN") {
        const reopenThreshold = baselineEAR * 0.88;
        if (avgEAR >= reopenThreshold) {
          blinkState = "VERIFIED";
          livenessVerified = true;
        }
      }

      if (livenessVerified && singleFaceVisible) {
        if (snapBtn) snapBtn.disabled = false;
        if (statusPill) {
          statusPill.innerHTML = `<i class="fas fa-circle-check"></i> Blink &amp; Single Face Verified — Ready to Capture`;
          statusPill.className = "liveness-pill verified";
        }
      } else {
        if (snapBtn) snapBtn.disabled = true;
      }
    } catch (e) {
      console.warn("Liveness frame detection error:", e);
      singleFaceVisible = false;
      if (snapBtn) snapBtn.disabled = true;
    }

    scheduleNextFrame();
  };

  livenessDetectionLoop = setTimeout(processFrame, 20);
}

export function closeScannerModal() {
  const modal = document.getElementById("scannerModal");
  if (modal) modal.classList.remove("active");

  livenessLoopToken++;
  if (livenessDetectionLoop) {
    clearTimeout(livenessDetectionLoop);
    livenessDetectionLoop = null;
  }

  if (cameraStream) {
    cameraStream.getTracks().forEach(track => track.stop());
    cameraStream = null;
  }
}

export async function captureSnapshot() {
  const video = document.getElementById("cameraVideo");
  const canvas = document.getElementById("captureCanvas");
  const previewImg = document.getElementById("previewImage");
  const hudOverlay = document.getElementById("scannerHudOverlay");
  const snapBtn = document.getElementById("snapPhotoBtn");
  const submitBtn = document.getElementById("confirmAttendanceBtn");
  const retryBtn = document.getElementById("retryPhotoBtn");
  const compareBox = document.getElementById("biometricCompareBox");
  const registeredFaceImg = document.getElementById("registeredFaceImg");
  const liveCapturedFaceImg = document.getElementById("liveCapturedFaceImg");
  const matchBar = document.getElementById("faceMatchProgressBar");
  const matchText = document.getElementById("faceMatchScoreText");

  if (!livenessVerified || !singleFaceVisible) {
    showToast("Complete the blink liveness check with exactly 1 face in frame before capturing.", "warning");
    if (snapBtn) snapBtn.disabled = true;
    return;
  }

  if (!video || !canvas) return;

  const vW = video.videoWidth || 640;
  const vH = video.videoHeight || 480;
  const cropSize = Math.min(vW, vH);
  const startX = (vW - cropSize) / 2;
  const startY = (vH - cropSize) / 2;

  canvas.width = 400;
  canvas.height = 400;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(video, startX, startY, cropSize, cropSize, 0, 0, 400, 400);

  livenessLoopToken++;
  if (livenessDetectionLoop) {
    clearTimeout(livenessDetectionLoop);
    livenessDetectionLoop = null;
  }

  capturedPhotoData = canvas.toDataURL("image/jpeg", 0.90);

  if (previewImg) {
    previewImg.src = capturedPhotoData;
    previewImg.style.display = "block";
  }
  if (video) video.style.display = "none";
  if (hudOverlay) hudOverlay.style.display = "none";
  if (snapBtn) {
    snapBtn.style.display = "none";
    snapBtn.disabled = true;
  }
  if (submitBtn) {
    submitBtn.style.display = "none";
    submitBtn.disabled = true;
  }

  playSoundFeedback("scan");

  const registeredFace = studentProfile?.photoDataUrl;
  
  if (!registeredFace) {
    showToast("No registered Face ID on record. Please enroll your face first.", "error");
    if (retryBtn) retryBtn.style.display = "inline-flex";
    return;
  }

  if (compareBox) {
    compareBox.style.display = "block";
    if (registeredFaceImg) registeredFaceImg.src = registeredFace;
    if (liveCapturedFaceImg) liveCapturedFaceImg.src = capturedPhotoData;
    if (matchBar) {
      matchBar.style.width = "100%";
      matchBar.classList.remove("mismatch");
    }
    if (matchText) {
      matchText.innerHTML = `<span style="color: #60A5FA; font-weight: 600;"><i class="fas fa-spinner fa-spin"></i> Verifying 128D face match...</span>`;
    }
  }

  const result = await compareFaceBiometrics(capturedPhotoData, registeredFace);
  latestFaceMatchScore = result.confidence;
  latestFaceMatchSuccess = result.match;

  if (compareBox) {
    compareBox.style.display = "block";
    if (registeredFaceImg) registeredFaceImg.src = registeredFace;
    if (liveCapturedFaceImg) liveCapturedFaceImg.src = capturedPhotoData;
    if (matchBar) {
      matchBar.style.width = `${result.confidence}%`;
      if (result.match) {
        matchBar.classList.remove("mismatch");
      } else {
        matchBar.classList.add("mismatch");
      }
    }
    if (matchText) {
      if (result.error === "FACE_MODELS_FAILED") {
        matchText.innerHTML = `<span style="color: #FB7185; font-weight: 700;"><i class="fas fa-triangle-exclamation"></i> Biometric models failed to load. Attendance cannot proceed.</span>`;
      } else if (result.error) {
        matchText.innerHTML = `<span style="color: #FB7185; font-weight: 700;"><i class="fas fa-triangle-exclamation"></i> Face verification error: ${escapeHtml(result.error)}</span>`;
      } else if (result.match) {
        matchText.innerHTML = `<span style="color: #34D399; font-weight: 700;"><i class="fas fa-shield-check"></i> Biometric Match Verified (${escapeHtml(result.confidence)}%)</span>`;
      } else {
        matchText.innerHTML = `<span style="color: #FB7185; font-weight: 700;"><i class="fas fa-triangle-exclamation"></i> Face Biometric Mismatch (${escapeHtml(result.confidence)}%) - Impersonation Rejected</span>`;
      }
    }
  }

  if (result.error === "FACE_MODELS_FAILED") {
    if (submitBtn) {
      submitBtn.style.display = "none";
      submitBtn.disabled = true;
    }
    if (retryBtn) retryBtn.style.display = "inline-flex";
    playSoundFeedback("error");
    showToast("Error: Face recognition models failed to load. Cannot verify identity.", "error");
    return;
  }

  if (result.error) {
    if (submitBtn) {
      submitBtn.style.display = "none";
      submitBtn.disabled = true;
    }
    if (retryBtn) retryBtn.style.display = "inline-flex";
    playSoundFeedback("error");
    showToast(`Face verification failed (${result.error}). Please retake with 1 clear face.`, "error");
    return;
  }

  if (result.match && livenessVerified) {
    if (submitBtn) {
      submitBtn.style.display = "inline-flex";
      submitBtn.disabled = false;
    }
    if (retryBtn) retryBtn.style.display = "inline-flex";
    playSoundFeedback("success");
    showToast(`Face Verified for ${studentProfile.studentName} with ${result.confidence}% match.`, "success");
  } else {
    if (submitBtn) {
      submitBtn.style.display = "none";
      submitBtn.disabled = true;
    }
    if (retryBtn) retryBtn.style.display = "inline-flex";
    playSoundFeedback("error");
    showToast(`BIOMETRIC MISMATCH! Face does not match registered Face ID for ${studentProfile.studentName}.`, "error");
  }
}

export function retrySnapshot() {
  const video = document.getElementById("cameraVideo");
  const previewImg = document.getElementById("previewImage");
  const hudOverlay = document.getElementById("scannerHudOverlay");
  const snapBtn = document.getElementById("snapPhotoBtn");
  const submitBtn = document.getElementById("confirmAttendanceBtn");
  const retryBtn = document.getElementById("retryPhotoBtn");
  const compareBox = document.getElementById("biometricCompareBox");

  if (previewImg) previewImg.style.display = "none";
  if (video) video.style.display = "block";
  if (hudOverlay) hudOverlay.style.display = "flex";
  if (snapBtn) {
    snapBtn.style.display = "inline-flex";
    snapBtn.disabled = true;
  }
  if (submitBtn) {
    submitBtn.style.display = "none";
    submitBtn.disabled = true;
  }
  if (retryBtn) retryBtn.style.display = "none";
  if (compareBox) compareBox.style.display = "none";

  capturedPhotoData = null;
  latestFaceMatchSuccess = false;
  latestFaceMatchScore = 0;
  livenessVerified = false;
  singleFaceVisible = false;

  if (video && cameraStream) {
    startLivenessDetectionLoop(video);
  }
}

// Fetch Student Geolocation (NEVER falls back to classroom coordinates)
export function fetchStudentCurrentLocation(callback) {
  if (!navigator.geolocation) {
    currentStudentPosition = null;
    lastGpsError = "Geolocation is not supported by your browser.";
    if (callback) callback(null, lastGpsError);
    return;
  }

  const onSuccess = (pos) => {
    currentStudentPosition = {
      latitude: pos.coords.latitude,
      longitude: pos.coords.longitude,
      accuracy: pos.coords.accuracy
    };
    lastGpsError = null;
    if (callback) callback(currentStudentPosition, null);
  };

  const onFailure = (err) => {
    currentStudentPosition = null;
    if (err.code === 1) {
      lastGpsError = "Location permission denied. Enable GPS access to mark attendance.";
    } else if (err.code === 2) {
      lastGpsError = "GPS location unavailable. Turn on device location services.";
    } else if (err.code === 3) {
      lastGpsError = "GPS request timed out. Please move near a window and try again.";
    } else {
      lastGpsError = "Unable to obtain GPS location: " + err.message;
    }
    if (callback) callback(null, lastGpsError);
  };

  navigator.geolocation.getCurrentPosition(
    onSuccess,
    (err) => {
      // If high-accuracy GPS times out or is unavailable indoors/on laptops, retry once with standard browser positioning
      if (err.code === 2 || err.code === 3) {
        navigator.geolocation.getCurrentPosition(
          onSuccess,
          onFailure,
          { enableHighAccuracy: false, timeout: 6000, maximumAge: 0 }
        );
      } else {
        onFailure(err);
      }
    },
    { enableHighAccuracy: true, timeout: 6000, maximumAge: 0 }
  );
}

function getFreshGpsPosition() {
  return new Promise((resolve) => {
    fetchStudentCurrentLocation((pos, errMsg) => {
      resolve({ pos, errMsg });
    });
  });
}

// ============================================================
// SUBMIT ATTENDANCE: SESSION, PIN, GPS RADIUS, BLINK & FACE MATCH
// ============================================================

export async function submitAttendance() {
  if (!currentUser || !studentProfile) {
    showToast("Please sign in with a valid student profile first.", "error");
    return;
  }

  if (!livenessVerified) {
    showToast("Blink liveness verification is required before submitting.", "error");
    return;
  }

  if (!capturedPhotoData || !latestFaceMatchSuccess || latestFaceMatchScore < 50.0) {
    showToast("Biometric verification failed. Live face does not match the registered student.", "error");
    return;
  }

  const selectModal = document.getElementById("scannerSubjectSelect");
  const selectedSessionId = selectModal ? selectModal.value.trim() : "";
  if (!selectedSessionId) {
    showToast("No active faculty session selected for your semester and section.", "error");
    playSoundFeedback("error");
    return;
  }

  const pinInput = document.getElementById("scannerSessionPinInput");
  const enteredPin = pinInput ? pinInput.value.trim() : "";
  if (!/^\d{6}$/.test(enteredPin)) {
    showToast("Please enter the valid 6-digit Faculty Session PIN.", "error");
    playSoundFeedback("error");
    return;
  }

  const submitBtn = document.getElementById("confirmAttendanceBtn");
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.innerHTML = `<i class="fas fa-spinner fa-spin"></i> Verifying Check-in...`;
  }

  try {
    // 1. Re-verify active, unexpired faculty session & semester/section match
    const sessionSnap = await getDoc(doc(db, "live_sessions", selectedSessionId));
    if (!sessionSnap.exists()) {
      showToast("Selected class session no longer exists.", "error");
      playSoundFeedback("error");
      return;
    }

    const sessionData = sessionSnap.data();
    const nowMs = Date.now();
    if (sessionData.status !== "ACTIVE" || typeof sessionData.expiresAt !== "number" || nowMs > sessionData.expiresAt) {
      showToast("This faculty session has expired or been closed.", "error");
      playSoundFeedback("error");
      return;
    }

    const stuSem = String(studentProfile.semester || "").trim().toUpperCase();
    const stuSec = String(studentProfile.section || "").trim().toUpperCase();
    const sessSem = String(sessionData.semester || "").trim().toUpperCase();
    const sessSec = String(sessionData.section || "").trim().toUpperCase();
    if (stuSem !== sessSem || stuSec !== sessSec) {
      showToast(`Session is for Sem ${sessSem}-${sessSec}, which does not match your profile (Sem ${stuSem}-${stuSec}).`, "error");
      playSoundFeedback("error");
      return;
    }

    if (sessionData.scheduleDay || sessionData.scheduleStartTime || sessionData.scheduleEndTime) {
      const schedCheck = isWithinScheduledWindow(
        sessionData.scheduleDay,
        sessionData.scheduleStartTime,
        sessionData.scheduleEndTime
      );
      if (!schedCheck.allowed) {
        showToast(`Attendance closed outside class timetable: ${schedCheck.reason}`, "error");
        playSoundFeedback("error");
        return;
      }
    }

    // 2. Load latest classroom coordinates from Firestore and require live accurate GPS inside radius
    await loadClassroomConfig();
    const { pos, errMsg } = await getFreshGpsPosition();
    if (!pos) {
      playSoundFeedback("error");
      showToast(errMsg || "GPS location unavailable. Attendance blocked.", "error");
      return;
    }

    const maxAllowedAccuracy = CLASSROOM_CONFIG.maxAccuracyMeters || DEFAULT_MAX_GPS_ACCURACY_METERS;
    if (!Number.isFinite(pos.accuracy) || pos.accuracy > maxAllowedAccuracy) {
      playSoundFeedback("error");
      showToast(`GPS accuracy is too low (±${Math.round(pos.accuracy || 0)}m). Required accuracy is ≤ ${maxAllowedAccuracy}m.`, "error");
      return;
    }

    const distance = getHaversineDistance(
      CLASSROOM_CONFIG.lat,
      CLASSROOM_CONFIG.lng,
      pos.latitude,
      pos.longitude
    );

    if (distance > CLASSROOM_CONFIG.radiusMeters) {
      playSoundFeedback("error");
      showToast(`Out of classroom radius (${Math.round(distance)}m away from ${CLASSROOM_CONFIG.name}; allowed ${CLASSROOM_CONFIG.radiusMeters}m). Attendance blocked.`, "error");
      return;
    }

    // 3. Prevent duplicates using deterministic sessionId_uid document ID
    const attendanceDocId = `${selectedSessionId}_${currentUser.uid}`;
    if (studentAttendanceDocs.some(r => r.id === attendanceDocId || r.sessionId === selectedSessionId)) {
      showToast(`You have already marked attendance for [${sessionData.subject}] in this session.`, "warning");
      playSoundFeedback("error");
      return;
    }
    try {
      const existingSnap = await getDoc(doc(db, "attendance", attendanceDocId));
      if (existingSnap.exists()) {
        showToast(`You have already marked attendance for [${sessionData.subject}] in this session.`, "warning");
        playSoundFeedback("error");
        return;
      }
    } catch (dupErr) {
      // If read fails unexpectedly, let setDoc enforce unique create in Firestore rules
      console.warn("Duplicate pre-check notice:", dupErr?.code || dupErr?.message);
    }

    // 4. Mark Present vs Late based on minutes elapsed since session started
    const sessionStartMs = typeof sessionData.startMillis === "number" ? sessionData.startMillis : nowMs;
    const minutesSinceStart = Math.max(0, (nowMs - sessionStartMs) / 60000);
    const finalStatus = minutesSinceStart > LATE_AFTER_MINUTES ? "Late" : "Present";

    const attendanceRecord = {
      sessionId: selectedSessionId,
      sessionPin: enteredPin,
      userId: currentUser.uid,
      email: currentUser.email,
      usn: studentProfile.usn || studentProfile.id,
      studentName: studentProfile.studentName || "Student",
      semester: stuSem,
      section: stuSec,
      subject: sessionData.subject,
      date: serverTimestamp(),
      status: finalStatus,
      minutesSinceSessionStart: Math.round(minutesSinceStart * 10) / 10,
      faceDetected: true,
      faceMatch: latestFaceMatchScore,
      latitude: pos.latitude,
      longitude: pos.longitude,
      gpsAccuracy: Math.round(pos.accuracy),
      distanceFromClass: Math.round(distance),
      verifiedMethod: "Face Biometrics + Blink Liveness + GPS Geofence + Session PIN"
    };

    // 5. Create attendance/{sessionId_uid} — Firestore rules verify PIN, active unexpired session, and sem/sec
    await setDoc(doc(db, "attendance", attendanceDocId), attendanceRecord);

    playSoundFeedback("success");
    showToast(`Attendance marked successfully! Status: ${finalStatus} (${latestFaceMatchScore}% Face Match)`, "success");
    closeScannerModal();
  } catch (error) {
    playSoundFeedback("error");
    if (error?.code === "permission-denied") {
      showToast("Attendance rejected: Invalid Session PIN, expired session, duplicate check-in, or semester/section mismatch.", "error");
    } else {
      showToast("Failed to submit attendance: " + (error?.message || "Unknown error"), "error");
    }
  } finally {
    if (submitBtn) {
      submitBtn.disabled = !latestFaceMatchSuccess;
      submitBtn.innerHTML = `<i class="fas fa-check-circle"></i> Confirm & Mark Present`;
    }
  }
}

// ============================================================
// DIGITAL STUDENT ID CARD MODAL GENERATOR
// ============================================================

export function openStudentIdCardModal() {
  const modal = document.getElementById("studentIdCardModal");
  if (!modal || !studentProfile) {
    showToast("Please ensure student profile is loaded.", "warning");
    return;
  }

  modal.classList.add("active");

  document.getElementById("idCardStudentName").textContent = studentProfile.studentName || currentUser.email.split("@")[0];
  document.getElementById("idCardUsn").textContent = studentProfile.usn || studentProfile.id || "USN-101";
  document.getElementById("idCardDept").textContent = `${studentProfile.department || "CSE"} (Sem ${studentProfile.semester || "1"})`;
  document.getElementById("idCardCollege").textContent = studentProfile.collegeName || "Smart Attendance Institute";
  document.getElementById("idCardEmail").textContent = studentProfile.email || currentUser.email;

  const photoEl = document.getElementById("idCardPhoto");
  if (photoEl) {
    if (studentProfile.photoDataUrl) {
      photoEl.src = studentProfile.photoDataUrl;
      photoEl.style.display = "block";
    } else {
      photoEl.style.display = "none";
    }
  }

  // Generate QR Code on ID Card
  const qrContainer = document.getElementById("idCardQrCode");
  if (qrContainer && typeof QRCode !== "undefined") {
    qrContainer.innerHTML = "";
    new QRCode(qrContainer, {
      text: `SMART-ID:${studentProfile.usn || studentProfile.id}:${studentProfile.email}`,
      width: 90,
      height: 90,
      colorDark: "#1E3A8A",
      colorLight: "#FFFFFF",
      correctLevel: QRCode.CorrectLevel.M
    });
  }
}

export function closeStudentIdCardModal() {
  const modal = document.getElementById("studentIdCardModal");
  if (modal) modal.classList.remove("active");
}

// ============================================================
// ENROLL / UPDATE OFFICIAL FACE ID MODAL
// ============================================================

export async function openEnrollFaceModal() {
  // Only fetch from Firestore if local state currently appears locked (keeps user gesture synchronous when already unlocked!)
  if (studentProfile?.faceIdLocked !== false && currentUser) {
    await fetchStudentProfile(currentUser.email, currentUser.uid);
    renderStudentFaceStatusUI();
  }

  // Security Check: Require explicit Admin permission (faceIdLocked === false)
  if (studentProfile?.faceIdLocked !== false) {
    playSoundFeedback("error");
    if (studentProfile?.photoDataUrl) {
      showToast("Face ID is locked! Only an Administrator can unlock or reset your Face ID.", "error");
    } else {
      showToast("Face ID setup is locked. Ask your Administrator to allow Face ID setup for your profile.", "error");
    }
    return;
  }

  const modal = document.getElementById("enrollFaceModal");
  if (!modal) return;

  modal.classList.add("active");
  enrollCapturedPhoto = null;

  const video = document.getElementById("enrollVideo");
  const preview = document.getElementById("enrollPreview");
  const startBtn = document.getElementById("startEnrollCamBtn");
  const snapBtn = document.getElementById("snapEnrollBtn");
  const saveBtn = document.getElementById("saveEnrollFaceBtn");
  const helpBox = document.getElementById("enrollCamHelpBox");

  if (preview) preview.style.display = "none";
  if (video) video.style.display = "block";
  if (startBtn) startBtn.style.display = "inline-flex";
  if (snapBtn) snapBtn.style.display = "none";
  if (saveBtn) saveBtn.style.display = "none";
  if (helpBox) helpBox.style.display = "none";

  await startEnrollCamera();
}

export function closeEnrollFaceModal() {
  const modal = document.getElementById("enrollFaceModal");
  if (modal) modal.classList.remove("active");

  if (enrollCamStream) {
    enrollCamStream.getTracks().forEach(t => t.stop());
    enrollCamStream = null;
  }
}

export async function startEnrollCamera() {
  const video = document.getElementById("enrollVideo");
  const preview = document.getElementById("enrollPreview");
  const startBtn = document.getElementById("startEnrollCamBtn");
  const snapBtn = document.getElementById("snapEnrollBtn");
  const saveBtn = document.getElementById("saveEnrollFaceBtn");
  const helpBox = document.getElementById("enrollCamHelpBox");

  if (helpBox) helpBox.style.display = "none";

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    const msg = "Camera API is unavailable here. Open http://localhost:8080 in Chrome/Edge, or use Upload Photo below.";
    if (helpBox) {
      helpBox.textContent = msg;
      helpBox.style.display = "block";
    }
    showToast(msg, "error");
    return;
  }

  if (enrollCamStream) {
    enrollCamStream.getTracks().forEach(t => t.stop());
    enrollCamStream = null;
  }
  if (cameraStream) {
    cameraStream.getTracks().forEach(t => t.stop());
    cameraStream = null;
  }

  if (preview) preview.style.display = "none";
  if (saveBtn) saveBtn.style.display = "none";

  try {
    try {
      enrollCamStream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: "user" },
        audio: false
      });
    } catch (constraintErr) {
      if (constraintErr?.name === "OverconstrainedError" || constraintErr?.name === "NotFoundError") {
        enrollCamStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      } else {
        throw constraintErr;
      }
    }

    if (video) {
      video.srcObject = enrollCamStream;
      video.style.display = "block";
      await video.play();
    }
    if (startBtn) startBtn.style.display = "none";
    if (snapBtn) snapBtn.style.display = "inline-flex";
  } catch (e) {
    let msg = "Camera error: " + e.message;
    if (e?.name === "NotAllowedError" || e?.name === "PermissionDeniedError") {
      msg = "Browser/Windows camera access is blocked. Allow Camera in the Chrome/Edge address bar & Windows Privacy Settings (or click Upload Photo below).";
    } else if (e?.name === "NotReadableError") {
      msg = "Camera is busy in another app or tab. Close it and click Start Camera, or use Upload Photo.";
    }
    if (helpBox) {
      helpBox.textContent = msg;
      helpBox.style.display = "block";
    }
    showToast(msg, "error");
  }
}

export function handleEnrollPhotoUpload(file) {
  if (!file || !file.type.startsWith("image/")) {
    showToast("Please select a valid image file (JPG or PNG).", "error");
    return;
  }

  const reader = new FileReader();
  reader.onload = (ev) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = 400;
      canvas.height = 400;
      const ctx = canvas.getContext("2d");
      const minSide = Math.min(img.width, img.height);
      const sx = (img.width - minSide) / 2;
      const sy = (img.height - minSide) / 2;
      ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, 400, 400);

      enrollCapturedPhoto = canvas.toDataURL("image/jpeg", 0.90);

      const video = document.getElementById("enrollVideo");
      const preview = document.getElementById("enrollPreview");
      const startBtn = document.getElementById("startEnrollCamBtn");
      const snapBtn = document.getElementById("snapEnrollBtn");
      const saveBtn = document.getElementById("saveEnrollFaceBtn");
      const helpBox = document.getElementById("enrollCamHelpBox");

      if (enrollCamStream) {
        enrollCamStream.getTracks().forEach(t => t.stop());
        enrollCamStream = null;
      }
      if (preview) {
        preview.src = enrollCapturedPhoto;
        preview.style.display = "block";
      }
      if (video) video.style.display = "none";
      if (snapBtn) snapBtn.style.display = "none";
      if (startBtn) startBtn.style.display = "inline-flex";
      if (saveBtn) saveBtn.style.display = "inline-flex";
      if (helpBox) helpBox.style.display = "none";

      playSoundFeedback("scan");
      showToast("Photo loaded. Click 'Save Official Face ID' to save and lock it.", "info");
    };
    img.src = ev.target.result;
  };
  reader.readAsDataURL(file);
}

export function captureEnrollPhoto() {
  const video = document.getElementById("enrollVideo");
  const canvas = document.getElementById("enrollCanvas");
  const preview = document.getElementById("enrollPreview");
  const snapBtn = document.getElementById("snapEnrollBtn");
  const saveBtn = document.getElementById("saveEnrollFaceBtn");
  const startBtn = document.getElementById("startEnrollCamBtn");

  if (!video || !canvas) return;

  const vW = video.videoWidth || 400;
  const vH = video.videoHeight || 400;
  const cropSize = Math.min(vW, vH);
  const startX = (vW - cropSize) / 2;
  const startY = (vH - cropSize) / 2;

  canvas.width = 400;
  canvas.height = 400;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(video, startX, startY, cropSize, cropSize, 0, 0, 400, 400);

  enrollCapturedPhoto = canvas.toDataURL("image/jpeg", 0.90);

  if (enrollCamStream) {
    enrollCamStream.getTracks().forEach(t => t.stop());
    enrollCamStream = null;
  }

  if (preview) {
    preview.src = enrollCapturedPhoto;
    preview.style.display = "block";
  }
  if (video) video.style.display = "none";
  if (snapBtn) snapBtn.style.display = "none";
  if (startBtn) startBtn.style.display = "inline-flex";
  if (saveBtn) saveBtn.style.display = "inline-flex";

  playSoundFeedback("scan");
  showToast("Face captured. Click 'Save Official Face ID' to lock your biometric ID.", "info");
}

export async function submitEnrollFace() {
  if (!enrollCapturedPhoto) {
    showToast("Please capture a photo first.", "error");
    return;
  }

  const success = await enrollStudentFace(enrollCapturedPhoto);
  if (success) {
    closeEnrollFaceModal();
    initStudentDashboard();
  }
}

// ============================================================
// LIVE CLASSROOM RADAR & GEOFENCE MODAL
// ============================================================

export async function openLocationModal() {
  const modal = document.getElementById("locationModal");
  if (!modal) return;

  modal.classList.add("active");

  if (!currentStudentPosition) {
    const latText = document.getElementById("currentLatText");
    const lngText = document.getElementById("currentLngText");
    const statusText = document.getElementById("geoStatusText");
    if (latText) latText.textContent = "Locating...";
    if (lngText) lngText.textContent = "Locating...";
    if (statusText) {
      statusText.innerHTML = `<div style="color: #60A5FA; font-weight: 600;"><i class="fas fa-spinner fa-spin"></i> Detecting your current location...</div>`;
    }
  }

  await loadClassroomConfig();
  if (currentStudentPosition) {
    renderLocationModalData();
  }

  // Actively fetch fresh GPS position and refresh view centered on student location
  fetchStudentCurrentLocation(() => {
    renderLocationModalData();
  });
}

function renderStudentLeafletMap(lat, lng, isInside, hasFix) {
  if (studentMapRenderTimer) {
    clearTimeout(studentMapRenderTimer);
    studentMapRenderTimer = null;
  }

  studentMapRenderTimer = setTimeout(() => {
    const mapContainer = document.getElementById("studentLeafletMap");
    if (!mapContainer || typeof L === "undefined") return;

    if (studentLocationMap) {
      studentLocationMap.remove();
      studentLocationMap = null;
    }

    studentLocationMap = L.map("studentLeafletMap").setView([lat, lng], 16);

    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap contributors"
    }).addTo(studentLocationMap);

    const targetText = document.getElementById("targetCoordsText");
    if (targetText) {
      targetText.textContent = `${CLASSROOM_CONFIG.lat.toFixed(5)}, ${CLASSROOM_CONFIG.lng.toFixed(5)}`;
    }

    const classroomCircle = L.circle([CLASSROOM_CONFIG.lat, CLASSROOM_CONFIG.lng], {
      color: isInside ? "#10B981" : "#EF4444",
      fillColor: isInside ? "#34D399" : "#F87171",
      fillOpacity: 0.22,
      radius: CLASSROOM_CONFIG.radiusMeters
    }).addTo(studentLocationMap).bindPopup(`<b>${escapeHtml(CLASSROOM_CONFIG.name)}</b><br/>Target Center • Radius: ${escapeHtml(CLASSROOM_CONFIG.radiusMeters)}m`);

    const classroomDot = L.circleMarker([CLASSROOM_CONFIG.lat, CLASSROOM_CONFIG.lng], {
      radius: 7,
      color: "#D97706",
      weight: 2,
      fillColor: "#FBBF24",
      fillOpacity: 1
    }).addTo(studentLocationMap).bindPopup(`<b>Classroom Target: ${escapeHtml(CLASSROOM_CONFIG.name)}</b><br/>${CLASSROOM_CONFIG.lat.toFixed(5)}, ${CLASSROOM_CONFIG.lng.toFixed(5)}`);

    if (hasFix) {
      const acc = currentStudentPosition?.accuracy;
      const accText = acc ? ` (±${Math.round(acc)}m)` : "";
      if (Number.isFinite(acc) && acc > 0 && acc <= 5000) {
        L.circle([lat, lng], {
          radius: acc,
          color: "#38BDF8",
          weight: 1,
          dashArray: "4 4",
          fillColor: "#38BDF8",
          fillOpacity: 0.08
        }).addTo(studentLocationMap);
      }

      const studentDot = L.circleMarker([lat, lng], {
        radius: 9,
        color: "#FFFFFF",
        weight: 3,
        fillColor: "#2563EB",
        fillOpacity: 1
      }).addTo(studentLocationMap)
        .bindPopup(`<b>Your Current Location</b>${escapeHtml(accText)}<br/>${lat.toFixed(5)}, ${lng.toFixed(5)}`)
        .openPopup();

      const distFromClass = getHaversineDistance(CLASSROOM_CONFIG.lat, CLASSROOM_CONFIG.lng, lat, lng);
      if (distFromClass > 25) {
        const bounds = L.latLngBounds([
          [lat, lng],
          [CLASSROOM_CONFIG.lat, CLASSROOM_CONFIG.lng]
        ]);
        studentLocationMap.fitBounds(bounds, { padding: [45, 45], maxZoom: 16 });
      } else {
        studentLocationMap.setView([lat, lng], 17);
      }
    } else {
      classroomDot.openPopup();
    }

    studentLocationMap.invalidateSize();
  }, 150);
}

function renderLocationModalData() {
  const latText = document.getElementById("currentLatText");
  const lngText = document.getElementById("currentLngText");
  const targetText = document.getElementById("targetCoordsText");
  const statusText = document.getElementById("geoStatusText");
  const radarBox = document.getElementById("classroomRadarBox");
  const radarTarget = document.getElementById("radarBlipTarget");
  const radarDistText = document.getElementById("radarDistanceMeters");

  if (targetText) {
    targetText.textContent = `${CLASSROOM_CONFIG.lat.toFixed(5)}, ${CLASSROOM_CONFIG.lng.toFixed(5)}`;
  }

  if (!currentStudentPosition) {
    if (latText) latText.textContent = "Unavailable";
    if (lngText) lngText.textContent = "Unavailable";
    if (radarDistText) radarDistText.textContent = "--";
    if (radarBox) radarBox.classList.add("out-of-range");
    if (radarTarget) radarTarget.classList.add("out-of-range");
    if (statusText) {
      statusText.innerHTML = `
        <div style="color: #FB7185; font-weight: 700; font-size: 1.05rem;">
          <i class="fas fa-triangle-exclamation"></i> GPS UNAVAILABLE — ATTENDANCE BLOCKED
        </div>
        <div style="font-size: 0.85rem; color: #FDA4AF; margin-top: 4px;">
          ${escapeHtml(lastGpsError || "Waiting for device GPS fix. Enable location permission to verify classroom proximity.")}
        </div>
      `;
    }
    renderStudentLeafletMap(CLASSROOM_CONFIG.lat, CLASSROOM_CONFIG.lng, false, false);
    return;
  }

  const lat = currentStudentPosition.latitude;
  const lng = currentStudentPosition.longitude;
  const accuracy = currentStudentPosition.accuracy;

  if (latText) latText.textContent = lat.toFixed(6);
  if (lngText) lngText.textContent = lng.toFixed(6);

  const maxAllowedAccuracy = CLASSROOM_CONFIG.maxAccuracyMeters || DEFAULT_MAX_GPS_ACCURACY_METERS;
  const dist = getHaversineDistance(CLASSROOM_CONFIG.lat, CLASSROOM_CONFIG.lng, lat, lng);
  const accuracyOk = Number.isFinite(accuracy) && accuracy <= maxAllowedAccuracy;
  const isInside = accuracyOk && (dist <= CLASSROOM_CONFIG.radiusMeters);

  if (radarDistText) radarDistText.textContent = `${Math.round(dist)}m`;

  if (radarBox) {
    if (isInside) radarBox.classList.remove("out-of-range");
    else radarBox.classList.add("out-of-range");
  }

  if (radarTarget) {
    if (isInside) radarTarget.classList.remove("out-of-range");
    else radarTarget.classList.add("out-of-range");
  }

  if (statusText) {
    if (!accuracyOk) {
      statusText.innerHTML = `
        <div style="color: #F59E0B; font-weight: 700; font-size: 1.05rem;">
          <i class="fas fa-triangle-exclamation"></i> GPS TOO INACCURATE (±${Math.round(accuracy || 0)}m)
        </div>
        <div style="font-size: 0.85rem; color: var(--text-muted); margin-top: 4px;">
          Accuracy must be ≤ ${escapeHtml(maxAllowedAccuracy)}m to mark attendance. Move near a window or ask Admin to adjust Max GPS Accuracy for desktop testing.
        </div>
      `;
    } else if (isInside) {
      statusText.innerHTML = `
        <div style="color: #34D399; font-weight: 700; font-size: 1.05rem;">
          <i class="fas fa-circle-check"></i> INSIDE CLASSROOM ZONE (${Math.round(dist)}m from center, ±${Math.round(accuracy)}m accuracy)
        </div>
        <div style="font-size: 0.85rem; color: var(--text-muted); margin-top: 4px;">
          Target: ${escapeHtml(CLASSROOM_CONFIG.name)} [${CLASSROOM_CONFIG.lat.toFixed(5)}, ${CLASSROOM_CONFIG.lng.toFixed(5)}]. Allowed radius: ${escapeHtml(CLASSROOM_CONFIG.radiusMeters)}m.
        </div>
      `;
    } else {
      statusText.innerHTML = `
        <div style="color: #FB7185; font-weight: 700; font-size: 1.05rem;">
          <i class="fas fa-triangle-exclamation"></i> OUT OF CLASS LOCATION (${Math.round(dist)}m away)
        </div>
        <div style="font-size: 0.85rem; color: #FDA4AF; margin-top: 4px;">
          Target: ${escapeHtml(CLASSROOM_CONFIG.name)} [${CLASSROOM_CONFIG.lat.toFixed(5)}, ${CLASSROOM_CONFIG.lng.toFixed(5)}]. Allowed radius: ${escapeHtml(CLASSROOM_CONFIG.radiusMeters)}m.
        </div>
      `;
    }
  }

  renderStudentLeafletMap(lat, lng, isInside, true);
}

export function closeLocationModal() {
  const modal = document.getElementById("locationModal");
  if (modal) modal.classList.remove("active");
}
