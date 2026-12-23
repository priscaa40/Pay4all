import { AsyncLocalStorage } from "node:async_hooks";
import type { SandboxSession } from "./sandbox.js";
import type { StoredCheckout } from "./store.js";

export type Login = { workspace: string; expires: number };
export type Ceremony = {
  action: "register" | "signin" | "freeze" | "payout";
  challenge: string;
  origin: string;
  name: string;
  target: string;
  expires: number;
};
export type Approval = { target: string; expires: number };

export function newState() {
  return {
    sessions: new Map<string, SandboxSession>(),
    checkoutIndex: new Map<string, StoredCheckout>(),
    logins: new Map<string, Login>(),
    pending: new Map<string, Ceremony>(),
    approvals: new Map<string, Approval>(),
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
