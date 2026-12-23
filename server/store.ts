import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Workspace } from "./workspaces.js";

export type StoredCheckout = { sessionId: string; kind: "invoice" | "link"; targetId: string };
type StoreSnapshot = {
  sessions: Record<string, Workspace>;
  checkoutIndex: Record<string, StoredCheckout>;
};
function storePath() {
  return process.env.PAYLLAR_STORE_PATH || "/tmp/payllar-workspaces.json";
}

export function loadStore(): StoreSnapshot {
  const path = storePath();
  if (!existsSync(path)) return { sessions: {}, checkoutIndex: {} };
  const snapshot = JSON.parse(readFileSync(path, "utf8"));
  if (!snapshot.sessions || !snapshot.checkoutIndex) throw Error("Invalid Payllar workspace store.");
  return snapshot;
}

export function saveStore(snapshot: StoreSnapshot): void {
  const path = storePath();
  mkdirSync(dirname(path), { recursive: true });
  const tmp = path + "." + process.pid + ".tmp";
  writeFileSync(tmp, JSON.stringify(snapshot), { mode: 0o600 });
  renameSync(tmp, path);
}
