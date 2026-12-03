import { createRouter } from "@tanstack/react-router";
import { routeTree } from "../routeTree.gen";
import { history } from "./navigation";

export const router = createRouter({ routeTree, history, caseSensitive: true });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
