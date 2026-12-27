import { createRouter } from "@tanstack/react-router";
import { routeTree } from "../routeTree.gen";
import { history } from "./navigation";
import { PageLoadFailure } from "../layout/page-loading";

export const router = createRouter({ routeTree, history, caseSensitive: true, defaultErrorComponent: PageLoadFailure });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
