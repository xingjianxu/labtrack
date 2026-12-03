import { createFileRoute } from "@tanstack/react-router";
import { CompleteProfilePage } from "../features/auth/CompleteProfilePage";

export const Route = createFileRoute("/complete-profile")({
  staticData: { access: "complete-profile" },
  component: CompleteProfilePage,
});
