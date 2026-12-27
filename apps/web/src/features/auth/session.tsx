import { getSession } from "./queries";
import * as React from "react";
import { api, errorMessage, originHeader, type ActorInfo, type SessionInfo } from "../../lib/api";

export interface RuntimeStatus {
  sha: string | null;
  healthy: boolean | null;
}

type ExitGuard = (exit: () => Promise<void>) => Promise<boolean | void>;

interface SessionContextValue {
  session: SessionInfo | null;
  loading: boolean;
  invalidSwitch: boolean;
  sessionUnavailable: string | null;
  restore: () => Promise<boolean>;
  registerExitGuard: (guard: ExitGuard) => () => void;
  withExitGuard: (exit: () => Promise<void>) => Promise<boolean>;
  runtime: RuntimeStatus;
  refreshSession: () => Promise<SessionInfo | null>;
  setSession: React.Dispatch<React.SetStateAction<SessionInfo | null>>;
  logout: () => Promise<boolean>;
}

const SessionContext = React.createContext<SessionContextValue | null>(null);

function sameActor(current: ActorInfo, next: ActorInfo) {
  return current.accountId === next.accountId && current.personId === next.personId &&
    current.name === next.name && current.kind === next.kind && current.inGroup === next.inGroup &&
    current.roles.length === next.roles.length && current.roles.every((role) => next.roles.includes(role));
}

function updateSession(current: SessionInfo | null, next: SessionInfo) {
  if (current?.access === next.access && sameActor(current.real, next.real) && sameActor(current.effective, next.effective)) {
    return current;
  }
  return next;
}

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = React.useState<SessionInfo | null>(null);
  const [invalidSwitch, setInvalidSwitch] = React.useState(false);
  const [sessionUnavailable, setSessionUnavailable] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [runtime, setRuntime] = React.useState<RuntimeStatus>({ sha: null, healthy: null });

  const refreshSession = React.useCallback(async (): Promise<SessionInfo | null> => {
    const res = await getSession().catch(() => undefined);
    if (!res) {
      setSessionUnavailable("无法连接服务，请稍后重试");
      return null;
    }
    if (res.response.status === 503) {
      setSessionUnavailable(errorMessage(res.error, "服务暂时不可用，请稍后重试"));
      return null;
    }
    setSessionUnavailable(null);
    setInvalidSwitch(res.error?.code === "IMPERSONATION_INVALID");
    if (res.data) {
      const next = res.data as SessionInfo;
      setSession((current) => updateSession(current, next));
      return next;
    }
    setSession(null);
    return null;
  }, []);

  const refreshRuntime = React.useCallback(async () => {
    const [versionRes, healthRes] = await Promise.all([
      api.GET("/api/version").catch(() => undefined),
      api.GET("/api/health").catch(() => undefined),
    ]);
    setRuntime({
      sha: versionRes?.data?.sha ?? healthRes?.data?.sha ?? null,
      healthy: healthRes?.data?.status === "ok",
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

  React.useEffect(() => {
    if (!sessionUnavailable || session) return;
    const timer = window.setInterval(() => { void refreshSession(); }, 5000);
    return () => window.clearInterval(timer);
  }, [refreshSession, session, sessionUnavailable]);

  React.useEffect(() => {
    const middleware = {
      async onResponse({ response, schemaPath }: { response: Response; schemaPath: string }) {
        if (response.status === 401 || response.status === 403) {
          const error = await response.clone().json().catch(() => null);
          if (error?.code === "UNAUTHENTICATED" || error?.code === "IMPERSONATION_INVALID") {
            setSession(null);
            setInvalidSwitch(error.code === "IMPERSONATION_INVALID");
          } else if (response.status === 403 && schemaPath !== "/api/session") {
            const refreshed = await getSession().catch(() => undefined);
            const next = refreshed?.data;
            if (next) setSession((current) => updateSession(current, next));
          }
        }
      },
    };
    api.use(middleware);
    return () => api.eject(middleware);
  }, []);

  const exitGuard = React.useRef<ExitGuard | null>(null);

  const registerExitGuard = React.useCallback((guard: ExitGuard) => {
    exitGuard.current = guard;
    return () => {
      if (exitGuard.current === guard) exitGuard.current = null;
    };
  }, []);

  const withExitGuard = React.useCallback(async (exit: () => Promise<void>) => {
    const guard = exitGuard.current;
    return (await (guard ? guard(exit) : exit())) !== false;
  }, []);

  const restore = React.useCallback(() => withExitGuard(async () => {
    const res = await api.DELETE("/api/session/impersonation", { params: { header: originHeader() } });
    if (res.data) {
      setSession(res.data);
      setInvalidSwitch(false);
    } else {
      throw new Error(res.error?.message ?? "退出切换失败");
    }
  }), [withExitGuard]);

  React.useEffect(() => {
    const refresh = () => { void refreshSession(); };
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [refreshSession]);

  const logout = React.useCallback(() => withExitGuard(async () => {
    const res = await api.DELETE("/api/session", { params: { header: originHeader() } });
    if (res.response.status !== 204 && res.response.status !== 401) {
      throw new Error(errorMessage(res.error, "退出登录失败，请重试"));
    }
    setSession(null);
    setInvalidSwitch(false);
  }), [withExitGuard]);

  const value = React.useMemo(
    () => ({
      session, loading, invalidSwitch, sessionUnavailable, restore, registerExitGuard,
      withExitGuard, runtime, refreshSession, setSession, logout,
    }),
    [session, loading, invalidSwitch, sessionUnavailable, restore, registerExitGuard, withExitGuard, runtime, refreshSession, logout],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession() {
  const ctx = React.useContext(SessionContext);
  if (!ctx) throw new Error("useSession must be used inside SessionProvider");
  return ctx;
}
