import { AsyncLocalStorage } from "node:async_hooks";
import type { Workspace } from "./workspaces.js";
import type { StoredCheckout } from "./store.js";

export type Login = { credential: string; workspace: string; expires: number };
export type Ceremony = {
  action: "register" | "signin";
  challenge: string;
  origin: string;
  name: string;
  expires: number;
};

export function newState() {
  return {
    sessions: new Map<string, Workspace>(),
    checkoutIndex: new Map<string, StoredCheckout>(),
    logins: new Map<string, Login>(),
    pending: new Map<string, Ceremony>(),
    dirty: false,
  };
}

// Local development shares a file-backed cache. Each hosted request gets its
// own working set, so concurrent clients cannot see uncommitted changes.
const local = newState();
export const requestState = new AsyncLocalStorage<ReturnType<typeof newState>>();
export function state() {
  return requestState.getStore() ?? local;
}
