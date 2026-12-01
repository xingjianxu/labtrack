import * as React from "react";
import { api, originHeader, type SessionInfo } from "./api";

export interface RuntimeStatus {
  sha: string | null;
  healthy: boolean | null;
}

interface SessionContextValue {
  session: SessionInfo | null;
  loading: boolean;
  runtime: RuntimeStatus;
  refreshSession: () => Promise<SessionInfo | null>;
  setSession: React.Dispatch<React.SetStateAction<SessionInfo | null>>;
  logout: () => Promise<void>;
}

const SessionContext = React.createContext<SessionContextValue | null>(null);

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = React.useState<SessionInfo | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [runtime, setRuntime] = React.useState<RuntimeStatus>({ sha: null, healthy: null });

  const refreshSession = React.useCallback(async (): Promise<SessionInfo | null> => {
    const res = await api.GET("/api/session");
    if (res.data) {
      const next = res.data as SessionInfo;
      setSession(next);
      return next;
    }
    setSession(null);
    return null;
  }, []);

  const refreshRuntime = React.useCallback(async () => {
    const [versionRes, healthRes] = await Promise.all([
      api.GET("/api/version"),
      api.GET("/api/health"),
    ]);
    setRuntime({
      sha: versionRes.data?.sha ?? healthRes.data?.sha ?? null,
      healthy: healthRes.data?.status === "ok",
    });
  }, []);

  React.useEffect(() => {
    let active = true;
    Promise.all([refreshSession(), refreshRuntime()]).finally(() => {
      if (active) setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [refreshSession, refreshRuntime]);

  const logout = React.useCallback(async () => {
    await api.DELETE("/api/session", { params: { header: originHeader() } });
    setSession(null);
  }, []);

  const value = React.useMemo(
    () => ({ session, loading, runtime, refreshSession, setSession, logout }),
    [session, loading, runtime, refreshSession, logout],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession() {
  const ctx = React.useContext(SessionContext);
  if (!ctx) throw new Error("useSession must be used inside SessionProvider");
  return ctx;
}
