import { createFileRoute } from "@tanstack/react-router";
import { resultParent, recordParams } from "../lib/route-meta";
import { navigationRoutes } from "../layout/navigation-routes";
import { lazyPage } from "../layout/page-loading";

const BookDetailPage = lazyPage(() => import("../features/results/BooksPage").then((module) => module.BookDetailPage));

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
