// ============================================================
// SHARED SECURITY & SANITIZATION UTILITIES
// ============================================================

/**
 * Escapes HTML special characters to prevent XSS when inserting
 * user-controlled or database strings into innerHTML or HTML strings.
 */
export function escapeHtml(value) {
  if (value === null || value === undefined) return "";
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Validates image URLs (allows only safe data:image/* base64 or https:// URLs).
 */
export function safeImageUrl(url) {
  if (typeof url !== "string") return "";
  const trimmed = url.trim();
  if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,[a-zA-Z0-9+/=]+$/i.test(trimmed)) {
    return trimmed;
  }
  if (/^https:\/\/[^\s"'<>]+$/i.test(trimmed)) {
    return trimmed;
  }
  return "";
}

const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/**
 * Parses "09:00 AM", "11:50 PM", "14:30", or "11:00" into minutes since midnight (0-1439).
 * Returns null if invalid.
 */
export function parseTimeToMinutes(timeStr) {
  if (typeof timeStr !== "string") return null;
  const cleaned = timeStr.trim().toUpperCase().replace(/\s+/g, " ");
  const m = cleaned.match(/^(\d{1,2})(?::(\d{2}))?\s*(AM|PM)?$/);
  if (!m) return null;

  let hours = parseInt(m[1], 10);
  const mins = m[2] !== undefined ? parseInt(m[2], 10) : 0;
  const period = m[3] || "";

  if (isNaN(hours) || isNaN(mins) || mins < 0 || mins > 59) return null;

  if (period) {
    if (hours < 1 || hours > 12) return null;
    if (period === "AM") {
      if (hours === 12) hours = 0;
    } else {
      if (hours !== 12) hours += 12;
    }
  } else if (hours < 0 || hours > 23) {
    return null;
  }

  return hours * 60 + mins;
}

/**
 * Checks whether `now` falls on `scheduleDay` and between `startTimeStr` and `endTimeStr`.
 */
export function isWithinScheduledWindow(scheduleDay, startTimeStr, endTimeStr, now = new Date()) {
  const currentDay = WEEKDAY_NAMES[now.getDay()];
  const normalizedDay = (scheduleDay || "").trim();

  if (normalizedDay && normalizedDay.toLowerCase() !== "all days" && normalizedDay.toLowerCase() !== currentDay.toLowerCase()) {
    const currentClock = now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    return {
      allowed: false,
      reason: `Scheduled for ${normalizedDay} (${startTimeStr || "?"} - ${endTimeStr || "?"}). Today is ${currentDay} (${currentClock}).`
    };
  }

  const startMins = parseTimeToMinutes(startTimeStr);
  const endMins = parseTimeToMinutes(endTimeStr);
  if (startMins === null || endMins === null || endMins <= startMins) {
    return {
      allowed: false,
      reason: `Invalid timetable time range (${startTimeStr || "?"} - ${endTimeStr || "?"}). Contact Admin.`
    };
  }

  const nowMins = now.getHours() * 60 + now.getMinutes();
  if (nowMins < startMins || nowMins > endMins) {
    const currentClock = now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    return {
      allowed: false,
      reason: `Allowed only on ${normalizedDay || currentDay} between ${startTimeStr} and ${endTimeStr}. Current time is ${currentClock}.`
    };
  }

  const windowEnd = new Date(now.getTime());
  windowEnd.setHours(Math.floor(endMins / 60), endMins % 60, 59, 999);
  return {
    allowed: true,
    windowEndMillis: windowEnd.getTime(),
    reason: ""
  };
}
