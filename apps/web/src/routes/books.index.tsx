import { createFileRoute } from "@tanstack/react-router";
import { BooksPage } from "../features/results/BooksPage";
import { navigationRoutes } from "../layout/navigation-routes";

export const Route = createFileRoute("/books/")({
  staticData: { title: navigationRoutes.books },
  component: BooksPage,
});
