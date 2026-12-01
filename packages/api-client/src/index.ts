import createClient, { type ClientOptions } from "openapi-fetch";
import type { paths } from "./schema";

export type { components, operations, paths } from "./schema";

export function createApiClient(options?: ClientOptions) {
  return createClient<paths>(options);
}
