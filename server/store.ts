import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export type StoredCheckout = {
  sessionId: string;
  kind: "invoice" | "link";
  targetId: string;
};

export type StoreSnapshot = {
  sessions: Record<string, unknown>;
  checkoutIndex: Record<string, StoredCheckout>;
  liveOverlays: Record<string, unknown>;
};

const DEFAULT_PATH = process.env.PAY4ALL_STORE_PATH || "/tmp/pay4all-workspaces.json";

let memoryFallback: StoreSnapshot = { sessions: {}, checkoutIndex: {}, liveOverlays: {} };
let diskEnabled = true;

export function storePath(): string {
  return process.env.PAY4ALL_STORE_PATH || DEFAULT_PATH;
}

function emptySnapshot(): StoreSnapshot {
  return { sessions: {}, checkoutIndex: {}, liveOverlays: {} };
}

export function loadStore(): StoreSnapshot {
  const path = storePath();
  try {
    if (!existsSync(path)) return memoryFallback.sessions && Object.keys(memoryFallback.sessions).length ? memoryFallback : emptySnapshot();
    const raw = JSON.parse(readFileSync(path, "utf8")) as StoreSnapshot;
    memoryFallback = {
      sessions: raw.sessions || {},
      checkoutIndex: raw.checkoutIndex || {},
      liveOverlays: raw.liveOverlays || {},
    };
    diskEnabled = true;
    return memoryFallback;
  } catch {
    diskEnabled = false;
    return memoryFallback;
  }
}

export function saveStore(snapshot: StoreSnapshot): void {
  memoryFallback = snapshot;
  if (!diskEnabled && process.env.PAY4ALL_STORE_FORCE_DISK !== "1") {
    try {
      writeAtomic(storePath(), snapshot);
      diskEnabled = true;
    } catch {
      diskEnabled = false;
    }
    return;
  }
  try {
    writeAtomic(storePath(), snapshot);
    diskEnabled = true;
  } catch {
    diskEnabled = false;
  }
}

function writeAtomic(path: string, snapshot: StoreSnapshot) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(snapshot), "utf8");
  renameSync(tmp, path);
}

export function storeUsesDisk(): boolean {
  return diskEnabled;
}
