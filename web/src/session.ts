import type { WorkspaceSession, WorkspaceWallets } from "./types";

const WORKSPACE_KEY = "pay4all-workspace";
const SAVED_KEY = "pay4all-saved-workspace";
const API_SESSION_KEY = "pay4all-session";
const PROOF_KEY = "pay4all-proof";

const emptyWallets = (): WorkspaceWallets => ({ main: "", tax: "", partner: "" });

export function getApiSessionId(): string {
  try {
    const existing = localStorage.getItem(API_SESSION_KEY) || sessionStorage.getItem(API_SESSION_KEY);
    if (existing) {
      localStorage.setItem(API_SESSION_KEY, existing);
      return existing;
    }
    const created = crypto.randomUUID();
    localStorage.setItem(API_SESSION_KEY, created);
    return created;
  } catch {
    return "browser-session";
  }
}

export function saveProof(token: string) {
  try {
    localStorage.setItem(PROOF_KEY, token);
  } catch {
    /* ignore */
  }
}

export function loadProof(): string {
  try {
    return localStorage.getItem(PROOF_KEY) || "";
  } catch {
    return "";
  }
}

export function clearProof() {
  try {
    localStorage.removeItem(PROOF_KEY);
  } catch {
    /* ignore */
  }
}

export function loadWorkspace(): WorkspaceSession | null {
  try {
    const raw = localStorage.getItem(WORKSPACE_KEY);
    return raw ? normalizeWorkspace(JSON.parse(raw) as WorkspaceSession) : null;
  } catch {
    return null;
  }
}

export function loadSavedWorkspace(): WorkspaceSession | null {
  try {
    const raw = localStorage.getItem(SAVED_KEY);
    return raw ? normalizeWorkspace(JSON.parse(raw) as WorkspaceSession) : null;
  } catch {
    return null;
  }
}

function normalizeWorkspace(session: WorkspaceSession): WorkspaceSession {
  return {
    ...session,
    practiceMode: Boolean(session.practiceMode),
    setupComplete: Boolean(session.setupComplete),
    wallets: session.wallets || emptyWallets(),
    shares: session.shares || { main: 70, tax: 20, partner: 10 },
  };
}

export function saveWorkspace(session: WorkspaceSession) {
  localStorage.setItem(WORKSPACE_KEY, JSON.stringify(session));
  localStorage.setItem(SAVED_KEY, JSON.stringify(session));
}

export function clearWorkspace() {
  localStorage.removeItem(WORKSPACE_KEY);
  clearProof();
}

export async function startFreshApiSession() {
  try {
    localStorage.removeItem(API_SESSION_KEY);
    sessionStorage.removeItem(API_SESSION_KEY);
    clearProof();
    await fetch("/api/session/reset", { method: "POST", credentials: "include" });
  } catch {
    /* ignore */
  }
}

export function createWorkspace(input: {
  name: string;
  businessName: string;
  passkeyEnabled?: boolean;
  credentialIdHex?: string;
  practiceMode?: boolean;
}): WorkspaceSession {
  const display = input.businessName.trim() || input.name.trim();
  const session: WorkspaceSession = {
    id: crypto.randomUUID(),
    name: input.name.trim() || display,
    businessName: display,
    passkeyEnabled: Boolean(input.passkeyEnabled),
    credentialIdHex: input.credentialIdHex,
    practiceMode: Boolean(input.practiceMode),
    setupComplete: false,
    wallets: emptyWallets(),
    shares: { main: 70, tax: 20, partner: 10 },
    createdAt: new Date().toISOString(),
  };
  saveWorkspace(session);
  return session;
}
