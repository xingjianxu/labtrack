import { Link } from "@bixlab/mtone";
import { createLink } from "@tanstack/react-router";
import type { ComponentProps } from "react";

const RouteLink = createLink(Link);

export function PageLink(props: ComponentProps<typeof Link>) {
  const { href, target, download } = props;
  if (!href?.startsWith("/") || href.startsWith("//") || /^\/api(?:[/?#]|$)/.test(href)
    || (target && target !== "_self") || (download !== undefined && download !== false)) {
    return <Link {...props} />;
  }
  return <RouteLink {...props} to="/" href={href} />;
}
