import type { ViewId } from "./types";

export type AppRoute =
  | { name: "landing" }
  | { name: "setup" }
  | { name: "app"; view: ViewId }
  | { name: "pay"; token: string }
  | { name: "unknown" };

const VIEWS: ViewId[] = ["home", "invoices", "customers", "wallets", "payouts", "safety", "settings"];

export function parsePath(pathname: string): AppRoute {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (path === "/") return { name: "landing" };
  if (path === "/setup") return { name: "setup" };
  const view = path.slice(1) as ViewId;
  if (VIEWS.includes(view) && path === `/${view}`) return { name: "app", view };
  const pay = path.match(/^\/(?:pay|checkout)\/([0-9a-f]{32})$/i);
  if (pay) return { name: "pay", token: pay[1].toLowerCase() };
  return { name: "unknown" };
}

export function viewPath(view: ViewId): string {
  return `/${view}`;
}

export function payPath(token: string): string {
  return `/pay/${token}`;
}

export function navigate(path: string, replace = false) {
  if (replace) window.history.replaceState({}, "", path);
  else window.history.pushState({}, "", path);
  window.dispatchEvent(new PopStateEvent("popstate"));
}

export function currentPath(): string {
  return window.location.pathname;
}
