import { nextDue, workspaceCollection } from "./scheduler.js";
import { createHash } from "node:crypto";
import { FieldValue, Firestore, type DocumentSnapshot } from "@google-cloud/firestore";
import type { Request, RequestHandler } from "express";
import { newState, requestState, type Login, type Ceremony } from "./request-state.js";

import type { StoredCheckout } from "./store.js";

type Browser = { login?: Login; pending?: Ceremony };
type State = ReturnType<typeof newState>;

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function browserData(state: State, key: string): Browser {
  const login = state.logins.get(key);
  const pending = state.pending.get(key);
  return { ...(login && { login }), ...(pending && { pending }) };
}

// Each API request reads only the browser, credential/checkout index and
// workspace it needs. No collection scans or process-local login caches.
async function prepare(db: Firestore, cookie: string, path: string, credentialId?: string) {
  const data = newState();
  const token = /^\/api\/checkout\/([a-f\d]{32})(?:\/|$)/i.exec(path)?.[1].toLowerCase();
  const browsers = db.collection("payllar_browserSessions");
  const workspaces = db.collection(workspaceCollection);
  const credentials = db.collection("payllar_credentials");
  const checkouts = db.collection("payllar_checkoutTokens");
  const [browser, checkout, credential] = await Promise.all([
    cookie && !token ? browsers.doc(digest(cookie)).get() : undefined,
    token ? checkouts.doc(token).get() : undefined,
    credentialId ? credentials.doc(digest(credentialId)).get() : undefined,
  ]);
  const saved = browser?.data() as Browser | undefined;
  const now = Date.now();
  if (saved?.login && saved.login.expires > now) data.logins.set(cookie, saved.login);
  if (saved?.pending && saved.pending.expires > now) data.pending.set(cookie, saved.pending);
  const before = JSON.stringify(browserData(data, cookie));
  const hit = checkout?.data() as StoredCheckout | undefined;
  if (token && hit) data.checkoutIndex.set(token, hit);

  const ids = new Set<string>();
  const current = data.logins.get(cookie);
  if (current) ids.add(current.workspace);
  if (hit) ids.add(hit.sessionId);
  if (credential?.exists) ids.add(credential.get("workspace"));
  const originals = new Map<string, DocumentSnapshot>();
  if (ids.size) {
    const snapshots = await db.getAll(...[...ids].map((id) => workspaces.doc(id)));
    for (const doc of snapshots) {
      if (!doc.exists) throw new Error("Missing workspace");
      originals.set(doc.id, doc);
      data.sessions.set(doc.id, JSON.parse(doc.get("payload")));
    }
  }

  // Version checks reject racing settlements and passkey replays. Save before
  // issuing the session cookie or reporting a successful payment.
  async function commit(success: boolean) {
    const batch = db.batch();
    let changed = false;
    const keys = new Set([cookie, ...data.logins.keys(), ...data.pending.keys()]);
    for (const key of keys) {
      if (!key) continue;
      const next = browserData(data, key);
      if (key === cookie && JSON.stringify(next) === before) {
        if (browser?.exists && before === "{}") {
          batch.delete(browser.ref, { lastUpdateTime: browser.updateTime! });
          changed = true;
        }
        continue;
      }
      const expires = Math.max(next.login?.expires ?? 0, next.pending?.expires ?? 0);
      const ref = browsers.doc(digest(key));
      if (key === cookie && browser?.exists) {
        const version = { lastUpdateTime: browser.updateTime! };
        if (!expires) batch.delete(ref, version);
        else
          batch.update(
            ref,
            {
              login: next.login ?? FieldValue.delete(),
              pending: next.pending ?? FieldValue.delete(),
              expiresAt: new Date(expires),
            },
            version,
          );
      } else if (expires) {
        batch.create(ref, { ...next, expiresAt: new Date(expires) });
      }
      changed = true;
    }
    if (success && data.dirty) {
      for (const [id, session] of data.sessions) {
        const payload = JSON.stringify(session);
        const original = originals.get(id);
        if (original) {
          if (original.get("payload") === payload) continue;
          const previous = JSON.parse(original.get("payload")).passkey?.credentialIdHex;
          if (previous && session.passkey && previous !== session.passkey.credentialIdHex) {
            batch.delete(credentials.doc(digest(previous)));
            batch.update(credentials.doc(digest(session.passkey.credentialIdHex)), { workspace: id });
          }
          batch.update(
            original.ref,
            { payload, nextDue: nextDue(session) },
            { lastUpdateTime: original.updateTime! },
          );
        } else {
          if (!session.passkey) throw new Error("Missing passkey");
          batch.create(workspaces.doc(id), { payload, nextDue: nextDue(session) });
          batch.create(credentials.doc(digest(session.passkey.credentialIdHex)), { workspace: id });
        }
        changed = true;
      }
      for (const [key, value] of data.checkoutIndex) {
        if (key === token) continue;
        batch.create(checkouts.doc(key), value);
        changed = true;
      }
    }
    if (changed) await batch.commit();
  }
  return { data, commit };
}

export function firestoreStore(readSession: (req: Request) => string | null, db: Firestore): RequestHandler {
  return async (req, res, next) => {
    const path = req.path.toLowerCase();
    if (!path.startsWith("/api/") || path === "/api/health" || path === "/api/rates") return next();
    res.set("Cache-Control", "private, no-store");
    const send = res.json.bind(res);
    function fail(err: unknown) {
      const code = (err as { code?: number })?.code;
      console.error("Firestore request failed", code);
      res.removeHeader("Set-Cookie");
      if (code === 6 || code === 9 || code === 10) {
        res.status(409);
        send({ error: "Your workspace changed. Refresh and try again." });
      } else {
        res.status(503);
        send({ error: "Could not access your workspace. Please try again." });
      }
    }
    try {
      const cookie = readSession(req) || "";
      const id = path === "/api/passkey/finish" && req.body?.response?.id;
      const credential =
        path.startsWith("/api/recovery/") && typeof req.body?.credential === "string"
          ? req.body.credential
          : typeof id === "string"
            ? Buffer.from(id, "base64url").toString("hex")
            : undefined;
      const { data, commit } = await prepare(db, cookie, path, credential);
      if (req.method === "POST") {
        res.json = (body: unknown) => {
          void commit(res.statusCode < 400).then(() => send(body), fail);
          return res;
        };
      }
      requestState.run(data, next);
    } catch (err) {
      fail(err);
    }
  };
}
