import type { ActorInfo } from "../../lib/api";

export function canManageResults(actor?: ActorInfo) {
  return Boolean(
    actor?.inGroup && (actor.kind === "advisor" || actor.roles.includes("admin") || actor.roles.includes("secretary")),
  );
}
