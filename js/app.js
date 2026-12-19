// ============================================================
// MAIN APP CONTROLLER & EVENT WIRING (ENTERPRISE EDITION)
// ============================================================

import {
  initAuthListener,
  loginStudent,
  loginFaculty,
  loginAdmin,
  registerStudentAccount,
  changeCurrentUserPassword,
  requestStudentPasswordReset,
  handleSignOut,
  switchView,
  showToast,
  toggleTheme,
  currentUser,
  userRole
} from "./auth.js";

import {
  initStudentDashboard,
  openScannerModal,
  closeScannerModal,
  captureSnapshot,
  retrySnapshot,
  submitAttendance,
  openLocationModal,
  closeLocationModal,
  openEnrollFaceModal,
  closeEnrollFaceModal,
  startEnrollCamera,
  captureEnrollPhoto,
  submitEnrollFace,
  openStudentIdCardModal,
  closeStudentIdCardModal
} from "./student.js";

import {
  initFacultyDashboard,
  startLiveClassSession,
  closeLiveClassSession
} from "./faculty.js";

import {
  initAdminDashboard,
  openAddStudentModal,
  closeAddStudentModal,
  startStudentCamera,
  captureStudentRegPhoto,
  handleStudentPhotoUpload,
  clearStudentRegPhoto,
  saveNewStudent,
  openAddFacultyModal,
  closeAddFacultyModal,
  saveNewFaculty,
  saveClassSchedule,
  filterAttendanceRecords,
  exportAttendanceCSV,
  exportAttendancePDF,
  printAttendanceReport,
  initAdminLocationMap,
  calibrateClassroomLocation,
  saveGeofenceSettings,
  resetGeofenceSettings
} from "./admin.js";

// Register Service Worker for PWA
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js')
      .then(reg => console.log('✅ ServiceWorker Registered:', reg.scope))
      .catch(err => console.warn('ServiceWorker registration error:', err));
  });
}

// DOM Ready
document.addEventListener("DOMContentLoaded", () => {
  // 1. Initialize Auth state
  initAuthListener((user, role) => {
    if (user) {
      if (role === "admin") {
        switchView("adminDashboardView");
        initAdminDashboard();
      } else if (role === "faculty") {
        switchView("facultyDashboardView");
        initFacultyDashboard();
      } else {
        switchView("studentDashboardView");
        initStudentDashboard();
      }
    } else {
      switchView("roleSelectionView");
    }
  });

  // 2. Role Selector Navigation
  document.getElementById("selectStudentRoleCard")?.addEventListener("click", () => {
    switchView("studentLoginView");
  });

  document.getElementById("selectFacultyRoleCard")?.addEventListener("click", () => {
    switchView("facultyLoginView");
  });

  document.getElementById("selectAdminRoleCard")?.addEventListener("click", () => {
    switchView("adminLoginView");
  });

  document.getElementById("backToRoleFromStudent")?.addEventListener("click", () => {
    switchView("roleSelectionView");
  });

  document.getElementById("backToRoleFromFaculty")?.addEventListener("click", () => {
    switchView("roleSelectionView");
  });

  document.getElementById("backToRoleFromAdmin")?.addEventListener("click", () => {
    switchView("roleSelectionView");
  });

  document.getElementById("navBrandHome")?.addEventListener("click", () => {
    if (currentUser) {
      if (userRole === "admin") switchView("adminDashboardView");
      else if (userRole === "faculty") switchView("facultyDashboardView");
      else switchView("studentDashboardView");
    } else {
      switchView("roleSelectionView");
    }
  });

  // 3. Theme Toggle Button
  document.getElementById("navThemeToggleBtn")?.addEventListener("click", toggleTheme);

  // 4. Student Auth Tabs (Sign In vs Create New Account)
  const tabSignInBtn = document.getElementById("tabSignInBtn");
  const tabSignUpBtn = document.getElementById("tabSignUpBtn");
  const studentSignInForm = document.getElementById("studentLoginForm");
  const studentSignUpForm = document.getElementById("studentSignUpForm");

  tabSignInBtn?.addEventListener("click", () => {
    tabSignInBtn.classList.add("active");
    tabSignUpBtn.classList.remove("active");
    if (studentSignInForm) studentSignInForm.style.display = "block";
    if (studentSignUpForm) studentSignUpForm.style.display = "none";
  });

  tabSignUpBtn?.addEventListener("click", () => {
    tabSignUpBtn.classList.add("active");
    tabSignInBtn.classList.remove("active");
    if (studentSignInForm) studentSignInForm.style.display = "none";
    if (studentSignUpForm) studentSignUpForm.style.display = "block";
  });

  // Student Sign In
  studentSignInForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const email = document.getElementById("studentEmailInput").value.trim();
    const password = document.getElementById("studentPasswordInput").value;
    const btn = document.getElementById("studentLoginBtn");

    if (btn) {
      btn.disabled = true;
      btn.innerHTML = `<i class="fas fa-spinner fa-spin"></i> Authenticating...`;
    }

    const success = await loginStudent(email, password);
    if (success) {
      initStudentDashboard();
    }

    if (btn) {
      btn.disabled = false;
      btn.innerHTML = `Sign In`;
    }
  });

  // Student Forgot / Reset Password Link
  document.getElementById("studentForgotPasswordBtn")?.addEventListener("click", async () => {
    const email = document.getElementById("studentEmailInput")?.value.trim() || "";
    await requestStudentPasswordReset(email);
  });

  // Student Self-Service Change Password Modal
  const changePwdModal = document.getElementById("changePasswordModal");
  const closeChangePwdModal = () => {
    if (changePwdModal) changePwdModal.classList.remove("active");
    document.getElementById("changePasswordForm")?.reset();
  };

  document.getElementById("btnOpenChangePassword")?.addEventListener("click", () => {
    if (changePwdModal) changePwdModal.classList.add("active");
  });
  document.getElementById("closeChangePasswordModalBtn")?.addEventListener("click", closeChangePwdModal);
  document.getElementById("cancelChangePasswordBtn")?.addEventListener("click", closeChangePwdModal);

  document.getElementById("changePasswordForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const currPwd = document.getElementById("currentPasswordInput").value;
    const newPwd = document.getElementById("newPasswordInput").value;
    const confirmPwd = document.getElementById("confirmNewPasswordInput").value;

    if (newPwd !== confirmPwd) {
      showToast("New password and confirmation do not match.", "error");
      return;
    }

    const saveBtn = document.getElementById("saveChangePasswordBtn");
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.innerHTML = `<i class="fas fa-spinner fa-spin"></i> Updating...`;
    }

    const ok = await changeCurrentUserPassword(currPwd, newPwd);
    if (ok) {
      closeChangePwdModal();
    }

    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.innerHTML = `<i class="fas fa-check"></i> Update Password`;
    }
  });

  // Student Sign Up
  studentSignUpForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const data = {
      name: document.getElementById("newStudentName").value.trim(),
      usn: document.getElementById("newStudentUsn").value.trim(),
      email: document.getElementById("newStudentEmail").value.trim(),
      password: document.getElementById("newStudentPassword").value,
      department: document.getElementById("newStudentDept").value.trim(),
      semester: document.getElementById("newStudentSemester").value.trim(),
      section: document.getElementById("newStudentSection").value.trim(),
      college: document.getElementById("newStudentCollege").value.trim()
    };

    const btn = document.getElementById("studentSignUpBtn");
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = `<i class="fas fa-spinner fa-spin"></i> Creating Account...`;
    }

    const success = await registerStudentAccount(data);
    if (success) {
      initStudentDashboard();
      studentSignUpForm.reset();
    }

    if (btn) {
      btn.disabled = false;
      btn.innerHTML = `Activate Account`;
    }
  });

  // 5. Faculty Login Form (Admin creates faculty accounts)
  const facultySignInForm = document.getElementById("facultyLoginForm");

  facultySignInForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const email = document.getElementById("facultyEmailInput").value.trim();
    const password = document.getElementById("facultyPasswordInput").value;
    const btn = document.getElementById("facultyLoginBtn");

    if (btn) {
      btn.disabled = true;
      btn.innerHTML = `<i class="fas fa-spinner fa-spin"></i> Authenticating...`;
    }

    const success = await loginFaculty(email, password);
    if (success) {
      initFacultyDashboard();
    }

    if (btn) {
      btn.disabled = false;
      btn.innerHTML = `Sign In`;
    }
  });

  // 6. Admin Login Form Submit
  document.getElementById("adminLoginForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const email = document.getElementById("adminEmailInput").value.trim();
    const password = document.getElementById("adminPasswordInput").value;
    const btn = document.getElementById("adminLoginBtn");

    if (btn) {
      btn.disabled = true;
      btn.innerHTML = `<i class="fas fa-spinner fa-spin"></i> Authenticating...`;
    }

    const success = await loginAdmin(email, password);
    if (success) {
      initAdminDashboard();
    }

    if (btn) {
      btn.disabled = false;
      btn.innerHTML = `Sign In`;
    }
  });

  // Student Forgot / Reset Password Link
  document.getElementById("studentForgotPasswordBtn")?.addEventListener("click", async () => {
    const email = document.getElementById("studentEmailInput")?.value.trim() || "";
    await requestStudentPasswordReset(email);
  });

  // Student Self-Service Change Password Modal
  const changePwdModal = document.getElementById("changePasswordModal");
  const closeChangePwdModal = () => {
    if (changePwdModal) changePwdModal.classList.remove("active");
    document.getElementById("changePasswordForm")?.reset();
  };

  document.getElementById("btnOpenChangePassword")?.addEventListener("click", () => {
    if (changePwdModal) changePwdModal.classList.add("active");
  });
  document.getElementById("closeChangePasswordModalBtn")?.addEventListener("click", closeChangePwdModal);
  document.getElementById("cancelChangePasswordBtn")?.addEventListener("click", closeChangePwdModal);

  document.getElementById("changePasswordForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const currPwd = document.getElementById("currentPasswordInput").value;
    const newPwd = document.getElementById("newPasswordInput").value;
    const confirmPwd = document.getElementById("confirmNewPasswordInput").value;

    if (newPwd !== confirmPwd) {
      showToast("New password and confirmation do not match.", "error");
      return;
    }

    const saveBtn = document.getElementById("saveChangePasswordBtn");
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.innerHTML = `<i class="fas fa-spinner fa-spin"></i> Updating...`;
    }

    const ok = await changeCurrentUserPassword(currPwd, newPwd);
    if (ok) {
      closeChangePwdModal();
    }

    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.innerHTML = `<i class="fas fa-check"></i> Update Password`;
    }
  });

  // 7. Global Sign Out
  document.getElementById("navLogoutBtn")?.addEventListener("click", handleSignOut);
  document.getElementById("studentLogoutBtn")?.addEventListener("click", handleSignOut);
  document.getElementById("facultyLogoutBtn")?.addEventListener("click", handleSignOut);
  document.getElementById("adminLogoutBtn")?.addEventListener("click", handleSignOut);

  // 9. Student Dashboard Actions
  document.getElementById("btnMarkAttendance")?.addEventListener("click", openScannerModal);
  document.getElementById("btnLiveLocation")?.addEventListener("click", openLocationModal);
  document.getElementById("btnViewIdCard")?.addEventListener("click", openStudentIdCardModal);
  document.getElementById("closeIdCardModalBtn")?.addEventListener("click", closeStudentIdCardModal);
  document.getElementById("closeIdCardActionBtn")?.addEventListener("click", closeStudentIdCardModal);
  document.getElementById("printIdCardBtn")?.addEventListener("click", () => window.print());

  document.getElementById("btnAttendanceHistory")?.addEventListener("click", () => {
    document.getElementById("studentHistorySection")?.scrollIntoView({ behavior: "smooth" });
  });

  // 10. Scanner Modal Buttons
  document.getElementById("closeScannerModalBtn")?.addEventListener("click", closeScannerModal);
  document.getElementById("cancelScannerBtn")?.addEventListener("click", closeScannerModal);
  document.getElementById("snapPhotoBtn")?.addEventListener("click", captureSnapshot);
  document.getElementById("retryPhotoBtn")?.addEventListener("click", retrySnapshot);
  document.getElementById("confirmAttendanceBtn")?.addEventListener("click", submitAttendance);

  // 10b. Face ID Biometric Enrollment Modal Buttons
  document.getElementById("btnEnrollFaceID")?.addEventListener("click", openEnrollFaceModal);
  document.getElementById("closeEnrollFaceModalBtn")?.addEventListener("click", closeEnrollFaceModal);
  document.getElementById("cancelEnrollBtn")?.addEventListener("click", closeEnrollFaceModal);
  document.getElementById("startEnrollCamBtn")?.addEventListener("click", startEnrollCamera);
  document.getElementById("snapEnrollBtn")?.addEventListener("click", captureEnrollPhoto);
  document.getElementById("saveEnrollFaceBtn")?.addEventListener("click", submitEnrollFace);

  // 11. Location Modal Buttons
  document.getElementById("closeLocationModalBtn")?.addEventListener("click", closeLocationModal);
  document.getElementById("closeLocationBtnAction")?.addEventListener("click", closeLocationModal);
  document.getElementById("btnRefreshStudentLocation")?.addEventListener("click", openLocationModal);

  // 12. Faculty Controls
  document.getElementById("btnStartFacultySession")?.addEventListener("click", startLiveClassSession);
  document.getElementById("btnCloseFacultySession")?.addEventListener("click", closeLiveClassSession);

  // 13. Admin Navigation Tabs
  document.querySelectorAll(".admin-tab-btn").forEach(tab => {
    tab.addEventListener("click", (e) => {
      document.querySelectorAll(".admin-tab-btn").forEach(t => t.classList.remove("active"));
      document.querySelectorAll(".admin-tab-content").forEach(c => c.style.display = "none");

      const targetTab = e.currentTarget.getAttribute("data-tab");
      e.currentTarget.classList.add("active");

      const targetContent = document.getElementById(targetTab);
      if (targetContent) {
        targetContent.style.display = "block";
      }

      if (targetTab === "adminLiveLocationsTab") {
        setTimeout(initAdminLocationMap, 150);
      }
    });
  });

  // 14. Admin Search, CSV Export, PDF Export & Calibration
  document.getElementById("attendanceSearchInput")?.addEventListener("input", filterAttendanceRecords);
  document.getElementById("exportCsvBtn")?.addEventListener("click", exportAttendanceCSV);
  document.getElementById("exportPdfBtn")?.addEventListener("click", exportAttendancePDF);
  document.getElementById("printReportBtn")?.addEventListener("click", exportAttendancePDF);
  document.getElementById("btnCalibrateLocation")?.addEventListener("click", calibrateClassroomLocation);
  document.getElementById("adminGeofenceForm")?.addEventListener("submit", saveGeofenceSettings);
  document.getElementById("btnResetGeofenceSettings")?.addEventListener("click", resetGeofenceSettings);

  // 15. Add Student Modal & Registration
  document.getElementById("openAddStudentBtn")?.addEventListener("click", openAddStudentModal);
  document.getElementById("closeAddStudentModalBtn")?.addEventListener("click", closeAddStudentModal);
  document.getElementById("cancelAddStudentBtn")?.addEventListener("click", closeAddStudentModal);
  
  // Photo Upload & Camera event listeners
  document.getElementById("regUploadPhotoBtn")?.addEventListener("click", () => {
    document.getElementById("regStudentFileInput")?.click();
  });
  document.getElementById("regStudentAvatarBox")?.addEventListener("click", () => {
    const video = document.getElementById("regStudentVideo");
    if (video && video.style.display !== "none") return;
    document.getElementById("regStudentFileInput")?.click();
  });
  document.getElementById("regStudentFileInput")?.addEventListener("change", (e) => {
    if (e.target.files && e.target.files[0]) {
      handleStudentPhotoUpload(e.target.files[0]);
    }
  });
  document.getElementById("regClearPhotoBtn")?.addEventListener("click", clearStudentRegPhoto);
  document.getElementById("regStartCamBtn")?.addEventListener("click", startStudentCamera);
  document.getElementById("regSnapBtn")?.addEventListener("click", captureStudentRegPhoto);

  document.getElementById("addStudentForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const saveBtn = document.getElementById("saveStudentBtn");
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.innerHTML = `<i class="fas fa-spinner fa-spin"></i> Creating...`;
    }

    const studentData = {
      name: document.getElementById("regStudentName").value.trim(),
      usn: document.getElementById("regStudentUsn").value.trim(),
      email: document.getElementById("regStudentEmail").value.trim(),
      password: document.getElementById("regStudentPassword").value,
      department: document.getElementById("regStudentDept").value.trim(),
      semester: document.getElementById("regStudentSemester").value.trim(),
      section: document.getElementById("regStudentSection").value.trim(),
      college: document.getElementById("regStudentCollege").value.trim()
    };

    const success = await saveNewStudent(studentData);
    if (success) {
      document.getElementById("addStudentForm").reset();
      clearStudentRegPhoto();
    }

    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.innerHTML = `<i class="fas fa-save"></i> Save Student Profile`;
    }
  });

  // 15b. Add Faculty Modal (Admin Only)
  document.getElementById("openAddFacultyBtn")?.addEventListener("click", openAddFacultyModal);
  document.getElementById("closeAddFacultyModalBtn")?.addEventListener("click", closeAddFacultyModal);
  document.getElementById("cancelAddFacultyBtn")?.addEventListener("click", closeAddFacultyModal);
  document.getElementById("addFacultyForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const saveBtn = document.getElementById("saveFacultyBtn");
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.innerHTML = `<i class="fas fa-spinner fa-spin"></i> Creating...`;
    }

    const facultyData = {
      name: document.getElementById("regFacultyName").value.trim(),
      facultyId: document.getElementById("regFacultyId").value.trim(),
      email: document.getElementById("regFacultyEmail").value.trim(),
      password: document.getElementById("regFacultyPassword").value,
      department: document.getElementById("regFacultyDept").value.trim(),
      designation: document.getElementById("regFacultyDesignation").value.trim()
    };

    const success = await saveNewFaculty(facultyData);
    if (success) {
      document.getElementById("addFacultyForm").reset();
    }

    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.innerHTML = `<i class="fas fa-user-plus"></i> Create Faculty Account`;
    }
  });

  // 16. Add Class Schedule Form
  document.getElementById("addClassScheduleForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const scheduleData = {
      subject: document.getElementById("schedSubject").value.trim(),
      semester: document.getElementById("schedSemester").value.trim(),
      section: document.getElementById("schedSection").value.trim(),
      faculty: document.getElementById("schedFaculty").value.trim(),
      room: document.getElementById("schedRoom").value.trim(),
      day: document.getElementById("schedDay").value,
      startTime: document.getElementById("schedStartTime").value,
      endTime: document.getElementById("schedEndTime").value
    };

    const success = await saveClassSchedule(scheduleData);
    if (success) {
      document.getElementById("addClassScheduleForm").reset();
    }
  });

  // 17. Password Visibility Toggles
  document.querySelectorAll(".form-input-toggle").forEach(toggle => {
    toggle.addEventListener("click", () => {
      const input = toggle.parentElement.querySelector("input");
      if (input.type === "password") {
        input.type = "text";
        toggle.classList.replace("fa-eye", "fa-eye-slash");
      } else {
        input.type = "password";
        toggle.classList.replace("fa-eye-slash", "fa-eye");
      }
    });
  });
});
