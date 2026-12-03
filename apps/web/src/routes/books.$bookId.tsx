import { createFileRoute } from "@tanstack/react-router";
import { BookDetailPage } from "../features/results/BooksPage";
import { resultParent, recordParams } from "../lib/route-meta";
import { navigationRoutes } from "../layout/navigation-routes";

export const Route = createFileRoute("/books/$bookId")({
  caseSensitive: false,
  params: { parse: recordParams },
  staticData: { access: "departed", title: "著作详情", parent: resultParent(navigationRoutes.books) },
  component: Page,
});

function Page() {
  const { bookId } = Route.useParams();
  return <BookDetailPage key={bookId} bookId={bookId} />;
}
