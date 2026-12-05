import { createFileRoute } from "@tanstack/react-router";
import { StudentsPage } from "../features/people/StudentsPage";
import { navigationRoutes } from "../layout/navigation-routes";

export const Route = createFileRoute("/students/")({
  staticData: { title: navigationRoutes.students },
  component: StudentsPage,
});
