import { Contract } from "@stellar/stellar-sdk";
import type { Firestore, DocumentSnapshot } from "@google-cloud/firestore";
import type { Express } from "express";
import { OAuth2Client } from "google-auth-library";
import { uid } from "./business.js";
import { broadcast, build, confirmed, decode, latestLedgerTime, relay } from "./network.js";
import { scU64 } from "./stellar.js";
import { initWorkspaces, persistSessions, type Workspace } from "./workspaces.js";
import { state } from "./request-state.js";

export const workspaceCollection = "payllar_workspaces";
const now = () => Math.floor(Date.now() / 1000);
function firstActive(s: Workspace) {
  if (s.schedulesFrozen) return;
  return s.ledger?.schedules.filter((p) => !p.paused && !p.closed).sort((a, b) => a.due - b.due)[0];
}
export function nextDue(s: Workspace) {
  return s.running?.plan.due ?? firstActive(s)?.due ?? null;
}

// Store a signed envelope before submitting. Retries (including instance
// restarts) check the same transaction hash. The contract owns all terms.
async function processDue(s: Workspace, save: () => Promise<void>) {
  const business = s.ledger;
  if (!business) return;
  if (!s.running) {
    const plan = firstActive(s);
    if (!plan || plan.due > now()) return;
    // Cloud Scheduler can wake us just before Stellar closes the first
    // eligible ledger. Preflight uses ledger time, not the server clock.
    const deadline = now() + 15;
    while (!((await latestLedgerTime()) >= plan.due)) {
      if (now() >= deadline) throw Error("Stellar has not reached the due time.");
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
    const sponsor = await relay("SPONSOR", "scheduler");
    const call = new Contract(business.contract).call("run_due", scU64(plan.id), scU64(plan.due));
    const tx = await build(sponsor.publicKey(), call);
    tx.sign(sponsor);
    s.running = { plan: { ...plan }, tx: tx.toXDR(), expires: Number(tx.timeBounds!.maxTime) };
    await save();
  }
  const { tx, plan, expires } = s.running;
  const signed = decode(tx);
  const outcome = now() >= expires ? await confirmed(signed) : await broadcast(signed);
  if (!outcome) {
    if (now() > expires + 60) {
      delete s.running;
      await save();
    }
    return;
  }
  const [next, paid] = outcome.result;
  if (typeof paid !== "boolean" || !Number.isSafeInteger(Number(next)) || Number(next) <= plan.due)
    throw Error("Unexpected schedule receipt");
  const active = business.schedules.find((item) => item.id === plan.id);
  if (active && active.due === plan.due) active.due = Number(next);
  if (!business.history.some((h) => h.hash === outcome.hash))
    business.history.unshift({
      id: uid(),
      kind: paid ? "Run" : "Skipped",
      at: new Date().toISOString(),
      hash: outcome.hash,
      scheduleLabel: plan.label,
      reserveId: plan.reserveId,
      target: plan.recipient,
      amount: plan.amount,
    });
  delete s.running;
  await save();
}

async function processDocument(doc: DocumentSnapshot) {
  const s: Workspace = JSON.parse(doc.get("payload"));
  let version = doc.updateTime!;
  await processDue(s, async () => {
    const result = await doc.ref.update(
      { payload: JSON.stringify(s), nextDue: nextDue(s) },
      { lastUpdateTime: version },
    );
    version = result.writeTime;
  });
}
export async function sweep(db?: Firestore) {
  let failures = 0,
    processed = 0;
  const handle = async (fn: () => Promise<void>) => {
    try {
      await fn();
      processed++;
    } catch (e) {
      failures++;
      console.warn("Scheduled payment pending", e instanceof Error ? e.name : "Error");
    }
  };
  if (db) {
    const docs = await db
      .collection(workspaceCollection)
      .where("nextDue", "<=", now())
      .orderBy("nextDue")
      .limit(12)
      .get();
    for (const doc of docs.docs) await handle(() => processDocument(doc));
  } else {
    initWorkspaces();
    for (const s of state().sessions.values()) {
      const due = nextDue(s);
      if (due !== null && due <= now()) await handle(() => processDue(s, async () => persistSessions()));
    }
  }
  return { processed, failures };
}
export function installScheduler(app: Express, db?: Firestore) {
  let busy = false;
  const run = async () => {
    if (busy) return { processed: 0, failures: 0 };
    busy = true;
    try {
      return await sweep(db);
    } finally {
      busy = false;
    }
  };
  if (!db) {
    setInterval(
      () => void run().catch(() => console.error("Could not run scheduled payments.")),
      15000,
    ).unref();
    return;
  }
  const verifier = new OAuth2Client();
  const audience = process.env.PAYLLAR_ORIGIN + "/internal/schedules";
  const email = process.env.PAYLLAR_SCHEDULER_EMAIL;
  if (!email) throw Error("Set PAYLLAR_SCHEDULER_EMAIL");
  app.post("/internal/schedules", async (req, res) => {
    const idToken = req.get("authorization")?.match(/^Bearer (.+)$/)?.[1];
    if (!idToken) return res.sendStatus(401);
    const ticket = await verifier.verifyIdToken({ idToken, audience }).catch(() => null);
    const actor = ticket?.getPayload();
    if (actor?.email !== email || !actor.email_verified) return res.sendStatus(403);
    const result = await run();
    return res.status(result.failures ? 503 : 200).json(result);
  });
}
