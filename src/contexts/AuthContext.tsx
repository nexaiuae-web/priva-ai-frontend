import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  type AuthSession,
  clearAuthSession,
  clearTrialSessionStorage,
  getAccessToken,
  getPreAuthToken,
  isFaceVerifiedForCurrentSession,
  isJwtExpired,
  loadAdminToken,
  loadAuthSession,
  loadPlanMode,
  loadTrialEmail,
  loadTrustedDeviceState,
  persistAccessTokenSession,
  persistAuthSession,
  refreshAuthCompanyMetadata,
  refreshTrustedDeviceSession,
  setFaceVerifiedForToken,
} from "../lib/api";

export type AuthContextValue = {
  session: AuthSession | null;
  /** True when any Stage-1 or Stage-2 token exists. */
  isAuthenticated: boolean;
  /** True after FaceID (or free-trial guest bypass). */
  isFaceIdVerified: boolean;
  /** Stage-1 token from login; used only for `/api/auth/verify-face`. */
  preAuthToken: string | null;
  /** Stage-2 token; required for `/api/chat` and other protected APIs. */
  accessToken: string | null;
  /** Persist Stage-1 `pre_auth_token` after username/password login. */
  persistLogin: (loginPayload: unknown, username: string) => AuthSession;
  /** Swap to Stage-2 `access_token` after successful FaceID. */
  completeFaceVerification: (accessToken: string) => AuthSession;
  /** Clear all tokens and local auth state. */
  clearAuth: () => void;
  /** Re-read tokens from storage into React state. */
  refreshFromStorage: () => void;
  /** Refresh company/user metadata from `/api/auth/me` when a token exists. */
  refreshCompanyMetadata: () => Promise<void>;
  /** Restore a valid 72-hour trusted free-trial session without an OTP. */
  restoreTrustedDevice: () => Promise<AuthSession | null>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<AuthSession | null>(() => loadAuthSession());

  const refreshFromStorage = useCallback(() => {
    setSession(loadAuthSession());
  }, []);

  const refreshCompanyMetadata = useCallback(async () => {
    const token =
      session?.token ?? session?.accessToken ?? getAccessToken() ?? getPreAuthToken();
    if (!token || token === "trial_guest" || isJwtExpired(token)) return;
    try {
      const updated = await refreshAuthCompanyMetadata(token, loadPlanMode());
      if (updated) setSession(updated);
    } catch {
      /* ignore */
    }
  }, [session]);

  const restoreTrustedDevice = useCallback(async (): Promise<AuthSession | null> => {
    if (loadPlanMode() !== "free_trial" || loadAdminToken()) return null;

    const current = loadAuthSession();
    const currentToken =
      current?.accessToken ?? current?.token ?? getAccessToken() ?? getPreAuthToken();
    if (currentToken && currentToken !== "trial_guest" && !isJwtExpired(currentToken)) {
      return null;
    }
    const candidateEmail =
      loadTrustedDeviceState()?.email || loadTrialEmail().trim().toLowerCase();
    if (!candidateEmail) return null;

    const restored = await refreshTrustedDeviceSession({ email: candidateEmail });
    if (restored) {
      setSession(restored);
      return restored;
    }

    // Expired or revoked trust must fall back to the OTP modal instead of
    // leaving a dead free-trial token around. Never touch Admin/workspace tokens.
    if (currentToken && currentToken !== "trial_guest" && isJwtExpired(currentToken)) {
      clearTrialSessionStorage();
      setSession(loadAuthSession());
    }
    return null;
  }, []);

  const persistLogin = useCallback((loginPayload: unknown, username: string) => {
    const next = persistAuthSession(loginPayload, username);
    setSession(next);
    return next;
  }, []);

  const completeFaceVerification = useCallback((accessToken: string) => {
    const next = persistAccessTokenSession(accessToken);
    setFaceVerifiedForToken(accessToken);
    setSession(next);
    return next;
  }, []);

  const clearAuth = useCallback(() => {
    clearAuthSession();
    setSession(null);
  }, []);

  useEffect(() => {
    void restoreTrustedDevice();
    void refreshCompanyMetadata();
    // Run once on mount: restore a valid trusted free-trial device first, and
    // hydrate metadata only for non-expired existing sessions.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const value = useMemo<AuthContextValue>(() => {
    const preAuthToken = session?.preAuthToken ?? getPreAuthToken();
    const accessToken = session?.accessToken ?? getAccessToken();
    const isFaceIdVerified =
      isFaceVerifiedForCurrentSession() || loadPlanMode() === "free_trial";

    return {
      session,
      isAuthenticated: Boolean(preAuthToken || accessToken || session?.token),
      isFaceIdVerified,
      preAuthToken,
      accessToken,
      persistLogin,
      completeFaceVerification,
      clearAuth,
      refreshFromStorage,
      refreshCompanyMetadata,
      restoreTrustedDevice,
    };
  }, [
    session,
    persistLogin,
    completeFaceVerification,
    clearAuth,
    refreshFromStorage,
    refreshCompanyMetadata,
    restoreTrustedDevice,
  ]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return ctx;
}
