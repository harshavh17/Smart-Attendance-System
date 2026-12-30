// ============================================================
// FACULTY & PROFESSOR PORTAL MODULE (ENTERPRISE EDITION)
// ============================================================

import { 
  db, 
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
} from "./firebase-config.js";
import { showToast, currentUser, playSoundFeedback, facultyProfile } from "./auth.js";
import { escapeHtml, isWithinScheduledWindow } from "./utils.js";

let facultySessionsUnsubscribe = null;
let facultySchedulesUnsubscribe = null;
let facultyRosterUnsubscribe = null;
let activeSessionData = null;
let activeSessionId = null;
let sessionTimerInterval = null;

// Initialize Faculty Dashboard
export function initFacultyDashboard() {
  if (!currentUser) return;

  const emailEl = document.getElementById("facultyHeroEmail");
  const nameEl = document.getElementById("facultyHeroName");
  const deptEl = document.getElementById("facultyHeroDept");

  if (emailEl) emailEl.textContent = currentUser.email;
  if (nameEl) nameEl.textContent = facultyProfile?.name || "Professor " + currentUser.email.split("@")[0].toUpperCase();
  if (deptEl) deptEl.textContent = facultyProfile?.department ? `${facultyProfile.department} Department • Faculty ID: ${facultyProfile.facultyId || 'FAC-101'}` : "Academic Faculty";

  loadFacultySchedules();
  listenToActiveSessions();
}

function isScheduleAssignedToCurrentFaculty(s) {
  const myUid = currentUser?.uid || "";
  const myEmail = (currentUser?.email || "").toLowerCase();
  const myFacId = (facultyProfile?.facultyId || facultyProfile?.id || "").toUpperCase();
  const myName = (facultyProfile?.name || "").toLowerCase().trim();

  if (s.facultyUid || s.facultyId || s.facultyEmail) {
    if (myUid && s.facultyUid === myUid) return true;
    if (myFacId && String(s.facultyId || "").toUpperCase() === myFacId) return true;
    if (myEmail && String(s.facultyEmail || "").toLowerCase() === myEmail) return true;
    return false;
  }
  return !!(myName && String(s.faculty || "").toLowerCase().trim() === myName);
}

// Load Schedules assigned to this registered Faculty (strictly from Admin class_schedules)
export function loadFacultySchedules() {
  const selectEl = document.getElementById("facultySubjectSelect");
  if (!selectEl) return;

  if (facultySchedulesUnsubscribe) facultySchedulesUnsubscribe();

  const q = query(collection(db, "class_schedules"));
  facultySchedulesUnsubscribe = onSnapshot(q, (snap) => {
    const mySchedules = snap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .filter(isScheduleAssignedToCurrentFaculty);

    let html = mySchedules.length > 0
      ? `<option value="">-- Select Your Scheduled Subject / Course --</option>`
      : `<option value="">-- No classes assigned to your faculty profile yet --</option>`;

    mySchedules.forEach(s => {
      const schedId = escapeHtml(s.id);
      const subj = escapeHtml(s.subject || "Course");
      const room = escapeHtml(s.room || "101");
      const sem = escapeHtml(s.semester || "1");
      const sec = escapeHtml(s.section || "A");
      const day = escapeHtml(s.day || "");
      const startT = escapeHtml(s.startTime || "");
      const endT = escapeHtml(s.endTime || "");
      const schedLabel = day && startT && endT ? ` • ${day} ${startT}-${endT}` : "";
      html += `<option value="${subj}" data-schedule-id="${schedId}" data-room="${room}" data-sem="${sem}" data-sec="${sec}" data-day="${day}" data-start="${startT}" data-end="${endT}">${subj} (Sem ${sem}-${sec} • Room ${room}${schedLabel})</option>`;
    });

    selectEl.innerHTML = html;
  }, (err) => {
    console.warn("Could not load faculty schedules:", err);
    selectEl.innerHTML = `<option value="">-- Error loading schedules --</option>`;
  });
}

// Generate unbiased cryptographic 6-digit PIN
function generateSecurePin(digits = 6) {
  const min = 10 ** (digits - 1);
  const max = 10 ** digits;
  const range = max - min;
  const limit = Math.floor(0x100000000 / range) * range;
  const buf = new Uint32Array(1);
  let val;
  do {
    crypto.getRandomValues(buf);
    val = buf[0];
  } while (val >= limit);
  return (min + (val % range)).toString();
}

// Start Live Attendance Window (Allowed ONLY on scheduled Day of Week & Start-End Time)
export async function startLiveClassSession() {
  const selectEl = document.getElementById("facultySubjectSelect");
  if (!selectEl || !selectEl.value) {
    showToast("Please select a scheduled subject to start an attendance session.", "warning");
    return;
  }

  const selectedOpt = selectEl.options[selectEl.selectedIndex];
  const scheduleId = (selectedOpt.getAttribute("data-schedule-id") || "").trim();
  if (!scheduleId) {
    showToast("No valid Admin timetable found for this subject.", "error");
    playSoundFeedback("error");
    return;
  }

  let schedData = null;
  try {
    const schedSnap = await getDoc(doc(db, "class_schedules", scheduleId));
    if (!schedSnap.exists()) {
      showToast("This timetable entry was removed by Admin.", "error");
      playSoundFeedback("error");
      return;
    }
    schedData = schedSnap.data();
    if (!isScheduleAssignedToCurrentFaculty(schedData)) {
      showToast("This timetable is assigned to a different faculty member.", "error");
      playSoundFeedback("error");
      return;
    }
  } catch (err) {
    showToast("Could not verify timetable schedule: " + err.message, "error");
    return;
  }

  const subject = schedData.subject || selectEl.value;
  const room = String(schedData.room || "101").trim();
  const semester = String(schedData.semester || "1").trim();
  const section = String(schedData.section || "A").trim().toUpperCase();
  const scheduleDay = String(schedData.day || "").trim();
  const scheduleStartTime = String(schedData.startTime || "").trim();
  const scheduleEndTime = String(schedData.endTime || "").trim();

  const windowCheck = isWithinScheduledWindow(scheduleDay, scheduleStartTime, scheduleEndTime);
  if (!windowCheck.allowed) {
    playSoundFeedback("error");
    showToast(`Session blocked: ${subject} — ${windowCheck.reason}`, "error");
    return;
  }

  // Generate random 6-digit PIN (stored separately in session_pins so students cannot read it)
  const sessionPin = generateSecurePin(6);
  const startTime = Date.now();
  const expiryTime = Math.min(startTime + 15 * 60 * 1000, windowCheck.windowEndMillis);

  try {
    const sessionDocRef = await addDoc(collection(db, "live_sessions"), {
      subject: subject,
      room: room,
      semester: semester,
      section: section,
      scheduleId: scheduleId,
      scheduleDay: scheduleDay,
      scheduleStartTime: scheduleStartTime,
      scheduleEndTime: scheduleEndTime,
      scheduledEndMillis: windowCheck.windowEndMillis,
      facultyUid: currentUser.uid,
      facultyEmail: currentUser.email,
      facultyName: facultyProfile?.name || currentUser.email.split("@")[0],
      startTime: serverTimestamp(),
      startMillis: startTime,
      expiresAt: expiryTime,
      expiresAtTs: Timestamp.fromMillis(expiryTime),
      status: "ACTIVE"
    });

    await setDoc(doc(db, "session_pins", sessionDocRef.id), {
      sessionId: sessionDocRef.id,
      facultyUid: currentUser.uid,
      pin: sessionPin,
      createdAt: serverTimestamp()
    });

    activeSessionId = sessionDocRef.id;
    activeSessionData = {
      id: activeSessionId,
      subject,
      room,
      semester,
      section,
      sessionPin,
      startMillis: startTime,
      expiresAt: expiryTime
    };

    renderActiveSessionCard(activeSessionData);
    listenToSessionAttendanceRoster(subject, startTime, activeSessionId);
    showToast(`Live Attendance Window Opened! Session PIN: ${sessionPin}`, "success");
    playSoundFeedback("success");
  } catch (err) {
    console.error("Error starting live session:", err);
    showToast("Failed to start session: " + err.message, "error");
  }
}

// Render the Active Session Card with Countdown & Dynamic PIN
function renderActiveSessionCard(session) {
  const container = document.getElementById("facultyActiveSessionBox");
  if (!container) return;

  container.style.display = "block";
  document.getElementById("activeSessionSubject").textContent = session.subject;
  document.getElementById("activeSessionRoom").textContent = `Room ${session.room || "101"}`;
  document.getElementById("activeSessionPin").textContent = session.sessionPin;

  // Countdown timer
  if (sessionTimerInterval) clearInterval(sessionTimerInterval);

  sessionTimerInterval = setInterval(() => {
    const remaining = Math.max(0, session.expiresAt - Date.now());
    const mins = Math.floor(remaining / 60000);
    const secs = Math.floor((remaining % 60000) / 1000);
    const timerEl = document.getElementById("activeSessionCountdown");
    if (timerEl) {
      timerEl.textContent = `${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
    }

    if (remaining <= 0) {
      clearInterval(sessionTimerInterval);
      if (timerEl) timerEl.textContent = "SESSION EXPIRED";
      showToast("Class attendance window has closed.", "info");
    }
  }, 1000);
}

// End Current Session Manually
export async function closeLiveClassSession() {
  if (!activeSessionId) return;

  try {
    const closingId = activeSessionId;
    await updateDoc(doc(db, "live_sessions", closingId), {
      status: "CLOSED",
      closedAt: serverTimestamp()
    });
    try {
      await deleteDoc(doc(db, "session_pins", closingId));
    } catch (pinErr) {
      // Ignore if pin doc already removed
    }

    if (sessionTimerInterval) clearInterval(sessionTimerInterval);
    activeSessionId = null;
    activeSessionData = null;

    const container = document.getElementById("facultyActiveSessionBox");
    if (container) container.style.display = "none";

    showToast("Class session closed.", "info");
  } catch (e) {
    showToast("Error closing session: " + e.message, "error");
  }
}

// Listen to Live Sessions from Firestore
function listenToActiveSessions() {
  if (facultySessionsUnsubscribe) facultySessionsUnsubscribe();

  const q = query(
    collection(db, "live_sessions"),
    where("facultyUid", "==", currentUser.uid),
    where("status", "==", "ACTIVE")
  );

  facultySessionsUnsubscribe = onSnapshot(q, async (snap) => {
    if (!snap.empty) {
      const activeDocs = snap.docs
        .map(d => ({ id: d.id, ...d.data() }))
        .filter(d => d.expiresAt > Date.now())
        .sort((a, b) => (b.startMillis || 0) - (a.startMillis || 0));

      if (activeDocs.length > 0) {
        const data = activeDocs[0];
        let pin = "------";
        try {
          const pinSnap = await getDoc(doc(db, "session_pins", data.id));
          if (pinSnap.exists()) {
            pin = pinSnap.data().pin || "------";
          }
        } catch (e) {
          console.warn("Could not read session PIN:", e.message);
        }

        activeSessionId = data.id;
        activeSessionData = { ...data, sessionPin: pin };
        renderActiveSessionCard(activeSessionData);
        listenToSessionAttendanceRoster(data.subject, data.startMillis || (Date.now() - 3600000), data.id);
      }
    }
  });
}

// Realtime Roster of Live Check-ins for Faculty
export function listenToSessionAttendanceRoster(subject, startTime, sessionId = null) {
  if (facultyRosterUnsubscribe) facultyRosterUnsubscribe();

  const tbody = document.getElementById("facultyRosterTableBody");
  const countPresent = document.getElementById("facultyPresentCount");
  const countLate = document.getElementById("facultyLateCount");

  const q = sessionId
    ? query(collection(db, "attendance"), where("sessionId", "==", sessionId))
    : query(collection(db, "attendance"));

  facultyRosterUnsubscribe = onSnapshot(q, (snapshot) => {
    const today = new Date().toDateString();
    let records = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));

    if (!sessionId) {
      records = records.filter(r => {
        let isToday = false;
        if (r.date && r.date.toDate) {
          isToday = r.date.toDate().toDateString() === today;
        }
        const matchSubject = !subject || !r.subject || r.subject === subject;
        return isToday && matchSubject;
      });
    }

    let present = 0;
    let late = 0;

    records.forEach(r => {
      if (r.status === "Present") present++;
      else if (r.status === "Late") late++;
    });

    if (countPresent) countPresent.textContent = present.toString();
    if (countLate) countLate.textContent = late.toString();

    if (!tbody) return;

    if (records.length === 0) {
      tbody.innerHTML = `<tr><td colspan="6" style="text-align: center; color: var(--text-dim); padding: 2rem;">Awaiting student check-ins...</td></tr>`;
      return;
    }

    let html = "";
    records.forEach(rec => {
      let timeStr = "Just now";
      if (rec.date && rec.date.toDate) {
        timeStr = rec.date.toDate().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      }

      const isPresent = rec.status === "Present";
      const isLate = rec.status === "Late";
      const isOD = rec.status === "On-Duty (OD)" || rec.status === "Leave";

      const badgeClass = isPresent ? "status-present" : isLate ? "status-warning" : isOD ? "status-info" : "status-failed";
      const safeName = escapeHtml(rec.studentName || (rec.email ? rec.email.split("@")[0] : "Student"));
      const safeEmail = escapeHtml(rec.email || "");
      const safeUsn = escapeHtml(rec.usn || "N/A");
      const safeStatus = escapeHtml(rec.status || "Present");
      const safeId = escapeHtml(rec.id);
      const faceBadge = rec.faceMatch !== undefined && rec.faceMatch !== null ? `${escapeHtml(rec.faceMatch)}% Biometric` : "GPS Verified";

      html += `
        <tr>
          <td>
            <div style="display:flex; align-items:center; gap:10px;">
              <div class="user-avatar-small" style="width:34px;height:34px;font-size:0.9rem;">
                <i class="fas fa-user-graduate"></i>
              </div>
              <div>
                <strong>${safeName}</strong>
                <div style="font-size:0.8rem;color:var(--text-dim);">${safeEmail}</div>
              </div>
            </div>
          </td>
          <td><span class="brand-badge" style="font-size:0.8rem;">${safeUsn}</span></td>
          <td>${escapeHtml(timeStr)}</td>
          <td>
            <span class="status-badge ${badgeClass}">${safeStatus}</span>
          </td>
          <td>
            <span style="font-size:0.85rem; color:#60A5FA;">
              <i class="fas fa-shield-check"></i> ${faceBadge}
            </span>
          </td>
          <td>
            <div style="display: flex; gap: 6px;">
              <button class="btn btn-outline btn-sm faculty-override-btn" data-record-id="${safeId}" data-status="Present" title="Mark Present">
                <i class="fas fa-check" style="color:#34D399;"></i>
              </button>
              <button class="btn btn-outline btn-sm faculty-override-btn" data-record-id="${safeId}" data-status="Late" title="Mark Late">
                <i class="fas fa-clock" style="color:#FBBF24;"></i>
              </button>
              <button class="btn btn-outline btn-sm faculty-override-btn" data-record-id="${safeId}" data-status="On-Duty (OD)" title="Mark OD">
                <i class="fas fa-certificate" style="color:#38BDF8;"></i>
              </button>
              <button class="btn btn-outline btn-sm btn-danger faculty-override-btn" data-record-id="${safeId}" data-status="Absent" title="Mark Absent">
                <i class="fas fa-xmark"></i>
              </button>
            </div>
          </td>
        </tr>
      `;
    });

    tbody.innerHTML = html;
    tbody.querySelectorAll(".faculty-override-btn").forEach(btn => {
      btn.addEventListener("click", () => {
        window.overrideAttendance(btn.dataset.recordId, btn.dataset.status);
      });
    });
  });
}

// Global Manual Override Function
window.overrideAttendance = async function(id, newStatus) {
  try {
    await updateDoc(doc(db, "attendance", id), {
      status: newStatus,
      overriddenBy: currentUser.email,
      overriddenAt: serverTimestamp()
    });
    showToast(`Status updated to ${newStatus}`, "info");
    playSoundFeedback("success");
  } catch (e) {
    showToast("Failed to override status: " + e.message, "error");
  }
};
