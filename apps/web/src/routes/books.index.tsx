import { createFileRoute } from "@tanstack/react-router";
import { navigationRoutes } from "../layout/navigation-routes";
import { lazyPage } from "../layout/page-loading";

const BooksPage = lazyPage(() => import("../features/results/BooksPage").then((module) => module.BooksPage));

export const Route = createFileRoute("/books/")({
  staticData: { title: navigationRoutes.books },
  component: BooksPage,
});
