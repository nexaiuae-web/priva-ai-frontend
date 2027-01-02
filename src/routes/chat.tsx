import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import {
  AlertTriangle,
  ChevronRight,
  Folder,
  FolderOpen,
  GripVertical,
  Menu,
  MessageSquare,
  Trash2,
  LogOut,
  Send,
  Upload,
  User,
  X,
} from "lucide-react";
import { useKnowledgeBaseDragDrop } from "../hooks/useKnowledgeBaseDragDrop";
import { NewFolderModal } from "../components/NewFolderModal";
import { AssistantMessage } from "../components/AssistantMessage";
import { ChatMessageActions } from "../components/ChatMessageActions";
import { UploadProgressCard } from "../components/UploadProgressCard";
import { useAuth } from "../contexts/AuthContext";
import { hasFullChatAccess } from "../lib/authGuard";
import {
  API_BASE,
  BACKEND_UNREACHABLE_MESSAGE,
  DOCUMENTS_API,
  type AuthSession,
  buildClientHeaders,
  clearTrialSessionStorage,
  clearTrustedDeviceState,
  clearWorkspaceClientState,
  fetchChatHistory,
  buildDocumentsUrl,
  createFolder,
  fetchWithRetry,
  type DocumentRecord,
  extractResponseContent,
  fetchFolders,
  type FolderRecord,
  moveDocumentToFolder,
  FOLDER_EMPTY_MESSAGE,
  extractStreamContent,
  formatDocumentDate,
  getBearerAccessToken,
  handleUnauthorizedChatResponse,
  hasTrustedDeviceRestoreCandidate,
  isBackendUnreachableError,
  isJwtExpired,
  loadAuthSession,
  refreshAuthCompanyMetadata,
  refreshTrustedDeviceSession,
  revokeTrustedDeviceSession,
  normalizeDocuments,
  type PlanMode,
  loadPlanMode,
  fetchTrialStatus,
  fetchStorageQuotaSnapshot,
  fetchQuestionUsageSnapshot,
  fetchTrialQuota,
  loadTrialEmail,
  getStorageQuotaExceededMessage,
  resolveUploadErrorMessage,
  QUESTION_QUOTA_EXCEEDED_MESSAGE,
  STORAGE_LIMIT_MESSAGE,
  TRIAL_LIMIT_MESSAGE,
  wouldExceedStorageQuota,
  fetchAdminVerify,
  loadAdminToken,
  persistAdminToken,
  clearAdminToken,
  type QuestionUsageSnapshot,
  type TrialQuotaPayload,
  type AdminVerifyPayload,
} from "../lib/api";
import {
  getWorkspaceUserIdFromToken,
  registerBackgroundUploadServiceWorker,
  resumePendingUploads,
  uploadDocumentInBackground,
} from "../lib/backgroundUpload";
import {
  citationFromValue,
  parseAssistantMessage,
  stripCitationNoise,
  extractSourceFilenamesFromText,
  type ChatSourceRef,
  type ParsedCitation,
} from "../lib/chatCitations";
import { parseChatStreamPayload, extractTokenFromChatPayload } from "../lib/chatStream";
import {
  type AppLocale,
  isRtlLocale,
  resolveAppLocale,
  setStoredLocale,
} from "../lib/locale";
import { formatStorageSize } from "../lib/storageFormat";
import { type UploadProgressState } from "../lib/upload-sse";
import {
  buildChatStorageScopeKey,
  DEFAULT_WELCOME_MESSAGE,
  loadChatMessagesForScope,
  saveChatMessagesForScope,
  type StoredChatMessage,
} from "../lib/chatSessionStorage";
import { getDeviceFingerprint } from "../lib/deviceFingerprint";

function ProtectedChatPage() {
  return <ChatPage />;
}

export const Route = createFileRoute("/chat")({
  component: ProtectedChatPage,
  ssr: false,
});

interface ChatMessage extends StoredChatMessage {
  sources?: ChatSourceRef[];
  citations?: unknown[];
}

type Tab = "chat" | "knowledge";

type ChatAlert = {
  title: string;
  message: string;
};

type ChatStreamStatus = "retrieving" | "generating";

function parseStatusPayload(payload: string): ChatStreamStatus | null {
  let candidate = payload.trim();
  if (!candidate) return null;
  try {
    const parsed = JSON.parse(candidate) as unknown;
    if (typeof parsed === "string") {
      candidate = parsed.trim();
    } else if (parsed && typeof parsed === "object") {
      const record = parsed as Record<string, unknown>;
      const value = record.status ?? record.state ?? record.phase ?? record.message;
      if (typeof value === "string") candidate = value.trim();
      else return null;
    } else {
      return null;
    }
  } catch {
    // Plain-text SSE status payload (e.g. `retrieving`).
  }
  const normalized = candidate.toLowerCase();
  return normalized === "retrieving" || normalized === "generating"
    ? normalized
    : null;
}

function ChatPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { accessToken: contextAccessToken, clearAuth, refreshFromStorage } = useAuth();
  const [activeTab, setActiveTab] = useState<Tab>("chat");
  const [messages, setMessages] = useState<ChatMessage[]>([DEFAULT_WELCOME_MESSAGE] as ChatMessage[]);
  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [streamStatus, setStreamStatus] = useState<ChatStreamStatus | null>(null);
  const [docs, setDocs] = useState<DocumentRecord[]>([]);
  const [folders, setFolders] = useState<FolderRecord[]>([]);
  const [currentFolderId, setCurrentFolderId] = useState<string | null>(null);
  const [folderModalOpen, setFolderModalOpen] = useState(false);
  const [folderCreating, setFolderCreating] = useState(false);
  const [docsLoading, setDocsLoading] = useState(false);
  const [docsUploading, setDocsUploading] = useState(false);
  const [docsError, setDocsError] = useState("");
  const [uploadProgress, setUploadProgress] = useState<UploadProgressState | null>(null);
  const [uploadingFilename, setUploadingFilename] = useState<string | null>(null);
  const [fileDragActive, setFileDragActive] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const activeUploadIdRef = useRef<string | null>(null);
  const uploadGenerationRef = useRef(0);
  const uploadingRef = useRef(false);
  const chatScopeKeyRef = useRef<string | null>(null);

  const [auth, setAuth] = useState<AuthSession | null>(null);
  const [locale, setLocale] = useState<AppLocale>("en");
  const [planMode] = useState<PlanMode>(loadPlanMode());
  const [trialStatus, setTrialStatus] = useState<{
    remaining_requests: number;
    request_limit: number;
    storage_used_bytes: number;
    storage_limit_bytes: number;
  } | null>(null);
  const [questionUsage, setQuestionUsage] = useState<QuestionUsageSnapshot | null>(null);
  const [trialQuota, setTrialQuota] = useState<TrialQuotaPayload | null>(null);
  const [adminToken, setAdminToken] = useState<string | null>(() => loadAdminToken());
  const [isAdminMode, setIsAdminMode] = useState(() => Boolean(loadAdminToken()));
  const [adminModalOpen, setAdminModalOpen] = useState(false);
  const [adminUsername, setAdminUsername] = useState("");
  const [adminPassword, setAdminPassword] = useState("");
  const [adminLoading, setAdminLoading] = useState(false);
  const [adminError, setAdminError] = useState("");
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [chatAlert, setChatAlert] = useState<ChatAlert | null>(null);

  const safeDocs = Array.isArray(docs) ? docs : [];
  const safeFolders = Array.isArray(folders) ? folders : [];

  // Use the active session token (Stage-1 pre_auth or Stage-2 access) so the
  // Authorization header is always populated for company/workspace chats.
  const token = auth?.token ?? auth?.accessToken ?? contextAccessToken ?? getBearerAccessToken() ?? null;
  const companyId = auth?.companyId ?? "default";
  const storedCompanyName = (auth?.companyName || "").trim();
  const hasCompanyName =
    Boolean(storedCompanyName) &&
    storedCompanyName.toLowerCase() !== "default" &&
    storedCompanyName !== companyId;
  const companyLabel = isAdminMode
    ? t("admin")
    : planMode === "free_trial"
      ? t("freeTrial")
      : hasCompanyName
        ? storedCompanyName
        : "Workspace";

  const showStorageQuotaToast = useCallback(() => {
    toast.error(getStorageQuotaExceededMessage(locale), { duration: 6000 });
  }, [locale]);

  const showUploadErrorToast = useCallback(
    (err: unknown) => {
      toast.error(resolveUploadErrorMessage(err, locale), { duration: 6000 });
    },
    [locale],
  );

  const applyTrialStatusSnapshot = useCallback(
    (status: Awaited<ReturnType<typeof fetchTrialStatus>> | null) => {
      const trial = status?.trial;
      if (!trial || typeof trial !== "object") {
        setTrialStatus(null);
        return;
      }
      setTrialStatus({
        remaining_requests: Number(trial.remaining_requests) || 0,
        request_limit: Number(trial.request_limit) || 5,
        storage_used_bytes: Number(trial.storage_used_bytes) || 0,
        storage_limit_bytes: Number(trial.storage_limit_bytes) || 5 * 1024 * 1024,
      });
    },
    [],
  );

  /**
   * Re-read the usage counters shown in the sidebar right after an action that
   * consumes quota (chat query, upload, delete). Called explicitly instead of
   * relying on effect re-runs, which raced with the action's own response and
   * could resolve with stale pre-action numbers.
   */
  const refreshUsageCounters = useCallback(async () => {
    // Admin Mode never uses or displays Free Trial counters.
    if (isAdminMode) {
      setTrialQuota(null);
      setTrialStatus(null);
      setQuestionUsage(null);
      return;
    }
    const activeToken = getBearerAccessToken() ?? token;
    if (!activeToken) return;
    try {
      if (planMode === "free_trial") {
        const [status, quota] = await Promise.all([
          fetchTrialStatus({ token: activeToken, planMode }).catch(() => null),
          fetchTrialQuota(activeToken).catch(() => null),
        ]);
        applyTrialStatusSnapshot(status);
        if (quota) setTrialQuota(quota);
        return;
      }
      const usage = await fetchQuestionUsageSnapshot({ token: activeToken, planMode });
      setQuestionUsage(usage);
    } catch (err) {
      console.warn("[usage] counter refresh failed:", err);
    }
  }, [applyTrialStatusSnapshot, isAdminMode, planMode, token]);

  useEffect(() => {
    // Defense in depth — beforeLoad + RequireAuth already enforce this.
    refreshFromStorage();
    const session = loadAuthSession();
    const accessToken =
      session?.accessToken ?? session?.token ?? getBearerAccessToken();
    const canRestoreTrusted =
      loadPlanMode() === "free_trial" &&
      !loadAdminToken() &&
      hasTrustedDeviceRestoreCandidate() &&
      (!accessToken || isJwtExpired(accessToken));

    if ((!hasFullChatAccess() || !session || !accessToken) && !canRestoreTrusted) {
      clearAuth();
      void navigate({ to: "/", replace: true });
      return;
    }

    const controller = new AbortController();
    void (async () => {
      if (loadPlanMode() === "free_trial") {
        await getDeviceFingerprint();
      }
      if (controller.signal.aborted) return;

      let hydratedSession = session;
      let sessionToken =
        hydratedSession?.token ?? hydratedSession?.accessToken ?? getBearerAccessToken();

      if (
        (!sessionToken || isJwtExpired(sessionToken)) &&
        loadPlanMode() === "free_trial" &&
        !loadAdminToken() &&
        hasTrustedDeviceRestoreCandidate()
      ) {
        const restored = await refreshTrustedDeviceSession();
        if (restored) {
          hydratedSession = restored;
          sessionToken = restored.accessToken ?? restored.token;
        }
      }

      if (!hydratedSession || !sessionToken || isJwtExpired(sessionToken)) {
        clearTrialSessionStorage();
        clearAuth();
        setAuth(null);
        void navigate({ to: "/", replace: true });
        return;
      }

      if (sessionToken !== "trial_guest") {
        try {
          const refreshed = await refreshAuthCompanyMetadata(sessionToken, loadPlanMode());
          if (refreshed) hydratedSession = refreshed;
        } catch {
          /* ignore */
        }
      }
      if (controller.signal.aborted) return;
      setAuth(hydratedSession);
      const initialLocale = resolveAppLocale();
      setLocale(initialLocale);
      setStoredLocale(initialLocale);
    })();
    return () => controller.abort();
  }, [clearAuth, navigate, refreshFromStorage]);

  useEffect(() => {
    if (!auth?.token) return;

    const scopeKey = buildChatStorageScopeKey(auth, planMode);
    if (chatScopeKeyRef.current === scopeKey) return;
    chatScopeKeyRef.current = scopeKey;

    setDocs([]);
    setFolders([]);
    setCurrentFolderId(null);
    setDocsError("");
    setMessages([DEFAULT_WELCOME_MESSAGE] as ChatMessage[]);

    const controller = new AbortController();

    void (async () => {
      try {
        const history = await fetchChatHistory({ token: auth.token, planMode });
        if (controller.signal.aborted) return;
        const apiMessages = history.messages
          .filter(
            (m) =>
              (m.role === "user" || m.role === "assistant") &&
              String(m.content || "").trim().length > 0,
          )
          .map((m) => ({
            role: m.role,
            content: m.content,
            sources: Array.isArray(m.sources) ? (m.sources as ChatSourceRef[]) : [],
            citations: Array.isArray(m.citations) ? m.citations : [],
          }));

        if (apiMessages.length > 0) {
          setMessages(apiMessages);
          saveChatMessagesForScope(scopeKey, apiMessages);
          return;
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        const errorMessage = err instanceof Error ? err.message : String(err);
        if (errorMessage.includes("401") || errorMessage.includes("Full authentication required")) {
          // Do not hard-redirect to login here: handleUnauthorizedChatResponse
          // already avoids clearing the session while a token is present, so a
          // redirect would just create an unauthorized loop. Fall through to the
          // cached messages instead.
          if (typeof window !== "undefined" && !getBearerAccessToken()) {
            window.location.href = "/";
          }
          return;
        }
        console.warn("[Chat] server history load failed — using scoped cache:", err);
      }

      if (!controller.signal.aborted) {
        setMessages(loadChatMessagesForScope(scopeKey) as ChatMessage[]);
      }
    })();

    return () => controller.abort();
  }, [auth?.token, auth?.companyId, planMode]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  useEffect(() => {
    if (!auth?.token || !chatScopeKeyRef.current) return;
    saveChatMessagesForScope(chatScopeKeyRef.current, messages);
  }, [messages, auth?.token]);

  useEffect(() => {
    if (!mobileNavOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [mobileNavOpen]);

  const currentFolder = currentFolderId
    ? (safeFolders.find((folder) => folder.id === currentFolderId) ?? null)
    : null;

  const fetchFoldersList = async () => {
    if (!token || planMode === "free_trial") {
      setFolders([]);
      return;
    }
    try {
      const list = await fetchFolders(token);
      setFolders(Array.isArray(list) ? list : []);
    } catch (err) {
      console.warn("[KB] folders load failed:", err);
      setFolders([]);
    }
  };

  const fetchDocs = async (folderId: string | null = currentFolderId) => {
    setDocsLoading(true);
    const activeAdminToken = isAdminMode ? (adminToken ?? loadAdminToken()) : null;
    if (!token && !activeAdminToken) {
      setDocs([]);
      setDocsLoading(false);
      return;
    }
    try {
      let headers: Record<string, string>;
      try {
        headers = activeAdminToken
          ? await buildClientHeaders({ token: null, adminToken: activeAdminToken, planMode: "premium" })
          : await buildClientHeaders({ token, planMode });
      } catch (headerErr) {
        console.warn("[KB] client headers failed:", headerErr);
        return;
      }

      const res = await fetchWithRetry(buildDocumentsUrl(folderId), {
        headers,
      });
      const data = await res.json().catch(() => ({}));
      const normalized = normalizeDocuments(data);

      if (res.ok) {
        setDocs(normalized);
        return;
      }

      console.warn("[KB] documents request failed:", res.status, data);
      if (normalized.length > 0) {
        setDocs(normalized);
      }
    } catch (err) {
      console.warn("[KB] documents load failed:", err);
    } finally {
      setDocsLoading(false);
    }
  };

  const refreshKnowledgeBase = async (folderId: string | null = currentFolderId) => {
    try {
      await Promise.all([fetchFoldersList(), fetchDocs(folderId)]);
    } catch (err) {
      console.warn("[KB] refresh failed:", err);
    }
  };

  useEffect(() => {
    return registerBackgroundUploadServiceWorker();
  }, []);

  useEffect(() => {
    if (!token && !isAdminMode) return;
    void refreshKnowledgeBase(currentFolderId);
    // Re-load after auth hydration: the scope-reset effect clears docs when the
    // session metadata arrives, even if /api/auth/me failed (404) and the
    // existing company metadata was kept.
  }, [token, currentFolderId, planMode, auth?.companyId, auth?.token, isAdminMode, adminToken]);

  useEffect(() => {
    if (!token) return;
    if (isAdminMode || planMode !== "free_trial") {
      setTrialStatus(null);
      return;
    }
    const controller = new AbortController();
    void (async () => {
      try {
        const status = await fetchTrialStatus({ token, planMode });
        if (controller.signal.aborted) return;
        applyTrialStatusSnapshot(status);
      } catch (err) {
        if (controller.signal.aborted) return;
        console.warn("[KB] trial status load failed:", err);
        setTrialStatus(null);
      }
    })();
    return () => controller.abort();
  }, [token, planMode, isAdminMode, applyTrialStatusSnapshot]);

  useEffect(() => {
    if (!token || planMode === "free_trial" || isAdminMode) {
      setQuestionUsage(null);
      return;
    }
    const controller = new AbortController();
    void (async () => {
      const usage = await fetchQuestionUsageSnapshot({ token, planMode });
      if (!controller.signal.aborted) {
        setQuestionUsage(usage);
      }
    })();
    return () => controller.abort();
  }, [token, planMode, isAdminMode]);

  useEffect(() => {
    if (!token || planMode !== "free_trial" || isAdminMode) {
      setTrialQuota(null);
      return;
    }
    const controller = new AbortController();
    void (async () => {
      try {
        const quota = await fetchTrialQuota(token);
        if (!controller.signal.aborted) {
          setTrialQuota(quota);
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        console.warn("[KB] trial quota load failed:", err);
        setTrialQuota(null);
      }
    })();
    return () => controller.abort();
  }, [token, planMode, isAdminMode]);

  useEffect(() => {
    if (!token || !companyId || docsUploading) return;

    const workspaceUserId = getWorkspaceUserIdFromToken(token);
    const resumeAdminToken = isAdminMode ? (adminToken ?? loadAdminToken()) : null;

    void resumePendingUploads(token, companyId, {
      userId: workspaceUserId,
      adminToken: resumeAdminToken,
      activeUploadId: activeUploadIdRef.current,
      onProgress: (_uploadId, progress) => {
        setDocsUploading(true);
        setUploadProgress(progress);
      },
      onComplete: (_uploadId, status) => {
        setDocsUploading(false);
        activeUploadIdRef.current = null;
        setUploadProgress({
          percent: 100,
          phase: status.message || status.result?.message || "Document ready",
          current: 0,
          total: 0,
        });
        void refreshKnowledgeBase(currentFolderId);
        window.setTimeout(() => setUploadProgress(null), 2000);
      },
      onError: (_uploadId, err) => {
        setDocsUploading(false);
        activeUploadIdRef.current = null;
        setUploadProgress(null);
        showUploadErrorToast(err);
      },
    });

    const onSwMessage = (event: MessageEvent) => {
      if (event.data?.type === "PRIVA_RESUME_UPLOADS" && token && !docsUploading) {
        void resumePendingUploads(token, companyId, {
          userId: workspaceUserId,
          adminToken: resumeAdminToken,
          activeUploadId: activeUploadIdRef.current,
          onComplete: () => void refreshKnowledgeBase(currentFolderId),
        });
      }
    };

    navigator.serviceWorker?.addEventListener("message", onSwMessage);
    return () => navigator.serviceWorker?.removeEventListener("message", onSwMessage);
  }, [token, companyId, docsUploading, isAdminMode, adminToken]);

  const mergeCitationPayloads = (
    rawCitations: unknown[],
    parsedCitations: ParsedCitation[],
  ): unknown[] => {
    const out: unknown[] = [...rawCitations];
    const seen = new Set<string>();
    for (const item of rawCitations) {
      const parsed = citationFromValue(item);
      if (parsed) {
        seen.add(
          `${parsed.label.toLowerCase()}|${parsed.page || ""}|${parsed.line_start ?? ""}|${parsed.line_end ?? ""}`,
        );
      }
    }
    for (const item of parsedCitations) {
      const key = `${item.label.toLowerCase()}|${item.page || ""}|${item.line_start ?? ""}|${item.line_end ?? ""}`;
      if (!item.label || seen.has(key)) continue;
      seen.add(key);
      out.push({
        filename: item.label,
        ...(item.page ? { page: item.page } : {}),
        ...(item.line_start !== undefined ? { line_start: item.line_start } : {}),
        ...(item.line_end !== undefined ? { line_end: item.line_end } : {}),
      });
    }
    return out;
  };

  const patchAssistantMessage = (patch: Partial<ChatMessage> & { content?: string }) => {
    setMessages((prev) => {
      const next = [...prev];
      const last = next[next.length - 1];
      if (last?.role === "assistant") {
        next[next.length - 1] = { ...last, ...patch };
        return next;
      }
      return [...prev, { role: "assistant", content: patch.content || "" }];
    });
  };

  const setAssistantContent = (
    content: string,
    sources?: ChatSourceRef[],
    citations?: unknown[],
  ) => {
    patchAssistantMessage({ content, sources, citations });
  };

  const showAssistantError = (content: string) => {
    setMessages((prev) => {
      const next = [...prev];
      const last = next[next.length - 1];
      if (last?.role === "assistant" && !last.content) {
        next[next.length - 1] = { ...last, content };
        return next;
      }
      return [...prev, { role: "assistant", content }];
    });
  };

  const removeEmptyAssistantPlaceholder = () => {
    setMessages((prev) => {
      const last = prev[prev.length - 1];
      if (last?.role === "assistant" && !String(last.content || "").trim()) {
        return prev.slice(0, -1);
      }
      return prev;
    });
  };

  const appendStreamContent = (piece: string, assistantText: string) => {
    const nextText = assistantText + piece;
    setAssistantContent(nextText);
    return nextText;
  };

  const processStreamLine = (
    line: string,
    assistantText: string,
    sources: ChatSourceRef[],
    sourceFilenames: string[] = [],
    citations: unknown[] = [],
    eventName: string | null = null,
    status: ChatStreamStatus | null = null,
  ): {
    text: string;
    sources: ChatSourceRef[];
    sourceFilenames: string[];
    citations: unknown[];
    eventName: string | null;
    status: ChatStreamStatus | null;
  } => {
    const trimmed = line.trim();
    const unchanged = () => ({
      text: assistantText,
      sources,
      sourceFilenames,
      citations,
      eventName,
      status,
    });
    if (!trimmed) {
      // Blank line terminates an SSE event in the standard wire format.
      return { ...unchanged(), eventName: null };
    }
    // Track the SSE event name so `event: status` and `event: answer` are handled.
    if (trimmed.startsWith("event:")) {
      return {
        ...unchanged(),
        eventName: trimmed.slice(6).trim().toLowerCase() || null,
      };
    }
    // Ignore SSE comments (keep-alive/ping) and non-data SSE fields.
    if (
      trimmed.startsWith(":") ||
      trimmed.startsWith("id:") ||
      trimmed.startsWith("retry:")
    ) {
      return unchanged();
    }

    const rawPayload = trimmed.startsWith("data:")
      ? trimmed.slice(5).replace(/^ /, "")
      : trimmed;
    const payload = rawPayload.trim();
    if (
      !payload ||
      payload === "[DONE]" ||
      /^(keep-?alive|heartbeat|ping|pong)$/i.test(payload)
    ) {
      return unchanged();
    }

    // Explicit status event: `retrieving` / `generating` (plain or JSON data).
    if (eventName === "status") {
      const nextStatus = parseStatusPayload(rawPayload);
      return nextStatus ? { ...unchanged(), status: nextStatus, eventName: null } : unchanged();
    }

    const event = parseChatStreamPayload(rawPayload);
    if (!event) {
      return unchanged();
    }

    const appendToken = (
      tokenText: string,
      incomingCitations: unknown[] = [],
      preserveWhitespace = false,
    ) => {
      const extracted = extractSourceFilenamesFromText(tokenText);
      const nextFilenames = extracted.length
        ? [...sourceFilenames, ...extracted]
        : sourceFilenames;
      const nextCitations = incomingCitations.length
        ? [...citations, ...incomingCitations]
        : citations;
      const strippedPiece = stripCitationNoise(tokenText);
      // Keep whitespace-only tokens (e.g. paragraph breaks) while streaming.
      const piece =
        preserveWhitespace || strippedPiece || /^\s+$/.test(tokenText)
          ? tokenText
          : strippedPiece;
      return {
        text: appendStreamContent(piece, assistantText),
        sources,
        sourceFilenames: nextFilenames,
        citations: nextCitations,
        eventName,
        status,
      };
    };

    const citationsFromEvent = Array.isArray(event.citations)
      ? event.citations
      : [];

    // Explicit `event: answer`: stream the payload as answer text, preserving
    // newlines and whitespace exactly as received.
    if (eventName === "answer" && event.type !== "done" && event.type !== "error") {
      const record = event as unknown as Record<string, unknown>;
      const answerText =
        typeof record.text === "string"
          ? record.text
          : typeof record.content === "string"
            ? record.content
            : typeof record.answer === "string"
              ? record.answer
              : typeof record.response === "string"
                ? record.response
                : event.type === "token" && typeof event.text === "string"
                  ? event.text
                  : extractTokenFromChatPayload(event);
      if (answerText !== null && answerText !== undefined && answerText !== "") {
        return appendToken(answerText, citationsFromEvent, true);
      }
      return unchanged();
    }

    if (
      event.type === "sources" &&
      (Array.isArray(event.sources) ||
        Array.isArray(event.citations) ||
        Array.isArray(event.source_filenames))
    ) {
      const names = Array.isArray(event.source_filenames)
        ? event.source_filenames
        : sourceFilenames;
      const nextSources = Array.isArray(event.sources) ? event.sources : sources;
      const nextCitations = Array.isArray(event.citations)
        ? [...citations, ...event.citations]
        : citations;
      return {
        text: assistantText,
        sources: nextSources,
        sourceFilenames: names,
        citations: nextCitations,
        eventName,
        status,
      };
    }

    if (event.type === "token" && typeof event.text === "string" && event.text) {
      return appendToken(event.text, citationsFromEvent);
    }

    if (event.type === "done") {
      const finalText = typeof event.answer === "string" ? event.answer : assistantText;
      const mergedSources = Array.isArray(event.sources) ? event.sources : sources;
      const mergedFilenames = Array.isArray(event.source_filenames)
        ? event.source_filenames
        : sourceFilenames;
      const mergedCitations = Array.isArray(event.citations)
        ? event.citations
        : citations;
      const extracted = extractSourceFilenamesFromText(finalText);
      const nextFilenames = extracted.length
        ? [...mergedFilenames, ...extracted]
        : mergedFilenames;
      return {
        text: finalText,
        sources: mergedSources,
        sourceFilenames: nextFilenames,
        citations: mergedCitations,
        eventName,
        status: null,
      };
    }

    if (event.type === "error" || eventName === "error") {
      throw new Error(event.message || "Chat stream failed.");
    }

    const legacyToken = extractTokenFromChatPayload(event);
    if (legacyToken) {
      const extracted = extractSourceFilenamesFromText(legacyToken);
      const nextFilenames = extracted.length
        ? [...sourceFilenames, ...extracted]
        : sourceFilenames;
      const legacyRecord = event as unknown as Record<string, unknown>;
      const nestedData =
        legacyRecord.data && typeof legacyRecord.data === "object"
          ? (legacyRecord.data as Record<string, unknown>)
          : null;
      const incomingCitations = Array.isArray(legacyRecord.citations)
        ? legacyRecord.citations
        : Array.isArray(nestedData?.citations)
          ? (nestedData?.citations as unknown[])
          : [];
      const nextCitations = incomingCitations.length
        ? [...citations, ...incomingCitations]
        : citations;
      return {
        text: appendStreamContent(stripCitationNoise(legacyToken), assistantText),
        sources,
        sourceFilenames: nextFilenames,
        citations: nextCitations,
        eventName,
        status,
      };
    }

    return unchanged();
  };

  const handleSend = async () => {
    if (!input.trim() || isLoading) return;

    const activeAdminToken = isAdminMode ? (adminToken ?? loadAdminToken()) : null;
    if (isAdminMode && !activeAdminToken) {
      toast.error("Admin session expired. Verify admin again.", { duration: 5000 });
      setIsAdminMode(false);
      setAdminToken(null);
      return;
    }
    const adminActive = Boolean(activeAdminToken);

    if (planMode === "free_trial" && !adminActive) {
      const remaining = trialQuota
        ? Math.max(
            0,
            (Number(trialQuota.queries_limit) || 5) - (Number(trialQuota.queries_used) || 0),
          )
        : trialStatus
          ? Number(trialStatus.remaining_requests) || 0
          : 5;
      if (remaining <= 0) {
        toast.error("Daily limit reached (5 questions/day on Free Trial).", { duration: 5000 });
        return;
      }
    }

    const userMsg = input.trim();
    setInput("");
    setChatAlert(null);
    // Keep the UI localization state fixed. The answer is rendered with the
    // language and direction detected from the response text.
    const historyForApi = messages
      .filter((m) => (m.role === "user" || m.role === "assistant") && m.content.trim().length > 0)
      .slice(-6)
      .map((m) => ({ role: m.role, content: m.content }));

    setMessages((prev) => [...prev, { role: "user", content: userMsg }]);
    setIsLoading(true);
    setStreamStatus(null);
    setMessages((prev) => [...prev, { role: "assistant", content: "", sources: [] }]);

    try {
      const accessTokenForRequest =
        auth?.token ?? auth?.accessToken ?? getBearerAccessToken() ?? token ?? loadAuthSession()?.token ?? null;
      if (!accessTokenForRequest && !activeAdminToken) {
        clearAuth();
        void navigate({ to: "/", replace: true });
        return;
      }

      const chatUrl = `${API_BASE}/api/chat`;
      // Admin Mode sends the admin token only; Free Trial/premium send the session token.
      const requestHeaders = await buildClientHeaders({
        token: adminActive ? null : accessTokenForRequest,
        adminToken: adminActive ? activeAdminToken : null,
        planMode: adminActive ? "premium" : planMode,
        contentType: "application/json",
        accept: "text/event-stream",
      });
      if (adminActive && activeAdminToken) {
        requestHeaders.Authorization = `Bearer ${activeAdminToken}`;
        requestHeaders["x-admin-token"] = activeAdminToken;
        requestHeaders["x-plan-mode"] = "premium";
      } else if (accessTokenForRequest) {
        requestHeaders.Authorization = `Bearer ${accessTokenForRequest}`;
      }
      const res = await fetchWithRetry(chatUrl, {
        method: "POST",
        headers: requestHeaders,
        body: JSON.stringify({
          message: userMsg,
          company_id: companyId,
          ...(currentFolderId ? { folder_id: currentFolderId } : {}),
          history: historyForApi,
        }),
      }, { timeoutMs: 60_000 });

      // Debug: print the entire raw HTTP response body for the company/workspace
      // chat endpoint so the exact server envelope can be inspected.
      void res
        .clone()
        .text()
        .then((rawBody) => {
          console.log("[chat] raw HTTP response status:", res.status, res.statusText);
          console.log("[chat] raw HTTP response body:", rawBody);
        })
        .catch(() => {});

      if (handleUnauthorizedChatResponse(res, chatUrl)) {
        return;
      }

      if (res.status === 429) {
        const retry = res.headers.get("Retry-After");
        let backendMessage = "";
        let backendCode = "";
        try {
          const parsed = (await res.clone().json()) as {
            message?: string;
            error?: string;
            code?: string;
          };
          backendMessage = parsed.message || parsed.error || "";
          backendCode = parsed.code || parsed.error || "";
        } catch {
          // Ignore non-JSON 429 responses and fall back to the generic message.
        }
        const isQuotaExceeded =
          backendCode === "QUESTION_QUOTA_EXCEEDED" ||
          /quota|monthly|question limit|الحد الشهري|حصتك من الأسئلة/i.test(backendMessage);
        removeEmptyAssistantPlaceholder();
        setChatAlert(
          isQuotaExceeded
            ? {
                title: t("questionQuotaExceededTitle"),
                message: t("questionQuotaExceededWarning"),
              }
            : {
                title: t("rateLimitWarningTitle"),
                message: retry
                  ? t("tooManyAttempts", { time: `${retry}s` })
                  : backendMessage || t("tooManyAttempts", { time: "a moment" }),
              },
        );
        await refreshUsageCounters();
        return;
      }

      if (!res.ok) {
        const errBody = await res.text().catch(() => "");
        let detail = `Request failed (${res.status})`;
        let code = "";
        try {
          const parsed = JSON.parse(errBody) as { message?: string; error?: string; code?: string };
          detail = parsed.message || parsed.error || detail;
          code = parsed.code || parsed.error || "";
        } catch {
          if (errBody) detail = errBody;
        }

        // A 401 here while a token is still present means the backend rejected the
        // request for a reason other than missing auth (e.g. company/token mismatch).
        // Do not hard-redirect to login in that case — that causes an unauthorized
        // loop in company/workspace mode. Only bounce when there is no token at all.
        if (res.status === 401 || detail.includes("Full authentication required")) {
          if (typeof window !== "undefined" && !getBearerAccessToken()) {
            window.location.href = "/";
          }
          return;
        }

        if (code === "TRIAL_LIMIT_REACHED") {
          detail = TRIAL_LIMIT_MESSAGE;
        }
        if (code === "QUESTION_QUOTA_EXCEEDED") {
          detail = QUESTION_QUOTA_EXCEEDED_MESSAGE;
        }
        if (res.status === 413 || /storage|quota|limit exceeded/i.test(code)) {
          detail = detail || STORAGE_LIMIT_MESSAGE;
        }
        showAssistantError(detail);
        await refreshUsageCounters();
        return;
      }

      const contentType = res.headers.get("content-type") ?? "";
      const reader = res.body?.getReader();

      if (!reader) {
        const body = contentType.includes("application/json") ? await res.json() : await res.text();
        const text =
          typeof body === "string" ? body : (extractResponseContent(body) ?? JSON.stringify(body));
        const citations = Array.isArray((body as Record<string, unknown>)?.citations)
          ? ((body as Record<string, unknown>).citations as unknown[])
          : [];
        const parsed = parseAssistantMessage(text, [], [], citations);
        setAssistantContent(
          parsed.answer,
          [],
          mergeCitationPayloads(citations, parsed.citations),
        );
        return;
      }

      const decoder = new TextDecoder();
      let assistantText = "";
      let streamSources: ChatSourceRef[] = [];
      let streamFilenames: string[] = [];
      let streamCitations: unknown[] = [];
      let streamEventName: string | null = null;
      let streamStatus: ChatStreamStatus | null = null;
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          // Debug: print each raw SSE/JSON chunk received from the chat endpoint.
          console.log("[chat] raw SSE line:", line);
          const result = processStreamLine(
            line,
            assistantText,
            streamSources,
            streamFilenames,
            streamCitations,
            streamEventName,
            streamStatus,
          );
          assistantText = result.text;
          streamSources = result.sources;
          streamFilenames = result.sourceFilenames;
          streamCitations = result.citations;
          streamEventName = result.eventName;
          if (result.status !== streamStatus) {
            streamStatus = result.status;
            setStreamStatus(streamStatus);
          }
          setAssistantContent(assistantText, streamSources, streamCitations);
        }
      }

      if (buffer.trim()) {
        // Debug: print the final buffered SSE/JSON chunk.
        console.log("[chat] raw SSE buffer:", buffer);
        const result = processStreamLine(
          buffer,
          assistantText,
          streamSources,
          streamFilenames,
          streamCitations,
          streamEventName,
          streamStatus,
        );
        assistantText = result.text;
        streamSources = result.sources;
        streamFilenames = result.sourceFilenames;
        streamCitations = result.citations;
        streamEventName = result.eventName;
        if (result.status !== streamStatus) {
          streamStatus = result.status;
          setStreamStatus(streamStatus);
        }
      }

      const parsed = parseAssistantMessage(
        assistantText,
        streamSources,
        streamFilenames,
        streamCitations,
      );
      setAssistantContent(
        parsed.answer,
        streamSources,
        mergeCitationPayloads(streamCitations, parsed.citations),
      );

      if (!parsed.answer.trim()) {
        setAssistantContent(t("emptyAssistantResponse"));
      }

      // Usage was just consumed — re-read the sidebar counters immediately.
      await refreshUsageCounters();
    } catch (err) {
      const message = isBackendUnreachableError(err)
        ? BACKEND_UNREACHABLE_MESSAGE
        : err instanceof Error
          ? err.message
          : "Something went wrong while waiting for the assistant response.";
      showAssistantError(message);
    } finally {
      setStreamStatus(null);
      setIsLoading(false);
    }
  };

  const uploadFile = async (file: File) => {
    const activeAdminToken = isAdminMode ? (adminToken ?? loadAdminToken()) : null;
    if (!file || docsUploading || uploadingRef.current || (!token && !activeAdminToken)) return;
    const uploadToken = token ?? activeAdminToken ?? "";
    uploadingRef.current = true;
    const uploadGeneration = ++uploadGenerationRef.current;

    try {
      const ALLOWED_UPLOAD_EXTENSIONS = [
        ".pdf",
        ".png",
        ".jpg",
        ".jpeg",
        ".doc",
        ".docx",
        ".txt",
      ];
      const lowerUploadName = file.name.toLowerCase();
      const uploadExt = lowerUploadName.slice(lowerUploadName.lastIndexOf("."));
      if (!ALLOWED_UPLOAD_EXTENSIONS.includes(uploadExt)) {
        toast.error("Unsupported file type. Allowed: PDF, PNG, JPG, DOC, DOCX, TXT.", {
          duration: 5000,
        });
        return;
      }

      const MAX_TRIAL_FILE_SIZE = 5 * 1024 * 1024;
      if (planMode === "free_trial" && !isAdminMode && file.size > MAX_TRIAL_FILE_SIZE) {
        toast.error("Free Trial limit: Maximum file size is 5MB.", { duration: 5000 });
        return;
      }

      const quota = activeAdminToken
        ? null
        : await fetchStorageQuotaSnapshot({
            token: uploadToken,
            planMode,
            cached: trialStatus
              ? {
                  usedBytes: trialStatus.storage_used_bytes,
                  limitBytes: trialStatus.storage_limit_bytes,
                }
              : null,
          });

      if (quota && wouldExceedStorageQuota(quota.usedBytes, quota.limitBytes, file.size)) {
        showStorageQuotaToast();
        return;
      }

      setDocsUploading(true);
      setDocsError("");
      setUploadingFilename(file.name);
      setUploadProgress({
        percent: 0,
        phase: "Starting background upload…",
        current: 0,
        total: 0,
      });

      const workspaceUserId = getWorkspaceUserIdFromToken(uploadToken);
      console.log("[UPLOAD] starting background upload", file.name);

      await uploadDocumentInBackground(file, {
        token: uploadToken,
        companyId,
        userId: workspaceUserId,
        folderId: currentFolderId,
        adminToken: activeAdminToken,
        onProgress: (progress) => {
          console.log("[UPLOAD] progress", progress.percent, progress.phase);
          setUploadProgress(progress);
        },
        onAccepted: (accepted) => {
          const id = accepted.upload_id || accepted.job_id || null;
          activeUploadIdRef.current = id;
          console.log("[UPLOAD] accepted, poll should start", id);
          setUploadProgress((prev) => ({
            percent: prev?.percent ?? 2,
            phase: "Processing on server — checking status…",
            current: prev?.current ?? 0,
            total: prev?.total ?? 0,
          }));
        },
        onComplete: async (status) => {
          activeUploadIdRef.current = null;
          setUploadProgress({
            percent: 100,
            phase: status.message || "Upload complete",
            current: 0,
            total: 0,
          });
          await refreshKnowledgeBase(currentFolderId);
          await refreshUsageCounters();
          window.setTimeout(() => {
            if (uploadGenerationRef.current === uploadGeneration) {
              setUploadProgress(null);
            }
          }, 2000);
        },
      });
    } catch (err) {
      activeUploadIdRef.current = null;
      setUploadProgress(null);
      showUploadErrorToast(err);
    } finally {
      uploadingRef.current = false;
      activeUploadIdRef.current = null;
      setDocsUploading(false);
      setUploadingFilename(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    void uploadFile(file);
  };

  const isNativeFileDrag = (e: React.DragEvent) =>
    Array.from(e.dataTransfer.types).includes("Files");

  const handleKnowledgeDragEnter = (e: React.DragEvent) => {
    if (!isNativeFileDrag(e)) return;
    e.preventDefault();
    setFileDragActive(true);
  };

  const handleKnowledgeDragOver = (e: React.DragEvent) => {
    if (!isNativeFileDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = docsUploading || !token ? "none" : "copy";
    if (!fileDragActive) setFileDragActive(true);
  };

  const handleKnowledgeDragLeave = (e: React.DragEvent) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const isOutsidePanel =
      e.clientX <= rect.left ||
      e.clientX >= rect.right ||
      e.clientY <= rect.top ||
      e.clientY >= rect.bottom;
    if (isOutsidePanel) setFileDragActive(false);
  };

  const handleKnowledgeDrop = (e: React.DragEvent) => {
    if (!isNativeFileDrag(e)) return;
    e.preventDefault();
    setFileDragActive(false);

    const files = Array.from(e.dataTransfer.files ?? []);
    if (files.length === 0) return;
    void (async () => {
      for (const file of files) {
        await uploadFile(file);
      }
    })();
  };

  // Prevent the browser from navigating away when a file is dropped outside the zone.
  useEffect(() => {
    const preventFileDropNavigation = (event: DragEvent) => {
      if (Array.from(event.dataTransfer?.types ?? []).includes("Files")) {
        event.preventDefault();
      }
    };
    window.addEventListener("dragover", preventFileDropNavigation);
    window.addEventListener("drop", preventFileDropNavigation);
    return () => {
      window.removeEventListener("dragover", preventFileDropNavigation);
      window.removeEventListener("drop", preventFileDropNavigation);
    };
  }, []);

  const handleCreateFolder = async (name: string) => {
    if (!token) return;
    setFolderCreating(true);
    try {
      await createFolder(token, name);
      await fetchFoldersList();
    } finally {
      setFolderCreating(false);
    }
  };

  const openFolder = (folderId: string) => {
    setCurrentFolderId(folderId);
    setDocsError("");
  };

  const exitFolder = () => {
    setCurrentFolderId(null);
    setDocsError("");
  };

  const handleMoveDocument = useCallback(
    async (documentId: string, folderId: string | null) => {
      if (!token) return;
      setDocsError("");
      try {
        await moveDocumentToFolder(token, documentId, folderId);
        await fetchDocs(currentFolderId);
      } catch (err) {
        setDocsError(
          isBackendUnreachableError(err)
            ? BACKEND_UNREACHABLE_MESSAGE
            : err instanceof Error
              ? err.message
              : "Failed to move document.",
        );
      }
    },
    [token, currentFolderId],
  );

  const {
    ROOT_DROP_ID,
    draggingDocId,
    movingDocId,
    dropHighlightClass,
    handleDragStart,
    handleDragEnd,
    handleDragOver,
    handleDragLeave,
    handleDropOnTarget,
    handleTouchStart,
  } = useKnowledgeBaseDragDrop({
    onMove: handleMoveDocument,
    allowRootDrop: Boolean(currentFolderId),
  });

  const handleDeleteDoc = async (id: string) => {
    setDocsError("");
    try {
      const activeAdminToken = isAdminMode ? (adminToken ?? loadAdminToken()) : null;
      const headers = activeAdminToken
        ? await buildClientHeaders({ token: null, adminToken: activeAdminToken, planMode: "premium" })
        : await buildClientHeaders({ token, planMode });
      const res = await fetchWithRetry(`${DOCUMENTS_API}/${id}`, {
        method: "DELETE",
        headers,
      });
      if (res.ok || res.status === 404) {
        // A 404 means the document was already deleted or is missing; treat it
        // as idempotent success and skip noisy error logging.
        setDocs((prev) => prev.filter((doc) => doc.id !== id));
        await refreshUsageCounters();
      } else if (res.status === 401 || res.status === 403 || res.status >= 500) {
        setDocsError(t("deleteFailedStatus", { status: res.status }));
      } else {
        setDocsError(t("deleteFailedStatus", { status: res.status }));
      }
    } catch (err) {
      setDocsError(
        isBackendUnreachableError(err) ? BACKEND_UNREACHABLE_MESSAGE : t("deleteFailed"),
      );
    }
  };

  const handleReset = () => {
    if (chatScopeKeyRef.current) {
      saveChatMessagesForScope(chatScopeKeyRef.current, [DEFAULT_WELCOME_MESSAGE]);
    }
    setMessages([DEFAULT_WELCOME_MESSAGE] as ChatMessage[]);
    setChatAlert(null);
  };

  const handleLogout = () => {
    clearAuth();
    clearWorkspaceClientState();
    chatScopeKeyRef.current = null;
    setAuth(null);
    setMessages([DEFAULT_WELCOME_MESSAGE] as ChatMessage[]);
    setDocs([]);
    setFolders([]);
    setCurrentFolderId(null);
    setDocsError("");
    setInput("");
    setTrialStatus(null);
    setTrialQuota(null);
    setQuestionUsage(null);
    clearAdminToken();
    void revokeTrustedDeviceSession();
    clearTrustedDeviceState();
    setAdminToken(null);
    setIsAdminMode(false);
    setMobileNavOpen(false);
    navigate({ to: "/" });
  };

  const handleAdminVerify = async () => {
    setAdminLoading(true);
    setAdminError("");
    try {
      const result = await fetchAdminVerify({
        username: adminUsername.trim(),
        password: adminPassword,
      });
      if (result.ok && result.admin) {
        if (!result.token) {
          setAdminError("Admin verification did not return a token.");
          return;
        }
        persistAdminToken(result.token);
        setAdminToken(result.token);
        setIsAdminMode(true);
        // Clear all stale Free Trial counters; Admin Mode does not use them.
        setTrialQuota(null);
        setTrialStatus(null);
        setQuestionUsage(null);
        setAdminModalOpen(false);
        setAdminUsername("");
        setAdminPassword("");
        setAdminError("");
      } else {
        setAdminError(
          result.message || result.error || result.detail || "Admin verification failed.",
        );
      }
    } catch (err) {
      setAdminError(
        err instanceof Error ? err.message : "Admin verification failed."
      );
    } finally {
      setAdminLoading(false);
    }
  };

  const handleCancelAdmin = () => {
    setIsAdminMode(false);
    setAdminToken(null);
    setAdminModalOpen(false);
    setAdminUsername("");
    setAdminPassword("");
    setAdminError("");
    // Clear admin state and stale counters; effects reload Free Trial data.
    clearAdminToken();
    setTrialQuota(null);
    setTrialStatus(null);
    setQuestionUsage(null);
  };

  const handleNavTab = (tab: Tab) => {
    setActiveTab(tab);
    setMobileNavOpen(false);
  };

  if (!auth) {
    return null;
  }

  const contentDir = isRtlLocale(locale) ? "rtl" : "ltr";

  const trialEmail = loadTrialEmail();
  const sidebarContent = (
    <>
      <div className="shrink-0 p-4 lg:p-6">
        <h2 className="text-lg font-bold text-white">{t("aiWorkspace")}</h2>
        <p className="mt-1 text-xs text-[#A3B8B0]">
          {t("activeCompany")} <span className="text-[#00E699]">{companyLabel}</span>
        </p>
        {planMode === "free_trial" && trialEmail ? (
          <p className="mt-2 text-[10px] text-[#A3B8B0]">
            {t("registeredEmail")} <span className="font-medium text-[#D5FBEA]">{trialEmail}</span>
          </p>
        ) : null}
        {planMode === "free_trial" && (trialQuota || isAdminMode || trialStatus)
          ? (() => {
              const isUnlimited =
                isAdminMode ||
                trialQuota?.plan?.toLowerCase() === "admin" ||
                trialQuota?.unlimited === true;
              if (isUnlimited) {
                return (
                  <div className="mt-3 rounded-lg border border-[#00E699]/20 bg-[#041C15]/45 p-3">
                    <p className="text-[10px] font-semibold text-white">
                      {t("plan")} <span className="text-[#00E699]">{t("admin")}</span>
                    </p>
                    <p className="mt-2 text-[11px] text-[#A3B8B0]">{t("unlimitedQueries")}</p>
                    <p className="mt-2.5 text-[11px] text-[#A3B8B0]">
                      {t("storage")} {t("unlimited")}
                    </p>
                  </div>
                );
              }
              if (!trialQuota && !trialStatus) return null;
              if (!trialQuota) {
                const remainingRequests = Number(trialStatus?.remaining_requests) || 0;
                const requestLimit = Number(trialStatus?.request_limit) || 5;
                const fallbackStorageUsedBytes = Number(trialStatus?.storage_used_bytes) || 0;
                const fallbackStorageLimitBytes =
                  Number(trialStatus?.storage_limit_bytes) || 5 * 1024 * 1024;
                return (
                  <div className="mt-3 rounded-lg border border-[#00E699]/20 bg-[#041C15]/45 p-3">
                    <p className="text-[10px] font-semibold text-white">
                      {t("plan")} <span className="text-[#00E699]">{t("freeTrial")}</span>
                    </p>
                    <p className="mt-2 text-[11px] text-[#A3B8B0]">
                      {t("questionsLeft", {
                        remaining: remainingRequests,
                        limit: requestLimit,
                      })}
                    </p>
                    <p className="mt-2.5 text-[11px] text-[#A3B8B0]">
                      {t("storage")} {formatStorageSize(fallbackStorageUsedBytes)} /{" "}
                      {formatStorageSize(fallbackStorageLimitBytes)}
                    </p>
                    <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded bg-[#0D3127]">
                      <div
                        className="h-full rounded bg-[#00E699]"
                        style={{
                          width: `${Math.min(
                            100,
                            Math.max(
                              0,
                              (fallbackStorageUsedBytes /
                                Math.max(1, fallbackStorageLimitBytes)) *
                                100,
                            ),
                          )}%`,
                        }}
                      />
                    </div>
                  </div>
                );
              }
              const queriesUsed = Number(trialQuota.queries_used) || 0;
              const queriesLimit = Number(trialQuota.queries_limit) || 5;
              const queriesRemaining = Math.max(0, queriesLimit - queriesUsed);
              const storageUsedBytes = Number(trialQuota.storage_used_bytes) || 0;
              const storageLimitBytes = Number(trialQuota.storage_limit_bytes) || 5 * 1024 * 1024;
              return (
                <div className="mt-3 rounded-lg border border-[#00E699]/20 bg-[#041C15]/45 p-3">
                  <p className="text-[10px] font-semibold text-white">
                    {t("plan")} <span className="text-[#00E699]">{t("freeTrial")}</span>
                  </p>
                  <p className="mt-2 text-[11px] text-[#A3B8B0]">
                    {t("sovereignQueriesRemaining", {
                      remaining: queriesRemaining,
                      limit: queriesLimit,
                    })}
                  </p>
                  <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded bg-[#0D3127]">
                    <div
                      className="h-full rounded bg-[#00E699]"
                      style={{
                        width: `${Math.min(
                          100,
                          Math.max(0, (queriesUsed / Math.max(1, queriesLimit)) * 100),
                        )}%`,
                      }}
                    />
                  </div>
                  <p className="mt-2.5 text-[11px] text-[#A3B8B0]">
                    {t("knowledgeBaseStorageUsed", {
                      used: formatStorageSize(storageUsedBytes),
                      limit: formatStorageSize(storageLimitBytes),
                    })}
                  </p>
                  <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded bg-[#0D3127]">
                    <div
                      className="h-full rounded bg-[#00E699]"
                      style={{
                        width: `${Math.min(
                          100,
                          Math.max(0, (storageUsedBytes / Math.max(1, storageLimitBytes)) * 100),
                        )}%`,
                      }}
                    />
                  </div>
                </div>
              );
            })()
          : null}
        {planMode !== "free_trial" && questionUsage ? (
          <div className="mt-3 rounded-lg border border-[#00E699]/20 bg-[#041C15]/45 p-2">
            <p className="text-[10px] text-[#A3B8B0]">
              {t("questionsUsed", {
                used: questionUsage.used,
                limit: questionUsage.limit,
              })}
            </p>
            {questionUsage.storageUnlimited ? (
              <p className="mt-2.5 text-[11px] text-[#A3B8B0]">
                {t("storage")} {formatStorageSize(questionUsage.storageUsedBytes ?? 0)} / {t("unlimited")}
              </p>
            ) : questionUsage.storageLimitBytes && questionUsage.storageLimitBytes > 0 ? (
              <>
                <p className="mt-2.5 text-[11px] text-[#A3B8B0]">
                  {t("storage")} {formatStorageSize(questionUsage.storageUsedBytes ?? 0)} /{" "}
                  {formatStorageSize(questionUsage.storageLimitBytes)}
                </p>
                <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded bg-[#0D3127]">
                  <div
                    className="h-full rounded bg-[#00E699]"
                    style={{
                      width: `${Math.min(
                        100,
                        Math.max(
                          0,
                          ((questionUsage.storageUsedBytes ?? 0) /
                            Math.max(1, questionUsage.storageLimitBytes)) *
                            100,
                        ),
                      )}%`,
                    }}
                  />
                </div>
              </>
            ) : null}
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded bg-[#0D3127]">
              <div
                className="h-full rounded bg-[#00E699]"
                style={{
                  width: `${Math.min(
                    100,
                    Math.max(0, (questionUsage.used / Math.max(1, questionUsage.limit)) * 100),
                  )}%`,
                }}
              />
            </div>
          </div>
        ) : null}
      </div>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 pb-2">
        <button
          type="button"
          onClick={() => handleNavTab("knowledge")}
          className={`flex min-h-[44px] w-full items-center gap-3 rounded-xl px-4 py-3 text-sm font-semibold transition-all ${
            activeTab === "knowledge"
              ? "bg-[#054232] text-white shadow-[0_0_12px_rgba(5,66,50,0.5)]"
              : "bg-[#041C15]/50 text-[#A3B8B0] hover:bg-[#054232]/30"
          }`}
        >
          <FolderOpen size={18} />
          {t("knowledgeBase")}
        </button>
        <button
          type="button"
          onClick={() => handleNavTab("chat")}
          className={`flex min-h-[44px] w-full items-center gap-3 rounded-xl px-4 py-3 text-sm font-semibold transition-all ${
            activeTab === "chat"
              ? "bg-[#054232] text-white shadow-[0_0_12px_rgba(5,66,50,0.5)]"
              : "bg-[#041C15]/50 text-[#A3B8B0] hover:bg-[#054232]/30"
          }`}
        >
          <MessageSquare size={18} />
          {t("privaAiChat")}
        </button>
      </div>

      <div className="shrink-0 space-y-2 p-4">
        <button
          type="button"
          onClick={handleLogout}
          className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-[#041C15]/60 px-4 py-3 text-xs font-bold uppercase tracking-wider text-[#A3B8B0] transition-all hover:bg-red-900/20 hover:text-red-400"
        >
          <LogOut size={16} />
          {t("logout")}
        </button>
      </div>
    </>
  );

  return (
    <div className="relative h-screen max-h-screen h-dvh max-h-dvh min-h-0 w-full overflow-hidden">
      {/* Background video */}
      <video
        autoPlay
        loop
        muted
        playsInline
        className="pointer-events-none absolute inset-0 h-full w-full object-cover"
      >
        <source src="/videos/bg_video.mp4" type="video/mp4" />
      </video>
      <div className="absolute inset-0 bg-gradient-to-b from-[#041C15]/85 via-[#0B2B22]/75 to-[#041C15]/90" />

      {/* App shell: stacks on mobile, side-by-side on desktop */}
      <div
        className="relative z-10 flex h-full max-h-full w-full min-w-0 flex-col overflow-hidden lg:flex-row"
        dir="ltr"
      >
        {mobileNavOpen ? (
          <button
            type="button"
            className="fixed inset-0 z-40 bg-black/60 backdrop-blur-sm lg:hidden"
            aria-label={t("closeNavMenu")}
            onClick={() => setMobileNavOpen(false)}
          />
        ) : null}

        <aside
          className={`fixed inset-y-0 left-0 z-50 flex w-[min(100vw-3rem,20rem)] max-w-full flex-col border-r border-[#00E699]/10 backdrop-blur-md transition-transform duration-300 ease-in-out lg:hidden ${
            mobileNavOpen ? "translate-x-0" : "-translate-x-full"
          }`}
          style={{ background: "rgba(4, 28, 21, 0.95)" }}
          inert={!mobileNavOpen}
        >
          <div className="flex shrink-0 items-center justify-between border-b border-[#00E699]/10 px-4 py-3">
            <p className="text-sm font-semibold text-white">{t("navigation")}</p>
            <button
              type="button"
              onClick={() => setMobileNavOpen(false)}
              className="flex h-10 w-10 items-center justify-center rounded-lg border border-[#00E699]/20 bg-[#041C15]/60 text-white"
              aria-label={t("closeNavMenu")}
            >
              <X size={18} />
            </button>
          </div>
          {sidebarContent}
        </aside>

        <aside
          className="relative z-10 hidden h-full max-h-full min-h-0 w-64 shrink-0 flex-col border-r border-[#00E699]/10 backdrop-blur-md lg:flex xl:w-72"
          style={{ background: "rgba(4, 28, 21, 0.55)" }}
        >
          {sidebarContent}
        </aside>

        {/* Main workspace — RTL/LTR for text only; scroll contained here */}
        <main
          className="relative z-10 flex h-full min-h-0 w-full min-w-0 flex-1 flex-col overflow-hidden"
          dir={contentDir}
        >
          <div className="flex shrink-0 items-center gap-3 border-b border-[#00E699]/10 px-4 py-3 backdrop-blur-sm lg:hidden">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-[#00E699]/20 bg-[#041C15]/60 text-white"
              aria-label={t("openNavMenu")}
              aria-expanded={mobileNavOpen}
            >
              <Menu size={20} />
            </button>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold text-white">
                {activeTab === "chat" ? t("privaAiChatTitle") : t("knowledgeBaseTitle")}
              </p>
              <p className="truncate text-xs text-[#A3B8B0]">{companyLabel}</p>
            </div>
          </div>
          {activeTab === "chat" ? (
            <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">
              {/* Chat header */}
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[#00E699]/10 px-4 py-3 backdrop-blur-sm sm:px-6 sm:py-4">
                <h3 className="text-sm font-semibold text-white sm:text-base">
                  {t("privaAiChatTitle")}
                </h3>
                <button
                  type="button"
                  onClick={handleReset}
                  className="flex min-h-[40px] items-center gap-2 rounded-lg bg-[#041C15]/60 px-3 py-2 text-xs font-medium text-[#A3B8B0] transition-all hover:bg-[#00E699]/10 hover:text-[#00E699]"
                >
                  <Trash2 size={14} />
                  <span className="hidden sm:inline">{t("resetDiscussion")}</span>
                  <span className="sm:hidden">{t("reset")}</span>
                </button>
                {planMode === "free_trial" && (
                  <button
                    type="button"
                    onClick={() => setAdminModalOpen(true)}
                    className={`flex min-h-[40px] items-center gap-2 rounded-lg bg-[#041C15]/60 px-3 py-2 text-xs font-medium text-[#A3B8B0] transition-all hover:bg-[#00E699]/10 hover:text-[#00E699] ${isAdminMode ? "bg-[#00E699]/20 text-[#00E699]" : ""}`}
                  >
                    <User size={14} />
                    <span className="hidden sm:inline">
                      {isAdminMode ? t("adminModeActive") : t("areYouAdmin")}
                    </span>
                    <span className="sm:hidden">
                      {isAdminMode ? t("adminModeActive") : t("admin")}
                    </span>
                  </button>
                )}
              </div>

              {chatAlert ? (
                <div
                  role="alert"
                  aria-live="assertive"
                  className="mx-4 mt-3 flex shrink-0 items-start gap-3 rounded-xl border border-red-500/60 bg-red-950/90 px-4 py-3 text-red-50 shadow-[0_0_24px_rgba(239,68,68,0.2)] sm:mx-6"
                >
                  <AlertTriangle size={18} className="mt-0.5 shrink-0 text-red-300" />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-red-100">{chatAlert.title}</p>
                    <p className="mt-1 text-xs leading-relaxed text-red-100/90">
                      {chatAlert.message}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setChatAlert(null)}
                    className="rounded-md p-1 text-red-200 transition-colors hover:bg-red-500/20 hover:text-white"
                    aria-label={t("close")}
                  >
                    <X size={16} />
                  </button>
                </div>
              ) : null}

              {/* Messages feed — only this region scrolls vertically */}
              <div
                className="min-h-0 flex-1 space-y-4 overflow-y-auto overflow-x-hidden p-4 sm:p-6"
                dir={contentDir}
              >
                {messages.map((msg, idx) => {
                  const isUser = msg.role === "user";
                  const isStreamingMsg = isLoading && !isUser && idx === messages.length - 1;
                  const assistantParsed = isUser
                    ? null
                    : parseAssistantMessage(
                        msg.content,
                        msg.sources || [],
                        [],
                        msg.citations || [],
                      );
                  const copyText = isUser
                    ? msg.content
                    : assistantParsed?.answer?.trim() || stripCitationNoise(msg.content);

                  return (
                    <div
                      key={idx}
                      className={`flex w-full ${isUser ? "justify-end" : "justify-start"}`}
                    >
                      <div
                        className={`flex min-w-0 max-w-[85%] items-start gap-1 sm:max-w-[75%] ${
                          isUser ? "flex-row-reverse" : "flex-row"
                        }`}
                      >
                        <div
                          className={`min-w-0 flex-1 overflow-x-hidden rounded-2xl px-5 py-3 text-sm leading-relaxed ${
                            isUser
                              ? "bg-white text-[#041C15] shadow-lg"
                              : "bg-[#054232]/70 text-white backdrop-blur-sm"
                          }`}
                        >
                          {isUser ? (
                            <div className="whitespace-pre-wrap text-start" dir="auto">
                              {msg.content}
                            </div>
                          ) : (
                            <AssistantMessage
                              content={msg.content}
                              parsed={assistantParsed}
                              locale={locale}
                              isStreaming={isStreamingMsg}
                            />
                          )}
                        </div>
                        <div className="shrink-0 self-start pt-0.5">
                          <ChatMessageActions
                            text={copyText}
                            menuAlign={isUser ? "end" : "start"}
                          />
                        </div>
                      </div>
                    </div>
                  );
                })}
                {isLoading &&
                  !String(messages[messages.length - 1]?.content || "").length && (
                    <div className="flex justify-start">
                      <div
                        role="status"
                        aria-live="polite"
                        className="rounded-2xl bg-[#054232]/50 px-5 py-3 text-sm text-[#A3B8B0]"
                      >
                        <span className="inline-flex items-center gap-1">
                          <span
                            className="inline-block h-2 w-2 animate-pulse rounded-full bg-[#00E699]"
                            style={{ animationDelay: "0ms" }}
                          />
                          <span
                            className="inline-block h-2 w-2 animate-pulse rounded-full bg-[#00E699]"
                            style={{ animationDelay: "200ms" }}
                          />
                          <span
                            className="inline-block h-2 w-2 animate-pulse rounded-full bg-[#00E699]"
                            style={{ animationDelay: "400ms" }}
                          />
                          &nbsp;
                          {streamStatus === "retrieving"
                            ? "Retrieving relevant sources..."
                            : streamStatus === "generating"
                              ? "Generating answer..."
                              : t("aiThinking")}
                        </span>
                      </div>
                    </div>
                  )}
                <div ref={messagesEndRef} />
              </div>

              {/* Input area */}
              <div className="shrink-0 border-t border-[#00E699]/10 p-3 backdrop-blur-sm sm:p-4">
                {currentFolder ? (
                  <p className="mb-2 text-xs text-[#00E699]/90">
                    {t("chatScopedToFolder")}{" "}
                    <span className="font-semibold text-white">{currentFolder.name}</span>
                  </p>
                ) : null}
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
                  <input
                    value={input}
                    maxLength={8000}
                    dir="auto"
                    onChange={(e) => setInput(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && handleSend()}
                    placeholder={
                      currentFolder
                        ? t("askAboutFolder", { folderName: currentFolder.name })
                        : t("askKnowledgeBase")
                    }
                    className="min-h-[44px] w-full min-w-0 flex-1 rounded-xl border border-[#00E699]/20 bg-[#041C15]/50 px-4 py-3 text-sm text-white placeholder-[#A3B8B0]/50 outline-none transition-all focus:border-[#00E699]/50 focus:ring-1 focus:ring-[#00E699]/30"
                  />
                  <button
                    type="button"
                    onClick={handleSend}
                    disabled={isLoading || !input.trim()}
                    className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl px-5 py-3 text-xs font-bold uppercase tracking-wider text-white transition-all hover:brightness-110 disabled:opacity-40 sm:w-auto"
                    style={{
                      background: "#054232",
                      boxShadow: "0 0 12px rgba(5, 66, 50, 0.5)",
                    }}
                  >
                    <Send size={16} />
                    {t("send")}
                  </button>
                </div>
              </div>
            </div>
          ) : (
            /* Knowledge base panel */
            <div
              className={`relative flex h-full min-h-0 flex-1 flex-col overflow-hidden transition-shadow ${
                fileDragActive ? "ring-2 ring-inset ring-[#00E699]/70" : ""
              }`}
              onDragEnter={handleKnowledgeDragEnter}
              onDragOver={handleKnowledgeDragOver}
              onDragLeave={handleKnowledgeDragLeave}
              onDrop={handleKnowledgeDrop}
            >
              {fileDragActive ? (
                <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-[#041C15]/85 p-4 backdrop-blur-sm">
                  <div
                    role="status"
                    aria-live="polite"
                    className="flex w-full max-w-md flex-col items-center gap-3 rounded-2xl border-2 border-dashed border-[#00E699]/60 bg-[#054232]/40 px-6 py-10 text-center shadow-[0_0_32px_rgba(0,230,153,0.18)]"
                  >
                    <span className="flex h-14 w-14 items-center justify-center rounded-full bg-[#054232]/70">
                      <Upload
                        size={28}
                        className={docsUploading ? "text-[#00E699]/50" : "text-[#00E699]"}
                      />
                    </span>
                    <div>
                      <p className="text-sm font-semibold text-white">
                        {docsUploading ? t("uploading") : t("dropFileToUpload")}
                      </p>
                      <p className="mt-1 text-xs text-[#A3B8B0]">
                        {docsUploading ? t("dropFileUploadBusyHint") : t("dropFileToUploadHint")}
                      </p>
                    </div>
                  </div>
                </div>
              ) : null}
              <div className="flex shrink-0 flex-col gap-3 border-b border-[#00E699]/10 px-4 py-3 backdrop-blur-sm sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:px-6 sm:py-4">
                <div className="min-w-0 flex-1">
                  <h3 className="text-sm font-semibold text-white sm:text-base">
                    {t("knowledgeBaseTitle")}
                  </h3>
                  <div className="mt-1 flex flex-wrap items-center gap-1 text-xs text-[#A3B8B0]">
                    <button
                      type="button"
                      data-folder-drop-id={ROOT_DROP_ID}
                      onClick={() => {
                        if (draggingDocId || movingDocId) return;
                        exitFolder();
                      }}
                      onDragOver={currentFolderId ? handleDragOver(ROOT_DROP_ID) : undefined}
                      onDragLeave={currentFolderId ? handleDragLeave(ROOT_DROP_ID) : undefined}
                      onDrop={currentFolderId ? handleDropOnTarget(ROOT_DROP_ID) : undefined}
                      className={`rounded px-1 transition-colors hover:text-[#00E699] ${!currentFolderId ? "font-semibold text-white" : ""} ${currentFolderId ? dropHighlightClass(ROOT_DROP_ID) : ""}`}
                      title={currentFolderId ? t("dropToRoot") : undefined}
                    >
                      {t("root")}
                    </button>
                    {currentFolder ? (
                      <>
                        <ChevronRight size={12} className="opacity-60" />
                        <span className="truncate font-semibold text-white">
                          {currentFolder.name}
                        </span>
                      </>
                    ) : null}
                  </div>
                  <p className="mt-0.5 text-xs text-[#A3B8B0]">
                    {t("documentsInView", { count: safeDocs.length })}
                    {!currentFolderId && safeFolders.length > 0
                      ? ` · ${t("foldersCount", { count: safeFolders.length })}`
                      : ""}
                  </p>
                </div>
                <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:flex-wrap sm:items-center">
                  <button
                    type="button"
                    onClick={() => setFolderModalOpen(true)}
                    disabled={docsUploading || Boolean(currentFolderId)}
                    className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg border border-[#00E699]/25 px-4 py-2 text-xs font-bold uppercase tracking-wider text-[#00E699] transition-all hover:bg-[#054232]/40 disabled:opacity-40 sm:w-auto"
                    title={currentFolderId ? t("createFoldersFromRoot") : undefined}
                  >
                    <Folder size={14} />
                    {t("newFolder")}
                  </button>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={docsUploading}
                    className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg px-4 py-2 text-xs font-bold uppercase tracking-wider text-white transition-all hover:brightness-110 disabled:opacity-50 sm:w-auto"
                    style={{
                      background: "#054232",
                      boxShadow: "0 0 12px rgba(5, 66, 50, 0.4)",
                    }}
                  >
                    <Upload size={14} />
                    {docsUploading ? t("uploading") : t("uploadDocument")}
                  </button>
                </div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".pdf,.png,.jpg,.jpeg,.doc,.docx,.txt"
                  className="hidden"
                  onChange={handleFileUpload}
                />
              </div>

              {uploadProgress && (
                <UploadProgressCard
                  progress={uploadProgress}
                  filename={uploadingFilename ?? undefined}
                  locale={locale}
                />
              )}

              <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden p-4 sm:p-6">
                {draggingDocId && !currentFolderId ? (
                  <p className="mb-3 rounded-lg border border-[#00E699]/25 bg-[#054232]/30 px-3 py-2 text-xs text-[#00E699]">
                    {t("dragFileToFolder")}
                  </p>
                ) : null}
                {draggingDocId && currentFolderId ? (
                  <p className="mb-3 rounded-lg border border-[#00E699]/25 bg-[#054232]/30 px-3 py-2 text-xs text-[#00E699]">
                    {t("dropOnRootPrefix")} <span className="font-semibold">{t("root")}</span>{" "}
                    {t("dropOnRootSuffix")}
                  </p>
                ) : null}

                {docsLoading ? (
                  <div className="flex flex-col items-center justify-center gap-3 py-16 text-sm text-[#A3B8B0]">
                    <span className="inline-block h-8 w-8 animate-spin rounded-full border-2 border-[#00E699]/30 border-t-[#00E699]" />
                    {t("loadingDocuments")}
                  </div>
                ) : !currentFolderId && safeFolders.length === 0 && safeDocs.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-[#00E699]/20 bg-[#041C15]/40 px-6 py-16 text-center backdrop-blur-sm">
                    <FolderOpen size={32} className="mx-auto mb-3 text-[#00E699]/60" />
                    <p className="text-sm font-medium text-white">{t("noDocumentsYet")}</p>
                    <p className="mt-1 text-xs text-[#A3B8B0]">{t("noDocumentsHint")}</p>
                  </div>
                ) : currentFolderId && safeDocs.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-[#00E699]/20 bg-[#041C15]/40 px-6 py-16 text-center backdrop-blur-sm">
                    <Folder size={32} className="mx-auto mb-3 text-[#00E699]/60" />
                    <p className="text-sm font-medium text-white">{t("folderEmpty")}</p>
                    <p className="mt-1 text-xs text-[#A3B8B0]">{t("folderEmptyHint")}</p>
                  </div>
                ) : (
                  <div className="space-y-4">
                    {!currentFolderId && safeFolders.length > 0 ? (
                      <div>
                        <div className="mb-3 text-[10px] font-bold uppercase tracking-widest text-[#A3B8B0]">
                          {t("folders")}
                        </div>
                        <ul className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
                          {safeFolders.map((folder) => (
                            <li
                              key={folder.id}
                              data-folder-drop-id={folder.id}
                              onDragOver={handleDragOver(folder.id)}
                              onDragLeave={handleDragLeave(folder.id)}
                              onDrop={handleDropOnTarget(folder.id)}
                              className={`overflow-hidden rounded-2xl border border-[#00E699]/15 backdrop-blur-md transition-colors ${dropHighlightClass(folder.id)}`}
                              style={{ background: "rgba(4, 28, 21, 0.55)" }}
                            >
                              <button
                                type="button"
                                onClick={() => {
                                  if (draggingDocId || movingDocId) return;
                                  openFolder(folder.id);
                                }}
                                className="flex min-h-[88px] w-full items-center gap-3 px-4 py-4 text-left transition-colors hover:bg-[#054232]/25"
                              >
                                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[#054232]/60">
                                  <Folder size={18} className="text-[#00E699]" />
                                </span>
                                <div className="min-w-0 flex-1">
                                  <p className="truncate text-sm font-medium text-white">
                                    {folder.name}
                                  </p>
                                  <p className="mt-0.5 text-xs text-[#A3B8B0]">
                                    {draggingDocId ? t("dropFileHere") : t("openFolder")}
                                  </p>
                                </div>
                                <ChevronRight size={16} className="shrink-0 text-[#00E699]/70" />
                              </button>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : null}

                    {safeDocs.length > 0 ? (
                      <div>
                        <div className="mb-3 text-[10px] font-bold uppercase tracking-widest text-[#A3B8B0]">
                          {t("documents")}
                        </div>
                        <ul className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
                          {safeDocs.map((doc) => (
                            <li
                              key={doc.id}
                              draggable={!docsUploading && movingDocId !== doc.id}
                              onDragStart={handleDragStart(doc.id)}
                              onDragEnd={handleDragEnd}
                              onTouchStart={handleTouchStart(doc.id)}
                              className={`flex min-h-[120px] flex-col rounded-2xl border border-[#00E699]/15 p-4 backdrop-blur-md transition-colors hover:bg-[#054232]/20 ${
                                draggingDocId === doc.id ? "opacity-50" : ""
                              } ${movingDocId === doc.id ? "pointer-events-none opacity-40" : "cursor-grab active:cursor-grabbing"}`}
                              style={{ background: "rgba(4, 28, 21, 0.55)" }}
                              title={t("dragToFolder")}
                            >
                              <div className="flex min-w-0 flex-1 items-start gap-3">
                                <span
                                  className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center text-[#00E699]/50"
                                  aria-hidden
                                >
                                  <GripVertical size={14} />
                                </span>
                                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[#054232]/60">
                                  <FolderOpen size={16} className="text-[#00E699]" />
                                </span>
                                <div className="min-w-0 flex-1">
                                  <p className="line-clamp-2 text-sm font-medium text-white">
                                    {doc.filename}
                                  </p>
                                  <p className="mt-1 text-xs text-[#A3B8B0]">
                                    {formatDocumentDate(doc.uploadedAt)}
                                  </p>
                                </div>
                              </div>
                              <div className="mt-3 flex justify-end border-t border-[#00E699]/10 pt-3">
                                <button
                                  type="button"
                                  onClick={() => handleDeleteDoc(doc.id)}
                                  onTouchStart={(e) => e.stopPropagation()}
                                  className="flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg border border-transparent px-3 py-2 text-base transition-all hover:border-red-500/30 hover:bg-red-900/25"
                                  aria-label={t("deleteDocumentNamed", { name: doc.filename })}
                                  title={t("deleteDocument")}
                                >
                                  🗑️
                                </button>
                              </div>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : null}
                  </div>
                )}
              </div>

              <NewFolderModal
                open={folderModalOpen}
                loading={folderCreating}
                onClose={() => setFolderModalOpen(false)}
                onCreate={handleCreateFolder}
              />

            </div>
          )}
          {planMode === "free_trial" && adminModalOpen && (
            <div
              className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
              role="presentation"
              onClick={() => setAdminModalOpen(false)}
            >
              <div
                className="w-full max-w-md rounded-2xl border border-[#00E699]/20 p-6 shadow-xl"
                style={{ background: "rgba(4, 28, 21, 0.95)" }}
                role="dialog"
                aria-modal="true"
                aria-labelledby="admin-modal-title"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="mb-4 flex items-center justify-between">
                  <h3
                    id="admin-modal-title"
                    className="flex items-center gap-2 text-base font-semibold text-white"
                  >
                    <User size={18} className="text-[#00E699]" />
                    {t("adminVerifyTitle")}
                  </h3>
                  <button
                    type="button"
                    className="rounded-lg p-1 text-[#A3B8B0] hover:bg-[#054232]/50 hover:text-white"
                    onClick={handleCancelAdmin}
                    disabled={adminLoading}
                    aria-label={t("close")}
                  >
                    <X size={18} />
                  </button>
                </div>
                <form onSubmit={(e) => { e.preventDefault(); handleAdminVerify(); }}>
                  <label
                    className="mb-1 block text-xs font-medium text-[#A3B8B0]"
                    htmlFor="adminUsername"
                  >
                    {t("adminUsername")}
                  </label>
                  <input
                    id="adminUsername"
                    type="text"
                    value={adminUsername}
                    onChange={(e) => {
                      setAdminUsername(e.target.value);
                      setAdminError("");
                    }}
                    placeholder={t("adminUsernamePlaceholder")}
                    className="w-full rounded-xl border border-[#00E699]/20 bg-[#041C15]/50 px-4 py-3 text-sm text-white outline-none focus:border-[#00E699]/50"
                    autoFocus
                    disabled={adminLoading}
                  />
                  <label
                    className="mt-3 mb-1 block text-xs font-medium text-[#A3B8B0]"
                    htmlFor="adminPassword"
                  >
                    {t("adminPassword")}
                  </label>
                  <input
                    id="adminPassword"
                    type="password"
                    value={adminPassword}
                    onChange={(e) => {
                      setAdminPassword(e.target.value);
                      setAdminError("");
                    }}
                    placeholder={t("adminPasswordPlaceholder")}
                    className="w-full rounded-xl border border-[#00E699]/20 bg-[#041C15]/50 px-4 py-3 text-sm text-white outline-none focus:border-[#00E699]/50"
                    disabled={adminLoading}
                  />
                  {adminError ? (
                    <p className="mt-2 text-sm text-red-300" role="alert">
                      {adminError}
                    </p>
                  ) : null}
                  <div className="mt-6 flex justify-end gap-2">
                    <button
                      type="button"
                      className="rounded-lg px-4 py-2 text-xs font-semibold uppercase text-[#A3B8B0] hover:text-white"
                      onClick={handleCancelAdmin}
                      disabled={adminLoading}
                    >
                      {t("cancel")}
                    </button>
                    <button
                      type="submit"
                      className="rounded-lg px-4 py-2 text-xs font-bold uppercase tracking-wider text-white disabled:opacity-50"
                      style={{ background: "#054232" }}
                      disabled={adminLoading}
                    >
                      {adminLoading ? t("verifying") : t("verify")}
                    </button>
                  </div>
                </form>
                {isAdminMode && (
                  <div className="mt-4 p-3 rounded-lg border border-[#00E699]/20 bg-[#00E699]/10">
                    <p className="text-xs text-[#00E699] font-medium">
                      {t("adminModeActiveMsg")}
                    </p>
                    <button
                      type="button"
                      onClick={handleCancelAdmin}
                      className="mt-2 text-xs text-[#A3B8B0] underline underline-offset-4 hover:text-white"
                    >
                      {t("disableAdminMode")}
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
