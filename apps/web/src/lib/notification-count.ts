import { createContext, useEffect, useState } from "react";
import { api } from "./api";

export const SetUnreadCount = createContext<(count: number) => void>(() => {});

export function useUnreadCount(account: string | undefined, inInbox: boolean) {
  // AppShell is keyed by effective identity. Inside the inbox, the list and read
  // responses are authoritative and should never race a header request.
  const [count, setCount] = useState<number>();
  useEffect(() => {
    if (!account || inInbox) return;
    let request: AbortController | undefined;
    const refresh = () => {
      request?.abort();
      request = new AbortController();
      const { signal } = request;
      void api.GET("/api/notifications/unread-count", { signal }).then(({ data }) => {
        if (!signal.aborted) setCount(data?.unreadCount);
      }).catch(() => { if (!signal.aborted) setCount(undefined); });
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      request?.abort();
      window.removeEventListener("focus", refresh);
    };
  }, [account, inInbox]);
  return [count, setCount] as const;
}
