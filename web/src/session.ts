import type { ActivityItem, WorkspaceSession } from "./types";

const WORKSPACE_KEY = "pay4all-workspace";
const SAVED_KEY = "pay4all-saved-workspace";
const ACTIVITY_KEY = "pay4all-activity";
const API_SESSION_KEY = "pay4all-session";

export function getApiSessionId(): string {
  try {
    const existing = sessionStorage.getItem(API_SESSION_KEY);
    if (existing) return existing;
    const created = crypto.randomUUID();
    sessionStorage.setItem(API_SESSION_KEY, created);
    return created;
  } catch {
    return "browser-session";
  }
}

export function loadWorkspace(): WorkspaceSession | null {
  try {
    const raw = localStorage.getItem(WORKSPACE_KEY);
    return raw ? (JSON.parse(raw) as WorkspaceSession) : null;
  } catch {
    return null;
  }
}

export function loadSavedWorkspace(): WorkspaceSession | null {
  try {
    const raw = localStorage.getItem(SAVED_KEY);
    return raw ? (JSON.parse(raw) as WorkspaceSession) : null;
  } catch {
    return null;
  }
}

export function saveWorkspace(session: WorkspaceSession) {
  localStorage.setItem(WORKSPACE_KEY, JSON.stringify(session));
  localStorage.setItem(SAVED_KEY, JSON.stringify(session));
}

export function clearWorkspace() {
  localStorage.removeItem(WORKSPACE_KEY);
}

export function createWorkspace(input: {
  name: string;
  businessName: string;
  passkeyEnabled?: boolean;
  credentialIdHex?: string;
  sample?: boolean;
}): WorkspaceSession {
  const display = input.businessName.trim() || input.name.trim();
  const session: WorkspaceSession = {
    id: crypto.randomUUID(),
    name: input.name.trim() || display,
    businessName: display,
    passkeyEnabled: Boolean(input.passkeyEnabled),
    credentialIdHex: input.credentialIdHex,
    sample: Boolean(input.sample),
    createdAt: new Date().toISOString(),
  };
  saveWorkspace(session);
  return session;
}

export function loadActivity(): ActivityItem[] {
  try {
    const raw = sessionStorage.getItem(ACTIVITY_KEY);
    return raw ? (JSON.parse(raw) as ActivityItem[]) : [];
  } catch {
    return [];
  }
}

export function pushActivity(item: Omit<ActivityItem, "id" | "at">) {
  const next: ActivityItem = {
    ...item,
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
  };
  const items = [next, ...loadActivity()].slice(0, 40);
  sessionStorage.setItem(ACTIVITY_KEY, JSON.stringify(items));
  return items;
}
