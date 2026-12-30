// ============================================================
// ADMIN PORTAL MODULE (ENTERPRISE EDITION & EXECUTIVE REPORTS)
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
  orderBy, 
  onSnapshot, 
  serverTimestamp,
  deleteDoc,
  updateDoc
} from "./firebase-config.js";
import { showToast, currentUser, playSoundFeedback, adminCreateFacultyAccount, adminCreateStudentAccount } from "./auth.js";
import { CLASSROOM_CONFIG, loadClassroomConfig, updateClassroomConfig } from "./student.js";
import { escapeHtml, safeImageUrl, parseTimeToMinutes } from "./utils.js";

let adminGeofenceCircle = null;

let adminAttendanceUnsubscribe = null;
let adminStudentsUnsubscribe = null;
let adminSchedulesUnsubscribe = null;
let adminFacultyUnsubscribe = null;
let adminSessionsUnsubscribe = null;
let adminMap = null;
let analyticsLineChart = null;
let departmentDoughnutChart = null;

let allAttendanceRecords = [];
let allStudentsList = [];
let allFacultyList = [];
let allSchedulesList = [];
let allSessionsList = [];
let studentRegPhoto = null;
let regCamStream = null;

// Initialize Admin Dashboard
export function initAdminDashboard() {
  initAnalyticsCharts();
  listenToAdminAttendance();
  listenToAdminStudents();
  listenToAdminFaculty();
  listenToAdminSchedules();
  listenToAdminSessions();
}

function getLocalDateKey(dateObj) {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, "0");
  const d = String(dateObj.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function getSessionStartDate(sess) {
  if (typeof sess.startMillis === "number") return new Date(sess.startMillis);
  if (sess.startTime && sess.startTime.toDate) return sess.startTime.toDate();
  return null;
}

function isSessionConcluded(sess, nowMs = Date.now()) {
  return sess.status === "CLOSED" || (typeof sess.expiresAt === "number" && sess.expiresAt <= nowMs);
}

function refreshAdminAnalytics() {
  const todayCountEl = document.getElementById("adminTodayAttendanceCount");
  const totalCountEl = document.getElementById("adminTotalRecordsCount");
  const rateCountEl = document.getElementById("adminAttendanceRateMetric");

  const todayKey = getLocalDateKey(new Date());
  let todayPresent = 0;
  const todayRecordedSessionIds = new Set();

  allAttendanceRecords.forEach(rec => {
    if (rec.date && rec.date.toDate) {
      if (getLocalDateKey(rec.date.toDate()) === todayKey) {
        if (rec.status === "Present" || rec.status === "Late" || rec.status === "On-Duty (OD)") {
          todayPresent++;
        }
        if (rec.sessionId) todayRecordedSessionIds.add(rec.sessionId);
      }
    }
  });

  if (todayCountEl) todayCountEl.textContent = todayPresent.toString();
  if (totalCountEl) totalCountEl.textContent = allAttendanceRecords.length.toString();

  if (rateCountEl) {
    let expectedToday = 0;
    const todaySessions = allSessionsList.filter(s => {
      const sd = getSessionStartDate(s);
      return sd && getLocalDateKey(sd) === todayKey;
    });

    todaySessions.forEach(sess => {
      const sessSem = String(sess.semester || "").trim().toUpperCase();
      const sessSec = String(sess.section || "").trim().toUpperCase();
      const matchingStudents = allStudentsList.filter(st =>
        String(st.semester || "").trim().toUpperCase() === sessSem &&
        String(st.section || "").trim().toUpperCase() === sessSec
      ).length;
      expectedToday += matchingStudents;
    });

    // Include records today whose session isn't already accounted for
    const extraTodayRecords = allAttendanceRecords.filter(rec => {
      if (!rec.date || !rec.date.toDate || getLocalDateKey(rec.date.toDate()) !== todayKey) return false;
      return !rec.sessionId || !todaySessions.some(s => s.id === rec.sessionId);
    }).length;
    expectedToday += extraTodayRecords;

    const pct = expectedToday > 0 ? Math.min(100, Math.round((todayPresent / expectedToday) * 100)) : 0;
    rateCountEl.textContent = `${pct}%`;
  }

  renderDefaultersTable(allAttendanceRecords, allStudentsList, allSessionsList);
  updateLineChartData(allAttendanceRecords, allSessionsList, allStudentsList);
  updateDepartmentChart(allStudentsList);
}

// 1. Realtime Attendance Records
export function listenToAdminAttendance() {
  if (adminAttendanceUnsubscribe) adminAttendanceUnsubscribe();

  const q = query(collection(db, "attendance"));

  adminAttendanceUnsubscribe = onSnapshot(q, (snapshot) => {
    allAttendanceRecords = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));

    // Sort descending by date
    allAttendanceRecords.sort((a, b) => {
      const timeA = a.date?.toMillis ? a.date.toMillis() : 0;
      const timeB = b.date?.toMillis ? b.date.toMillis() : 0;
      return timeB - timeA;
    });

    renderAdminAttendanceTable(allAttendanceRecords);
    updateAdminMapPins(allAttendanceRecords);
    refreshAdminAnalytics();
  });
}

// Listen to all Faculty Live Sessions for accurate absence & rate calculation
export function listenToAdminSessions() {
  if (adminSessionsUnsubscribe) adminSessionsUnsubscribe();

  const q = query(collection(db, "live_sessions"));
  adminSessionsUnsubscribe = onSnapshot(q, (snapshot) => {
    allSessionsList = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
    allSessionsList.sort((a, b) => {
      const timeA = getSessionStartDate(a)?.getTime() || 0;
      const timeB = getSessionStartDate(b)?.getTime() || 0;
      return timeB - timeA;
    });
    filterAdminSessions();
    refreshAdminAnalytics();
  }, (err) => {
    console.warn("Could not listen to live_sessions:", err.message);
  });
}

export function renderAdminSessionsTable(sessionsList) {
  const tbody = document.getElementById("adminSessionsTableBody");
  if (!tbody) return;

  if (allSessionsList.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" style="text-align: center; color: var(--text-dim); padding: 2.5rem;">No class sessions recorded yet.</td></tr>`;
    return;
  }

  if (sessionsList.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" style="text-align: center; color: var(--text-dim); padding: 2.5rem;">No sessions match your search query.</td></tr>`;
    return;
  }

  const nowMs = Date.now();
  let html = "";
  sessionsList.forEach(sess => {
    const startDate = getSessionStartDate(sess);
    const dateFormatted = startDate
      ? `${startDate.toLocaleDateString()} ${startDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
      : "N/A";
    const concluded = isSessionConcluded(sess, nowMs);
    const safeId = escapeHtml(sess.id);
    const safeSubject = escapeHtml(sess.subject || "Course");
    const safeRoom = escapeHtml(sess.room || "101");
    const safeSem = escapeHtml(sess.semester || "1");
    const safeSec = escapeHtml(sess.section || "A");
    const safeFaculty = escapeHtml(sess.facultyName || sess.facultyEmail || "Faculty");

    html += `
      <tr>
        <td>
          <strong>${safeSubject}</strong><br/>
          <small style="color:var(--text-dim);">Room ${safeRoom}</small>
        </td>
        <td><span class="brand-badge">Sem ${safeSem} (${safeSec})</span></td>
        <td>${safeFaculty}</td>
        <td>${escapeHtml(dateFormatted)}</td>
        <td>
          ${concluded ? `
            <span class="status-badge" style="background: rgba(148, 163, 184, 0.15); color: #94A3B8;">
              <i class="fas fa-flag-checkered"></i> Completed
            </span>
          ` : `
            <span class="status-badge status-present">
              <i class="fas fa-broadcast-tower"></i> Active
            </span>
          `}
        </td>
        <td>
          <button class="btn btn-outline btn-sm btn-danger admin-delete-session-btn" data-session-id="${safeId}" title="Delete session">
            <i class="fas fa-trash-can"></i> Delete
          </button>
        </td>
      </tr>
    `;
  });

  tbody.innerHTML = html;
  tbody.querySelectorAll(".admin-delete-session-btn").forEach(btn => {
    btn.addEventListener("click", () => window.deleteLiveSession(btn.dataset.sessionId));
  });
}

export function filterAdminSessions() {
  const searchInput = document.getElementById("adminSessionsSearchInput");
  const queryText = searchInput ? searchInput.value.toLowerCase().trim() : "";

  if (!queryText) {
    renderAdminSessionsTable(allSessionsList);
    return;
  }

  const filtered = allSessionsList.filter(s => {
    const subj = (s.subject || "").toLowerCase();
    const sem = String(s.semester || "").toLowerCase();
    const sec = String(s.section || "").toLowerCase();
    const fac = (s.facultyName || s.facultyEmail || "").toLowerCase();
    return subj.includes(queryText) || sem.includes(queryText) || sec.includes(queryText) || fac.includes(queryText);
  });

  renderAdminSessionsTable(filtered);
}

window.deleteLiveSession = async function(sessionId) {
  if (!confirm("Delete this class session? It will no longer count toward student total classes.")) return;

  try {
    await deleteDoc(doc(db, "live_sessions", sessionId));
    try {
      await deleteDoc(doc(db, "session_pins", sessionId));
    } catch (pinErr) {
      // Ignore if session_pins doc was already removed
    }
    showToast("Class session deleted.", "info");
  } catch (e) {
    showToast("Failed to delete session: " + e.message, "error");
  }
};

export async function clearCompletedSessions() {
  const nowMs = Date.now();
  const completed = allSessionsList.filter(s => isSessionConcluded(s, nowMs));
  if (completed.length === 0) {
    showToast("No completed sessions to remove.", "info");
    return;
  }

  if (!confirm(`Delete all ${completed.length} completed class session(s)?\n\nThis removes their held-session counts (e.g. 0/7) from student and defaulter analytics.`)) return;

  try {
    await Promise.all(completed.map(async (s) => {
      await deleteDoc(doc(db, "live_sessions", s.id));
      try {
        await deleteDoc(doc(db, "session_pins", s.id));
      } catch (e) {
        // Ignore missing pin doc
      }
    }));
    showToast(`Deleted ${completed.length} completed class session(s).`, "success");
    playSoundFeedback("success");
  } catch (e) {
    showToast("Failed to clear completed sessions: " + e.message, "error");
  }
}

// Render Attendance Table
export function renderAdminAttendanceTable(records) {
  const tbody = document.getElementById("adminAttendanceTableBody");
  if (!tbody) return;

  if (records.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7" style="text-align: center; color: var(--text-dim); padding: 2.5rem;">No attendance records found.</td></tr>`;
    return;
  }

  let html = "";
  records.forEach(rec => {
    let dateFormatted = "N/A";
    if (rec.date && rec.date.toDate) {
      const d = rec.date.toDate();
      dateFormatted = `${d.toLocaleDateString()} ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
    }

    const isPresent = rec.status === "Present";
    const isLate = rec.status === "Late";
    const isOD = rec.status === "On-Duty (OD)" || rec.status === "Leave";
    const statusBadgeClass = isPresent ? "status-present" : isLate ? "status-warning" : isOD ? "status-info" : "status-failed";
    const statusIcon = isPresent ? "fa-circle-check" : isLate ? "fa-clock" : "fa-circle-xmark";

    const lat = rec.latitude ? rec.latitude.toFixed(4) : "—";
    const lng = rec.longitude ? rec.longitude.toFixed(4) : "—";
    const safeName = escapeHtml(rec.studentName || rec.email || "Student");
    const safeEmail = escapeHtml(rec.email || "");
    const safeUsn = escapeHtml(rec.usn || "N/A");
    const safeSubject = escapeHtml(rec.subject || "General Lecture");
    const safeStatus = escapeHtml(rec.status || "Present");
    const safeId = escapeHtml(rec.id);
    const faceText = rec.faceMatch !== undefined && rec.faceMatch !== null ? `Match ${escapeHtml(rec.faceMatch)}%` : "Biometrics";

    html += `
      <tr>
        <td>
          <div style="display: flex; align-items: center; gap: 10px;">
            <div class="user-avatar-small" style="background: ${isPresent ? 'rgba(37, 99, 235, 0.2)' : 'rgba(239, 68, 68, 0.2)'}; color: ${isPresent ? '#60A5FA' : '#F87171'};">
              <i class="fas ${isPresent ? 'fa-user-check' : 'fa-user-xmark'}"></i>
            </div>
            <div>
              <strong>${safeName}</strong>
              <div style="font-size:0.8rem; color:var(--text-dim);">${safeEmail}</div>
            </div>
          </div>
        </td>
        <td><span class="brand-badge" style="font-size:0.8rem;">${safeUsn}</span></td>
        <td>
          <strong>${safeSubject}</strong><br/>
          <small style="color:var(--text-muted);">${escapeHtml(dateFormatted)}</small>
        </td>
        <td>
          <span class="status-badge ${statusBadgeClass}">
            <i class="fas ${statusIcon}"></i> ${safeStatus}
          </span>
        </td>
        <td><i class="fas fa-satellite-dish" style="color: #60A5FA;"></i> ${lat}, ${lng}</td>
        <td>
          <span class="status-badge" style="background: rgba(96, 165, 250, 0.15); color: #60A5FA;">
            <i class="fas fa-face-smile"></i> ${faceText}
          </span>
        </td>
        <td>
          <button class="btn btn-outline btn-sm btn-danger admin-delete-att-btn" data-record-id="${safeId}" title="Delete record">
            <i class="fas fa-trash-can"></i>
          </button>
        </td>
      </tr>
    `;
  });

  tbody.innerHTML = html;
  tbody.querySelectorAll(".admin-delete-att-btn").forEach(btn => {
    btn.addEventListener("click", () => window.deleteAttendanceDoc(btn.dataset.recordId));
  });
}

// Render Defaulters List (<75% Attendance across held sessions + records)
export function renderDefaultersTable(records, students, sessions = []) {
  const tbody = document.getElementById("adminDefaultersTableBody");
  if (!tbody) return;

  const nowMs = Date.now();
  const concludedSessions = sessions.filter(s => isSessionConcluded(s, nowMs));

  const studentStats = students.map(st => {
    const stuUsn = String(st.usn || st.id || "").toUpperCase();
    const stuUid = st.uid || "";
    const stuSem = String(st.semester || "").trim().toUpperCase();
    const stuSec = String(st.section || "").trim().toUpperCase();

    let total = 0;
    let present = 0;
    const recordedSessionIds = new Set();

    records.forEach(r => {
      const matchUid = stuUid && r.userId === stuUid;
      const matchUsn = stuUsn && String(r.usn || "").toUpperCase() === stuUsn;
      if (!matchUid && !matchUsn) return;

      total++;
      if (r.status === "Present" || r.status === "Late" || r.status === "On-Duty (OD)") {
        present++;
      }
      if (r.sessionId) recordedSessionIds.add(r.sessionId);
    });

    // Count concluded sessions for this student's semester & section that they missed (absences)
    concludedSessions.forEach(sess => {
      if (recordedSessionIds.has(sess.id)) return;
      const sessSem = String(sess.semester || "").trim().toUpperCase();
      const sessSec = String(sess.section || "").trim().toUpperCase();
      if (sessSem === stuSem && sessSec === stuSec) {
        total++;
      }
    });

    return {
      name: st.studentName || st.id,
      usn: st.usn || st.id,
      email: st.email || "",
      dept: st.department || "CSE",
      total,
      present
    };
  });

  const defaulters = studentStats.filter(s => {
    if (s.total === 0) return false;
    const pct = (s.present / s.total) * 100;
    return pct < 75;
  });

  const countBadge = document.getElementById("adminDefaultersCountBadge");
  if (countBadge) countBadge.textContent = defaulters.length.toString();

  if (defaulters.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; color:#34D399; padding:2rem;"><i class="fas fa-circle-check"></i> No defaulters (&lt;75%) based on conducted sessions and attendance records.</td></tr>`;
    return;
  }

  let html = "";
  defaulters.forEach(d => {
    const pct = d.total > 0 ? Math.round((d.present / d.total) * 100) : 0;
    const needed = Math.ceil((0.75 * d.total - d.present) / 0.25);

    html += `
      <tr>
        <td><strong>${escapeHtml(d.name)}</strong></td>
        <td><span class="brand-badge">${escapeHtml(d.usn)}</span></td>
        <td>${escapeHtml(d.dept)}</td>
        <td>${d.present} / ${d.total} classes</td>
        <td>
          <span class="status-badge status-failed" style="font-weight:700;">${pct}%</span>
        </td>
        <td>
          <span style="color:#FB7185; font-size:0.85rem;">Needs ${Math.max(1, needed)} consecutive attendances</span>
        </td>
      </tr>
    `;
  });

  tbody.innerHTML = html;
}

// Global Delete Attendance Record
window.deleteAttendanceDoc = async function(id) {
  if (!confirm("Are you sure you want to delete this attendance record?")) return;

  try {
    await deleteDoc(doc(db, "attendance", id));
    showToast("Attendance record removed.", "info");
  } catch (e) {
    showToast("Failed to delete record: " + e.message, "error");
  }
};

// Filter Attendance Table
export function filterAttendanceRecords() {
  const searchInput = document.getElementById("attendanceSearchInput");
  if (!searchInput) return;

  const queryText = searchInput.value.toLowerCase().trim();
  const filtered = allAttendanceRecords.filter(rec => {
    const email = (rec.email || "").toLowerCase();
    const name = (rec.studentName || "").toLowerCase();
    const usn = (rec.usn || "").toLowerCase();
    const subject = (rec.subject || "").toLowerCase();
    const status = (rec.status || "").toLowerCase();
    return email.includes(queryText) || name.includes(queryText) || usn.includes(queryText) || subject.includes(queryText) || status.includes(queryText);
  });

  renderAdminAttendanceTable(filtered);
}

// 2. Realtime Students Directory
export function listenToAdminStudents() {
  if (adminStudentsUnsubscribe) adminStudentsUnsubscribe();

  const totalStudentsEl = document.getElementById("adminTotalStudentsCount");
  const q = query(collection(db, "students"));

  adminStudentsUnsubscribe = onSnapshot(q, (snapshot) => {
    allStudentsList = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));

    if (totalStudentsEl) totalStudentsEl.textContent = allStudentsList.length.toString();

    refreshAdminAnalytics();
    renderStudentDirectoryFilters();
    filterStudentsDirectory();
  });
}

function renderStudentDirectoryFilters() {
  const semSelect = document.getElementById("studentDirectorySemFilter");
  const secSelect = document.getElementById("studentDirectorySecFilter");
  const pillsContainer = document.getElementById("studentSemSummaryPills");

  const semCounts = {};
  const secCounts = {};
  allStudentsList.forEach(st => {
    const sem = String(st.semester || "1").trim().toUpperCase();
    const sec = String(st.section || "A").trim().toUpperCase();
    semCounts[sem] = (semCounts[sem] || 0) + 1;
    secCounts[sec] = (secCounts[sec] || 0) + 1;
  });

  const sortedSems = Object.keys(semCounts).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const sortedSecs = Object.keys(secCounts).sort();

  if (semSelect) {
    const prevSem = semSelect.value;
    let html = `<option value="">All Semesters (${allStudentsList.length})</option>`;
    sortedSems.forEach(sem => {
      const safeSem = escapeHtml(sem);
      html += `<option value="${safeSem}">Sem ${safeSem} (${semCounts[sem]})</option>`;
    });
    semSelect.innerHTML = html;
    if (prevSem && semCounts[prevSem]) semSelect.value = prevSem;
  }

  if (secSelect) {
    const prevSec = secSelect.value;
    let html = `<option value="">All Sections</option>`;
    sortedSecs.forEach(sec => {
      const safeSec = escapeHtml(sec);
      html += `<option value="${safeSec}">Sec ${safeSec} (${secCounts[sec]})</option>`;
    });
    secSelect.innerHTML = html;
    if (prevSec && secCounts[prevSec]) secSelect.value = prevSec;
  }

  if (pillsContainer) {
    const activeSem = semSelect ? semSelect.value : "";
    const makePillStyle = (isActive) => isActive
      ? "padding: 5px 12px; border-radius: 999px; font-size: 0.78rem; font-weight: 700; cursor: pointer; border: 1px solid rgba(99, 102, 241, 0.7); background: rgba(99, 102, 241, 0.22); color: #A5B4FC;"
      : "padding: 5px 12px; border-radius: 999px; font-size: 0.78rem; font-weight: 600; cursor: pointer; border: 1px solid var(--border-glass); background: transparent; color: var(--text-muted);";

    let pillsHtml = `<button type="button" class="sem-summary-pill" data-sem="" style="${makePillStyle(!activeSem)}">All (${allStudentsList.length})</button>`;
    sortedSems.forEach(sem => {
      const safeSem = escapeHtml(sem);
      pillsHtml += `<button type="button" class="sem-summary-pill" data-sem="${safeSem}" style="${makePillStyle(activeSem === sem)}">Sem ${safeSem} (${semCounts[sem]})</button>`;
    });
    pillsContainer.innerHTML = pillsHtml;

    pillsContainer.querySelectorAll(".sem-summary-pill").forEach(btn => {
      btn.addEventListener("click", () => {
        if (semSelect) semSelect.value = btn.dataset.sem || "";
        filterStudentsDirectory();
      });
    });
  }
}

export function renderAdminStudentsTable(studentsList) {
  const studentTbody = document.getElementById("adminStudentsTableBody");
  if (!studentTbody) return;

  if (allStudentsList.length === 0) {
    studentTbody.innerHTML = `<tr><td colspan="7" style="text-align: center; color: var(--text-dim); padding: 2.5rem;">No registered students found.</td></tr>`;
    return;
  }

  if (studentsList.length === 0) {
    studentTbody.innerHTML = `<tr><td colspan="7" style="text-align: center; color: var(--text-dim); padding: 2.5rem;">No students match your search query.</td></tr>`;
    return;
  }

  let html = "";
  studentsList.forEach(st => {
    const photoUrl = safeImageUrl(st.photoDataUrl);
    const hasPhoto = !!photoUrl;
    const isUnlockedForSetup = st.faceIdLocked === false;
    const safeId = escapeHtml(st.id);
    const safeName = escapeHtml(st.studentName || "N/A");
    const safeDisplayName = escapeHtml(st.studentName || st.usn || st.id);
    const safeEmail = escapeHtml(st.email || "");
    const safeUsn = escapeHtml(st.usn || st.id);
    const safeDept = escapeHtml(st.department || "General");
    const safeSem = escapeHtml(st.semester || "1");
    const safeSec = escapeHtml(st.section || "A");
    const safeCollege = escapeHtml(st.collegeName || "Main Campus");

    html += `
      <tr>
        <td>
          <div style="display: flex; align-items: center; gap: 12px;">
            <div class="user-avatar-small">
              ${hasPhoto ? `<img src="${photoUrl}" alt="Face" />` : `<i class="fas fa-user-graduate"></i>`}
            </div>
            <div>
              <div style="font-weight: 700;">${safeName}</div>
              <div style="font-size: 0.8rem; color: var(--text-dim);">${safeEmail}</div>
            </div>
          </div>
        </td>
        <td><span class="brand-badge" style="font-size: 0.8rem;">${safeUsn}</span></td>
        <td>${safeDept}</td>
        <td>Sem ${safeSem} (${safeSec})</td>
        <td>${safeCollege}</td>
        <td>
          ${isUnlockedForSetup ? `
            <span class="status-badge" style="background: rgba(56, 189, 248, 0.15); color: #38BDF8; border: 1px solid rgba(56, 189, 248, 0.35); font-size: 0.78rem;">
              <i class="fas fa-unlock"></i> 1-Time Setup Allowed
            </span>
          ` : hasPhoto ? `
            <span class="status-badge" style="background: rgba(16, 185, 129, 0.15); color: #34D399; border: 1px solid rgba(16, 185, 129, 0.35); font-size: 0.78rem;">
              <i class="fas fa-lock"></i> Locked (Enrolled)
            </span>
          ` : `
            <span class="status-badge" style="background: rgba(245, 158, 11, 0.15); color: #F59E0B; border: 1px solid rgba(245, 158, 11, 0.35); font-size: 0.78rem;">
              <i class="fas fa-lock"></i> Not Enrolled (Locked)
            </span>
          `}
        </td>
        <td>
          <div style="display: flex; gap: 6px; align-items: center; flex-wrap: wrap;">
            ${isUnlockedForSetup ? `
              <button class="btn btn-outline btn-sm admin-lock-face-btn" style="border-color: #94A3B8; color: #CBD5E1; padding: 4px 8px; font-size: 0.75rem;" data-student-id="${safeId}" data-student-name="${safeDisplayName}" title="Revoke 1-Time Face ID Setup Permission">
                <i class="fas fa-lock"></i> Lock Setup
              </button>
            ` : hasPhoto ? `
              <button class="btn btn-outline btn-sm admin-reset-face-btn" style="border-color: #F59E0B; color: #F59E0B; padding: 4px 8px; font-size: 0.75rem;" data-student-id="${safeId}" data-student-name="${safeDisplayName}" title="Reset Photo & Grant 1-Time Re-Enrollment Permission">
                <i class="fas fa-unlock"></i> Reset &amp; Allow (1x)
              </button>
            ` : `
              <button class="btn btn-outline btn-sm admin-allow-face-btn" style="border-color: #10B981; color: #34D399; padding: 4px 8px; font-size: 0.75rem;" data-student-id="${safeId}" data-student-name="${safeDisplayName}" title="Grant Student 1-Time Permission to Enroll Face ID via Camera">
                <i class="fas fa-key"></i> Allow Setup (1x)
              </button>
            `}
            <button class="btn btn-outline btn-sm admin-change-face-btn" style="border-color: #38BDF8; color: #38BDF8; padding: 4px 8px; font-size: 0.75rem;" data-student-id="${safeId}" data-student-name="${safeDisplayName}" title="${hasPhoto ? "Upload New Official Face Photo" : "Upload Official Face Photo for Student"}">
              <i class="fas fa-camera"></i> ${hasPhoto ? "Change Photo" : "Upload Face"}
            </button>
            <button class="btn btn-outline btn-sm btn-danger admin-delete-student-btn" style="padding: 4px 8px; font-size: 0.75rem;" data-student-id="${safeId}" title="Remove Student">
              <i class="fas fa-trash-can"></i> Remove
            </button>
          </div>
        </td>
      </tr>
    `;
  });
  studentTbody.innerHTML = html;
  studentTbody.querySelectorAll(".admin-allow-face-btn").forEach(btn => {
    btn.addEventListener("click", () => window.adminAllowStudentFaceSetup(btn.dataset.studentId, encodeURIComponent(btn.dataset.studentName)));
  });
  studentTbody.querySelectorAll(".admin-lock-face-btn").forEach(btn => {
    btn.addEventListener("click", () => window.adminLockStudentFace(btn.dataset.studentId, encodeURIComponent(btn.dataset.studentName)));
  });
  studentTbody.querySelectorAll(".admin-reset-face-btn").forEach(btn => {
    btn.addEventListener("click", () => window.adminResetStudentFace(btn.dataset.studentId, encodeURIComponent(btn.dataset.studentName)));
  });
  studentTbody.querySelectorAll(".admin-change-face-btn").forEach(btn => {
    btn.addEventListener("click", () => window.adminPromptChangeFace(btn.dataset.studentId, encodeURIComponent(btn.dataset.studentName)));
  });
  studentTbody.querySelectorAll(".admin-delete-student-btn").forEach(btn => {
    btn.addEventListener("click", () => window.deleteStudentProfile(btn.dataset.studentId));
  });
}

export function filterStudentsDirectory() {
  const searchInput = document.getElementById("studentDirectorySearchInput");
  const semSelect = document.getElementById("studentDirectorySemFilter");
  const secSelect = document.getElementById("studentDirectorySecFilter");
  const countLabel = document.getElementById("studentDirectoryCountLabel");
  const pillsContainer = document.getElementById("studentSemSummaryPills");

  const queryText = searchInput ? searchInput.value.toLowerCase().trim() : "";
  const selectedSem = semSelect ? semSelect.value.trim().toUpperCase() : "";
  const selectedSec = secSelect ? secSelect.value.trim().toUpperCase() : "";

  if (pillsContainer) {
    pillsContainer.querySelectorAll(".sem-summary-pill").forEach(btn => {
      const isActive = (btn.dataset.sem || "") === selectedSem;
      btn.style.borderColor = isActive ? "rgba(99, 102, 241, 0.7)" : "var(--border-glass)";
      btn.style.background = isActive ? "rgba(99, 102, 241, 0.22)" : "transparent";
      btn.style.color = isActive ? "#A5B4FC" : "var(--text-muted)";
      btn.style.fontWeight = isActive ? "700" : "600";
    });
  }

  const filtered = allStudentsList.filter(st => {
    const stuSem = String(st.semester || "1").trim().toUpperCase();
    const stuSec = String(st.section || "A").trim().toUpperCase();
    if (selectedSem && stuSem !== selectedSem) return false;
    if (selectedSec && stuSec !== selectedSec) return false;

    if (!queryText) return true;
    const name = (st.studentName || "").toLowerCase();
    const usn = (st.usn || st.id || "").toLowerCase();
    const email = (st.email || "").toLowerCase();
    const dept = (st.department || "").toLowerCase();
    return name.includes(queryText) || usn.includes(queryText) || email.includes(queryText) || dept.includes(queryText);
  });

  if (countLabel) {
    const semPart = selectedSem ? ` in Sem ${selectedSem}` : "";
    const secPart = selectedSec ? ` (Sec ${selectedSec})` : "";
    countLabel.textContent = `Showing ${filtered.length} of ${allStudentsList.length} students${semPart}${secPart}`;
  }

  renderAdminStudentsTable(filtered);
}

// 3. Realtime Faculty Directory
export function listenToAdminFaculty() {
  if (adminFacultyUnsubscribe) adminFacultyUnsubscribe();

  const q = query(collection(db, "faculty"));

  adminFacultyUnsubscribe = onSnapshot(q, (snapshot) => {
    allFacultyList = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
    filterFacultyDirectory();
    populateScheduleFacultyDropdowns();
    filterAdminSchedules();
  });
}

function populateScheduleFacultyDropdowns() {
  const createSelect = document.getElementById("schedFacultySelect");
  const filterSelect = document.getElementById("adminSchedulesFacultyFilter");

  if (createSelect) {
    const prevVal = createSelect.value;
    let html = allFacultyList.length === 0
      ? `<option value="">-- No registered faculty yet (Add in Faculty Directory) --</option>`
      : `<option value="">-- Select Registered Faculty --</option>`;

    allFacultyList.forEach(f => {
      const safeDocId = escapeHtml(f.id);
      const safeName = escapeHtml(f.name || f.email || "Faculty");
      const safeFacId = escapeHtml(f.facultyId || f.id);
      const safeDept = escapeHtml(f.department || "General");
      html += `<option value="${safeDocId}">${safeName} (${safeFacId} • ${safeDept})</option>`;
    });

    createSelect.innerHTML = html;
    if (prevVal && allFacultyList.some(f => f.id === prevVal)) {
      createSelect.value = prevVal;
    }
  }

  if (filterSelect) {
    const prevFilter = filterSelect.value;
    let filterHtml = `<option value="">All Registered Faculty</option>`;
    allFacultyList.forEach(f => {
      const safeDocId = escapeHtml(f.id);
      const safeName = escapeHtml(f.name || f.email || "Faculty");
      const safeFacId = escapeHtml(f.facultyId || f.id);
      filterHtml += `<option value="${safeDocId}">${safeName} (${safeFacId})</option>`;
    });
    filterSelect.innerHTML = filterHtml;
    if (prevFilter && allFacultyList.some(f => f.id === prevFilter)) {
      filterSelect.value = prevFilter;
    }
  }
}

export function renderAdminFacultyTable(facultyList) {
  const facultyTbody = document.getElementById("adminFacultyTableBody");
  if (!facultyTbody) return;

  if (allFacultyList.length === 0) {
    facultyTbody.innerHTML = `<tr><td colspan="5" style="text-align:center; color:var(--text-dim); padding:2rem;">No faculty profiles registered yet.</td></tr>`;
    return;
  }

  if (facultyList.length === 0) {
    facultyTbody.innerHTML = `<tr><td colspan="5" style="text-align:center; color:var(--text-dim); padding:2rem;">No faculty match your search query.</td></tr>`;
    return;
  }

  let html = "";
  facultyList.forEach(f => {
    const safeName = escapeHtml(f.name || "Faculty");
    const safeEmail = escapeHtml(f.email || "");
    const safeFacId = escapeHtml(f.facultyId || f.id);
    const safeDept = escapeHtml(f.department || "CSE");
    const safeDesig = escapeHtml(f.designation || "Faculty");
    const safeDocId = escapeHtml(f.id);

    html += `
      <tr>
        <td>
          <div style="display:flex; align-items:center; gap:10px;">
            <div class="user-avatar-small"><i class="fas fa-chalkboard-user"></i></div>
            <div>
              <strong>${safeName}</strong>
              <div style="font-size:0.8rem; color:var(--text-dim);">${safeEmail}</div>
            </div>
          </div>
        </td>
        <td><span class="brand-badge">${safeFacId}</span></td>
        <td>${safeDept}</td>
        <td>${safeDesig}</td>
        <td>
          <button class="btn btn-outline btn-sm btn-danger admin-delete-faculty-btn" data-faculty-id="${safeDocId}" title="Remove Faculty">
            <i class="fas fa-trash-can"></i> Remove
          </button>
        </td>
      </tr>
    `;
  });
  facultyTbody.innerHTML = html;
  facultyTbody.querySelectorAll(".admin-delete-faculty-btn").forEach(btn => {
    btn.addEventListener("click", () => window.deleteFacultyProfile(btn.dataset.facultyId));
  });
}

export function filterFacultyDirectory() {
  const searchInput = document.getElementById("facultyDirectorySearchInput");
  const queryText = searchInput ? searchInput.value.toLowerCase().trim() : "";

  if (!queryText) {
    renderAdminFacultyTable(allFacultyList);
    return;
  }

  const filtered = allFacultyList.filter(f => {
    const name = (f.name || "").toLowerCase();
    const facId = (f.facultyId || f.id || "").toLowerCase();
    const email = (f.email || "").toLowerCase();
    const dept = (f.department || "").toLowerCase();
    return name.includes(queryText) || facId.includes(queryText) || email.includes(queryText) || dept.includes(queryText);
  });

  renderAdminFacultyTable(filtered);
}

// Global Delete Student & Faculty Profiles
window.deleteStudentProfile = async function(usnKey) {
  if (!confirm(`Delete student profile [${usnKey}]?`)) return;
  try {
    const stu = allStudentsList.find(s => s.id === usnKey);
    await deleteDoc(doc(db, "students", usnKey));
    if (stu?.uid) {
      await deleteDoc(doc(db, "users", stu.uid));
    }
    showToast(`Student [${usnKey}] removed.`, "info");
  } catch (e) {
    showToast("Error: " + e.message, "error");
  }
};

window.deleteFacultyProfile = async function(facId) {
  if (!confirm(`Delete faculty [${facId}]?`)) return;
  try {
    const fac = allFacultyList.find(f => f.id === facId);
    await deleteDoc(doc(db, "faculty", facId));
    if (fac?.uid) {
      await deleteDoc(doc(db, "users", fac.uid));
    }
    showToast(`Faculty [${facId}] removed.`, "info");
  } catch (e) {
    showToast("Error: " + e.message, "error");
  }
};

// Admin Action: Grant 1-Time Face ID Camera Setup Permission (without clearing existing status)
window.adminAllowStudentFaceSetup = async function(studentId, encodedName) {
  const name = decodeURIComponent(encodedName);
  const confirmed = confirm(
    `Grant 1-Time Face ID Camera Setup Permission to:\n${name} (${studentId})?\n\nThe student will be allowed to capture & save their Face ID once, and it will automatically lock again immediately after.`
  );
  if (!confirmed) return;

  try {
    await updateDoc(doc(db, "students", studentId), {
      faceIdLocked: false,
      faceUnlockedAt: serverTimestamp(),
      faceUnlockedBy: currentUser?.email || "Admin"
    });
    showToast(`1-time Face ID setup permission granted to ${name} [${studentId}].`, "success");
    playSoundFeedback("success");
  } catch (e) {
    showToast("Error granting permission: " + e.message, "error");
  }
};

// Admin Action: Revoke 1-Time Setup Permission & Re-lock
window.adminLockStudentFace = async function(studentId, encodedName) {
  const name = decodeURIComponent(encodedName);
  try {
    await updateDoc(doc(db, "students", studentId), {
      faceIdLocked: true,
      faceLockedAt: serverTimestamp(),
      faceLockedBy: currentUser?.email || "Admin"
    });
    showToast(`Face ID setup locked for ${name} [${studentId}].`, "info");
  } catch (e) {
    showToast("Error locking Face ID: " + e.message, "error");
  }
};

// Admin Action: Reset & Unlock a Student's Face ID (Grants 1-time re-enrollment)
window.adminResetStudentFace = async function(studentId, encodedName) {
  const name = decodeURIComponent(encodedName);
  const confirmed = confirm(
    `Reset Face ID & Grant 1-Time Setup Permission for:\n${name} (${studentId})?\n\nThis removes their current photo and lets them enroll a new Face ID once, then automatically locks it again.`
  );
  if (!confirmed) return;

  try {
    await updateDoc(doc(db, "students", studentId), {
      photoDataUrl: "",
      faceIdLocked: false,
      faceResetAt: serverTimestamp(),
      faceResetBy: currentUser?.email || "Admin"
    });
    showToast(`Face ID for ${name} [${studentId}] reset — 1-time setup permission granted.`, "success");
    playSoundFeedback("success");
  } catch (e) {
    showToast("Error resetting Face ID: " + e.message, "error");
  }
};

// Admin Action: Change / Upload New Face Photo for Student
window.adminPromptChangeFace = function(studentId, encodedName) {
  const name = decodeURIComponent(encodedName);
  
  let fileInput = document.getElementById("adminFacePhotoPicker");
  if (!fileInput) {
    fileInput = document.createElement("input");
    fileInput.type = "file";
    fileInput.id = "adminFacePhotoPicker";
    fileInput.accept = "image/*";
    fileInput.style.display = "none";
    document.body.appendChild(fileInput);
  }

  fileInput.value = "";
  fileInput.onchange = async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;

    if (!file.type.startsWith("image/")) {
      showToast("Please select a valid image file (JPG or PNG).", "error");
      return;
    }

    showToast(`Processing photo for ${name}...`, "info");

    const reader = new FileReader();
    reader.onload = (ev) => {
      const img = new Image();
      img.onload = async () => {
        try {
          const canvas = document.createElement("canvas");
          canvas.width = 400;
          canvas.height = 400;
          const ctx = canvas.getContext("2d");
          const minSide = Math.min(img.width, img.height);
          const sx = (img.width - minSide) / 2;
          const sy = (img.height - minSide) / 2;
          ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, 400, 400);
          const resizedDataUrl = canvas.toDataURL("image/jpeg", 0.90);

          await updateDoc(doc(db, "students", studentId), {
            photoDataUrl: resizedDataUrl,
            faceIdLocked: true,
            faceUpdatedAt: serverTimestamp(),
            faceUpdatedBy: currentUser?.email || "Admin"
          });

          showToast(`Official Face ID for ${name} (${studentId}) updated and locked by Admin!`, "success");
          playSoundFeedback("success");
        } catch (err) {
          showToast("Failed to save Face ID: " + err.message, "error");
        }
      };
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
  };

  fileInput.click();
};

// 4. Realtime Class Schedules
export function listenToAdminSchedules() {
  if (adminSchedulesUnsubscribe) adminSchedulesUnsubscribe();

  const scheduleCountEl = document.getElementById("adminActiveSchedulesCount");
  const q = query(collection(db, "class_schedules"));

  adminSchedulesUnsubscribe = onSnapshot(q, (snapshot) => {
    allSchedulesList = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));

    if (scheduleCountEl) scheduleCountEl.textContent = allSchedulesList.length.toString();

    filterAdminSchedules();
  });
}

export function renderAdminSchedulesGrid(schedules) {
  const gridContainer = document.getElementById("adminSchedulesGrid");
  if (!gridContainer) return;

  if (allSchedulesList.length === 0) {
    gridContainer.innerHTML = `
      <div style="grid-column: 1 / -1; text-align: center; padding: 3rem 1rem; color: var(--text-muted);">
        <i class="fas fa-calendar-xmark" style="font-size: 3rem; margin-bottom: 1rem; color: var(--text-dim);"></i>
        <h3>No Class Schedules Active</h3>
        <p>Select a registered faculty member on the left to add a timetable.</p>
      </div>
    `;
    return;
  }

  if (schedules.length === 0) {
    gridContainer.innerHTML = `
      <div style="grid-column: 1 / -1; text-align: center; padding: 2.5rem 1rem; color: var(--text-muted);">
        <i class="fas fa-filter-circle-xmark" style="font-size: 2.5rem; margin-bottom: 0.75rem; color: var(--text-dim);"></i>
        <h3>No Matching Schedules</h3>
        <p>Try clearing the faculty filter or search query.</p>
      </div>
    `;
    return;
  }

  let html = "";
  schedules.forEach(s => {
    const safeId = escapeHtml(s.id);
    const facLabel = s.facultyId
      ? `${escapeHtml(s.faculty || "Faculty")} (${escapeHtml(s.facultyId)})`
      : escapeHtml(s.faculty || "Faculty Instructor");

    html += `
      <div class="schedule-card">
        <div style="display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 0.75rem;">
          <h4 style="font-size: 1.15rem; color: #F8FAFC;">${escapeHtml(s.subject || "Course")}</h4>
          <span class="brand-badge" style="background: rgba(245, 158, 11, 0.2); color: #FBBF24; border-color: rgba(245, 158, 11, 0.4);">
            ${escapeHtml(s.day || "All Days")}
          </span>
        </div>
        <div style="font-size: 0.9rem; color: var(--text-secondary); margin-bottom: 0.5rem;">
          <i class="fas fa-clock" style="color: #60A5FA; width: 18px;"></i> ${escapeHtml(s.startTime || "09:00 AM")} - ${escapeHtml(s.endTime || "10:00 AM")}
        </div>
        <div style="font-size: 0.9rem; color: var(--text-secondary); margin-bottom: 0.5rem;">
          <i class="fas fa-user-tie" style="color: #C084FC; width: 18px;"></i> ${facLabel}
        </div>
        <div style="font-size: 0.9rem; color: var(--text-muted); margin-bottom: 1rem;">
          <i class="fas fa-door-open" style="color: #34D399; width: 18px;"></i> Room: ${escapeHtml(s.room || "101")} • Sem ${escapeHtml(s.semester || "1")} (${escapeHtml(s.section || "A")})
        </div>
        <button class="btn btn-outline btn-sm btn-danger admin-delete-schedule-btn" style="width: 100%;" data-schedule-id="${safeId}">
          <i class="fas fa-trash-can"></i> Delete Schedule
        </button>
      </div>
    `;
  });

  gridContainer.innerHTML = html;
  gridContainer.querySelectorAll(".admin-delete-schedule-btn").forEach(btn => {
    btn.addEventListener("click", () => window.deleteClassSchedule(btn.dataset.scheduleId));
  });
}

export function filterAdminSchedules() {
  const searchInput = document.getElementById("adminSchedulesSearchInput");
  const facultyFilter = document.getElementById("adminSchedulesFacultyFilter");

  const queryText = searchInput ? searchInput.value.toLowerCase().trim() : "";
  const selectedFacDocId = facultyFilter ? facultyFilter.value.trim() : "";
  const selectedFac = selectedFacDocId ? allFacultyList.find(f => f.id === selectedFacDocId) : null;

  const filtered = allSchedulesList.filter(s => {
    if (selectedFac) {
      const matchDoc = s.facultyDocId === selectedFac.id || s.facultyId === (selectedFac.facultyId || selectedFac.id);
      const matchUid = selectedFac.uid && s.facultyUid === selectedFac.uid;
      const matchEmail = selectedFac.email && s.facultyEmail && s.facultyEmail.toLowerCase() === selectedFac.email.toLowerCase();
      const matchName = !s.facultyDocId && !s.facultyUid && selectedFac.name &&
        (s.faculty || "").toLowerCase().trim() === selectedFac.name.toLowerCase().trim();
      if (!matchDoc && !matchUid && !matchEmail && !matchName) return false;
    }

    if (!queryText) return true;
    const subj = (s.subject || "").toLowerCase();
    const sem = String(s.semester || "").toLowerCase();
    const sec = String(s.section || "").toLowerCase();
    const room = (s.room || "").toLowerCase();
    const day = (s.day || "").toLowerCase();
    const facName = (s.faculty || "").toLowerCase();
    const facId = (s.facultyId || "").toLowerCase();
    return subj.includes(queryText) || sem.includes(queryText) || sec.includes(queryText) ||
      room.includes(queryText) || day.includes(queryText) || facName.includes(queryText) || facId.includes(queryText);
  });

  renderAdminSchedulesGrid(filtered);
}

// Add Class Schedule (Strictly linked to a registered Faculty in faculty directory)
export async function saveClassSchedule(scheduleData) {
  if (!scheduleData.subject || !scheduleData.facultyDocId || !scheduleData.startTime || !scheduleData.endTime) {
    showToast("Please select a registered faculty and fill all required schedule fields.", "error");
    return false;
  }

  const registeredFac = allFacultyList.find(f => f.id === scheduleData.facultyDocId);
  if (!registeredFac) {
    showToast("Selected faculty is not registered in the Faculty Directory.", "error");
    return false;
  }

  const startMins = parseTimeToMinutes(scheduleData.startTime);
  const endMins = parseTimeToMinutes(scheduleData.endTime);
  if (startMins === null || endMins === null) {
    showToast("Enter valid times like '09:00 AM' and '10:00 AM' (or 24h '11:00' - '11:50').", "error");
    return false;
  }
  if (endMins <= startMins) {
    showToast("End Time must be later than Start Time.", "error");
    return false;
  }

  try {
    await addDoc(collection(db, "class_schedules"), {
      subject: scheduleData.subject,
      semester: scheduleData.semester,
      section: scheduleData.section,
      room: scheduleData.room,
      day: scheduleData.day,
      startTime: scheduleData.startTime,
      endTime: scheduleData.endTime,
      faculty: registeredFac.name || registeredFac.email || "Faculty",
      facultyId: registeredFac.facultyId || registeredFac.id,
      facultyDocId: registeredFac.id,
      facultyUid: registeredFac.uid || "",
      facultyEmail: (registeredFac.email || "").toLowerCase(),
      createdAt: serverTimestamp()
    });
    showToast(`Schedule saved for ${registeredFac.name || registeredFac.facultyId}!`, "success");
    return true;
  } catch (error) {
    showToast("Error saving schedule: " + error.message, "error");
    return false;
  }
}

// Delete Class Schedule
window.deleteClassSchedule = async function(id) {
  if (!confirm("Are you sure you want to delete this class schedule?")) return;

  try {
    await deleteDoc(doc(db, "class_schedules", id));
    showToast("Schedule deleted successfully.", "info");
  } catch (e) {
    showToast("Failed to delete schedule: " + e.message, "error");
  }
};

// ============================================================
// ADD NEW STUDENT REGISTRATION MODAL
// ============================================================

export async function openAddStudentModal() {
  const modal = document.getElementById("addStudentModal");
  if (modal) modal.classList.add("active");
  studentRegPhoto = null;

  const video = document.getElementById("regStudentVideo");
  const preview = document.getElementById("regStudentPreview");
  const placeholder = document.getElementById("regStudentPlaceholder");
  const startBtn = document.getElementById("regStartCamBtn");
  const snapBtn = document.getElementById("regSnapBtn");
  const clearBtn = document.getElementById("regClearPhotoBtn");
  const fileInput = document.getElementById("regStudentFileInput");
  const statusText = document.getElementById("regPhotoStatusText");

  if (video) video.style.display = "none";
  if (preview) { preview.style.display = "none"; preview.src = ""; }
  if (placeholder) placeholder.style.display = "block";
  if (startBtn) startBtn.style.display = "inline-flex";
  if (snapBtn) snapBtn.style.display = "none";
  if (clearBtn) clearBtn.style.display = "none";
  if (fileInput) fileInput.value = "";
  if (statusText) statusText.innerHTML = "Upload a clear portrait (JPG/PNG). This will be locked as the student's Face ID.";

  if (regCamStream) {
    regCamStream.getTracks().forEach(t => t.stop());
    regCamStream = null;
  }
}

export function closeAddStudentModal() {
  const modal = document.getElementById("addStudentModal");
  if (modal) modal.classList.remove("active");
  if (regCamStream) {
    regCamStream.getTracks().forEach(t => t.stop());
    regCamStream = null;
  }
}

// Handle Student Photo File Upload (Direct from computer/phone)
export function handleStudentPhotoUpload(file) {
  if (!file) return;
  if (!file.type.startsWith("image/")) {
    showToast("Please select a valid image file (JPEG, PNG, WebP).", "error");
    return;
  }

  const reader = new FileReader();
  reader.onload = (e) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.getElementById("regStudentCanvas") || document.createElement("canvas");
      canvas.width = 400;
      canvas.height = 400;
      const ctx = canvas.getContext("2d");
      const minSide = Math.min(img.width, img.height);
      const sx = (img.width - minSide) / 2;
      const sy = (img.height - minSide) / 2;
      ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, 400, 400);

      studentRegPhoto = canvas.toDataURL("image/jpeg", 0.90);

      const preview = document.getElementById("regStudentPreview");
      const placeholder = document.getElementById("regStudentPlaceholder");
      const video = document.getElementById("regStudentVideo");
      const clearBtn = document.getElementById("regClearPhotoBtn");
      const snapBtn = document.getElementById("regSnapBtn");
      const startBtn = document.getElementById("regStartCamBtn");
      const statusText = document.getElementById("regPhotoStatusText");

      if (video) video.style.display = "none";
      if (placeholder) placeholder.style.display = "none";
      if (preview) {
        preview.src = studentRegPhoto;
        preview.style.display = "block";
      }
      if (clearBtn) clearBtn.style.display = "inline-flex";
      if (snapBtn) snapBtn.style.display = "none";
      if (startBtn) startBtn.style.display = "inline-flex";

      if (statusText) {
        statusText.innerHTML = `<span style="color: #34D399;"><i class="fas fa-circle-check"></i> Photo uploaded successfully (Face ID ready)</span>`;
      }

      if (regCamStream) {
        regCamStream.getTracks().forEach(t => t.stop());
        regCamStream = null;
      }

      showToast("Student photo uploaded and processed successfully!", "success");
      playSoundFeedback("success");
    };
    img.src = e.target.result;
  };
  reader.readAsDataURL(file);
}

// Clear / Remove Uploaded Photo
export function clearStudentRegPhoto() {
  studentRegPhoto = null;
  const preview = document.getElementById("regStudentPreview");
  const placeholder = document.getElementById("regStudentPlaceholder");
  const video = document.getElementById("regStudentVideo");
  const clearBtn = document.getElementById("regClearPhotoBtn");
  const snapBtn = document.getElementById("regSnapBtn");
  const startBtn = document.getElementById("regStartCamBtn");
  const fileInput = document.getElementById("regStudentFileInput");
  const statusText = document.getElementById("regPhotoStatusText");

  if (video) video.style.display = "none";
  if (preview) { preview.style.display = "none"; preview.src = ""; }
  if (placeholder) placeholder.style.display = "block";
  if (clearBtn) clearBtn.style.display = "none";
  if (snapBtn) snapBtn.style.display = "none";
  if (startBtn) startBtn.style.display = "inline-flex";
  if (fileInput) fileInput.value = "";
  if (statusText) statusText.innerHTML = "Upload a clear portrait (JPG/PNG). This will be locked as the student's Face ID.";

  if (regCamStream) {
    regCamStream.getTracks().forEach(t => t.stop());
    regCamStream = null;
  }
}

export async function startStudentCamera() {
  const video = document.getElementById("regStudentVideo");
  const snapBtn = document.getElementById("regSnapBtn");
  const startBtn = document.getElementById("regStartCamBtn");
  const placeholder = document.getElementById("regStudentPlaceholder");
  const preview = document.getElementById("regStudentPreview");

  try {
    regCamStream = await navigator.mediaDevices.getUserMedia({
      video: { width: 400, height: 400, facingMode: "user" }
    });
    if (placeholder) placeholder.style.display = "none";
    if (preview) preview.style.display = "none";
    if (video) {
      video.srcObject = regCamStream;
      video.style.display = "block";
      video.play();
    }
    if (startBtn) startBtn.style.display = "none";
    if (snapBtn) snapBtn.style.display = "inline-flex";
  } catch (err) {
    showToast("Could not access camera: " + err.message, "error");
  }
}

export function captureStudentRegPhoto() {
  const video = document.getElementById("regStudentVideo");
  const canvas = document.getElementById("regStudentCanvas");
  const preview = document.getElementById("regStudentPreview");
  const snapBtn = document.getElementById("regSnapBtn");
  const clearBtn = document.getElementById("regClearPhotoBtn");
  const startBtn = document.getElementById("regStartCamBtn");
  const statusText = document.getElementById("regPhotoStatusText");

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

  studentRegPhoto = canvas.toDataURL("image/jpeg", 0.90);

  if (preview) {
    preview.src = studentRegPhoto;
    preview.style.display = "block";
  }
  if (video) video.style.display = "none";
  if (snapBtn) snapBtn.style.display = "none";
  if (startBtn) startBtn.style.display = "inline-flex";
  if (clearBtn) clearBtn.style.display = "inline-flex";

  if (statusText) {
    statusText.innerHTML = `<span style="color: #34D399;"><i class="fas fa-circle-check"></i> Face captured via webcam</span>`;
  }

  if (regCamStream) {
    regCamStream.getTracks().forEach(t => t.stop());
    regCamStream = null;
  }

  showToast("Student facial biometrics captured.", "success");
}

export async function saveNewStudent(studentData) {
  const success = await adminCreateStudentAccount(studentData, studentRegPhoto || "");
  if (success) {
    closeAddStudentModal();
  }
  return success;
}

// ============================================================
// ADD NEW FACULTY MODAL (ADMIN ONLY)
// ============================================================

export function openAddFacultyModal() {
  const modal = document.getElementById("addFacultyModal");
  if (modal) modal.classList.add("active");
}

export function closeAddFacultyModal() {
  const modal = document.getElementById("addFacultyModal");
  if (modal) modal.classList.remove("active");
}

export async function saveNewFaculty(facultyData) {
  const success = await adminCreateFacultyAccount(facultyData);
  if (success) {
    closeAddFacultyModal();
  }
  return success;
}

// ============================================================
// ADMIN LIVE LOCATION MAP & GEOFENCE CALIBRATION
// ============================================================

export async function initAdminLocationMap() {
  const mapContainer = document.getElementById("adminLeafletMap");
  if (!mapContainer || typeof L === "undefined") return;

  await loadClassroomConfig();

  // Populate form fields
  const nameIn = document.getElementById("adminGeofenceName");
  const latIn = document.getElementById("adminGeofenceLat");
  const lngIn = document.getElementById("adminGeofenceLng");
  const radIn = document.getElementById("adminGeofenceRadius");
  const accIn = document.getElementById("adminGeofenceAccuracy");
  const badgeEl = document.getElementById("adminActiveGeofenceBadge");

  if (nameIn) nameIn.value = CLASSROOM_CONFIG.name || "Classroom 101 - Main Academic Block";
  if (latIn) latIn.value = CLASSROOM_CONFIG.lat.toFixed(6);
  if (lngIn) lngIn.value = CLASSROOM_CONFIG.lng.toFixed(6);
  if (radIn) radIn.value = CLASSROOM_CONFIG.radiusMeters || 120;
  if (accIn) accIn.value = CLASSROOM_CONFIG.maxAccuracyMeters || 150;

  if (badgeEl) {
    badgeEl.innerHTML = `<i class="fas fa-circle-check"></i> Radius: ${escapeHtml(CLASSROOM_CONFIG.radiusMeters)}m • Max Acc: ${escapeHtml(CLASSROOM_CONFIG.maxAccuracyMeters || 150)}m`;
    badgeEl.style.background = "rgba(16, 185, 129, 0.15)";
    badgeEl.style.color = "#34D399";
    badgeEl.style.borderColor = "rgba(16, 185, 129, 0.3)";
  }

  if (!adminMap) {
    adminMap = L.map("adminLeafletMap").setView([CLASSROOM_CONFIG.lat, CLASSROOM_CONFIG.lng], 15);

    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap contributors"
    }).addTo(adminMap);

    // Let Admin click directly on the map to set classroom Latitude & Longitude
    adminMap.on("click", (e) => {
      const clickedLat = parseFloat(e.latlng.lat.toFixed(6));
      const clickedLng = parseFloat(e.latlng.lng.toFixed(6));
      if (latIn) latIn.value = clickedLat.toFixed(6);
      if (lngIn) lngIn.value = clickedLng.toFixed(6);
      if (adminGeofenceCircle) {
        adminGeofenceCircle.setLatLng([clickedLat, clickedLng]);
      }
      showToast(`Selected map coordinates: [${clickedLat}, ${clickedLng}]. Click "Save & Apply Geofence" to save.`, "info");
    });
  } else {
    adminMap.setView([CLASSROOM_CONFIG.lat, CLASSROOM_CONFIG.lng], 15);
  }

  if (adminGeofenceCircle) {
    adminGeofenceCircle.remove();
  }

  adminGeofenceCircle = L.circle([CLASSROOM_CONFIG.lat, CLASSROOM_CONFIG.lng], {
    color: "#2563EB",
    fillColor: "#3B82F6",
    fillOpacity: 0.2,
    radius: CLASSROOM_CONFIG.radiusMeters
  }).addTo(adminMap).bindPopup(`<b>${escapeHtml(CLASSROOM_CONFIG.name)}</b><br/>Max Radius: ${escapeHtml(CLASSROOM_CONFIG.radiusMeters)}m`);

  updateAdminMapPins(allAttendanceRecords);
}

function updateAdminMapPins(records) {
  if (!adminMap || typeof L === "undefined") return;

  records.slice(0, 30).forEach(rec => {
    if (rec.latitude && rec.longitude) {
      let timeText = "Today";
      if (rec.date && rec.date.toDate) {
        timeText = rec.date.toDate().toLocaleTimeString();
      }

      const isPresent = rec.status === "Present";

      L.marker([rec.latitude, rec.longitude])
        .addTo(adminMap)
        .bindPopup(`
          <div style="font-family: inherit; min-width: 150px;">
            <b style="color: #2563EB;">${escapeHtml(rec.studentName || rec.email)}</b><br/>
            <span>Subject: <b>${escapeHtml(rec.subject || "Course")}</b></span><br/>
            <span>Status: <b style="color: ${isPresent ? '#10B981' : '#EF4444'};">${escapeHtml(rec.status)}</b></span><br/>
            <small style="color: #64748B;">Time: ${escapeHtml(timeText)}</small>
          </div>
        `);
    }
  });
}

// Calibrate Classroom Geofence to Current Admin GPS
export function calibrateClassroomLocation() {
  if (!navigator.geolocation) {
    showToast("Geolocation not supported by your browser.", "error");
    return;
  }

  showToast("Acquiring GPS fix from your device...", "info");

  navigator.geolocation.getCurrentPosition(async (pos) => {
    const newLat = parseFloat(pos.coords.latitude.toFixed(6));
    const newLng = parseFloat(pos.coords.longitude.toFixed(6));
    const reportedAcc = Math.round(pos.coords.accuracy || 0);

    const latIn = document.getElementById("adminGeofenceLat");
    const lngIn = document.getElementById("adminGeofenceLng");
    const accIn = document.getElementById("adminGeofenceAccuracy");
    if (latIn) latIn.value = newLat.toFixed(6);
    if (lngIn) lngIn.value = newLng.toFixed(6);

    const nextCfg = { lat: newLat, lng: newLng };
    // If Admin is calibrating from a desktop/laptop with coarse IP/Wi-Fi accuracy, note it
    if (reportedAcc > (CLASSROOM_CONFIG.maxAccuracyMeters || 150) && reportedAcc <= 500000) {
      nextCfg.maxAccuracyMeters = Math.min(500000, reportedAcc + 1000);
      if (accIn) accIn.value = nextCfg.maxAccuracyMeters;
    }

    const saved = await updateClassroomConfig(nextCfg);
    if (!saved) {
      showToast("Failed to save calibrated classroom location to Firestore.", "error");
      return;
    }

    if (adminMap) {
      adminMap.setView([newLat, newLng], 16);
      if (adminGeofenceCircle) {
        adminGeofenceCircle.setLatLng([newLat, newLng]);
      }
    }

    const badgeEl = document.getElementById("adminActiveGeofenceBadge");
    if (badgeEl) {
      badgeEl.innerHTML = `<i class="fas fa-circle-check"></i> Radius: ${escapeHtml(CLASSROOM_CONFIG.radiusMeters)}m • Max Acc: ${escapeHtml(CLASSROOM_CONFIG.maxAccuracyMeters || 150)}m`;
    }

    showToast(`Classroom Radar calibrated & saved: [${newLat}, ${newLng}] (±${reportedAcc}m GPS accuracy)`, "success");
  }, (err) => {
    showToast("Could not get current location: " + err.message, "error");
  }, { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 });
}

// Save Geofence Form Settings
export async function saveGeofenceSettings(e) {
  if (e && e.preventDefault) e.preventDefault();

  const name = document.getElementById("adminGeofenceName")?.value.trim() || "Classroom 101";
  const lat = parseFloat(document.getElementById("adminGeofenceLat")?.value);
  const lng = parseFloat(document.getElementById("adminGeofenceLng")?.value);
  const radiusMeters = parseInt(document.getElementById("adminGeofenceRadius")?.value, 10);
  const accRaw = document.getElementById("adminGeofenceAccuracy")?.value;
  const maxAccuracyMeters = accRaw ? parseInt(accRaw, 10) : (CLASSROOM_CONFIG.maxAccuracyMeters || 150);

  if (isNaN(lat) || lat < -90 || lat > 90) {
    showToast("Please enter a valid Latitude between -90 and 90.", "error");
    return;
  }
  if (isNaN(lng) || lng < -180 || lng > 180) {
    showToast("Please enter a valid Longitude between -180 and 180.", "error");
    return;
  }
  if (isNaN(radiusMeters) || radiusMeters < 10 || radiusMeters > 50000) {
    showToast("Please enter a valid Radius between 10 and 50000 meters.", "error");
    return;
  }
  if (isNaN(maxAccuracyMeters) || maxAccuracyMeters < 20 || maxAccuracyMeters > 500000) {
    showToast("Please enter a valid Max GPS Accuracy between 20 and 500000 meters.", "error");
    return;
  }

  const saved = await updateClassroomConfig({ lat, lng, radiusMeters, maxAccuracyMeters, name });
  if (!saved) {
    showToast("Failed to save geofence settings to Firestore.", "error");
    return;
  }

  // Refresh admin map display
  await initAdminLocationMap();

  showToast(`Geofence saved! [${lat.toFixed(5)}, ${lng.toFixed(5)}], Radius: ${radiusMeters}m, Max Accuracy: ${maxAccuracyMeters}m`, "success");
}

// Reset Geofence Settings to Campus Default
export async function resetGeofenceSettings() {
  const defaultSettings = {
    lat: 12.734404,
    lng: 77.293375,
    radiusMeters: 120,
    maxAccuracyMeters: 150,
    name: "Classroom 101 - Main Academic Block"
  };

  const saved = await updateClassroomConfig(defaultSettings);
  if (!saved) {
    showToast("Failed to reset geofence settings in Firestore.", "error");
    return;
  }
  await initAdminLocationMap();

  showToast("Geofence settings reset to campus default (12.734404, 77.293375).", "info");
}

// ============================================================
// ATTENDANCE ANALYTICS CHARTS (CHART.JS)
// ============================================================

export function initAnalyticsCharts() {
  const lineCtx = document.getElementById("attendanceChart");
  if (lineCtx && typeof Chart !== "undefined") {
    if (analyticsLineChart) analyticsLineChart.destroy();

    analyticsLineChart = new Chart(lineCtx, {
      type: "line",
      data: {
        labels: [],
        datasets: [
          {
            label: "Attendance Rate (%)",
            data: [],
            borderColor: "#3B82F6",
            backgroundColor: "rgba(59, 130, 246, 0.15)",
            borderWidth: 3,
            fill: true,
            tension: 0.35,
            pointBackgroundColor: "#60A5FA",
            pointRadius: 4
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { labels: { color: "#CBD5E1" } }
        },
        scales: {
          x: { ticks: { color: "#94A3B8" }, grid: { color: "rgba(255,255,255,0.05)" } },
          y: { ticks: { color: "#94A3B8" }, grid: { color: "rgba(255,255,255,0.05)" }, min: 0, max: 100 }
        }
      }
    });
  }

  const doughnutCtx = document.getElementById("departmentChart");
  if (doughnutCtx && typeof Chart !== "undefined") {
    if (departmentDoughnutChart) departmentDoughnutChart.destroy();

    departmentDoughnutChart = new Chart(doughnutCtx, {
      type: "doughnut",
      data: {
        labels: ["No Students"],
        datasets: [
          {
            data: [0],
            backgroundColor: ["#3B82F6", "#8B5CF6", "#10B981", "#F59E0B", "#F43F5E"],
            borderWidth: 0
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { position: "right", labels: { color: "#CBD5E1" } }
        }
      }
    });
  }

  updateLineChartData(allAttendanceRecords, allSessionsList, allStudentsList);
  updateDepartmentChart(allStudentsList);
}

function updateLineChartData(records, sessions = [], students = []) {
  if (!analyticsLineChart) return;

  const nowMs = Date.now();
  const labels = [];
  const data = [];

  for (let offset = 5; offset >= 0; offset--) {
    const dayDate = new Date();
    dayDate.setDate(dayDate.getDate() - offset);
    const dayKey = getLocalDateKey(dayDate);
    labels.push(dayDate.toLocaleDateString([], { weekday: "short", day: "numeric" }));

    const dayRecords = records.filter(r => r.date && r.date.toDate && getLocalDateKey(r.date.toDate()) === dayKey);
    const attendedCount = dayRecords.filter(r =>
      r.status === "Present" || r.status === "Late" || r.status === "On-Duty (OD)"
    ).length;

    const daySessions = sessions.filter(s => {
      const sd = getSessionStartDate(s);
      return sd && getLocalDateKey(sd) === dayKey && (isSessionConcluded(s, nowMs) || dayRecords.some(r => r.sessionId === s.id));
    });

    let expectedCount = 0;
    daySessions.forEach(sess => {
      const sessSem = String(sess.semester || "").trim().toUpperCase();
      const sessSec = String(sess.section || "").trim().toUpperCase();
      const matchingStudents = students.filter(st =>
        String(st.semester || "").trim().toUpperCase() === sessSem &&
        String(st.section || "").trim().toUpperCase() === sessSec
      ).length;
      expectedCount += matchingStudents;
    });

    // Include records not tied to a counted session so manually overridden/legacy records also count
    const extraRecords = dayRecords.filter(r => !r.sessionId || !daySessions.some(s => s.id === r.sessionId)).length;
    expectedCount += extraRecords;

    const rate = expectedCount > 0 ? Math.min(100, Math.round((attendedCount / expectedCount) * 100)) : 0;
    data.push(rate);
  }

  analyticsLineChart.data.labels = labels;
  analyticsLineChart.data.datasets[0].data = data;
  analyticsLineChart.update();
}

function updateDepartmentChart(students) {
  if (!departmentDoughnutChart) return;

  const counts = {};
  students.forEach(st => {
    const dept = (st.department || "General").trim().toUpperCase();
    counts[dept] = (counts[dept] || 0) + 1;
  });

  const labels = Object.keys(counts);
  const data = Object.values(counts);

  if (labels.length > 0) {
    departmentDoughnutChart.data.labels = labels;
    departmentDoughnutChart.data.datasets[0].data = data;
  } else {
    departmentDoughnutChart.data.labels = ["No Students"];
    departmentDoughnutChart.data.datasets[0].data = [0];
  }
  departmentDoughnutChart.update();
}

// ============================================================
// EXECUTIVE PDF & CSV EXPORT GENERATOR
// ============================================================

export function exportAttendancePDF() {
  if (allAttendanceRecords.length === 0) {
    showToast("No attendance records to generate PDF.", "warning");
    return;
  }

  try {
    if (typeof window.jspdf === "undefined" && typeof jsPDF === "undefined") {
      window.print();
      return;
    }

    const { jsPDF } = window.jspdf || window;
    const doc = new jsPDF();

    // Enterprise Header
    doc.setFillColor(37, 99, 235);
    doc.rect(0, 0, 210, 24, "F");

    doc.setTextColor(255, 255, 255);
    doc.setFontSize(16);
    doc.setFont("helvetica", "bold");
    doc.text("SMART ATTENDANCE ENTERPRISE AUDIT REPORT", 14, 15);

    doc.setFontSize(9);
    doc.text(`Generated on: ${new Date().toLocaleString()} | Official Academic Record`, 14, 21);

    // Summary Statistics
    doc.setTextColor(30, 41, 59);
    doc.setFontSize(10);
    doc.setFont("helvetica", "bold");
    doc.text(`Total Attendance Logs: ${allAttendanceRecords.length}`, 14, 34);
    doc.text(`Enrolled Students: ${allStudentsList.length}`, 90, 34);
    doc.text(`Security Verification: 128D Face Biometrics + GPS Radar`, 14, 40);

    // Table Data
    const headers = [["Student Name", "USN", "Subject", "Timestamp", "Status", "Biometric Match"]];
    const data = allAttendanceRecords.slice(0, 50).map(rec => {
      let dStr = "N/A";
      if (rec.date && rec.date.toDate) {
        dStr = rec.date.toDate().toLocaleDateString() + " " + rec.date.toDate().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      }
      return [
        rec.studentName || rec.email.split("@")[0],
        rec.usn || "N/A",
        rec.subject || "General",
        dStr,
        rec.status || "Present",
        rec.faceMatch ? `${rec.faceMatch}%` : "Verified"
      ];
    });

    if (doc.autoTable) {
      doc.autoTable({
        head: headers,
        body: data,
        startY: 46,
        theme: "striped",
        headStyles: { fillColor: [37, 99, 235], textColor: [255, 255, 255] },
        styles: { fontSize: 8.5 }
      });
    }

    doc.save(`smart_attendance_executive_report_${new Date().toISOString().slice(0, 10)}.pdf`);
    showToast("Executive PDF report downloaded successfully!", "success");
    playSoundFeedback("success");
  } catch (err) {
    console.error("PDF generation failed:", err);
    window.print();
  }
}

export function exportAttendanceCSV() {
  if (allAttendanceRecords.length === 0) {
    showToast("No attendance records to export.", "warning");
    return;
  }

  const headers = ["Student Name", "USN", "Email", "Subject", "Date", "Time", "Status", "Latitude", "Longitude", "Face Match %", "Verified Method"];
  const rows = allAttendanceRecords.map(rec => {
    let dStr = "N/A";
    let tStr = "N/A";
    if (rec.date && rec.date.toDate) {
      const d = rec.date.toDate();
      dStr = d.toLocaleDateString();
      tStr = d.toLocaleTimeString();
    }
    return [
      `"${rec.studentName || ''}"`,
      `"${rec.usn || ''}"`,
      `"${rec.email || ''}"`,
      `"${rec.subject || 'General'}"`,
      `"${dStr}"`,
      `"${tStr}"`,
      `"${rec.status || 'Present'}"`,
      rec.latitude || '',
      rec.longitude || '',
      rec.faceMatch || '100',
      `"${rec.verifiedMethod || 'Biometrics + Radar'}"`
    ];
  });

  const csvContent = "data:text/csv;charset=utf-8," + [headers.join(","), ...rows.map(e => e.join(","))].join("\n");
  const encodedUri = encodeURI(csvContent);
  const link = document.createElement("a");
  link.setAttribute("href", encodedUri);
  link.setAttribute("download", `smart_attendance_report_${new Date().toISOString().slice(0,10)}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);

  showToast("Attendance CSV report exported successfully!", "success");
}

export function printAttendanceReport() {
  exportAttendancePDF();
}
