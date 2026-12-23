import { requestState, state } from "./request-state.js";
import { loadStore, saveStore } from "./store.js";
import type { Business, Schedule } from "./business.js";
export type Workspace = {
  businessName: string;
  passkey: {
    registeredAt: string;
    credentialIdHex: string;
    publicKeyHex: string;
    format: "cose";
    counter: number;
  } | null;
  ledger?: Business;
  running?: { plan: Schedule; tx: string; expires: number };
  schedulesFrozen?: boolean;
  checkoutWallets?: Record<string, { token: string; address: string; expires: number }>;
  recoveryTx?: { contract: string; tx: string; until: number };
};
let loaded = false;
export function initWorkspaces() {
  if (requestState.getStore() || loaded) return;
  const data = loadStore();
  for (const [id, s] of Object.entries(data.sessions)) state().sessions.set(id, s as Workspace);
  for (const [id, v] of Object.entries(data.checkoutIndex)) state().checkoutIndex.set(id, v);
  loaded = true;
}
export function persistSessions() {
  if (requestState.getStore()) {
    state().dirty = true;
    return;
  }
  initWorkspaces();
  saveStore({
    sessions: Object.fromEntries(state().sessions),
    checkoutIndex: Object.fromEntries(state().checkoutIndex),
  });
}
export function workspace(id: string): Workspace {
  initWorkspaces();
  const existing = state().sessions.get(id);
  if (existing) return existing;
  const s = { businessName: "", passkey: null };
  state().sessions.set(id, s as Workspace);
  return s;
}
export function sessionExists(id: string) {
  initWorkspaces();
  return state().sessions.has(id);
}
export function findCredential(id: string) {
  initWorkspaces();
  for (const [key, s] of state().sessions)
    if (s.passkey?.credentialIdHex === id) return { id: key, session: s as Workspace };
}
