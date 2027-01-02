import { getDeviceFingerprint } from "./deviceFingerprint";
import { clearWorkspaceClientState } from "./chatSessionStorage";

export { clearWorkspaceClientState } from "./chatSessionStorage";
import type { AppLocale } from "./locale";
import { resolveAppLocale } from "./locale";

const PRODUCTION_API_URL = "https://unkind-till-scanning.ngrok-free.dev";

function normalizeApiBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

function getConfiguredApiBaseUrl(): string {
  return normalizeApiBaseUrl(import.meta.env.VITE_API_URL || PRODUCTION_API_URL);
}

/**
 * Resolve the API base URL from VITE_API_URL, falling back to the ngrok
 * production backend when the env var is not set. Requests target the ngrok
 * backend directly via the full absolute URL.
 */
export function getApiBaseUrl(): string {
  return getConfiguredApiBaseUrl();
}

export function buildApiUrl(path: string): string {
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const base = getApiBaseUrl();
  return base ? `${base}${normalizedPath}` : normalizedPath;
}

export const NGROK_SKIP_WARNING_HEADER = "ngrok-skip-browser-warning";

function isBackendApiRequest(input: RequestInfo | URL): boolean {
  const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  try {
    const base = typeof window !== "undefined" ? window.location.href : "http://localhost";
    return new URL(raw, base).origin === new URL(getApiBaseUrl()).origin;
  } catch {
    return false;
  }
}

export const API_BASE = getApiBaseUrl();


export const DOCUMENTS_API = buildApiUrl("/api/documents");
export const FOLDERS_API = buildApiUrl("/api/folders");

export const FOLDER_EMPTY_MESSAGE = "No information found in this folder.";

export const STORAGE_LIMIT_MESSAGE =
  "Upload blocked: The company storage quota limit has been exceeded. Please upgrade your plan.";

export const USER_STORAGE_LIMIT_MESSAGE =
  "Upload blocked: Your personal storage quota has been exceeded. Contact your administrator.";

export type PlanMode = "premium" | "free_trial";
export const PLAN_MODE_STORAGE_KEY = "priva_plan_mode";
export const TRIAL_LIMIT_MESSAGE = "Free Trial daily question limit reached (5 per 24 hours).";
export const QUESTION_QUOTA_EXCEEDED_MESSAGE =
  "لقد استهلكت كامل حصتك من الأسئلة لهذا الشهر. يرجى ترقية الباقة.";
export const TRIAL_STORAGE_MESSAGE = "Free Trial storage quota exceeded (5MB max).";

export const DEFAULT_TRIAL_STORAGE_LIMIT_BYTES = 5 * 1024 * 1024;

export const STORAGE_QUOTA_EXCEEDED_AR =
  "خطأ: حجم الملف يتجاوز المساحة المتبقية المتاحة لحسابك (الحد الأقصى 5 ميجابايت)";

export const STORAGE_QUOTA_EXCEEDED_EN =
  "Error: File size exceeds the remaining storage quota for your account (Max 5MB)";

export function getStorageQuotaExceededMessage(locale?: AppLocale): string {
  const activeLocale = locale ?? resolveAppLocale();
  return activeLocale === "ar" ? STORAGE_QUOTA_EXCEEDED_AR : STORAGE_QUOTA_EXCEEDED_EN;
}

const STORAGE_LIMIT_ERROR_CODES = new Set([
  "STORAGE_LIMIT_REACHED",
  "USER_STORAGE_LIMIT_REACHED",
  "TRIAL_STORAGE_EXCEEDED",
]);

export interface StorageQuotaSnapshot {
  usedBytes: number;
  limitBytes: number;
}

export function wouldExceedStorageQuota(
  usedBytes: number,
  limitBytes: number,
  fileSizeBytes: number,
): boolean {
  if (!Number.isFinite(fileSizeBytes) || fileSizeBytes <= 0) return false;
  if (!Number.isFinite(limitBytes) || limitBytes <= 0) return false;
  return usedBytes + fileSizeBytes > limitBytes;
}

export function isStorageLimitErrorCode(code?: string | null): boolean {
  return Boolean(code && STORAGE_LIMIT_ERROR_CODES.has(code));
}

export function isStorageLimitHttpStatus(status: number): boolean {
  return status === 400 || status === 413 || status === 507;
}

export function isStorageLimitApiPayload(parsed: {
  error?: string;
  code?: string;
  message?: string;
}): boolean {
  if (isStorageLimitErrorCode(parsed.error) || isStorageLimitErrorCode(parsed.code)) {
    return true;
  }
  const combined =
    `${parsed.error ?? ""} ${parsed.code ?? ""} ${parsed.message ?? ""}`.toLowerCase();
  return (
    combined.includes("storage") ||
    combined.includes("quota") ||
    combined.includes("limit exceeded") ||
    combined.includes("trial_storage")
  );
}

export function resolveStorageLimitMessage(
  parsed: { error?: string; code?: string; message?: string },
  locale?: AppLocale,
): string {
  if (parsed.message?.trim()) return parsed.message.trim();
  const code = parsed.error || parsed.code;
  if (code === "USER_STORAGE_LIMIT_REACHED") return USER_STORAGE_LIMIT_MESSAGE;
  if (code === "TRIAL_STORAGE_EXCEEDED") return TRIAL_STORAGE_MESSAGE;
  if (code === "STORAGE_LIMIT_REACHED") return STORAGE_LIMIT_MESSAGE;
  return getStorageQuotaExceededMessage(locale);
}

export function createStorageLimitError(
  parsed: { error?: string; code?: string; message?: string },
  locale?: AppLocale,
): Error {
  const code = parsed.error || parsed.code || "STORAGE_LIMIT_REACHED";
  const err = new Error(resolveStorageLimitMessage(parsed, locale));
  (err as Error & { code?: string }).code = code;
  return err;
}

export function resolveUploadErrorMessage(err: unknown, locale?: AppLocale): string {
  const quotaMessage = getStorageQuotaExceededMessage(locale);
  const uploadFailedMessage =
    locale === "ar" ? "فشل الرفع. يرجى المحاولة مرة أخرى." : "Upload failed. Please try again.";

  if (!(err instanceof Error)) return uploadFailedMessage;
  const errCode = (err as Error & { code?: string }).code;
  if (errCode !== undefined && isStorageLimitErrorCode(errCode)) {
    if (err.message.trim() === STORAGE_QUOTA_EXCEEDED_AR && locale === "en") {
      return STORAGE_QUOTA_EXCEEDED_EN;
    }
    if (err.message.trim() === STORAGE_QUOTA_EXCEEDED_EN && locale === "ar") {
      return STORAGE_QUOTA_EXCEEDED_AR;
    }
    return err.message.trim() || quotaMessage;
  }
  if (err.message.trim()) return err.message.trim();
  return uploadFailedMessage;
}

export type QuestionUsageSnapshot = {
  used: number;
  limit: number;
  remaining: number;
  /** Storage used (bytes), when reported by `/api/documents/storage`. */
  storageUsedBytes?: number;
  /** Storage limit (bytes), when reported by `/api/documents/storage`. */
  storageLimitBytes?: number;
  /** True when the storage quota is unlimited. */
  storageUnlimited?: boolean;
};

export async function fetchQuestionUsageSnapshot({
  token,
  planMode,
}: {
  token: string;
  planMode: PlanMode;
}): Promise<QuestionUsageSnapshot | null> {
  if (planMode === "free_trial" || token === "trial_guest") {
    return null;
  }

  try {
    const headers = await buildClientHeaders({ token, planMode });
    const res = await fetchWithRetry(
      buildApiUrl("/api/storage/quota"),
      { headers },
      { notify: false },
    );
    if (!res.ok) return null;
    const data = (await res.json()) as Record<string, unknown>;

    // Storage usage may be reported in bytes or megabytes; map both safely.
    const usedBytesRaw =
      data.used_bytes ?? data.usedBytes ?? data.storage_used_bytes;
    const limitBytesRaw =
      data.limit_bytes ?? data.limitBytes ?? data.storage_limit_bytes;
    const usedMbRaw = data.used_mb ?? data.usedMb ?? data.storage_used_mb;
    const limitMbRaw = data.limit_mb ?? data.limitMb ?? data.storage_limit_mb;

    // Prefer exact byte fields. The backend also returns rounded MB fields
    // (`used_mb`) which hide small usage such as 70.8 KB.
    const storageUsedBytes =
      usedBytesRaw != null
        ? toFiniteNumber(usedBytesRaw, 0)
        : toFiniteNumber(usedMbRaw, 0) * 1024 * 1024;
    let storageLimitBytes =
      limitBytesRaw != null
        ? toFiniteNumber(limitBytesRaw, 0)
        : toFiniteNumber(limitMbRaw, 0) * 1024 * 1024;

    // Only an explicit backend `unlimited: true` marks storage as unlimited.
    // A null limit still means "no cap" for byte math, but is not reported as
    // an unlimited plan.
    const explicitUnlimited = data.unlimited === true;
    const noCap =
      explicitUnlimited ||
      limitBytesRaw === null ||
      limitMbRaw === null;
    if (noCap) storageLimitBytes = 0;

    const limit = Number(
      data.questions_limit ?? data.monthly_question_limit,
    );
    const used = Number(
      data.questions_used ?? data.current_month_question_count,
    );
    const resolvedLimit = Number.isFinite(limit) ? limit : 0;
    const resolvedUsed = Number.isFinite(used) ? used : 0;
    return {
      used: resolvedUsed,
      limit: resolvedLimit,
      remaining: Math.max(
        0,
        Number(data.remaining_questions) ||
          Math.max(0, resolvedLimit - resolvedUsed),
      ),
      storageUsedBytes,
      storageLimitBytes,
      storageUnlimited: explicitUnlimited,
    };
  } catch {
    return null;
  }
}

export async function fetchStorageQuotaSnapshot({
  token,
  planMode,
  cached,
}: {
  token: string;
  planMode: PlanMode;
  cached?: StorageQuotaSnapshot | null;
}): Promise<StorageQuotaSnapshot | null> {
  if (cached && cached.limitBytes > 0) return cached;

  if (planMode !== "free_trial" && token !== "trial_guest") {
    return null;
  }

  try {
    const status = await fetchTrialStatus({ token, planMode });
    const trial = status?.trial;
    if (!trial || typeof trial !== "object") {
      return {
        usedBytes: 0,
        limitBytes: DEFAULT_TRIAL_STORAGE_LIMIT_BYTES,
      };
    }
    return {
      usedBytes: Number(trial.storage_used_bytes) || 0,
      limitBytes: Number(trial.storage_limit_bytes) || DEFAULT_TRIAL_STORAGE_LIMIT_BYTES,
    };
  } catch {
    return {
      usedBytes: 0,
      limitBytes: DEFAULT_TRIAL_STORAGE_LIMIT_BYTES,
    };
  }
}

function canUseWebStorage(): boolean {
  return typeof window !== "undefined";
}

export function parseApiErrorPayload(raw: string): {
  error?: string;
  code?: string;
  message?: string;
} {
  if (!raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return {
      error: typeof parsed.error === "string" ? parsed.error : undefined,
      code: typeof parsed.code === "string" ? parsed.code : undefined,
      message: typeof parsed.message === "string" ? parsed.message : undefined,
    };
  } catch {
    return { message: raw };
  }
}

export function loadPlanMode(): PlanMode {
  if (!canUseWebStorage()) {
    return "free_trial";
  }
  const raw = localStorage.getItem(PLAN_MODE_STORAGE_KEY);
  return raw === "free_trial" ? "free_trial" : "premium";
}

export function persistPlanMode(mode: PlanMode): void {
  if (!canUseWebStorage()) return;
  localStorage.setItem(PLAN_MODE_STORAGE_KEY, mode);
}

export async function buildClientHeaders({
  token: explicitToken,
  planMode = "premium",
  contentType = null,
  accept = null,
  adminToken = null,
}: {
  token?: string | null;
  planMode?: PlanMode;
  contentType?: string | null;
  accept?: string | null;
  adminToken?: string | null;
} = {}): Promise<Record<string, string>> {
  const headers: Record<string, string> = {};
  headers[NGROK_SKIP_WARNING_HEADER] = "true";
  if (contentType) headers["Content-Type"] = contentType;
  if (accept) headers.Accept = accept;
  const resolvedToken = explicitToken === null ? null : (explicitToken ?? getBearerAccessToken());
  const fingerprint = await getDeviceFingerprint();
  headers["x-device-fingerprint"] = fingerprint;
  if (adminToken) {
    // Admin Mode uses only the admin credential; never send the trial identity.
    headers.Authorization = `Bearer ${adminToken}`;
    headers["x-admin-token"] = adminToken;
    headers["x-plan-mode"] = "premium";
  } else {
    if (resolvedToken) headers.Authorization = `Bearer ${resolvedToken}`;
    const effectivePlanMode: PlanMode = resolvedToken === "trial_guest" ? "free_trial" : planMode;
    headers["x-plan-mode"] = effectivePlanMode;
  }
  return headers;
}

export interface TrialStatusPayload {
  is_trial_mode: boolean;
  fingerprint_hash: string | null;
  trial: {
    request_count: number;
    request_limit: number;
    remaining_requests: number;
    storage_used_bytes: number;
    storage_limit_bytes: number;
    storage_remaining_bytes: number;
    first_request_at: string | null;
    window_reset_at: string | null;
  };
}

export async function fetchTrialStatus({
  token = null,
  planMode = "premium",
}: {
  token?: string | null;
  planMode?: PlanMode;
} = {}): Promise<TrialStatusPayload> {
  const headers = await buildClientHeaders({ token, planMode });
  const res = await fetchWithRetry(buildApiUrl("/api/trial/status"), { headers });
  const body = (await res.json().catch(() => ({}))) as TrialStatusPayload;
  if (!res.ok) {
    throw new Error("Failed to load trial status.");
  }
  return body;
}

export interface TrialQuotaPayload {
  email: string;
  queries_used: number;
  queries_limit: number;
  storage_used_bytes: number;
  storage_limit_bytes: number;
  plan?: string;
  unlimited?: boolean;
}

export async function sendTrialOtp(
  email: string,
): Promise<{ message?: string; error?: string; retry_after?: number; retry_after_seconds?: number }> {
  const normalizedEmail = email.trim().toLowerCase();
  if (!normalizedEmail || !normalizedEmail.includes("@")) {
    throw new Error("A valid email address is required.");
  }
  const headers = await buildClientHeaders({ token: null, contentType: "application/json" });
  const res = await fetchWithRetry(
    buildApiUrl("/api/auth/send-otp"),
    {
      method: "POST",
      headers,
      body: JSON.stringify({ email: normalizedEmail }),
    },
    { handleUnauthorized: false, attachBearerToken: false },
  );
  const body = (await res.json().catch(() => ({}))) as {
    message?: string;
    error?: string;
    retry_after?: number;
    retry_after_seconds?: number;
  };
  if (!res.ok) {
    throw new Error(body.message || body.error || `Failed to send OTP (${res.status})`);
  }
  return body;
}

export interface TrialOtpVerifyPayload {
  token?: string;
  access_token?: string;
  jwt?: string;
  error?: string;
  message?: string;
  email?: string;
  company_id?: string;
  token_type?: string;
  expires_at?: string | null;
  refresh_token?: string;
  trusted_device_token?: string;
  trusted_device_expires_at?: string | null;
  trusted_until?: string | null;
  [key: string]: unknown;
}

export async function verifyTrialOtp(
  email: string,
  otp: string,
): Promise<TrialOtpVerifyPayload> {
  const normalizedEmail = email.trim().toLowerCase();
  const normalizedOtp = otp.trim();
  if (!normalizedEmail || !normalizedEmail.includes("@") || !/^\d{6}$/.test(normalizedOtp)) {
    throw new Error("A valid email and 6-digit code are required.");
  }
  const headers = await buildClientHeaders({ token: null, contentType: "application/json" });
  const res = await fetchWithRetry(
    buildApiUrl("/api/auth/verify-otp"),
    {
      method: "POST",
      headers,
      body: JSON.stringify({ email: normalizedEmail, otp: normalizedOtp }),
    },
    { handleUnauthorized: false, attachBearerToken: false },
  );
  const body = (await res.json().catch(() => ({}))) as TrialOtpVerifyPayload;
  if (!res.ok) {
    throw new Error(body.message || body.error || `OTP verification failed (${res.status})`);
  }
  // Persist only the dedicated trusted-device record; priva_verified_emails
  // remains display metadata written separately by the modal.
  const verifiedEmail = readString(body.email, normalizedEmail) || normalizedEmail;
  await persistTrustedDeviceFromAuthPayload(body, verifiedEmail);
  return body;
}

function toFiniteNumber(value: unknown, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/**
 * Reads the free-trial usage counters.
 *
 * `/api/trial/quota` responds with the trial-status envelope
 * (`{ is_trial_mode, fingerprint_hash, trial: { request_count, request_limit,
 * storage_used_bytes, storage_limit_bytes, ... } }`), so the values have to be
 * unwrapped from `trial`. A flat `{ queries_used, queries_limit, ... }` shape is
 * still accepted for backwards compatibility.
 */
function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Finds admin/unlimited flags at any nesting level of the quota response.
 * The backend may return them at the top level, under `trial`, or inside a
 * nested `quota`/`limits` object.
 */
function hasAdminUnlimitedFlag(value: unknown, depth = 0): boolean {
  if (depth > 4 || !value || typeof value !== "object") return false;
  if (Array.isArray(value)) {
    return value.some((item) => hasAdminUnlimitedFlag(item, depth + 1));
  }
  const record = value as Record<string, unknown>;
  if (typeof record.plan === "string" && record.plan.toLowerCase() === "admin") {
    return true;
  }
  if (
    record.unlimited === true ||
    record.is_admin === true ||
    record.admin_mode === true ||
    record.adminMode === true
  ) {
    return true;
  }
  return Object.values(record).some((child) => hasAdminUnlimitedFlag(child, depth + 1));
}

export async function fetchTrialQuota(token: string): Promise<TrialQuotaPayload> {
  const headers = await buildClientHeaders({ token, planMode: "free_trial" });
  const res = await fetchWithRetry(buildApiUrl("/api/trial/quota"), { headers });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new Error("Failed to load trial quota.");
  }

  const trial = asRecord(body.trial) ?? {};
  const containers = [
    body,
    trial,
    asRecord(body.quota),
    asRecord(body.data),
    asRecord(body.usage),
    asRecord(body.limits),
  ].filter((item): item is Record<string, unknown> => item !== null);

  const pick = (keys: string[], nestedKey?: string): unknown => {
    for (const container of containers) {
      for (const key of keys) {
        const value = container[key];
        if (value !== undefined && value !== null) return value;
      }
      if (nestedKey) {
        const nested = asRecord(container[nestedKey]);
        if (nested) {
          for (const key of keys) {
            const value = nested[key];
            if (value !== undefined && value !== null) return value;
          }
        }
      }
    }
    return undefined;
  };

  const queriesLimit = toFiniteNumber(pick(["queries_limit", "request_limit", "limit"], "queries"), 5);
  const storageLimitBytes = toFiniteNumber(
    pick(["storage_limit_bytes", "limit_bytes"], "storage"),
    DEFAULT_TRIAL_STORAGE_LIMIT_BYTES,
  );
  const hugeSentinel = Number.MAX_SAFE_INTEGER;
  const unlimitedFlag = hasAdminUnlimitedFlag(body);
  const sentinelUnlimited = queriesLimit >= hugeSentinel || storageLimitBytes >= hugeSentinel;
  const planValue = pick(["plan"]);

  return {
    email: typeof body.email === "string" ? body.email : "",
    queries_used: toFiniteNumber(pick(["queries_used", "request_count", "used"], "queries"), 0),
    queries_limit: queriesLimit,
    storage_used_bytes: toFiniteNumber(
      pick(["storage_used_bytes", "used_bytes"], "storage"),
      0,
    ),
    storage_limit_bytes: storageLimitBytes,
    plan: typeof planValue === "string" ? planValue : undefined,
    unlimited: unlimitedFlag || sentinelUnlimited,
  };
}

export const ADMIN_TOKEN_STORAGE_KEY = "priva_admin_token";

export function loadAdminToken(): string | null {
  if (!canUseWebStorage()) return null;
  const token = localStorage.getItem(ADMIN_TOKEN_STORAGE_KEY);
  return token ? token : null;
}

export function persistAdminToken(token: string): void {
  if (!canUseWebStorage()) return;
  localStorage.setItem(ADMIN_TOKEN_STORAGE_KEY, token);
}

export function clearAdminToken(): void {
  if (!canUseWebStorage()) return;
  localStorage.removeItem(ADMIN_TOKEN_STORAGE_KEY);
}

export const TRUSTED_DEVICE_STORAGE_KEY = "priva_trusted_device";
export const TRUSTED_DEVICE_TTL_MS = 72 * 60 * 60 * 1000;

export interface TrustedDeviceState {
  email: string;
  plan: "free_trial";
  /** Refresh/device credential returned by the backend; never stored in verified-email metadata. */
  refreshToken?: string;
  deviceFingerprint?: string;
  issuedAt: number;
  expiresAt: number;
}

function getPayloadRecord(value: unknown): Record<string, unknown> | null {
  const record = asRecord(value);
  if (!record) return null;
  const nested = asRecord(record.data);
  return nested ? { ...record, ...nested } : record;
}

function parseExpiryTimestamp(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    if (value <= 0) return null;
    // Accept Unix seconds or milliseconds.
    return value < 1e12 ? value * 1000 : value;
  }
  if (typeof value === "string" && value.trim()) {
    const trimmed = value.trim();
    if (/^\d+$/.test(trimmed)) {
      return parseExpiryTimestamp(Number(trimmed));
    }
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function extractTrustedDeviceToken(payload: unknown): string {
  const record = getPayloadRecord(payload);
  if (!record) return "";
  const direct = readString(
    record.refresh_token,
    record.refreshToken,
    record.trusted_device_token,
    record.trustedDeviceToken,
    record.device_token,
    record.deviceToken,
    record.trust_token,
    record.trustToken,
  );
  if (direct) return direct;

  const trustedDevice = record.trusted_device;
  if (typeof trustedDevice === "string" && trustedDevice.trim().length > 16) {
    const value = trustedDevice.trim();
    if (value.toLowerCase() !== "true") return value;
  }
  const trustedRecord = asRecord(trustedDevice);
  return trustedRecord
    ? readString(
        trustedRecord.token,
        trustedRecord.refresh_token,
        trustedRecord.refreshToken,
        trustedRecord.device_token,
      )
    : "";
}

function extractTrustedDeviceExpiry(payload: unknown, now = Date.now()): number {
  const record = getPayloadRecord(payload) ?? {};
  const candidates = [
    record.trusted_device_expires_at,
    record.trustedDeviceExpiresAt,
    record.trusted_until,
    record.trustedUntil,
    record.device_trust_expires_at,
    record.deviceTrustExpiresAt,
    record.refresh_token_expires_at,
    record.refreshTokenExpiresAt,
    record.refresh_expires_at,
    record.refreshExpiresAt,
  ];
  for (const candidate of candidates) {
    const parsed = parseExpiryTimestamp(candidate);
    if (parsed && parsed > now) {
      return Math.min(parsed, now + TRUSTED_DEVICE_TTL_MS);
    }
  }
  return now + TRUSTED_DEVICE_TTL_MS;
}

export function loadTrustedDeviceState(): TrustedDeviceState | null {
  if (!canUseWebStorage()) return null;
  try {
    const raw = localStorage.getItem(TRUSTED_DEVICE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<TrustedDeviceState> | null;
    if (!parsed || typeof parsed !== "object") {
      clearTrustedDeviceState();
      return null;
    }
    const email = typeof parsed.email === "string" ? parsed.email.trim().toLowerCase() : "";
    const issuedAt = typeof parsed.issuedAt === "number" ? parsed.issuedAt : 0;
    const expiresAt = typeof parsed.expiresAt === "number" ? parsed.expiresAt : 0;
    if (
      !email ||
      parsed.plan !== "free_trial" ||
      !Number.isFinite(expiresAt) ||
      expiresAt <= Date.now() ||
      expiresAt - issuedAt > TRUSTED_DEVICE_TTL_MS + 60_000
    ) {
      clearTrustedDeviceState();
      return null;
    }
    return {
      email,
      plan: "free_trial",
      issuedAt,
      expiresAt,
      refreshToken:
        typeof parsed.refreshToken === "string" && parsed.refreshToken.trim()
          ? parsed.refreshToken.trim()
          : undefined,
      deviceFingerprint:
        typeof parsed.deviceFingerprint === "string" && parsed.deviceFingerprint.trim()
          ? parsed.deviceFingerprint.trim()
          : undefined,
    };
  } catch {
    clearTrustedDeviceState();
    return null;
  }
}

export function hasUsableTrustedDeviceState(): boolean {
  return loadTrustedDeviceState() !== null;
}

export function hasTrustedDeviceRestoreCandidate(): boolean {
  if (loadTrustedDeviceState() !== null) return true;
  const trialEmail = loadTrialEmail().trim();
  return Boolean(trialEmail && trialEmail.includes("@"));
}

export function clearTrustedDeviceState(): void {
  if (!canUseWebStorage()) return;
  localStorage.removeItem(TRUSTED_DEVICE_STORAGE_KEY);
}

async function persistTrustedDeviceFromAuthPayload(
  payload: unknown,
  emailOverride?: string,
  deviceFingerprintOverride?: string,
): Promise<TrustedDeviceState | null> {
  if (!canUseWebStorage()) return null;
  const record = getPayloadRecord(payload) ?? {};
  const email =
    readString(record.email, emailOverride).trim().toLowerCase() ||
    String(emailOverride || "").trim().toLowerCase();
  if (!email) return null;

  const now = Date.now();
  const expiresAt = extractTrustedDeviceExpiry(payload, now);
  if (expiresAt <= now) {
    clearTrustedDeviceState();
    return null;
  }
  const refreshToken = extractTrustedDeviceToken(payload) || undefined;
  const deviceFingerprint =
    deviceFingerprintOverride ||
    (await getDeviceFingerprint().catch(() => "")) ||
    undefined;

  const state: TrustedDeviceState = {
    email,
    plan: "free_trial",
    issuedAt: now,
    expiresAt,
    ...(refreshToken ? { refreshToken } : {}),
    ...(deviceFingerprint ? { deviceFingerprint } : {}),
  };
  localStorage.setItem(TRUSTED_DEVICE_STORAGE_KEY, JSON.stringify(state));
  return state;
}

function isTrialRefreshPayload(payload: unknown, token: string): boolean {
  const record = getPayloadRecord(payload) ?? {};
  const claims = decodeJwtPayload(token);

  if (record.admin === true || record.is_admin === true || record.isAdmin === true) {
    return false;
  }
  if (record.is_super_admin === true || record.isSuperAdmin === true) return false;

  const role = readString(
    record.role,
    record.user_role,
    record.userRole,
    claims.role,
    claims.user_role,
    claims.userRole,
  ).toLowerCase();
  if (
    role &&
    ["admin", "administrator", "super_admin", "superadmin", "super-admin", "owner"].includes(role)
  ) {
    return false;
  }

  const plan = readString(
    record.plan,
    record.plan_mode,
    record.planMode,
    claims.plan,
    claims.plan_mode,
    claims.planMode,
  ).toLowerCase();
  if (plan && !["free_trial", "free-trial", "trial"].includes(plan)) {
    return false;
  }

  const tokenType = readString(
    record.token_type,
    record.tokenType,
    claims.token_type,
    claims.tokenType,
  ).toLowerCase();
  if (
    tokenType &&
    ["admin", "administrator", "super_admin", "superadmin", "workspace", "premium"].includes(
      tokenType,
    )
  ) {
    return false;
  }
  if (claims.is_trial === false || claims.isTrial === false) return false;
  if (claims.is_admin === true || claims.isAdmin === true) return false;
  if (claims.is_super_admin === true || claims.isSuperAdmin === true) return false;

  return true;
}

function isTrustedDeviceCheckPositive(payload: unknown, email: string): boolean {
  const rawRecord = getPayloadRecord(payload);
  if (!rawRecord) return false;
  const deviceRecord = asRecord(rawRecord.trusted_device);
  const record = deviceRecord ? { ...rawRecord, ...deviceRecord } : rawRecord;
  if (!isTrialRefreshPayload(record, "")) return false;

  const responseEmail = readString(record.email).trim().toLowerCase();
  if (responseEmail && responseEmail !== email.toLowerCase()) return false;

  const explicitFalseKeys = [
    "trusted",
    "valid",
    "device_trusted",
    "deviceTrusted",
    "is_trusted",
    "isTrusted",
    "authenticated",
    "session_valid",
    "sessionValid",
  ];
  for (const key of explicitFalseKeys) {
    if (record[key] === false) return false;
  }

  const status = readString(record.status, record.state).toLowerCase();
  if (["trusted", "valid", "active", "authenticated"].includes(status)) return true;
  if (record.trusted_device === true) return true;
  for (const key of explicitFalseKeys) {
    if (record[key] === true) return true;
  }
  if (record.success === true || record.ok === true) {
    return Boolean(
      record.email ||
        record.expires_at ||
        record.trusted_device_expires_at ||
        record.trusted_until,
    );
  }
  return false;
}

let trustedRefreshInFlight: Promise<AuthSession | null> | null = null;

/**
 * Restore a valid 72-hour trusted free-trial device session without an OTP:
 * GET /api/auth/device-check then POST /api/auth/refresh, both with cookies.
 * Returns null (and keeps the modal fallback available) when expired/revoked.
 */
export function refreshTrustedDeviceSession(options?: {
  email?: string;
}): Promise<AuthSession | null> {
  if (trustedRefreshInFlight) return trustedRefreshInFlight;

  const requestedEmail = options?.email?.trim().toLowerCase() || "";
  const run = async (): Promise<AuthSession | null> => {
    const storedState = loadTrustedDeviceState();
    const email =
      requestedEmail ||
      storedState?.email ||
      loadTrialEmail().trim().toLowerCase();
    if (!email || !email.includes("@")) return null;
    // Keep Admin Mode and workspace/Premium sessions isolated from free-trial trust.
    if (loadAdminToken()) return null;

    const trusted =
      storedState && storedState.email === email ? storedState : null;
    const fingerprint = await getDeviceFingerprint().catch(() => "");
    if (!fingerprint) return null;
    if (trusted?.deviceFingerprint && trusted.deviceFingerprint !== fingerprint) {
      clearTrustedDeviceState();
      return null;
    }

    const headers = await buildClientHeaders({
      token: null,
      planMode: "free_trial",
      contentType: "application/json",
      accept: "application/json",
    });
    const commonFetchOptions = {
      handleUnauthorized: false,
      attachBearerToken: false,
      notify: false,
      maxAttempts: 1,
    } as const;

    const checkParams = new URLSearchParams({
      email,
      device_fingerprint: fingerprint,
    });
    let checkRes: Response;
    try {
      checkRes = await fetchWithRetry(
        buildApiUrl(`/api/auth/device-check?${checkParams.toString()}`),
        {
          method: "GET",
          headers,
          credentials: "include",
        },
        commonFetchOptions,
      );
    } catch {
      return null;
    }

    if (checkRes.status === 400 || checkRes.status === 401 || checkRes.status === 403 || checkRes.status === 404) {
      clearTrustedDeviceState();
      return null;
    }
    if (!checkRes.ok) return null;
    const checkPayload = (await checkRes.json().catch(() => null)) as unknown;
    if (!isTrustedDeviceCheckPositive(checkPayload, email)) {
      clearTrustedDeviceState();
      return null;
    }

    const refreshPayload: Record<string, string> = {
      email,
      device_fingerprint: fingerprint,
    };
    if (trusted?.refreshToken) {
      refreshPayload.refresh_token = trusted.refreshToken;
    }

    let res: Response;
    try {
      res = await fetchWithRetry(
        buildApiUrl("/api/auth/refresh"),
        {
          method: "POST",
          headers,
          body: JSON.stringify(refreshPayload),
          credentials: "include",
        },
        commonFetchOptions,
      );
    } catch {
      return null;
    }

    if (res.status === 400 || res.status === 401 || res.status === 403 || res.status === 404) {
      clearTrustedDeviceState();
      return null;
    }
    if (!res.ok) return null;

    const payload = (await res.json().catch(() => null)) as unknown;
    const record = getPayloadRecord(payload);
    if (!record || record.success === false) return null;

    const token = readString(
      record.access_token,
      record.accessToken,
      record.token,
      record.jwt,
    );
    if (!token || !isTrialRefreshPayload(payload, token)) return null;

    const verifiedEmail =
      readString(record.email, email).trim().toLowerCase() || email;
    const nextRefreshToken =
      extractTrustedDeviceToken(payload) || trusted?.refreshToken || "";
    await persistTrustedDeviceFromAuthPayload(
      {
        ...record,
        email: verifiedEmail,
        ...(nextRefreshToken ? { refresh_token: nextRefreshToken } : {}),
      },
      verifiedEmail,
      fingerprint,
    );
    persistPlanMode("free_trial");
    persistTrialEmail(verifiedEmail);
    const session = persistAccessTokenSession(token, {
      companyId: readString(record.company_id, record.companyId) || "free_trial",
      companyName: "Free Trial",
      username: verifiedEmail.split("@")[0] || verifiedEmail,
    });
    setFaceVerifiedForToken(token);
    return session;
  };

  trustedRefreshInFlight = run().finally(() => {
    trustedRefreshInFlight = null;
  });
  return trustedRefreshInFlight;
}

/**
 * Revoke this browser's trusted-device cookie/session on the backend.
 * Always clears local trust metadata even when the network call fails.
 */
export async function revokeTrustedDeviceSession(options?: {
  email?: string;
}): Promise<boolean> {
  const storedState = loadTrustedDeviceState();
  const email =
    options?.email?.trim().toLowerCase() ||
    storedState?.email ||
    loadTrialEmail().trim().toLowerCase();
  const refreshToken = storedState?.refreshToken || "";
  const fingerprint = await getDeviceFingerprint().catch(() => "");

  const revokePayload: Record<string, string> = {};
  if (email) revokePayload.email = email;
  if (fingerprint) revokePayload.device_fingerprint = fingerprint;
  if (refreshToken) revokePayload.refresh_token = refreshToken;
  if (Object.keys(revokePayload).length === 0) {
    clearTrustedDeviceState();
    return false;
  }

  try {
    const headers = await buildClientHeaders({
      token: null,
      planMode: "free_trial",
      contentType: "application/json",
      accept: "application/json",
    });
    const res = await fetchWithRetry(
      buildApiUrl("/api/auth/device-revoke"),
      {
        method: "POST",
        headers,
        body: JSON.stringify(revokePayload),
        credentials: "include",
      },
      {
        handleUnauthorized: false,
        attachBearerToken: false,
        notify: false,
        maxAttempts: 1,
      },
    );
    return res.ok || res.status === 401 || res.status === 403 || res.status === 404;
  } catch {
    return false;
  } finally {
    clearTrustedDeviceState();
  }
}

export function clearTrialSessionStorage(): void {
  if (!canUseWebStorage()) return;
  clearTokenKeys();
  sessionStorage.removeItem(FACE_VERIFIED_KEY);
  clearTrialEmail();
}

export interface AdminVerifyPayload {
  ok: boolean;
  admin: boolean;
  message?: string;
  error?: string;
  detail?: string;
  token?: string;
  expires_at?: string | null;
}

/**
 * Verify administrator credentials against the backend.
 * POST /api/admin/verify with { username, password }.
 * Returns { ok, admin, message?, token?, expires_at? }.
 * No credentials are stored client-side; the result is held in React state only.
 */
export async function fetchAdminVerify({
  username,
  password,
}: {
  username: string;
  password: string;
}): Promise<AdminVerifyPayload> {
  const normalizedUsername = username.trim();
  if (!normalizedUsername || !password) {
    throw new Error("Username and password are required.");
  }
  const headers = await buildClientHeaders({
    token: null,
    contentType: "application/json",
  });
  const res = await fetchWithRetry(
    buildApiUrl("/api/admin/verify"),
    {
      method: "POST",
      headers,
      body: JSON.stringify({ username: normalizedUsername, password }),
    },
    {
      // Admin credential verification must never clear the active workspace
      // session or redirect away from /chat when the submitted password is wrong.
      handleUnauthorized: false,
      attachBearerToken: false,
    },
  );
  const body = (await res.json().catch(() => ({}))) as AdminVerifyPayload;
  if (!res.ok) {
    throw new Error(
      body.message || body.error || body.detail || `Admin verification failed (${res.status})`,
    );
  }
  return body;
}

export const AUTH_STORAGE_KEYS = {
  /** @deprecated Prefer accessToken / preAuthToken; kept in sync for legacy readers. */
  token: "priva_token",
  preAuthToken: "priva_pre_auth_token",
  accessToken: "priva_access_token",
  companyId: "priva_company",
  companyName: "priva_company_name",
  user: "priva_user",
  legacyCompanyName: "company_name",
} as const;

export const TRIAL_EMAIL_STORAGE_KEY = "priva_trial_email";

export function persistTrialEmail(email: string): void {
  if (!canUseWebStorage()) return;
  localStorage.setItem(TRIAL_EMAIL_STORAGE_KEY, email);
}

export function loadTrialEmail(): string {
  if (!canUseWebStorage()) return "";
  return localStorage.getItem(TRIAL_EMAIL_STORAGE_KEY) || "";
}

export function clearTrialEmail(): void {
  if (!canUseWebStorage()) return;
  localStorage.removeItem(TRIAL_EMAIL_STORAGE_KEY);
}

export const VERIFIED_EMAILS_KEY = "priva_verified_emails";

export interface VerifiedAccount {
  email: string;
  label?: string;
  addedAt?: number;
}

export function loadVerifiedAccounts(): VerifiedAccount[] {
  if (!canUseWebStorage()) return [];
  try {
    const raw = localStorage.getItem(VERIFIED_EMAILS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    // Strip any legacy token/credential fields: this key stores display
    // metadata only. Rewrite storage so no secrets persist.
    const cleaned: VerifiedAccount[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      if (typeof item !== "object" || item === null) continue;
      const rec = item as Record<string, unknown>;
      if (typeof rec.email !== "string" || !rec.email.trim()) continue;
      const email = rec.email.trim();
      const key = email.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const entry: VerifiedAccount = { email };
      if (typeof rec.label === "string" && rec.label.trim()) {
        entry.label = rec.label.trim();
      }
      if (typeof rec.addedAt === "number" && Number.isFinite(rec.addedAt)) {
        entry.addedAt = rec.addedAt;
      }
      cleaned.push(entry);
    }
    localStorage.setItem(VERIFIED_EMAILS_KEY, JSON.stringify(cleaned));
    return cleaned;
  } catch {
    return [];
  }
}

export function saveVerifiedAccount(
  email: string,
  options?: { label?: string; addedAt?: number },
): VerifiedAccount[] {
  if (!canUseWebStorage()) return [];
  const trimmed = email.trim();
  if (!trimmed) return loadVerifiedAccounts();
  const accounts = loadVerifiedAccounts().filter(
    (a) => a.email.toLowerCase() !== trimmed.toLowerCase(),
  );
  const entry: VerifiedAccount = {
    email: trimmed,
    addedAt: options?.addedAt ?? Date.now(),
  };
  if (options?.label?.trim()) entry.label = options.label.trim();
  accounts.unshift(entry);
  localStorage.setItem(VERIFIED_EMAILS_KEY, JSON.stringify(accounts));
  return accounts;
}

export function removeVerifiedAccount(email: string): VerifiedAccount[] {
  if (!canUseWebStorage()) return [];
  const accounts = loadVerifiedAccounts().filter(
    (a) => a.email.toLowerCase() !== email.toLowerCase(),
  );
  localStorage.setItem(VERIFIED_EMAILS_KEY, JSON.stringify(accounts));
  return accounts;
}

export const FACE_VERIFIED_KEY = "priva_face_verified";

export const FACE_VERIFY_FAILED_MESSAGE =
  "Face verification failed. Identity could not be verified.";

export const FACE_PROFILE_NOT_CONFIGURED_MESSAGE = "Face profile not configured by administrator.";

export type TokenStage = "pre_auth" | "access";

export interface AuthSession {
  /** Active bearer for the current stage (pre-auth before FaceID, access after). */
  token: string;
  preAuthToken: string | null;
  accessToken: string | null;
  tokenStage: TokenStage;
  companyId: string;
  companyName: string;
  username: string;
}

function decodeJwtPayload(token: string): Record<string, unknown> {
  const parts = token.split(".");
  if (parts.length < 2) return {};

  try {
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), "=");
    return JSON.parse(atob(padded)) as Record<string, unknown>;
  } catch {
    return {};
  }
}

/** True when a JWT has a numeric `exp` that is already past (or about to expire). */
export function isJwtExpired(token: string | null | undefined): boolean {
  if (!token) return true;
  const payload = decodeJwtPayload(token);
  const exp = typeof payload.exp === "number" ? payload.exp : Number(payload.exp);
  if (!Number.isFinite(exp) || exp <= 0) return false;
  return exp * 1000 <= Date.now() + 30_000;
}

function readString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return "";
}

/** Collect company/tenant/organization-like nested objects from an auth payload. */
function collectCompanyLikeObjects(...records: Record<string, unknown>[]): Record<string, unknown>[] {
  const result: Record<string, unknown>[] = [];
  const keys = [
    "company",
    "tenant",
    "active_company",
    "activeCompany",
    "organization",
    "organisation",
    "active_tenant",
    "activeTenant",
  ];
  for (const record of records) {
    for (const key of keys) {
      const nested = asRecord(record[key]);
      if (nested) result.push(nested);
    }
  }
  return result;
}

/** Extract company id/name/username from an auth-like payload (login or /api/auth/me). */
export function extractAuthCompanyMeta(payload: unknown): {
  companyId?: string;
  companyName?: string;
  username?: string;
} {
  if (!payload || typeof payload !== "object") return {};
  const body = payload as Record<string, unknown>;
  const nestedUser = asRecord(body.user) ?? {};
  const nestedProfile = asRecord(body.profile) ?? {};
  const nestedAccount = asRecord(body.account) ?? {};
  const jwtPayload =
    readString(body.pre_auth_token, body.preAuthToken, body.access_token, body.accessToken, body.token, body.jwt) ||
    readString(body.jwt);
  const jwt = jwtPayload ? decodeJwtPayload(jwtPayload) : {};
  const records = [body, nestedUser, nestedProfile, nestedAccount, jwt];
  const companyLike = collectCompanyLikeObjects(...records);

  let companyId = readString(
    body.company_id,
    body.companyId,
    body.active_company_id,
    body.activeCompanyId,
    body.tenant_id,
    body.tenantId,
    body.tenant,
    body.organization_id,
    body.organizationId,
    nestedUser.company_id,
    nestedUser.companyId,
    nestedUser.active_company_id,
    nestedUser.activeCompanyId,
    nestedUser.tenant_id,
    nestedUser.tenantId,
    nestedUser.tenant,
    nestedProfile.company_id,
    nestedProfile.companyId,
    nestedProfile.tenant_id,
    nestedProfile.tenantId,
    jwt.company_id,
    jwt.companyId,
    jwt.active_company_id,
    jwt.activeCompanyId,
    jwt.tenant_id,
    jwt.tenantId,
    jwt.tenant,
  );
  if (!companyId) {
    for (const obj of companyLike) {
      companyId = readString(
        obj.id,
        obj.company_id,
        obj.companyId,
        obj.active_company_id,
        obj.activeCompanyId,
        obj.tenant_id,
        obj.tenantId,
        obj.tenant,
        obj.organization_id,
        obj.organizationId,
      );
      if (companyId) break;
    }
  }

  let companyName = readString(
    body.company_name,
    body.companyName,
    body.active_company_name,
    body.activeCompanyName,
    body.tenant_name,
    body.tenantName,
    body.organization_name,
    body.organizationName,
    nestedUser.company_name,
    nestedUser.companyName,
    nestedUser.active_company_name,
    nestedUser.activeCompanyName,
    nestedUser.tenant_name,
    nestedUser.tenantName,
    nestedProfile.company_name,
    nestedProfile.companyName,
    jwt.company_name,
    jwt.companyName,
    jwt.active_company_name,
    jwt.activeCompanyName,
    jwt.tenant_name,
    jwt.tenantName,
  );
  if (!companyName) {
    for (const obj of companyLike) {
      companyName = readString(
        obj.name,
        obj.company_name,
        obj.companyName,
        obj.active_company_name,
        obj.activeCompanyName,
        obj.tenant_name,
        obj.tenantName,
        obj.organization_name,
        obj.organizationName,
        obj.title,
      );
      if (companyName) break;
    }
  }

  const username = readString(
    body.username,
    body.user_name,
    body.userName,
    nestedUser.username,
    nestedUser.user_name,
    nestedUser.userName,
    nestedProfile.username,
    nestedAccount.username,
    jwt.username,
    jwt.preferred_username,
  );

  return {
    companyId: companyId || undefined,
    companyName: companyName || undefined,
    username: username || undefined,
  };
}

function isGuestToken(token: string): boolean {
  return token === "trial_guest";
}

export function getPreAuthToken(): string | null {
  if (!canUseWebStorage()) return null;
  return localStorage.getItem(AUTH_STORAGE_KEYS.preAuthToken);
}

export function getAccessToken(): string | null {
  if (!canUseWebStorage()) return null;
  return (
    localStorage.getItem(AUTH_STORAGE_KEYS.accessToken) ||
    // Legacy fallback: post-FaceID flows historically only wrote priva_token.
    null
  );
}

/**
 * Bearer token for authenticated API calls after FaceID (or guest trial).
 * Never returns a Stage-1 pre_auth token.
 */
export function getBearerAccessToken(): string | null {
  if (!canUseWebStorage()) return null;

  // Check every storage key that may hold a bearer/access token, including
  // legacy, alternate casing, and company/workspace-specific variants.
  const candidateKeys = [
    AUTH_STORAGE_KEYS.accessToken,
    "access_token",
    "accessToken",
    "priva_access_token",
    "priva_token",
    "token",
    "bearer",
    "bearer_token",
    "bearerToken",
    "priva_company_token",
    "company_token",
    "companyToken",
    "workspace_token",
    "workspaceToken",
    "priva_workspace_token",
    AUTH_STORAGE_KEYS.token,
  ];

  for (const key of candidateKeys) {
    if (key === AUTH_STORAGE_KEYS.preAuthToken) continue;
    const value = localStorage.getItem(key);
    if (value?.trim()) {
      return value.trim();
    }
  }

  // Fall back to scanning all localStorage keys for anything token-like.
  for (let i = 0; i < localStorage.length; i += 1) {
    const key = localStorage.key(i);
    if (!key || key === AUTH_STORAGE_KEYS.preAuthToken) continue;
    if (!/token|access|bearer/i.test(key)) continue;
    const value = localStorage.getItem(key);
    if (value?.trim()) {
      return value.trim();
    }
  }

  // Legacy single-key sessions after FaceID / guest trial.
  const legacy = localStorage.getItem(AUTH_STORAGE_KEYS.token);
  if (!legacy?.trim() || localStorage.getItem(AUTH_STORAGE_KEYS.preAuthToken)) {
    return null;
  }
  if (isGuestToken(legacy) || sessionStorage.getItem(FACE_VERIFIED_KEY) === legacy) {
    return legacy.trim();
  }
  return null;
}

function writeSessionMeta(
  session: Pick<AuthSession, "companyId" | "companyName" | "username">,
): void {
  localStorage.setItem(AUTH_STORAGE_KEYS.companyId, session.companyId);
  localStorage.setItem(AUTH_STORAGE_KEYS.companyName, session.companyName);
  localStorage.setItem(AUTH_STORAGE_KEYS.user, session.username);
  localStorage.setItem(AUTH_STORAGE_KEYS.legacyCompanyName, session.companyName);
}

function clearTokenKeys(): void {
  // Clear all known token storage keys so getBearerAccessToken() returns null
  localStorage.removeItem(AUTH_STORAGE_KEYS.token);
  localStorage.removeItem(AUTH_STORAGE_KEYS.preAuthToken);
  localStorage.removeItem(AUTH_STORAGE_KEYS.accessToken);
  // Also clear legacy and alternate key names that getBearerAccessToken() checks
  localStorage.removeItem("access_token");
  localStorage.removeItem("accessToken");
  localStorage.removeItem("priva_access_token");
  localStorage.removeItem("priva_token");
  localStorage.removeItem("token");
  localStorage.removeItem("bearer");
  localStorage.removeItem("bearer_token");
  localStorage.removeItem("bearerToken");
  localStorage.removeItem("priva_company_token");
  localStorage.removeItem("company_token");
  localStorage.removeItem("companyToken");
  localStorage.removeItem("workspace_token");
  localStorage.removeItem("workspaceToken");
  localStorage.removeItem("priva_workspace_token");
}

/**
 * Persist Stage-1 `pre_auth_token` after username/password login.
 * Guest/trial sessions are stored directly as Stage-2 `access_token`.
 */
export function persistAuthSession(loginPayload: unknown, username: string): AuthSession {
  const body =
    loginPayload && typeof loginPayload === "object"
      ? (loginPayload as Record<string, unknown>)
      : {};

  const nestedUser =
    body.user && typeof body.user === "object" ? (body.user as Record<string, unknown>) : {};

  const preAuthFromBody = readString(body.pre_auth_token, body.preAuthToken);
  const accessFromBody = readString(body.access_token, body.accessToken);
  const legacyToken = readString(body.token, body.jwt);

  const probeToken = preAuthFromBody || accessFromBody || legacyToken;
  const jwt = probeToken ? decodeJwtPayload(probeToken) : {};

  const extracted = extractAuthCompanyMeta(loginPayload);
  const companyId =
    extracted.companyId ||
    readString(
      body.company_id,
      body.companyId,
      body.tenant_id,
      body.tenantId,
      body.tenant,
      nestedUser.company_id,
      nestedUser.companyId,
      nestedUser.tenant_id,
      jwt.company_id,
      jwt.companyId,
      jwt.tenant_id,
      jwt.tenantId,
      jwt.tenant,
      jwt.sub,
    );

  const companyName =
    extracted.companyName ||
    readString(
      body.company_name,
      body.companyName,
      nestedUser.company_name,
      nestedUser.companyName,
      jwt.company_name,
      jwt.companyName,
      companyId,
    );

  const resolvedUsername =
    extracted.username || readString(body.username, nestedUser.username, username) || username;

  const meta = {
    companyId: companyId || "default",
    companyName: companyName || companyId || "default",
    username: resolvedUsername,
  };

  // Guest trial skips FaceID — store as final access token.
  if (isGuestToken(legacyToken) || isGuestToken(accessFromBody)) {
    const guestToken = legacyToken || accessFromBody || "trial_guest";
    return persistAccessTokenSession(guestToken, meta);
  }

  // Two-stage login: prefer explicit pre_auth_token, then legacy token as Stage-1.
  const preAuthToken = preAuthFromBody || legacyToken || accessFromBody;
  return persistPreAuthTokenSession(preAuthToken || "local", meta);
}

/** Store Stage-1 pre-auth token and clear any prior access token. */
export function persistPreAuthTokenSession(
  preAuthToken: string,
  meta: Pick<AuthSession, "companyId" | "companyName" | "username">,
): AuthSession {
  const session: AuthSession = {
    token: preAuthToken,
    preAuthToken,
    accessToken: null,
    tokenStage: "pre_auth",
    ...meta,
  };

  if (!canUseWebStorage()) {
    return session;
  }

  clearTokenKeys();
  localStorage.setItem(AUTH_STORAGE_KEYS.preAuthToken, preAuthToken);
  // Keep legacy key in sync so older readers still see a token during FaceID.
  localStorage.setItem(AUTH_STORAGE_KEYS.token, preAuthToken);
  writeSessionMeta(meta);
  return session;
}

/**
 * Replace Stage-1 pre_auth with the final Stage-2 access_token after FaceID.
 */
export function persistAccessTokenSession(
  accessToken: string,
  meta?: Pick<AuthSession, "companyId" | "companyName" | "username">,
): AuthSession {
  const existing = canUseWebStorage()
    ? {
        companyId:
          meta?.companyId ||
          localStorage.getItem(AUTH_STORAGE_KEYS.companyId) ||
          localStorage.getItem(AUTH_STORAGE_KEYS.legacyCompanyName) ||
          "default",
        companyName:
          meta?.companyName ||
          localStorage.getItem(AUTH_STORAGE_KEYS.companyName) ||
          localStorage.getItem(AUTH_STORAGE_KEYS.legacyCompanyName) ||
          "default",
        username: meta?.username || localStorage.getItem(AUTH_STORAGE_KEYS.user) || "User",
      }
    : {
        companyId: meta?.companyId || "default",
        companyName: meta?.companyName || "default",
        username: meta?.username || "User",
      };

  const session: AuthSession = {
    token: accessToken,
    preAuthToken: null,
    accessToken,
    tokenStage: "access",
    ...existing,
  };

  if (!canUseWebStorage()) {
    return session;
  }

  localStorage.removeItem(AUTH_STORAGE_KEYS.preAuthToken);
  localStorage.setItem(AUTH_STORAGE_KEYS.accessToken, accessToken);
  localStorage.setItem(AUTH_STORAGE_KEYS.token, accessToken);
  writeSessionMeta(existing);
  return session;
}

export function loadAuthSession(): AuthSession | null {
  if (!canUseWebStorage()) return null;

  const preAuthToken = localStorage.getItem(AUTH_STORAGE_KEYS.preAuthToken);
  const accessToken = localStorage.getItem(AUTH_STORAGE_KEYS.accessToken);
  const legacyToken = localStorage.getItem(AUTH_STORAGE_KEYS.token);

  const companyId =
    localStorage.getItem(AUTH_STORAGE_KEYS.companyId) ||
    localStorage.getItem(AUTH_STORAGE_KEYS.legacyCompanyName) ||
    "default";

  const companyName =
    localStorage.getItem(AUTH_STORAGE_KEYS.companyName) ||
    localStorage.getItem(AUTH_STORAGE_KEYS.legacyCompanyName) ||
    companyId;

  const username = localStorage.getItem(AUTH_STORAGE_KEYS.user) || "User";
  const meta = { companyId, companyName, username };

  if (accessToken?.trim()) {
    return {
      token: accessToken,
      preAuthToken: preAuthToken,
      accessToken,
      tokenStage: "access",
      ...meta,
    };
  }

  if (preAuthToken?.trim()) {
    return {
      token: preAuthToken,
      preAuthToken,
      accessToken: null,
      tokenStage: "pre_auth",
      ...meta,
    };
  }

  // Legacy single-key sessions (pre two-stage storage).
  if (legacyToken?.trim()) {
    const faceVerified =
      sessionStorage.getItem(FACE_VERIFIED_KEY) === legacyToken || isGuestToken(legacyToken);
    if (faceVerified) {
      return {
        token: legacyToken,
        preAuthToken: null,
        accessToken: legacyToken,
        tokenStage: "access",
        ...meta,
      };
    }
    return {
      token: legacyToken,
      preAuthToken: legacyToken,
      accessToken: null,
      tokenStage: "pre_auth",
      ...meta,
    };
  }

  return null;
}

/**
 * Fetch the authenticated user's metadata from `GET /api/auth/me`.
 * Returns the parsed JSON body, or null when unavailable/failed.
 */
export async function fetchAuthMe(
  token: string,
  planMode: PlanMode = "premium",
): Promise<Record<string, unknown> | null> {
  if (!token || token === "trial_guest" || isJwtExpired(token)) return null;
  try {
    const headers = await buildClientHeaders({
      token,
      planMode,
      accept: "application/json",
    });
    const res = await fetchWithRetry(
      buildApiUrl("/api/auth/me"),
      { headers },
      { notify: false },
    );
    if (!res.ok) return null;
    const data = (await res.json().catch(() => null)) as unknown;
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    return data as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * Refresh the locally stored company/user metadata using `GET /api/auth/me`.
 * Returns the updated session when metadata was applied, otherwise null.
 */
export async function refreshAuthCompanyMetadata(
  token: string,
  planMode: PlanMode = "premium",
): Promise<AuthSession | null> {
  const me = await fetchAuthMe(token, planMode);
  if (!me) return null;
  const extracted = extractAuthCompanyMeta(me);
  if (!extracted.companyId && !extracted.companyName && !extracted.username) {
    return null;
  }
  if (!canUseWebStorage()) return null;

  const existingCompanyId =
    localStorage.getItem(AUTH_STORAGE_KEYS.companyId) || "default";
  const existingCompanyName =
    localStorage.getItem(AUTH_STORAGE_KEYS.companyName) ||
    localStorage.getItem(AUTH_STORAGE_KEYS.legacyCompanyName) ||
    existingCompanyId;
  const existingUsername = localStorage.getItem(AUTH_STORAGE_KEYS.user) || "User";

  const nextCompanyId = extracted.companyId || existingCompanyId || "default";
  const nextCompanyName =
    extracted.companyName || existingCompanyName || nextCompanyId || "default";
  const nextUsername = extracted.username || existingUsername || "User";

  localStorage.setItem(AUTH_STORAGE_KEYS.companyId, nextCompanyId);
  localStorage.setItem(AUTH_STORAGE_KEYS.companyName, nextCompanyName);
  localStorage.setItem(AUTH_STORAGE_KEYS.user, nextUsername);
  localStorage.setItem(AUTH_STORAGE_KEYS.legacyCompanyName, nextCompanyName);

  return loadAuthSession();
}

export function clearAuthSession(): void {
  if (!canUseWebStorage()) return;

  Object.values(AUTH_STORAGE_KEYS).forEach((key) => {
    localStorage.removeItem(key);
  });
  sessionStorage.removeItem(FACE_VERIFIED_KEY);
  clearTrialEmail();
  clearAdminToken();
  try {
    localStorage.removeItem(PLAN_MODE_STORAGE_KEY);
  } catch {
    /* ignore */
  }
  clearWorkspaceClientState();
}

/**
 * Clear tokens and hard-redirect to login when a protected chat call is unauthorized.
 * Does NOT clear the session if a valid access token is still present in storage,
 * because that would cause a redirect loop when the backend temporarily rejects a
 * legitimate token (e.g. FaceID/passkey verification required).
 * Returns true when a 401 was handled (session was cleared).
 */
export function handleUnauthorizedChatResponse(
  res: Response,
  requestUrl: string | URL | Request,
): boolean {
  if (res.status !== 401) return false;

  const url =
    typeof requestUrl === "string"
      ? requestUrl
      : requestUrl instanceof URL
        ? requestUrl.href
        : requestUrl.url;

  // Trial-only endpoints are not part of the workspace session. A 401 from
  // them must not clear a valid workspace session or redirect to login.
  if (url.includes("/api/trial/")) {
    return false;
  }

  // Admin credential verification is independent of the active user session.
  // A wrong admin password (401) must keep the modal open and preserve session.
  if (url.includes("/api/admin/verify")) {
    return false;
  }

  // Check if the URL is a chat endpoint
  const isChatUrl = url.includes("/api/chat");

  if (isChatUrl) {
    // Original chat-specific logic
    // If the user still has a valid-looking access token, do NOT clear the session.
    // A 401 here likely means the backend requires an upgraded token (FaceID/passkey).
    if (getBearerAccessToken()) {
      return false;
    }
  }

  // For ALL 401 responses (including non-chat endpoints), clear the auth session
  // so that stale tokens don't persist and cause repeated 401s on reload.
  clearAuthSession();

  // Only redirect to login for non-chat endpoints or when there's no valid token.
  // For chat endpoints with a valid token, we already returned false above.
  if (!isChatUrl || !getBearerAccessToken()) {
    if (typeof window !== "undefined" && window.location.pathname !== "/") {
      window.location.assign("/");
    }
  }
  return true;
}

export interface ChatHistoryMessage {
  role: "user" | "assistant";
  content: string;
  sources?: unknown[];
  citations?: unknown[];
}

export async function fetchChatHistory({
  token,
  planMode = "premium",
}: {
  token: string;
  planMode?: PlanMode;
}): Promise<{ company_id: string; messages: ChatHistoryMessage[] }> {
  const headers = await buildClientHeaders({ token, planMode });
  const res = await fetchWithRetry(buildApiUrl("/api/chat/history"), { headers });
  const body = (await res.json().catch(() => ({}))) as {
    company_id?: string;
    messages?: ChatHistoryMessage[];
    error?: string;
  };

  if (!res.ok) {
    throw new Error(body.error || `Failed to load chat history (${res.status})`);
  }

  const messages = Array.isArray(body.messages) ? body.messages : [];
  return {
    company_id: String(body.company_id || ""),
    messages,
  };
}

export function setFaceVerifiedForToken(token: string): void {
  if (!canUseWebStorage()) return;

  if (token) {
    sessionStorage.setItem(FACE_VERIFIED_KEY, token);
  }
}

export function isFaceVerifiedForCurrentSession(): boolean {
  if (!canUseWebStorage()) return false;

  const access =
    localStorage.getItem(AUTH_STORAGE_KEYS.accessToken) ||
    localStorage.getItem(AUTH_STORAGE_KEYS.token);
  const verified = sessionStorage.getItem(FACE_VERIFIED_KEY);
  return Boolean(access && verified && verified === access);
}

export function isBackendUnreachableError(err: unknown): boolean {
  return err instanceof TypeError;
}

export const API_RETRY_MESSAGE = "Connection unstable, retrying...";

const DEFAULT_FETCH_MAX_ATTEMPTS = 2;
const DEFAULT_FETCH_RETRY_DELAY_MS = 1000;
const RETRYABLE_HTTP_STATUS = new Set([503, 504]);
const API_REQUEST_TIMEOUT_MS = 8000;

export type ApiRetryStatus = "idle" | "retrying";

type ApiRetryListener = (status: ApiRetryStatus, message: string) => void;

const apiRetryListeners = new Set<ApiRetryListener>();

export function subscribeApiRetryStatus(listener: ApiRetryListener): () => void {
  apiRetryListeners.add(listener);
  return () => {
    apiRetryListeners.delete(listener);
  };
}

function notifyApiRetryStatus(status: ApiRetryStatus, message = ""): void {
  for (const listener of apiRetryListeners) {
    listener(status, message);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

function isRetryableHttpStatus(status: number): boolean {
  return RETRYABLE_HTTP_STATUS.has(status);
}

function cloneRequestBody(body: BodyInit | null | undefined): BodyInit | null | undefined {
  if (body == null) return body;

  if (body instanceof FormData) {
    const clone = new FormData();
    for (const [key, value] of body.entries()) {
      clone.append(key, value);
    }
    return clone;
  }

  if (body instanceof URLSearchParams) {
    return new URLSearchParams(body);
  }

  if (typeof body === "string") {
    return body;
  }

  if (body instanceof Blob) {
    return body.slice();
  }

  if (body instanceof ArrayBuffer) {
    return body.slice(0);
  }

  if (ArrayBuffer.isView(body)) {
    const view = body as ArrayBufferView;
    return (view.buffer as unknown as ArrayBuffer).slice(view.byteOffset, view.byteOffset + view.byteLength);
  }

  return body;
}

function cloneRequestInit(init?: RequestInit): RequestInit | undefined {
  if (!init) return init;

  return {
    ...init,
    headers: init.headers instanceof Headers ? new Headers(init.headers) : init.headers,
    body: cloneRequestBody(init.body ?? undefined),
  };
}

export type FetchWithRetryOptions = {
  maxAttempts?: number;
  retryDelayMs?: number;
  onRetry?: (nextAttempt: number) => void;
  /** Show global retry UI; defaults to true */
  notify?: boolean;
  /** Per-request timeout in milliseconds; defaults to API_REQUEST_TIMEOUT_MS. */
  timeoutMs?: number;
  /** Run global 401 session-clear/redirect handling; defaults to true. */
  handleUnauthorized?: boolean;
  /** Inject the stored bearer access token when caller omitted Authorization; defaults to true. */
  attachBearerToken?: boolean;
};

/**
 * Global fetch wrapper: retries network failures (TypeError) and 503/504 responses.
 * Clones FormData and other bodies before retrying so uploads remain safe.
 * Automatically aborts requests after API_REQUEST_TIMEOUT_MS (8s) to prevent UI freezes,
 * unless the caller passes a larger timeoutMs (for example, file uploads or chat).
 */
export async function fetchWithRetry(
  input: RequestInfo | URL,
  init?: RequestInit,
  options: FetchWithRetryOptions = {},
): Promise<Response> {
  const maxAttempts = Math.max(1, options.maxAttempts ?? DEFAULT_FETCH_MAX_ATTEMPTS);
  const retryDelayMs = options.retryDelayMs ?? DEFAULT_FETCH_RETRY_DELAY_MS;
  const requestTimeoutMs = Math.max(1, options.timeoutMs ?? API_REQUEST_TIMEOUT_MS);
  const notify = options.notify !== false;
  let lastError: unknown;

  // Explicit token-based auth: the Vercel rewrite proxy does not reliably
  // forward HttpOnly cookies, so pull the bearer token from localStorage and
  // inject it when the caller did not already provide an Authorization header.
  // An explicit header (for example the Admin Mode token) must never be replaced.
  const authToken =
    options.attachBearerToken === false ? null : getBearerAccessToken();
  const callerHeaders = init?.headers ? new Headers(init.headers) : null;
  const hasExplicitAuthorization = callerHeaders?.has("Authorization") ?? false;
  const authenticatedInit: RequestInit | undefined = authToken && !hasExplicitAuthorization
    ? (() => {
        const headers = new Headers(init?.headers);
        headers.set("Authorization", `Bearer ${authToken}`);
        return { ...init, headers };
      })()
    : init;

  // Every backend request must bypass the ngrok browser warning page.
  // An existing caller header is kept; all other headers are left untouched.
  const baseInit: RequestInit | undefined = (() => {
    if (!isBackendApiRequest(input)) return authenticatedInit;
    const existing = new Headers(authenticatedInit?.headers);
    if (existing.has(NGROK_SKIP_WARNING_HEADER)) return authenticatedInit;
    existing.set(NGROK_SKIP_WARNING_HEADER, "true");
    return { ...authenticatedInit, headers: existing };
  })();

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const requestInit = attempt === 1 ? baseInit : cloneRequestInit(baseInit);

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), requestTimeoutMs);

    // Merge with any caller-provided signal
    const userSignal = requestInit?.signal;
    if (userSignal) {
      if (userSignal.aborted) {
        controller.abort();
      } else {
        userSignal.addEventListener("abort", () => controller.abort(), { once: true });
      }
    }

    try {
      const res = await fetch(input, {
        ...requestInit,
        signal: controller.signal,
        credentials: "include",
      });

      clearTimeout(timeoutId);

      if (isRetryableHttpStatus(res.status) && attempt < maxAttempts) {
        if (notify) {
          notifyApiRetryStatus("retrying", API_RETRY_MESSAGE);
        }
        options.onRetry?.(attempt + 1);
        await sleep(retryDelayMs);
        continue;
      }

      if (notify) {
        notifyApiRetryStatus("idle");
      }

      if (options.handleUnauthorized !== false) {
        handleUnauthorizedChatResponse(res, input);
      }
      return res;
    } catch (err) {
      clearTimeout(timeoutId);
      lastError = err;

      // AbortError means timeout or explicit cancellation — do NOT retry
      if (err instanceof DOMException && err.name === "AbortError") {
        if (notify) {
          notifyApiRetryStatus("idle");
        }
        throw new Error("Request timed out. Please check your connection and try again.");
      }

      if (!isBackendUnreachableError(err) || attempt >= maxAttempts) {
        if (notify) {
          notifyApiRetryStatus("idle");
        }
        throw err;
      }

      if (notify) {
        notifyApiRetryStatus("retrying", API_RETRY_MESSAGE);
      }
      options.onRetry?.(attempt + 1);
      await sleep(retryDelayMs);
    }
  }

  if (notify) {
    notifyApiRetryStatus("idle");
  }

  throw lastError;
}

export async function verifyFaceSnapshot(
  imageBase64: string | undefined,
  options?: {
    onRetry?: () => void;
    faceLandmarkVector?: number[];
  },
): Promise<{
  success: boolean;
  match_score?: number;
  enrolled?: boolean;
  /** Stage-2 access token issued after successful face verification. */
  access_token?: string;
}> {
  if (!canUseWebStorage()) {
    throw new Error("Not authenticated.");
  }

  // Stage-1: FaceID must use the pre_auth_token from login.
  const preAuthToken =
    localStorage.getItem(AUTH_STORAGE_KEYS.preAuthToken) ||
    localStorage.getItem(AUTH_STORAGE_KEYS.token);
  if (!preAuthToken) {
    throw new Error("Not authenticated.");
  }

  const headers = await buildClientHeaders({
    token: preAuthToken,
    planMode: loadPlanMode(),
    contentType: "application/json",
  });

  const body: Record<string, unknown> = {};
  if (options?.faceLandmarkVector) {
    body.face_embedding_vector = options.faceLandmarkVector;
  } else {
    body.image = imageBase64;
  }

  const res = await fetchWithRetry(
    buildApiUrl("/api/auth/verify-face"),
    {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    },
    {
      onRetry: () => options?.onRetry?.(),
    },
  );

  const payload = (await res.json().catch(() => ({}))) as {
    success?: boolean;
    error?: string;
    message?: string;
    match_score?: number;
    enrolled?: boolean;
    token?: string;
    access_token?: string;
    accessToken?: string;
  };

  if (!res.ok || !payload.success) {
    const err = new Error(payload.message || FACE_VERIFY_FAILED_MESSAGE);
    (err as Error & { code?: string }).code = payload.error || "FACE_VERIFICATION_FAILED";
    throw err;
  }

  const accessToken = readString(payload.access_token, payload.accessToken, payload.token);
  if (!accessToken) {
    const err = new Error(FACE_VERIFY_FAILED_MESSAGE);
    (err as Error & { code?: string }).code = "FACE_ACCESS_TOKEN_MISSING";
    throw err;
  }

  // Stage-2: replace pre_auth_token with the final access_token.
  persistAccessTokenSession(accessToken);

  return {
    success: true,
    match_score: payload.match_score,
    enrolled: payload.enrolled,
    access_token: accessToken,
  };
}

export interface DocumentRecord {
  id: string;
  filename: string;
  uploadedAt: string;
  folderId?: string | null;
}

export interface FolderRecord {
  id: string;
  name: string;
  createdAt: string;
}

export async function fetchFolders(token: string): Promise<FolderRecord[]> {
  // Priva-Server has no folders route by default; keep the call disabled unless
  // VITE_ENABLE_FOLDERS is explicitly set to "true".
  if (import.meta.env.VITE_ENABLE_FOLDERS !== "true") {
    return [];
  }
  // Priva-Server has no folders endpoint; fail quietly and fall back to an
  // empty list so the console is not spammed and /api/documents keeps working.
  try {
    const headers = await buildClientHeaders({ token, planMode: loadPlanMode() });
    const res = await fetchWithRetry(FOLDERS_API, {
      headers,
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      return [];
    }
    const list = Array.isArray(body.folders)
      ? body.folders
      : Array.isArray(body)
        ? body
        : [];
    return list.map((item: Record<string, unknown>) => ({
      id: String(item.id ?? item._id ?? ""),
      name: String(item.name ?? item.folder_name ?? "Untitled folder"),
      createdAt: String(
        item.created_at ?? item.createdAt ?? item.created ?? new Date().toISOString(),
      ),
    }));
  } catch {
    return [];
  }
}

export async function createFolder(token: string, name: string): Promise<FolderRecord> {
  const headers = await buildClientHeaders({
    token,
    planMode: loadPlanMode(),
    contentType: "application/json",
  });
  const res = await fetchWithRetry(FOLDERS_API, {
    method: "POST",
    headers,
    body: JSON.stringify({ name }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(
      typeof body.error === "string" ? body.error : `Failed to create folder (${res.status})`,
    );
  }
  const folder = body.folder as Record<string, unknown>;
  return {
    id: String(folder.id),
    name: String(folder.name),
    createdAt: String(folder.created_at ?? new Date().toISOString()),
  };
}

export function buildDocumentsUrl(folderId: string | null): string {
  const base = buildApiUrl("/api/documents");
  if (!folderId) return base;
  return `${base}?folder_id=${encodeURIComponent(folderId)}`;
}

export async function moveDocumentToFolder(
  token: string,
  documentId: string,
  folderId: string | null,
): Promise<void> {
  const headers = await buildClientHeaders({
    token,
    planMode: loadPlanMode(),
    contentType: "application/json",
  });
  const res = await fetchWithRetry(`${DOCUMENTS_API}/${encodeURIComponent(documentId)}/move`, {
    method: "PATCH",
    headers,
    body: JSON.stringify({ folder_id: folderId }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(
      typeof body.error === "string" ? body.error : `Failed to move document (${res.status})`,
    );
  }
}

export function normalizeDocuments(payload: unknown): DocumentRecord[] {
  if (Array.isArray(payload)) {
    return mapDocumentRecords(payload);
  }

  const data = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : null;

  const fromDocuments = data?.documents;
  const fromFiles = data?.files;
  const docs =
    (Array.isArray(fromDocuments) && fromDocuments.length > 0 ? fromDocuments : null) ??
    (Array.isArray(fromFiles) ? fromFiles : null) ??
    [];

  const items = Array.isArray(docs) ? docs : [];
  if (!items.length) return [];

  return mapDocumentRecords(items);
}

function mapDocumentRecords(items: unknown[]): DocumentRecord[] {
  return items
    .map((item, index) => {
      if (!item || typeof item !== "object") return null;
      const doc = item as Record<string, unknown>;
      const id = doc.id ?? doc._id ?? doc.document_id;
      const filename = doc.filename ?? doc.file_name ?? doc.name;
      const uploadedAt = doc.uploadedAt ?? doc.uploaded_at ?? doc.created_at ?? doc.createdAt;

      if (!id && !filename) return null;

      return {
        id: String(id ?? index),
        filename: String(filename ?? "Untitled document"),
        uploadedAt: String(uploadedAt ?? new Date().toISOString()),
        folderId:
          doc.folder_id != null
            ? String(doc.folder_id)
            : doc.folderId != null
              ? String(doc.folderId)
              : null,
      };
    })
    .filter(doc => doc !== null) as DocumentRecord[];
}

export function formatDocumentDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

export const BACKEND_UNREACHABLE_MESSAGE =
  "Server unreachable. Please try again later or report a technical issue.";

const MIDDLEWARE_NEXT_ERROR = /next is not a function/i;

export function isMiddlewareNextError(message: string): boolean {
  return MIDDLEWARE_NEXT_ERROR.test(message);
}

export function formatKnowledgeBaseLoadError(err: unknown): string {
  if (isBackendUnreachableError(err)) {
    return BACKEND_UNREACHABLE_MESSAGE;
  }
  if (err instanceof Error) {
    if (MIDDLEWARE_NEXT_ERROR.test(err.message)) {
      return "Could not load documents. Please refresh the page.";
    }
    if (err.message.trim()) return err.message;
  }
  return "Failed to load documents.";
}

export function extractStreamContent(parsed: unknown): string | null {
  if (!parsed || typeof parsed !== "object") return null;
  const payload = parsed as Record<string, unknown>;

  const choices = payload.choices as Array<{ delta?: { content?: string } }> | undefined;
  if (choices?.[0]?.delta?.content) return choices[0].delta.content;

  const message = payload.message as { content?: string } | undefined;
  if (message?.content) return message.content;

  if (typeof payload.response === "string") return payload.response;
  if (typeof payload.content === "string") return payload.content;
  if (typeof payload.reply === "string") return payload.reply;
  if (typeof payload.text === "string") return payload.text;
  if (typeof payload.answer === "string") return payload.answer;
  if (typeof payload.output === "string") return payload.output;
  if (typeof payload.result === "string") return payload.result;

  return null;
}

export function extractResponseContent(parsed: unknown): string | null {
  const streamed = extractStreamContent(parsed);
  if (streamed) return streamed;

  if (!parsed || typeof parsed !== "object") return null;
  const payload = parsed as Record<string, unknown>;
  if (typeof payload.message === "string") return payload.message;
  if (typeof payload.answer === "string") return payload.answer;

  return null;
}
