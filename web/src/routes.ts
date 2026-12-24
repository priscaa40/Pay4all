import type { ViewId } from "./types";

export type AppRoute =
  | { name: "landing" }
  | { name: "setup" }
  | { name: "app"; view: ViewId }
  | { name: "pay"; token: string }
  | { name: "unknown" };

const VIEWS: ViewId[] = [
  "home",
  "payments",
  "customers",
  "transfers",
  "reserves",
  "activity",
  "safety",
  "settings",
];

export function parsePath(pathname: string): AppRoute {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (path === "/") return { name: "landing" };
  if (path === "/setup") return { name: "setup" };
  const view = path.slice(1) as ViewId;
  if (VIEWS.includes(view) && path === `/${view}`) return { name: "app", view };
  const pay = path.match(/^\/pay\/([0-9a-f]{32})$/i);
  if (pay) return { name: "pay", token: pay[1].toLowerCase() };
  return { name: "unknown" };
}
