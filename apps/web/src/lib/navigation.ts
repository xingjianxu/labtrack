import { createBrowserHistory, useLocation } from "@tanstack/react-router";

declare module "@tanstack/react-router" {
  interface HistoryState {
    taskTransferFromBoard?: string;
  }
}

export const backupsPath = "/backups";
export const changePasswordPath = "/change-password";
export const history = createBrowserHistory();

export function navigate(to: string, options?: { replace?: boolean }) {
  if (options?.replace) history.replace(to);
  else history.push(to);
}

export function useRoute() {
  const location = useLocation();
  return {
    pathname: location.pathname,
    search: location.searchStr,
    hash: location.hash ? `#${location.hash}` : "",
  };
}
