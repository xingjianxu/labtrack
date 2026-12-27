import { getSession } from "./queries";
import * as React from "react";
import { api, errorMessage, originHeader, type ActorInfo, type SessionInfo } from "../../lib/api";

export interface RuntimeStatus {
  sha: string | null;
  status: "checking" | "healthy" | "database-unavailable" | "unreachable" | "unknown";
}

const runtimeLabels: Record<RuntimeStatus["status"], string> = {
  checking: "检查中",
  healthy: "服务正常",
  "database-unavailable": "数据库异常",
  unreachable: "无法连接诊断接口",
  unknown: "服务状态未知",
};

export function runtimeLabel(runtime: RuntimeStatus) {
  return runtimeLabels[runtime.status];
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
  refreshRuntime: () => Promise<void>;
  refreshSession: () => Promise<SessionInfo | null>;
  setSession: (session: SessionInfo | null) => void;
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
  const [session, commitSession] = React.useState<SessionInfo | null>(null);
  const [invalidSwitch, setInvalidSwitch] = React.useState(false);
  const [sessionUnavailable, setSessionUnavailable] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [runtime, setRuntime] = React.useState<RuntimeStatus>({ sha: null, status: "checking" });
  const currentSession = React.useRef<SessionInfo | null>(null);
  const identityGeneration = React.useRef(0);
  const sessionGeneration = React.useRef(0);
  const runtimeRequest = React.useRef<AbortController | null>(null);

  const applySession = React.useCallback((session: SessionInfo | null, invalid = false) => {
    const next = session ? updateSession(currentSession.current, session) : null;
    if (currentSession.current !== next || invalid) identityGeneration.current++;
    currentSession.current = next;
    commitSession(next);
    setInvalidSwitch(invalid);
    setSessionUnavailable(null);
    setLoading(false);
  }, []);

  const setSession = React.useCallback((next: SessionInfo | null) => {
    sessionGeneration.current++;
    applySession(next);
  }, [applySession]);

  const refreshSession = React.useCallback(async (): Promise<SessionInfo | null> => {
    const generation = ++sessionGeneration.current;
    const res = await getSession(AbortSignal.timeout(8000)).catch(() => undefined);
    if (generation !== sessionGeneration.current) return currentSession.current;

    if (res?.data) {
      applySession(res.data);
      return res.data;
    }
    if (res?.response.status === 401 || res?.error?.code === "IMPERSONATION_INVALID") {
      applySession(null, res.error?.code === "IMPERSONATION_INVALID");
    } else {
      setSessionUnavailable(res
        ? errorMessage(res.error, "暂时无法读取会话，请重试")
        : "无法连接服务，请重试");
      setLoading(false);
    }
    return null;
  }, [applySession]);

  const refreshRuntime = React.useCallback(async () => {
    runtimeRequest.current?.abort();
    const controller = new AbortController();
    runtimeRequest.current = controller;
    const identity = identityGeneration.current;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]);
    const isCurrent = () => !controller.signal.aborted && identity === identityGeneration.current;
    setRuntime({ sha: null, status: "checking" });

    await Promise.all([
      api.GET("/api/version", { signal }).then((res) => {
        const sha = res.data?.sha;
        if (isCurrent() && sha) setRuntime((current) => ({ ...current, sha }));
      }).catch(() => undefined),
      api.GET("/api/health", { signal }).then((res) => {
        if (!isCurrent()) return;
        const status = res.data?.status === "ok" ? "healthy"
          : res.response.status === 503 && res.error?.code === "DATABASE_UNAVAILABLE" ? "database-unavailable"
          : "unknown";
        const sha = res.data?.sha;
        setRuntime((current) => ({ status, sha: current.sha ?? sha ?? null }));
      }).catch(() => {
        if (isCurrent()) setRuntime((current) => ({ ...current, status: "unreachable" }));
      }),
    ]);
  }, []);

  React.useEffect(() => {
    const requestIdentity = new WeakMap<Request, number>();
    const middleware = {
      onRequest({ request }: { request: Request }) {
        requestIdentity.set(request, identityGeneration.current);
      },
      async onResponse({ request, response, schemaPath }: { request: Request; response: Response; schemaPath: string }) {
        if (schemaPath === "/api/session" || schemaPath === "/api/version" || schemaPath === "/api/health"
          || (response.status !== 401 && response.status !== 403)) return;
        const error = await response.clone().json().catch(() => null);
        if (requestIdentity.get(request) !== identityGeneration.current) return;
        if (error?.code === "UNAUTHENTICATED" || error?.code === "IMPERSONATION_INVALID") {
          sessionGeneration.current++;
          applySession(null, error.code === "IMPERSONATION_INVALID");
        } else if (response.status === 403 && currentSession.current) {
          void refreshSession();
        }
      },
    };
    api.use(middleware);
    void refreshSession();
    return () => {
      api.eject(middleware);
      sessionGeneration.current++;
    };
  }, [applySession, refreshSession]);

  React.useEffect(() => {
    void refreshRuntime();
    return () => runtimeRequest.current?.abort();
  }, [refreshRuntime, session, invalidSwitch]);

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
  }), [setSession, withExitGuard]);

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
  }), [setSession, withExitGuard]);

  const value = React.useMemo(
    () => ({
      session, loading, invalidSwitch, sessionUnavailable, restore, registerExitGuard,
      withExitGuard, runtime, refreshRuntime, refreshSession, setSession, logout,
    }),
    [session, loading, invalidSwitch, sessionUnavailable, restore, registerExitGuard, withExitGuard, runtime, refreshRuntime, refreshSession, setSession, logout],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession() {
  const ctx = React.useContext(SessionContext);
  if (!ctx) throw new Error("useSession must be used inside SessionProvider");
  return ctx;
}
