import { useEffect, useState } from "react";

export const backupsPath = "/backups";
export const changePasswordPath = "/change-password";

export interface RouteLocation {
  pathname: string;
  search: string;
  hash: string;
}

function readLocation(): RouteLocation {
  return {
    pathname: window.location.pathname || "/",
    search: window.location.search,
    hash: window.location.hash,
  };
}

export function navigate(to: string, options?: { replace?: boolean }) {
  if (options?.replace) {
    window.history.replaceState(null, "", to);
  } else {
    window.history.pushState(null, "", to);
  }
  window.dispatchEvent(new PopStateEvent("popstate"));
}

export function useRoute(): RouteLocation {
  const [loc, setLoc] = useState<RouteLocation>(readLocation);

  useEffect(() => {
    const onChange = () => setLoc(readLocation());
    window.addEventListener("popstate", onChange);
    window.addEventListener("hashchange", onChange);
    return () => {
      window.removeEventListener("popstate", onChange);
      window.removeEventListener("hashchange", onChange);
    };
  }, []);

  return loc;
}
