import "dotenv/config";
import express from "express";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Keypair, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import {
  ONE_USD_14,
  XLM_SAC_ID,
  buildMuxedContractAddress,
  buildPqFreezeMessage,
  buildPqRecoverMessage,
  explorerTxUrl,
  invokeContract,
  scAddress,
  scBool,
  scBytes,
  scI128,
  scString,
  scSymbol,
  scU64,
  signPqMlDsa44,
  simulateRead,
} from "./stellar.js";
import {
  applySandbox,
  createSandboxSession,
  getSandboxSession,
  normalizeSessionId,
  resetSandboxSession,
  checkoutPayload,
  indexCheckout,
  isStellarAddress,
  lookupCheckout,
  sandboxCreateInvoice,
  sandboxCreateRecurring,
  sandboxExecuteRecurring,
  sandboxFreeze,
  sandboxPayInvoice,
  sandboxRecover,
  sandboxRegisterPasskey,
  sandboxRestore,
  sandboxSaveWorkspace,
  sandboxSetSplits,
  sandboxSimulateBadPrice,
  type LiveState,
  type SplitRule,
} from "./sandbox.js";
import {
  consumeChallenge,
  hasLiveProof,
  issueChallenge,
  issueProof,
  ownerVerifyKey,
  parseOwnerPublicKey,
  verifyOwnerSignature,
} from "./signer-auth.js";
import { verifyWebAuthnAssertion } from "./webauthn.js";
import { requestIsConfiguredOwner } from "./owner-auth.js";

function resolveRoot(): string {
  const starts = [process.cwd(), import.meta.dirname, resolve(import.meta.dirname, "..")];
  for (const start of starts) {
    if (existsSync(resolve(start, "deployments/testnet.json"))) return start;
  }
  return resolve(import.meta.dirname, "..");
}

const ROOT = resolveRoot();
const MANIFEST_PATH = resolve(ROOT, "deployments/testnet.json");
const manifest = existsSync(MANIFEST_PATH)
  ? JSON.parse(readFileSync(MANIFEST_PATH, "utf8"))
  : null;

const ROUTER_ID = process.env.ROUTER_CONTRACT_ID || manifest?.contracts?.router?.id || "";
const TOKEN_ID = process.env.TOKEN_SAC_ID || manifest?.contracts?.tokenXlmSac?.id || XLM_SAC_ID;
const FEED_3_ID = process.env.FEED_3_ID || manifest?.contracts?.priceFeed3PythCompat?.id || "";

const ownerKp = process.env.OWNER_SECRET ? Keypair.fromSecret(process.env.OWNER_SECRET) : null;
const sponsorKp = process.env.SPONSOR_SECRET ? Keypair.fromSecret(process.env.SPONSOR_SECRET) : null;
const payerKp = process.env.PAYER_SECRET ? Keypair.fromSecret(process.env.PAYER_SECRET) : null;
const pqSecHex = process.env.PQ_GUARDIAN_SECRET_HEX || "";
const ownerPublicKey = parseOwnerPublicKey(process.env.PAY4ALL_OWNER_PASSKEY_HEX);

const signingKeysReady = Boolean(ROUTER_ID && ownerKp && sponsorKp && payerKp);
const writeEnabled = signingKeysReady && Boolean(ownerPublicKey);

const app = express();
app.disable("x-powered-by");
app.use((req, _res, next) => {
  if (req.path === "/api" || req.path === "/api/index") {
    const raw =
      req.headers["x-invoke-path"] ||
      req.headers["x-forwarded-uri"] ||
      req.headers["x-matched-path"] ||
      req.headers["x-vercel-original-path"];
    const original = Array.isArray(raw) ? raw[0] : raw;
    if (typeof original === "string" && original.startsWith("/") && original !== req.path) {
      const queryIndex = req.url.indexOf("?");
      const query = queryIndex >= 0 ? req.url.slice(queryIndex) : "";
      req.url = original.includes("?") ? original : `${original}${query}`;
    }
  }
  next();
});
app.use(express.json({ limit: "32kb" }));

function isLiveWritePath(path: string): boolean {
  return (
    path === "/api/splits" ||
    path === "/api/invoices" ||
    path === "/api/oracles/simulate-bad" ||
    path === "/api/oracles/restore" ||
    path === "/api/recurring" ||
    path === "/api/guardian/freeze" ||
    path === "/api/guardian/recover" ||
    path === "/api/passkey/register" ||
    path === "/api/passkey/verify" ||
    /^\/api\/invoices\/[^/]+\/pay$/.test(path) ||
    /^\/api\/recurring\/[^/]+\/execute$/.test(path)
  );
}

app.use(async (req, res, next) => {
  if (!writeEnabled || req.method !== "POST" || !isLiveWritePath(req.path)) {
    next();
    return;
  }
  if (!(await requireLiveOwner(req, res))) return;
  next();
});

app.set("json replacer", (_key: string, value: unknown) =>
  typeof value === "bigint" ? value.toString() : value
);

const writeHits = new Map<string, { count: number; resetAt: number }>();
const readHits = new Map<string, { count: number; resetAt: number }>();

function clientKey(req: express.Request): string {
  return String(req.headers["x-pay4all-session"] || req.ip || "anon");
}

function rateLimitWrites(req: express.Request, res: express.Response): boolean {
  const key = clientKey(req);
  const now = Date.now();
  const current = writeHits.get(key);
  if (!current || now > current.resetAt) {
    writeHits.set(key, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  current.count += 1;
  if (current.count > 40) {
    res.status(429).json({ error: "Too many actions. Please wait a minute and try again." });
    return false;
  }
  return true;
}

function rateLimitReads(req: express.Request, res: express.Response): boolean {
  const key = `read:${clientKey(req)}`;
  const now = Date.now();
  const current = readHits.get(key);
  if (!current || now > current.resetAt) {
    readHits.set(key, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  current.count += 1;
  if (current.count > 90) {
    res.status(429).json({ error: "Too many requests. Please wait a minute and try again." });
    return false;
  }
  return true;
}

function sessionIdFrom(req: express.Request): string | null {
  return normalizeSessionId(req.headers["x-pay4all-session"]);
}

function requireSessionId(req: express.Request, res: express.Response): string | null {
  const id = sessionIdFrom(req);
  if (!id) {
    res.status(400).json({ error: "Open this workspace in the browser and try again." });
    return null;
  }
  return id;
}

function sandboxForRead(req: express.Request) {
  const id = sessionIdFrom(req);
  return id ? getSandboxSession(id) : createSandboxSession();
}

function configuredWallets() {
  const accounts = manifest?.accounts || {};
  return {
    MAIN: String(process.env.MAIN_WALLET_PUBLIC || accounts.mainWallet || ""),
    TAX: String(process.env.TAX_WALLET_PUBLIC || accounts.taxWallet || ""),
    PARTNER: String(process.env.PARTNER_WALLET_PUBLIC || accounts.partnerWallet || ""),
    CONTRACTOR: String(process.env.CONTRACTOR_WALLET_PUBLIC || accounts.contractorWallet || ""),
  };
}

function splitRulesFromBody(body: unknown): SplitRule[] {
  const rules = Array.isArray((body as { rules?: unknown })?.rules) ? (body as { rules: unknown[] }).rules : [];
  const wallets = configuredWallets();
  const seen = new Set<string>();
  const parsed: SplitRule[] = [];
  for (const rule of rules) {
    const label = String((rule as { label?: unknown })?.label || "").trim().toUpperCase();
    if (label !== "MAIN" && label !== "TAX" && label !== "PARTNER") {
      throw new Error("Payments can only be shared with the business, tax, and partner wallets.");
    }
    if (seen.has(label)) throw new Error("Each share can only be set once.");
    seen.add(label);
    const bps = Number((rule as { bps?: unknown })?.bps);
    if (!Number.isInteger(bps) || bps < 0 || bps > 10_000) {
      throw new Error("Payment shares must add up to exactly 100%.");
    }
    const requested = String((rule as { recipient?: unknown })?.recipient || "").trim();
    const recipient = requested || wallets[label];
    if (!recipient || !isStellarAddress(recipient)) {
      throw new Error("Enter valid Stellar wallet addresses for business, tax, and partner.");
    }
    parsed.push({ label, recipient, bps });
  }
  if (parsed.length !== 3) throw new Error("Set the business, tax, and partner shares.");
  const total = parsed.reduce((sum, rule) => sum + rule.bps, 0);
  if (total !== 10_000) throw new Error("Payment shares must add up to exactly 100%.");
  return parsed;
}

function requestOrigin(req: express.Request): string | undefined {
  const origin = req.headers.origin;
  if (typeof origin === "string" && origin) return origin;
  const host = req.headers.host;
  if (!host) return undefined;
  const proto = String(req.headers["x-forwarded-proto"] || "http");
  return `${proto}://${host}`;
}

function cadenceToSecs(cadence: unknown, intervalSecs: unknown): { cadence: "daily" | "weekly" | "monthly"; secs: number } {
  const value = String(cadence || "").toLowerCase();
  if (value === "weekly") return { cadence: "weekly", secs: 604_800 };
  if (value === "monthly") return { cadence: "monthly", secs: 2_592_000 };
  if (value === "daily") return { cadence: "daily", secs: 86_400 };
  const secs = Number(intervalSecs);
  if (secs >= 2_000_000) return { cadence: "monthly", secs: 2_592_000 };
  if (secs >= 400_000) return { cadence: "weekly", secs: 604_800 };
  return { cadence: "daily", secs: 86_400 };
}

function liveSymbol(label: string): string {
  const cleaned = label.replace(/[^A-Za-z0-9_]/g, "_").replace(/_+/g, "_").replace(/^_|_$/g, "");
  return (cleaned || "Payout").slice(0, 32);
}

function contractorWallet(): string {
  return configuredWallets().CONTRACTOR;
}

async function requireLiveOwner(req: express.Request, res: express.Response): Promise<boolean> {
  if (!writeEnabled) return true;
  if (!(await requestIsConfiguredOwner(req))) {
    res.status(403).json({ error: "Only the configured app owner can authorize live Testnet writes." });
    return false;
  }
  return true;
}

async function liveProof(req: express.Request, res: express.Response): Promise<boolean> {
  if (!(await requireLiveOwner(req, res))) return false;
  if (!hasLiveProof(String(req.headers["x-pay4all-proof"] || ""))) {
    res.status(401).json({ error: "Confirm Face ID or fingerprint before this action." });
    return false;
  }
  return true;
}

function asString(value: unknown, fallback = "0"): string {
  if (value === undefined || value === null || value === "") return fallback;
  return String(value);
}

function clip(value: unknown, max: number, fallback: string): string {
  const text = String(value ?? fallback).trim() || fallback;
  return text.slice(0, max);
}

function parseAmountXlm(value: unknown): number {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 10_000) {
    throw new Error("Enter an amount between 1 and 10,000 XLM.");
  }
  return amount;
}

async function readBalance(addr: string, sourcePk: string): Promise<string> {
  try {
    const val = await simulateRead({
      contractId: TOKEN_ID,
      method: "balance",
      args: [scAddress(addr)],
      sourcePublicKey: sourcePk,
    });
    return asString(val, "0");
  } catch {
    return "0";
  }
}

function fallbackLiveState(error?: string): LiveState {
  const accounts = manifest?.accounts || {};
  return {
    writeEnabled,
    mode: writeEnabled ? "live" : "sandbox",
    network: "Stellar Testnet",
    routerId: ROUTER_ID,
    tokenId: TOKEN_ID,
    feeds: manifest?.contracts || {},
    accounts: {
      owner: accounts.owner || "",
      sponsor: accounts.sponsor || "",
      payer: accounts.payer || "",
      mainWallet: accounts.mainWallet || "",
      taxWallet: accounts.taxWallet || "",
      partnerWallet: accounts.partnerWallet || "",
      contractorWallet: accounts.contractorWallet || "",
    },
    balances: {
      main: "0",
      tax: "0",
      partner: "0",
      contractor: "0",
      payer: "0",
      routerReserve: "0",
    },
    status: {
      owner: accounts.owner || "",
      frozen: false,
      freeze_reason: "NONE",
      circuit_broken: false,
      breaker_reason: "NONE",
      pq_nonce: "0",
      total_settled_volume: "0",
      total_invoices_paid: "0",
      has_passkey: false,
    },
    splitRules: [
      { label: "MAIN", recipient: accounts.mainWallet || "", bps: 7000 },
      { label: "TAX", recipient: accounts.taxWallet || "", bps: 2000 },
      { label: "PARTNER", recipient: accounts.partnerWallet || "", bps: 1000 },
    ],
    oracleHealth: {
      healthy: true,
      median_price: ONE_USD_14.toString(),
      max_deviation_bps: 0,
      reason: "OK",
      readings: [
        manifest?.contracts?.priceFeed1ReflectorCompat?.id,
        manifest?.contracts?.priceFeed2RedStoneCompat?.id,
        manifest?.contracts?.priceFeed3PythCompat?.id,
      ]
        .filter(Boolean)
        .map((feed: string) => ({
          feed,
          price: ONE_USD_14.toString(),
          timestamp: "0",
          stale: false,
        })),
    },
    invoices: [],
    recurring: [],
    passkey: null,
    verifiedTransactions: manifest?.verifiedTransactions || {},
    liveOnline: false,
    liveError: error,
  };
}

let liveCache: { at: number; state: LiveState } | null = null;
const LIVE_CACHE_MS = 8_000;

async function loadLiveState(force = false): Promise<LiveState> {
  if (!force && liveCache && Date.now() - liveCache.at < LIVE_CACHE_MS) {
    return liveCache.state;
  }
  if (!ROUTER_ID) {
    return fallbackLiveState("No deployment manifest found.");
  }

  try {
    const sourcePk =
      ownerKp?.publicKey() ||
      manifest?.accounts?.owner ||
      "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

    const [status, splitRules, oracleHealth, invoicesRaw, recurring, passkey] = await Promise.all([
      simulateRead({ contractId: ROUTER_ID, method: "get_status", sourcePublicKey: sourcePk }),
      simulateRead({ contractId: ROUTER_ID, method: "get_split_rules", sourcePublicKey: sourcePk }),
      simulateRead({ contractId: ROUTER_ID, method: "evaluate_oracles", sourcePublicKey: sourcePk }),
      simulateRead({ contractId: ROUTER_ID, method: "list_invoices", sourcePublicKey: sourcePk }),
      simulateRead({ contractId: ROUTER_ID, method: "list_recurring", sourcePublicKey: sourcePk }),
      simulateRead({ contractId: ROUTER_ID, method: "get_passkey", sourcePublicKey: sourcePk }),
    ]);

    const invoices = ((invoicesRaw as any[]) || []).map((inv) => ({
      id: asString(inv.id),
      customer: asString(inv.customer, ""),
      memo_note: asString(inv.memo_note, ""),
      amount: asString(inv.amount),
      paid: Boolean(inv.paid),
      muxedAddress: buildMuxedContractAddress(ROUTER_ID, BigInt(inv.id)).strkey,
      settled_median_price: asString(inv.settled_median_price),
    }));

    const accounts = manifest?.accounts || {};
    const mainAddr = process.env.MAIN_WALLET_PUBLIC || accounts.mainWallet;
    const taxAddr = process.env.TAX_WALLET_PUBLIC || accounts.taxWallet;
    const partnerAddr = process.env.PARTNER_WALLET_PUBLIC || accounts.partnerWallet;
    const contractorAddr = process.env.CONTRACTOR_WALLET_PUBLIC || accounts.contractorWallet;
    const payerAddr = payerKp?.publicKey() || accounts.payer;

    const [mainBal, taxBal, partnerBal, contractorBal, payerBal, routerBal] = await Promise.all([
      mainAddr ? readBalance(mainAddr, sourcePk) : Promise.resolve("0"),
      taxAddr ? readBalance(taxAddr, sourcePk) : Promise.resolve("0"),
      partnerAddr ? readBalance(partnerAddr, sourcePk) : Promise.resolve("0"),
      contractorAddr ? readBalance(contractorAddr, sourcePk) : Promise.resolve("0"),
      payerAddr ? readBalance(payerAddr, sourcePk) : Promise.resolve("0"),
      readBalance(ROUTER_ID, sourcePk),
    ]);

    const statusObj = status as any;
    const oracleObj = oracleHealth as any;
    const state: LiveState = {
      writeEnabled,
      mode: writeEnabled ? "live" : "sandbox",
      network: "Stellar Testnet",
      routerId: ROUTER_ID,
      tokenId: TOKEN_ID,
      feeds: manifest?.contracts || {},
      accounts: {
        owner: sourcePk,
        sponsor: sponsorKp?.publicKey() || accounts.sponsor,
        payer: payerAddr,
        mainWallet: mainAddr,
        taxWallet: taxAddr,
        partnerWallet: partnerAddr,
        contractorWallet: contractorAddr,
      },
      balances: {
        main: mainBal,
        tax: taxBal,
        partner: partnerBal,
        contractor: contractorBal,
        payer: payerBal,
        routerReserve: routerBal,
      },
      status: {
        owner: asString(statusObj?.owner, sourcePk),
        frozen: Boolean(statusObj?.frozen),
        freeze_reason: asString(statusObj?.freeze_reason, "NONE"),
        circuit_broken: Boolean(statusObj?.circuit_broken),
        breaker_reason: asString(statusObj?.breaker_reason, "NONE"),
        pq_nonce: asString(statusObj?.pq_nonce),
        total_settled_volume: asString(statusObj?.total_settled_volume),
        total_invoices_paid: asString(statusObj?.total_invoices_paid),
        has_passkey: Boolean(statusObj?.has_passkey),
        next_invoice_id: asString(statusObj?.next_invoice_id, "1001"),
        next_recurring_id: asString(statusObj?.next_recurring_id, "1"),
      },
      splitRules: ((splitRules as any[]) || []).map((rule) => ({
        label: asString(rule.label, ""),
        recipient: asString(rule.recipient, ""),
        bps: Number(rule.bps || 0),
      })),
      oracleHealth: {
        healthy: Boolean(oracleObj?.healthy),
        median_price: asString(oracleObj?.median_price),
        max_deviation_bps: Number(oracleObj?.max_deviation_bps || 0),
        reason: asString(oracleObj?.reason, "OK"),
        readings: ((oracleObj?.readings as any[]) || []).map((reading) => ({
          feed: asString(reading.feed, ""),
          price: asString(reading.price),
          timestamp: asString(reading.timestamp),
          stale: Boolean(reading.stale),
        })),
      },
      invoices,
      recurring: ((recurring as any[]) || []).map((row) => ({
        id: asString(row.id),
        label: asString(row.label, ""),
        recipient: asString(row.recipient, ""),
        amount: asString(row.amount),
        interval_secs: asString(row.interval_secs),
        next_due_at: asString(row.next_due_at),
        executions: Number(row.executions || 0),
        active: Boolean(row.active),
      })),
      passkey: passkey
        ? {
            registeredAt: asString((passkey as any).registered_at),
            credentialIdHex: Buffer.from((passkey as any).credential_id || []).toString("hex").slice(0, 32),
          }
        : null,
      verifiedTransactions: manifest?.verifiedTransactions || {},
      liveOnline: true,
    };
    liveCache = { at: Date.now(), state };
    return state;
  } catch (err: any) {
    console.error("Live Testnet read failed:", err?.message || err);
    if (liveCache) {
      return { ...liveCache.state, liveOnline: false, liveError: err?.message || String(err) };
    }
    return fallbackLiveState(err?.message || String(err));
  }
}

function sandboxResponse(extra: Record<string, unknown> = {}) {
  return {
    sandbox: true,
    feeSponsored: false,
    ...extra,
  };
}

app.get("/api/health", (req, res) => {
  if (!rateLimitReads(req, res)) return;
  res.json({ ok: true, writeEnabled, mode: writeEnabled ? "live" : "sandbox", network: "Stellar Testnet" });
});

app.get("/api/state", async (req, res) => {
  if (!rateLimitReads(req, res)) return;
  try {
    const live = await loadLiveState();
    if (writeEnabled) {
      res.json(live);
      return;
    }
    const session = sandboxForRead(req);
    res.json(applySandbox(live, session));
  } catch (err: any) {
    console.error("/api/state error:", err);
    res.status(500).json({ error: "Could not load Pay4All right now. Please try again." });
  }
});

app.post("/api/workspace", async (req, res) => {
  if (!rateLimitWrites(req, res)) return;
  try {
    const businessName = clip(req.body?.businessName, 80, "");
    const wallets = {
      main: String(req.body?.wallets?.main || req.body?.mainWallet || "").trim(),
      tax: String(req.body?.wallets?.tax || req.body?.taxWallet || "").trim(),
      partner: String(req.body?.wallets?.partner || req.body?.partnerWallet || "").trim(),
    };
    const rules = splitRulesFromBody({
      rules: [
        { label: "MAIN", recipient: wallets.main, bps: Math.round(Number(req.body?.shares?.main ?? req.body?.mainPct) * 100) },
        { label: "TAX", recipient: wallets.tax, bps: Math.round(Number(req.body?.shares?.tax ?? req.body?.taxPct) * 100) },
        { label: "PARTNER", recipient: wallets.partner, bps: Math.round(Number(req.body?.shares?.partner ?? req.body?.partnerPct) * 100) },
      ],
    });
    if (!writeEnabled) {
      const live = await loadLiveState();
      const sessionId = requireSessionId(req, res);
      if (!sessionId) return;
      const session = getSandboxSession(sessionId);
      const saved = sandboxSaveWorkspace(live, session, { businessName, wallets, rules });
      res.json(sandboxResponse({ ...saved, message: "Workspace saved." }));
      return;
    }
    res.json({ ok: true, businessName, wallets, rules });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || String(err) });
  }
});

app.get("/api/checkout/:token", async (req, res) => {
  if (!rateLimitReads(req, res)) return;
  try {
    const found = lookupCheckout(req.params.token);
    if (!found) {
      res.status(404).json({ error: "This checkout link is no longer available." });
      return;
    }
    const live = await loadLiveState();
    res.json(checkoutPayload(live, found.session, found.invoice));
  } catch (err: any) {
    res.status(400).json({ error: err?.message || String(err) });
  }
});

app.post("/api/checkout/:token/pay", async (req, res) => {
  if (!rateLimitWrites(req, res)) return;
  try {
    const found = lookupCheckout(req.params.token);
    if (!found) {
      res.status(404).json({ error: "This checkout link is no longer available." });
      return;
    }
    const live = await loadLiveState();
    const outcome = sandboxPayInvoice(live, found.session, found.invoice.id);
    res.json(
      sandboxResponse({
        outcome,
        checkout: checkoutPayload(live, found.session, found.invoice),
        message: outcome.settled
          ? `Payment received by ${found.session.businessName || "the business"}.`
          : "This payment was held because price protection paused it. No money moved.",
      })
    );
  } catch (err: any) {
    res.status(400).json({ error: err?.message || String(err) });
  }
});

app.post("/api/sandbox/reset", (req, res) => {
  if (writeEnabled) {
    res.status(400).json({ error: "This workspace is already connected to live accounts." });
    return;
  }
  const sessionId = requireSessionId(req, res);
  if (!sessionId) return;
  resetSandboxSession(sessionId);
  res.json({ ok: true, sandbox: true });
});

app.post("/api/passkey/register", async (req, res) => {
  if (!rateLimitWrites(req, res)) return;
  try {
    const credentialIdHex = clip(req.body?.credentialIdHex, 256, "");
    const publicKeyHex = clip(req.body?.publicKeyHex, 400, "");
    if (!writeEnabled) {
      const live = await loadLiveState();
      const sessionId = requireSessionId(req, res);
      if (!sessionId) return;
      const session = getSandboxSession(sessionId);
      const passkey = sandboxRegisterPasskey(session, credentialIdHex, publicKeyHex);
      res.json(sandboxResponse({ passkey, message: "Face ID / fingerprint sign-in is on for this workspace." }));
      return;
    }
    if (!(await liveProof(req, res))) return;
    const credBytes = Buffer.from(credentialIdHex, "hex");
    const pubBytes = Buffer.from(publicKeyHex, "hex");
    if (pubBytes.length !== 65) {
      res.status(400).json({ error: "That device could not be saved. Try Face ID or fingerprint again." });
      return;
    }
    const tx = await invokeContract({
      contractId: ROUTER_ID,
      method: "register_passkey",
      args: [scBytes(credBytes), scBytes(pubBytes)],
      signer: ownerKp!,
      sponsor: sponsorKp!,
    });
    liveCache = null;
    res.json({ hash: tx.hash, url: explorerTxUrl(tx.hash), feeSponsored: tx.feeSponsored });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || String(err) });
  }
});

app.post("/api/splits", async (req, res) => {
  if (!rateLimitWrites(req, res)) return;
  try {
    const rules = splitRulesFromBody(req.body);
    if (!writeEnabled) {
      const live = await loadLiveState();
      const sessionId = requireSessionId(req, res);
      if (!sessionId) return;
      const session = getSandboxSession(sessionId);
      const saved = sandboxSetSplits(live, session, rules);
      res.json(sandboxResponse({ rules: saved, message: "Payment shares saved." }));
      return;
    }
    if (!(await liveProof(req, res))) return;
    const manualVec = xdr.ScVal.scvVec(
      rules.map((rule) =>
        xdr.ScVal.scvMap([
          new xdr.ScMapEntry({ key: scSymbol("bps"), val: nativeToScVal(rule.bps, { type: "u32" }) }),
          new xdr.ScMapEntry({ key: scSymbol("label"), val: scSymbol(rule.label) }),
          new xdr.ScMapEntry({ key: scSymbol("recipient"), val: scAddress(rule.recipient) }),
        ])
      )
    );
    const tx = await invokeContract({
      contractId: ROUTER_ID,
      method: "set_split_rules",
      args: [manualVec],
      signer: ownerKp!,
      sponsor: sponsorKp!,
    });
    liveCache = null;
    res.json({ hash: tx.hash, url: explorerTxUrl(tx.hash), feeSponsored: tx.feeSponsored });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || String(err) });
  }
});

app.post("/api/invoices", async (req, res) => {
  if (!rateLimitWrites(req, res)) return;
  try {
    const customer = clip(req.body?.customer, 80, "");
    const memoNote = clip(req.body?.memoNote, 120, "");
    if (!customer) {
      res.status(400).json({ error: "Enter a customer name." });
      return;
    }
    const amountXlm = parseAmountXlm(req.body?.amountXlm);
    if (!writeEnabled) {
      const live = await loadLiveState();
      const sessionId = requireSessionId(req, res);
      if (!sessionId) return;
      const session = getSandboxSession(sessionId);
      const invoice = sandboxCreateInvoice(live, session, { customer, amountXlm, memoNote: memoNote || "Invoice" });
      indexCheckout(sessionId, invoice);
      res.json(
        sandboxResponse({
          invoice,
          checkoutToken: invoice.checkoutToken,
          checkoutPath: `/checkout/${invoice.checkoutToken}`,
          message: `Invoice #${invoice.id} is ready to share.`,
        })
      );
      return;
    }
    if (!(await liveProof(req, res))) return;
    const stroops = BigInt(Math.round(amountXlm * 10_000_000));
    const tx = await invokeContract({
      contractId: ROUTER_ID,
      method: "create_invoice",
      args: [scString(customer), scI128(stroops), scString(memoNote)],
      signer: ownerKp!,
      sponsor: sponsorKp!,
    });
    const inv = tx.result as any;
    const muxed = buildMuxedContractAddress(ROUTER_ID, BigInt(inv.id));
    liveCache = null;
    res.json({
      hash: tx.hash,
      url: explorerTxUrl(tx.hash),
      feeSponsored: tx.feeSponsored,
      invoice: { ...inv, id: asString(inv.id), muxedAddress: muxed.strkey },
    });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || String(err) });
  }
});

app.post("/api/invoices/:id/pay", async (req, res) => {
  if (!rateLimitWrites(req, res)) return;
  try {
    const invoiceId = clip(req.params.id, 20, "");
    if (!/^\d+$/.test(invoiceId)) {
      res.status(400).json({ error: "Invalid invoice id." });
      return;
    }
    if (!writeEnabled) {
      const live = await loadLiveState();
      const sessionId = requireSessionId(req, res);
      if (!sessionId) return;
      const session = getSandboxSession(sessionId);
      const outcome = sandboxPayInvoice(live, session, invoiceId);
      res.json(
        sandboxResponse({
          muxedAddress: outcome.muxedAddress,
          outcome,
          message: outcome.settled
            ? `Invoice #${invoiceId} was paid.`
            : `Payment for invoice #${invoiceId} was held. No money moved.`,
        })
      );
      return;
    }
    if (!(await liveProof(req, res))) return;
    const muxed = buildMuxedContractAddress(ROUTER_ID, BigInt(invoiceId));
    const tx = await invokeContract({
      contractId: ROUTER_ID,
      method: "pay_invoice",
      args: [scAddress(payerKp!.publicKey()), muxed.scVal],
      signer: payerKp!,
      sponsor: sponsorKp!,
    });
    liveCache = null;
    res.json({
      hash: tx.hash,
      url: explorerTxUrl(tx.hash),
      feeSponsored: tx.feeSponsored,
      muxedAddress: muxed.strkey,
      outcome: tx.result,
    });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || String(err) });
  }
});

app.post("/api/oracles/simulate-bad", async (req, res) => {
  if (!rateLimitWrites(req, res)) return;
  try {
    if (!writeEnabled) {
      const sessionId = requireSessionId(req, res);
      if (!sessionId) return;
      const session = getSandboxSession(sessionId);
      sandboxSimulateBadPrice(session);
      res.json(
        sandboxResponse({
          message: "Protection test started. One price source is now 25% away from the others.",
        })
      );
      return;
    }
    if (!(await liveProof(req, res))) return;
    const spikedPrice = (ONE_USD_14 * 125n) / 100n;
    const tx = await invokeContract({
      contractId: FEED_3_ID,
      method: "set_price",
      args: [scI128(spikedPrice)],
      signer: ownerKp!,
      sponsor: sponsorKp!,
    });
    liveCache = null;
    res.json({
      hash: tx.hash,
      url: explorerTxUrl(tx.hash),
      feeSponsored: tx.feeSponsored,
      message: "One price source moved to $1.25. The next payment will pause until prices agree again.",
    });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || String(err) });
  }
});

app.post("/api/oracles/restore", async (req, res) => {
  if (!rateLimitWrites(req, res)) return;
  try {
    if (!writeEnabled) {
      const sessionId = requireSessionId(req, res);
      if (!sessionId) return;
      const session = getSandboxSession(sessionId);
      sandboxRestore(session);
      res.json(sandboxResponse({ message: "All three price sources agree again. Payments can continue." }));
      return;
    }
    if (!(await liveProof(req, res))) return;
    const restoreTx = await invokeContract({
      contractId: FEED_3_ID,
      method: "set_price",
      args: [scI128(ONE_USD_14)],
      signer: ownerKp!,
      sponsor: sponsorKp!,
    });
    const resetTx = await invokeContract({
      contractId: ROUTER_ID,
      method: "reset_circuit_breaker",
      args: [],
      signer: ownerKp!,
      sponsor: sponsorKp!,
    });
    liveCache = null;
    res.json({
      restoreHash: restoreTx.hash,
      hash: resetTx.hash,
      url: explorerTxUrl(resetTx.hash),
      feeSponsored: resetTx.feeSponsored,
    });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || String(err) });
  }
});

app.post("/api/recurring", async (req, res) => {
  if (!rateLimitWrites(req, res)) return;
  try {
    const label = clip(req.body?.label, 40, "");
    if (!label) {
      res.status(400).json({ error: "Enter a payout name." });
      return;
    }
    const amountXlm = parseAmountXlm(req.body?.amountXlm);
    const { cadence, secs: intervalSecs } = cadenceToSecs(req.body?.cadence, req.body?.intervalSecs);
    const requestedRecipient = String(req.body?.recipient || "").trim();
    if (!writeEnabled) {
      const live = await loadLiveState();
      const sessionId = requireSessionId(req, res);
      if (!sessionId) return;
      const session = getSandboxSession(sessionId);
      const schedule = sandboxCreateRecurring(live, session, {
        label,
        amountXlm,
        intervalSecs,
        recipient: requestedRecipient,
        cadence,
      });
      res.json(sandboxResponse({ schedule, message: "Payout schedule saved." }));
      return;
    }
    if (!(await liveProof(req, res))) return;
    const recipient = requestedRecipient || contractorWallet();
    if (!recipient || !isStellarAddress(recipient)) {
      res.status(400).json({ error: "Enter a valid recipient wallet address." });
      return;
    }
    const stroops = BigInt(Math.round(amountXlm * 10_000_000));
    const tx = await invokeContract({
      contractId: ROUTER_ID,
      method: "create_recurring",
      args: [
        scSymbol(liveSymbol(label)),
        scAddress(recipient),
        scI128(stroops),
        scU64(BigInt(intervalSecs)),
        scBool(true),
      ],
      signer: ownerKp!,
      sponsor: sponsorKp!,
    });
    liveCache = null;
    res.json({ hash: tx.hash, url: explorerTxUrl(tx.hash), feeSponsored: tx.feeSponsored, schedule: tx.result });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || String(err) });
  }
});

app.post("/api/recurring/:id/execute", async (req, res) => {
  if (!rateLimitWrites(req, res)) return;
  try {
    const scheduleId = clip(req.params.id, 20, "");
    if (!/^\d+$/.test(scheduleId)) {
      res.status(400).json({ error: "Invalid schedule id." });
      return;
    }
    if (!writeEnabled) {
      const live = await loadLiveState();
      const sessionId = requireSessionId(req, res);
      if (!sessionId) return;
      const session = getSandboxSession(sessionId);
      const schedule = sandboxExecuteRecurring(live, session, scheduleId);
      res.json(sandboxResponse({ schedule, message: `Payout #${scheduleId} sent.` }));
      return;
    }
    if (!(await liveProof(req, res))) return;
    const tx = await invokeContract({
      contractId: ROUTER_ID,
      method: "execute_recurring",
      args: [scU64(BigInt(scheduleId))],
      signer: ownerKp!,
      sponsor: sponsorKp!,
    });
    liveCache = null;
    res.json({ hash: tx.hash, url: explorerTxUrl(tx.hash), feeSponsored: tx.feeSponsored, schedule: tx.result });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || String(err) });
  }
});

app.post("/api/guardian/freeze", async (req, res) => {
  if (!rateLimitWrites(req, res)) return;
  try {
    const reason = clip(req.body?.reason, 9, "LOSTKEY");
    if (!writeEnabled) {
      const live = await loadLiveState();
      const sessionId = requireSessionId(req, res);
      if (!sessionId) return;
      const session = getSandboxSession(sessionId);
      if (session.passkey && !hasLiveProof(String(req.headers["x-pay4all-proof"] || ""))) {
        res.status(401).json({ error: "Confirm Face ID or fingerprint before this action." });
        return;
      }
      const result = sandboxFreeze(live, session, reason);
      res.json(
        sandboxResponse({
          ...result,
          message: "Emergency freeze is on. Payouts are paused until you recover the account.",
        })
      );
      return;
    }
    if (!(await liveProof(req, res))) return;
    if (!pqSecHex) {
      res.status(400).json({ error: "Emergency freeze is not available on this workspace right now." });
      return;
    }
    const status: any = await simulateRead({
      contractId: ROUTER_ID,
      method: "get_status",
      sourcePublicKey: ownerKp!.publicKey(),
    });
    const nonce = BigInt(status.pq_nonce);
    const msg = buildPqFreezeMessage(ROUTER_ID, nonce);
    const sig = signPqMlDsa44(msg, pqSecHex);
    const tx = await invokeContract({
      contractId: ROUTER_ID,
      method: "emergency_freeze_pq",
      args: [scU64(nonce), scSymbol(reason.toUpperCase().slice(0, 9)), scBytes(sig)],
      signer: sponsorKp!,
    });
    liveCache = null;
    res.json({
      hash: tx.hash,
      url: explorerTxUrl(tx.hash),
      nonce: nonce.toString(),
      signatureBytes: sig.length,
    });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || String(err) });
  }
});

app.post("/api/guardian/recover", async (req, res) => {
  if (!rateLimitWrites(req, res)) return;
  try {
    if (!writeEnabled) {
      const live = await loadLiveState();
      const sessionId = requireSessionId(req, res);
      if (!sessionId) return;
      const session = getSandboxSession(sessionId);
      if (session.passkey && !hasLiveProof(String(req.headers["x-pay4all-proof"] || ""))) {
        res.status(401).json({ error: "Confirm Face ID or fingerprint before this action." });
        return;
      }
      const result = sandboxRecover(live, session);
      res.json(sandboxResponse({ ...result, message: "Account recovered. Payouts are open again." }));
      return;
    }
    if (!(await liveProof(req, res))) return;
    if (!pqSecHex) {
      res.status(400).json({ error: "Account recovery is not available on this workspace right now." });
      return;
    }
    const status: any = await simulateRead({
      contractId: ROUTER_ID,
      method: "get_status",
      sourcePublicKey: ownerKp!.publicKey(),
    });
    const nonce = BigInt(status.pq_nonce);
    const msg = buildPqRecoverMessage(ROUTER_ID, nonce, ownerKp!.publicKey());
    const sig = signPqMlDsa44(msg, pqSecHex);
    const tx = await invokeContract({
      contractId: ROUTER_ID,
      method: "recover_owner_pq",
      args: [scAddress(ownerKp!.publicKey()), scU64(nonce), scBytes(sig)],
      signer: sponsorKp!,
    });
    liveCache = null;
    res.json({
      hash: tx.hash,
      url: explorerTxUrl(tx.hash),
      nonce: nonce.toString(),
      signatureBytes: sig.length,
    });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || String(err) });
  }
});

app.get("/api/passkey/challenge", (req, res) => {
  if (!rateLimitReads(req, res)) return;
  res.json(issueChallenge());
});

app.post("/api/passkey/verify", async (req, res) => {
  if (!rateLimitWrites(req, res)) return;
  try {
    const challengeId = String(req.body?.challengeId || "");
    const clientDataJSONHex = String(req.body?.clientDataJSONHex || "");
    const authenticatorDataHex = String(req.body?.authenticatorDataHex || "");
    const signatureHex = String(req.body?.signatureHex || "");

    if (!writeEnabled) {
      const sessionId = requireSessionId(req, res);
      if (!sessionId) return;
      const session = getSandboxSession(sessionId);
      if (!session.passkey?.publicKeyHex) {
        res.status(401).json({ error: "Face ID or fingerprint is not set up on this workspace yet." });
        return;
      }
      const challenge = consumeChallenge(challengeId);
      if (!challenge) {
        res.status(401).json({ error: "Face ID or fingerprint could not be confirmed. Try again." });
        return;
      }
      const ok = verifyWebAuthnAssertion({
        publicKeyHex: session.passkey.publicKeyHex,
        challengeHex: challenge.toString("hex"),
        clientDataJSONHex,
        authenticatorDataHex,
        signatureHex,
        expectedOrigin: requestOrigin(req),
      });
      if (!ok) {
        res.status(401).json({ error: "Face ID or fingerprint could not be confirmed. Try again." });
        return;
      }
      res.json({ proof: issueProof(), sandbox: true });
      return;
    }

    if (!(await requireLiveOwner(req, res))) return;
    if (!ownerPublicKey) {
      res.status(401).json({ error: "Face ID or fingerprint could not be confirmed." });
      return;
    }
    const key = await ownerVerifyKey(ownerPublicKey);
    if (!key) {
      res.status(401).json({ error: "Face ID or fingerprint could not be confirmed." });
      return;
    }
    if (clientDataJSONHex && authenticatorDataHex) {
      const challenge = consumeChallenge(challengeId);
      if (!challenge) {
        res.status(401).json({ error: "Face ID or fingerprint could not be confirmed." });
        return;
      }
      const ownerHex = Buffer.from(ownerPublicKey).toString("hex");
      const ok = verifyWebAuthnAssertion({
        publicKeyHex: ownerHex,
        challengeHex: challenge.toString("hex"),
        clientDataJSONHex,
        authenticatorDataHex,
        signatureHex,
        expectedOrigin: requestOrigin(req),
      });
      if (!ok) {
        res.status(401).json({ error: "Face ID or fingerprint could not be confirmed." });
        return;
      }
      res.json({ proof: issueProof() });
      return;
    }
    const token = await verifyOwnerSignature({
      key,
      challengeId,
      signatureHex,
    });
    if (!token) {
      res.status(401).json({ error: "Face ID or fingerprint could not be confirmed." });
      return;
    }
    res.json({ proof: token });
  } catch {
    res.status(401).json({ error: "Face ID or fingerprint could not be confirmed." });
  }
});

app.use("/api", (_req, res) => {
  res.status(404).json({ error: "Not found" });
});

const webDist = [resolve(ROOT, "public"), resolve(ROOT, "web/dist")].find((dir) =>
  existsSync(resolve(dir, "index.html"))
) || resolve(ROOT, "public");
if (existsSync(resolve(webDist, "index.html"))) {
  app.use(express.static(webDist, { index: false, maxAge: "1h" }));
  app.get(/^(?!\/api).*/, (_req, res) => {
    res.sendFile(resolve(webDist, "index.html"));
  });
} else {
  app.get("/", (_req, res) => {
    res
      .status(503)
      .type("text")
      .send("Pay4All frontend is not built yet. Run npm run build, then npm start.");
  });
}

export default app;

if (!process.env.VERCEL) {
  const PORT = Number(process.env.PORT || 3000);
  const HOST = process.env.HOST || "0.0.0.0";
  app.listen(PORT, HOST, () => {
    console.log(`Pay4All running on http://${HOST}:${PORT}`);
    console.log(`  Router Contract: ${ROUTER_ID}`);
    console.log(`  RPC:             https://soroban-testnet.stellar.org`);
    console.log(`  Mode:            ${writeEnabled ? "LIVE WRITES" : "SANDBOX"}`);
    console.log(`  Frontend:        ${existsSync(resolve(webDist, "index.html")) ? webDist : "missing frontend build"}`);
  });
}
