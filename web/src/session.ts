import type { WorkspaceSession } from "./types";

const WORKSPACE_KEY = "pay4all-active-business";
export function loadWorkspace(): WorkspaceSession | null {
  const value = sessionStorage.getItem(WORKSPACE_KEY);
  return value ? JSON.parse(value) : null;
}
export function saveWorkspace({ businessName, credentialIdHex }: WorkspaceSession) {
  sessionStorage.setItem(WORKSPACE_KEY, JSON.stringify({ businessName, credentialIdHex }));
}
export function clearWorkspace() {
  sessionStorage.removeItem(WORKSPACE_KEY);
}
