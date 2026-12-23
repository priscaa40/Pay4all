import type { WorkspaceSession } from "./types";

const WORKSPACE_KEY = "pay4all-workspace";
const PROOF_KEY = "pay4all-proof";

// A cache for the active tab only. The server authorizes every merchant request.
export function saveProof(token: string) {
  sessionStorage.setItem(PROOF_KEY, token);
}

export function loadProof(): string {
  return sessionStorage.getItem(PROOF_KEY) || "";
}

export function loadWorkspace(): WorkspaceSession | null {
  try {
    const raw = sessionStorage.getItem(WORKSPACE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveWorkspace(session: WorkspaceSession) {
  const { recoveryKey, ...display } = session;
  sessionStorage.setItem(WORKSPACE_KEY, JSON.stringify(display));
}

export function clearWorkspace() {
  sessionStorage.removeItem(WORKSPACE_KEY);
  sessionStorage.removeItem(PROOF_KEY);
  // Remove legacy browser-only sessions, including any saved recovery details.
  for (const key of [WORKSPACE_KEY, "pay4all-saved-workspace", PROOF_KEY, "pay4all-session"]) {
    localStorage.removeItem(key);
  }
}
