import * as React from "react";
import { Spinner } from "@bixlab/mtone";
import { AppShell } from "./app-shell";
import { useSession } from "./auth";
import { CompleteProfilePage } from "./features/auth/CompleteProfilePage";
import { LoginPage } from "./features/auth/LoginPage";
import { SetPasswordPage } from "./features/auth/SetPasswordPage";
import { MeetingDetailPage } from "./features/meetings/MeetingDetailPage";
import { MeetingsPage } from "./features/meetings/MeetingsPage";
import { MeetingStatsPage } from "./features/meetings/MeetingStatsPage";
import { PresentationDetailPage } from "./features/meetings/PresentationDetailPage";
import { MyProfilePage } from "./features/people/MyProfilePage";
import { PeoplePage } from "./features/people/PeoplePage";
import { navigate, useRoute } from "./router";

export function App() {
  const { session, loading } = useSession();
  const { pathname } = useRoute();

  React.useEffect(() => {
    if (loading || pathname === "/set-password") return;
    if (!session) {
      if (pathname !== "/login") {
        navigate("/login", { replace: true });
      }
      return;
    }
    if (session.access === "complete_profile") {
      if (pathname !== "/complete-profile") {
        navigate("/complete-profile", { replace: true });
      }
      return;
    }
    if (session.access === "departed_read_only") {
      if (pathname !== "/profile") {
        navigate("/profile", { replace: true });
      }
      return;
    }
    if (pathname === "/" || pathname === "/login" || pathname === "/complete-profile") {
      navigate("/people", { replace: true });
    }
  }, [loading, pathname, session]);

  if (pathname === "/set-password") {
    return <SetPasswordPage />;
  }

  if (loading) {
    return (
      <main className="lt-auth-page">
        <Spinner label="加载会话" />
      </main>
    );
  }

  if (!session) {
    return <LoginPage />;
  }

  if (session.access === "complete_profile") {
    return <CompleteProfilePage />;
  }

  let page: React.ReactNode = <PeoplePage />;
  const meetingMatch = /^\/meetings\/([0-9a-f-]{36})$/i.exec(pathname);
  const presentationMatch = /^\/presentations\/([0-9a-f-]{36})$/i.exec(pathname);
  if (session.access === "departed_read_only" || pathname === "/profile") {
    page = <MyProfilePage />;
  } else if (presentationMatch) {
    page = <PresentationDetailPage presentationId={presentationMatch[1]} />;
  } else if (meetingMatch) {
    page = <MeetingDetailPage meetingId={meetingMatch[1]} />;
  } else if (pathname === "/meeting-stats") {
    page = <MeetingStatsPage />;
  } else if (pathname === "/meetings") {
    page = <MeetingsPage />;
  }

  return <AppShell>{page}</AppShell>;
}
