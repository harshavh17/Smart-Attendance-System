# Smart Attendance Pro

A web-based automated student attendance management system built with **HTML, CSS, Vanilla ES6 JavaScript Modules, Firebase Authentication, Cloud Firestore, `@vladmandic/face-api`, Leaflet.js, Chart.js, `jsPDF`, and `qrcodejs`**.

---

## Features & Portals

### 1. Student Portal
- **Admin-Enrolled Access & 1-Time Official Face ID Lock**: Admin enrolls student details in `students/{USN}` without setting a student password; students activate their own login password via **Activate Account** (matching their Admin-enrolled USN and email without overwriting existing admin-uploaded photos), then sign in via **Sign In** and can reset a forgotten password via **Forgot / Reset Password?**. Open self-registration by un-enrolled users is blocked in both `auth.js` and `firestore.rules`. New student profiles start locked (`faceIdLocked: true`); a student can capture their Face ID via **Setup Face ID** only when the Admin explicitly grants **1-time permission** (`Allow Setup (1x)` / `Reset & Allow (1x)` -> `faceIdLocked: false`), and saving immediately re-locks `faceIdLocked: true` (enforced in both client logic and `firestore.rules`).
- **Active Faculty Session Filtering**: Displays only `ACTIVE`, unexpired `live_sessions` matching the student's `semester` and `section`.
- **Single-Face & Blink Liveness Check**: Uses `@vladmandic/face-api` (`TinyFaceDetector` + `FaceLandmark68Net`) to compute the 6-point Eye Aspect Ratio (EAR) and require a real blink cycle (`open -> closed -> open`) with exactly one face in view before enabling capture and submission.
- **128D Face Recognition**: Extracts 128-dimensional face descriptors with `FaceRecognitionNet` and verifies Euclidean distance `< 0.48` against the student's enrolled portrait. If models fail to load, attendance is blocked with an error.
- **Strict GPS Geofencing & Session PIN**: Requires a live browser GPS fix (with accuracy within the Admin-configured `maxAccuracyMeters` limit, default `<= 150m`, and distance within the Admin-configured classroom radius in `settings/classroom_config`) **and** the 6-digit Faculty Session PIN, verified against `session_pins/{sessionId}` in Firestore rules.
- **Duplicate & Late Rules**: Stores each check-in using deterministic document ID `{sessionId}_{uid}` (enforced in Firestore rules). Marks `Present` within 5 minutes of session start and `Late` after 5 minutes.
- **Real Subject Analytics & Heatmap**: Calculates subject-wise attendance percentages and 75% defaulter recovery targets from held sessions (counting missed concluded sessions as absences) plus a 60-day activity heatmap.
- **Digital Student ID Card**: Printable ID card with enrolled photo, student metadata, and a QR code generated via `qrcodejs`.

### 2. Faculty Portal
- **Admin-Provisioned Access**: Faculty accounts can only be created by an Administrator (`users/{uid}` with `role: "faculty"`).
- **Live Timetable-Locked Attendance Sessions**: Starts a timed lecture window (up to 15 minutes, capped at the scheduled end time) in `live_sessions/{sessionId}` **only** on the schedule's configured day of the week and between its start and end times, with a cryptographically random 6-digit PIN (`crypto.getRandomValues`) stored separately in `session_pins/{sessionId}` so students cannot read it.
- **Live Check-In Roster & Overrides**: Streams real-time check-ins for the active session and allows manual status overrides (`Present`, `Late`, `On-Duty (OD)`, `Absent`).

### 3. Admin Console
- **Role-Based Administration**: Admin accounts are provisioned in Firebase Console (`users/{uid}` with `role: "admin"`).
- **Real-Time Analytics & Audit Logs**: Live attendance logs, 6-day attendance rate line chart, department distribution doughnut chart, and `<75%` defaulters table calculated from conducted `live_sessions` and `attendance` records.
- **Student & Faculty Directory**: Enroll students (name, USN, email, department, semester, section, and Face ID photo without setting student passwords — students set their own password via Activate Account), create faculty accounts with initial passwords (via secondary Firebase Auth instance so the admin session stays active), search/remove records, and reset/replace locked Face IDs.
- **Timetable & Classroom Geofence Calibration**: Assign `class_schedules` strictly to registered faculty members (`#schedFacultySelect`), search/filter schedules by faculty or keyword for cleanup, and configure classroom latitude, longitude, radius, and max allowed GPS accuracy (`settings/classroom_config`) by typing coordinates, clicking on the interactive Leaflet map, or clicking **Calibrate to My GPS**.
- **PDF & CSV Export**: Export attendance records using `jsPDF` (`jspdf-autotable`) and CSV download.

---

## Technology Stack

| Layer | Technologies Used |
| :--- | :--- |
| **Frontend** | Semantic HTML5, Vanilla CSS3, Vanilla ES6+ JavaScript Modules |
| **Face Biometrics** | `@vladmandic/face-api` (`tinyFaceDetector`, `faceLandmark68Net`, `faceRecognitionNet`) |
| **Maps & Charts** | `Leaflet.js` (OpenStreetMap), `Chart.js` |
| **Exports & ID QR** | `jsPDF`, `jspdf-autotable`, `qrcodejs` |
| **Backend & Auth** | Firebase Authentication, Cloud Firestore, Firestore Security Rules |
| **PWA & Dev Server** | `manifest.json`, `sw.js` (asset caching), Python `http.server` (`server.py`) |

---

## Setup & Running Locally

### 1. Firebase Setup
1. Create your Admin user in **Firebase Console → Authentication → Users** and copy the user's **UID**.
2. In **Firestore Database → `users` collection**, create a document with ID `<UID>` and fields:
   - `uid`: `"<UID>"`
   - `email`: `"<admin email>"`
   - `role`: `"admin"`
3. Deploy Firestore rules:
   ```bash
   firebase deploy --only firestore:rules
   ```

### 2. Run Locally
```bash
python server.py
```
or
```bash
npx serve -s . -l 8080
```
Open `http://localhost:8080` in your browser.

---

## Project Structure

```text
smart_attendance/
├── assets/                 # App logo (logo.png) and favicon (favicon.svg)
├── css/
│   └── style.css           # Application stylesheet (dark & light themes)
├── js/
│   ├── app.js              # Event wiring and view routing
│   ├── auth.js             # Firebase Auth, users/{uid} role checks, admin faculty creation
│   ├── student.js          # Student dashboard, blink/face verification, GPS check, analytics
│   ├── faculty.js          # Faculty live sessions, separate session PINs, live roster overrides
│   ├── admin.js            # Admin console, charts, defaulters, student/faculty/schedule CRUD
│   ├── firebase-config.js  # Firebase SDK initialization (primary + admin helper Auth)
│   └── utils.js            # HTML escaping (XSS protection) and image URL validation
├── index.html              # Single-page application HTML
├── firestore.rules         # Role-based Firestore security rules & session PIN verification
├── firebase.json           # Firebase Hosting & Firestore rules configuration
├── manifest.json           # PWA manifest
├── sw.js                   # Service worker for static asset caching
├── server.py               # Local HTTP development server
├── package.json            # Scripts & project metadata
└── README.md               # Documentation
```

---

## Security Architecture
- **Database-Enforced Roles (`users/{uid}`)**: Roles (`admin`, `faculty`, `student`) are read from `users/{uid}` and enforced on every Firestore read/write in `firestore.rules` (no email-pattern guessing or `localStorage` role trust).
- **Protected Session PINs**: Session PINs are written to `session_pins/{sessionId}`, which students cannot query or read; Firestore rules validate `request.resource.data.sessionPin == pinDoc.data.pin` on attendance creation.
- **Server-Validated Check-In Rules**: Firestore security rules enforce server timestamp (`date == request.time`), allowed `Present`/`Late` status window (`<= startTime + 6m` for `Present`), allowed field keys (`hasOnly`), deterministic document ID `{sessionId}_{uid}`, and session PIN equality against `session_pins/{sessionId}`.
- **XSS Mitigation**: All user-supplied and database-sourced values rendered via `innerHTML` are sanitized with `escapeHtml` / `safeImageUrl`.

---

## Limitations
- **Client-Side Biometric & GPS Execution**: Face matching (`face-api.js`) and geolocation checks run in the user's browser rather than on a trusted backend server (such as Cloud Functions). A technical attacker using modified client code or mocked browser GPS could spoof biometric scores or coordinates if they also possess the active 6-digit session PIN. Rate limiting for wrong PIN guesses via App Check or Cloud Functions is left as future work.
- **Presentation Attack Resistance**: The 6-point Eye Aspect Ratio (EAR) blink check blocks static printed photos, but a pre-recorded video of the enrolled student blinking could still pass liveness because there is no challenge-response depth/3D sensor check.
- **Browser & Hardware Dependencies**: Requires HTTPS (or `localhost`) for webcam and Geolocation API access, plus internet access to load `@vladmandic/face-api` models from CDN and sync with Cloud Firestore (there is no offline attendance submission queue).
- **Indoor GPS Accuracy**: GPS accuracy indoors or in multi-story buildings can exceed the 150m accuracy threshold or drift outside the classroom radius, causing legitimate indoor check-ins to be blocked unless the classroom radius is sized appropriately.
- **Client-Side Admin Faculty Creation**: Creating a faculty account via the secondary Firebase Auth instance works from the browser, but deleting a faculty profile from Firestore does not delete their underlying Firebase Authentication user (which requires the Firebase Admin SDK on a backend).
