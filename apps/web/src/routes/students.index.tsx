import { createFileRoute } from "@tanstack/react-router";
import { navigationRoutes } from "../layout/navigation-routes";
import { lazyPage } from "../layout/page-loading";

const StudentsPage = lazyPage(() => import("../features/people/StudentsPage").then((module) => module.StudentsPage));

export const Route = createFileRoute("/students/")({
  staticData: { title: navigationRoutes.students },
  component: StudentsPage,
});
