import { createHash, randomUUID, randomBytes, timingSafeEqual } from "node:crypto";

export const API_KEY_PREFIX = "muse_";

export function newId() {
  return randomUUID();
}

export function nowIso() {
  return new Date().toISOString();
}

export function isoPlusSeconds(seconds) {
  return new Date(Date.now() + seconds * 1000).toISOString();
}

export function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function generateApiKey() {
  return `${API_KEY_PREFIX}${randomBytes(24).toString("hex")}`;
}

export function safeEqual(a, b) {
  const ab = Buffer.from(String(a), "utf8");
  const bb = Buffer.from(String(b), "utf8");
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

export function boundedString(value, maximum) {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  if (!normalized || normalized.length > maximum) return null;
  return normalized;
}

export function clampLimit(raw, fallback = 50, max = 100) {
  const parsed = Number.parseInt(raw ?? "", 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(1, parsed));
}

export function jsonParse(value, fallback) {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "object") return value;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

/** Redact anything that looks like a credential before it reaches a log line. */
export function redact(text) {
  return String(text)
    .replace(/muse_[a-f0-9]{16,}/gi, "muse_***")
    .replace(/(key|token|secret|password)=([^&\s]+)/gi, "$1=***");
}
