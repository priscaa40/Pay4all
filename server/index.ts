import "dotenv/config";
import express from "express";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Keypair, Networks, nativeToScVal, xdr } from "@stellar/stellar-sdk";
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
  attachLiveCheckout,
  createSandboxSession,
  csvReport,
  ensureLiveRecoveryKey,
  getLiveOverlay,
  getSandboxSession,
  indexCheckout,
  indexLinkCheckout,
  isStellarAddress,
  logLiveActivity,
  lookupCheckout,
  lookupLiveCheckout,
  normalizeSessionId,
  checkoutPayload,
  sandboxBusinessWallet,
  sandboxCancelRecurring,
  sandboxCreateInvoice,
  sandboxCreateLink,
  sandboxCreateRecurring,
  sandboxEditRecurring,
  sandboxExecuteRecurring,
  sandboxFillVault,
  sandboxFreeze,
  sandboxPauseRecurring,
  sandboxPayInvoice,
  sandboxPayLink,
  sandboxRecover,
  sandboxRefundInvoice,
  rulesFromShares,
  sandboxRestore,
  sandboxSaveWorkspace,
  sandboxSetSplits,
  sandboxSetSpendingLimit,
  sandboxSimulateBadPrice,
  sandboxSimulateDue,
  sandboxTopUpCustomer,
  sandboxTransferToVault,
  sandboxVoidInvoice,
  saveLiveOverlay,
  sessionExists,
  type LiveState,
  type SplitRule,
} from "./sandbox.js";
import { price14ToUsd, quoteLocalToStroops, xlmFromStroops } from "./money.js";
import {
  assertUniqueWallets,
  parseCurrency,
  parseDueDate,
  parseLocalAmount,
  parseShareBps,
  parseSharePercents,
} from "./validate.js";
import {
  consumeChallenge,
  hasLiveProof,
  issueChallenge,
  issueProof,
  revokeProof,
  ownerVerifyKey,
  parseOwnerPublicKey,
  verifyOwnerSignature,
} from "./signer-auth.js";
import {
  beginPasskey, finishPasskey, signedInWorkspace, signIn, signOut, consumeApproval, payoutTarget,
} from "./passkeys.js";
import { verifyWebAuthnAssertion } from "./webauthn.js";
import { requestIsConfiguredOwner } from "./owner-auth.js";
// @ts-expect-error Cursor identity helper ships as JavaScript without a declaration file.
import { getIdentity } from "../cursor/identity.js";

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
app.use(express.json({ limit: "32kb" }));

const useFirestore = process.env.PAY4ALL_STORE === "firestore";
// Firebase Hosting only forwards the __session cookie to Cloud Run.
const SESSION_COOKIE = useFirestore ? "__session" : "pay4all_session";
if (useFirestore) {
  if (writeEnabled) throw new Error("Firestore hosting supports public test workspaces only.");
  if (!process.env.PAY4ALL_ORIGIN) throw new Error("Set PAY4ALL_ORIGIN to the public site origin.");
  const { firestoreStore } = await import("./cloud-store.js");
  app.use(firestoreStore(req => readCookie(req, SESSION_COOKIE)));
}

type SessionRequest = express.Request & { pay4allSessionId?: string | null };

function hostIdentityHeaderPresent(req: express.Request): boolean {
  const v2 = req.headers["x-cursor-identity-v2"];
  const v1 = req.headers["x-cursor-identity"];
  return Boolean((typeof v2 === "string" && v2.trim()) || (typeof v1 === "string" && v1.trim()));
}

function readCookie(req: express.Request, name: string): string | null {
  const raw = String(req.headers.cookie || "");
  for (const part of raw.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) {
      const value = rest.join("=");
      return /^[0-9a-f]{64}$/.test(value) ? value : null;
    }
  }
  return null;
}

function cookieSecure(req: express.Request): boolean {
  return Boolean(req.secure || process.env.VERCEL || req.headers["x-forwarded-proto"] === "https" || process.env.PAY4ALL_ORIGIN?.startsWith("https://"));
}

function setSessionCookie(req: express.Request, res: express.Response, id: string) {
  const parts = [
    `${SESSION_COOKIE}=${id}`,
    "HttpOnly",
    "SameSite=Lax",
    "Path=/",
  ];
  if (cookieSecure(req) || !["localhost", "127.0.0.1", "[::1]"].includes(req.hostname)) parts.push("Secure");
  res.append("Set-Cookie", parts.join("; "));
}

function mintPublicSessionId(): string {
  return randomBytes(32).toString("hex");
}

function viewerSessionId(identity: { userId?: number; sub?: string }): string | null {
  if (identity.userId) return normalizeSessionId(`viewer-${identity.userId}`);
  const sub = String(identity.sub || "").trim();
  if (!sub) return null;
  return normalizeSessionId(`viewer-${createHash("sha256").update(sub).digest("hex").slice(0, 32)}`);
}

async function bindWorkspaceSession(req: express.Request, res: express.Response): Promise<string | null> {
  if (writeEnabled && hostIdentityHeaderPresent(req)) {
    const identity = (await getIdentity(req)) as { verified?: boolean; userId?: number; sub?: string };
    if (!identity?.verified) return null;
    return viewerSessionId(identity);
  }
  const existing = readCookie(req, SESSION_COOKIE);
  if (existing && /^[0-9a-f]{64}$/.test(existing)) return existing;
  const created = mintPublicSessionId();
  setSessionCookie(req, res, created);
  return created;
}

app.use(async (req, res, next) => {
  if (!req.path.toLowerCase().startsWith("/api")) {
    next();
    return;
  }
  try {
    if (req.path === "/api/health") {
      next();
      return;
    }
    const sessionId = await bindWorkspaceSession(req, res);
    const workspaceId = !writeEnabled && sessionId ? signedInWorkspace(sessionId) : null;
    (req as SessionRequest).pay4allSessionId = workspaceId || sessionId;
    res.setHeader("Cache-Control", "private, no-store");
    const isPublic = ["/api/session", "/api/session/reset", "/api/passkey/options",
      "/api/passkey/finish"].includes(req.path) || req.path.startsWith("/api/checkout/");
    const tabCredential = req.get("x-pay4all-credential");
    if (!writeEnabled && !isPublic && (!workspaceId || !sessionExists(workspaceId) ||
      (tabCredential && getSandboxSession(workspaceId).passkey?.credentialIdHex !== tabCredential))) {
      res.status(401).json({ error: "Sign in with your passkey to open this workspace." });
      return;
    }
    if (hostIdentityHeaderPresent(req) && !sessionId) {
      res.status(401).json({ error: "Sign in to open this workspace." });
      return;
    }
    next();
  } catch {
    res.status(401).json({ error: "Sign in to open this workspace." });
  }
});

function isLiveWritePath(path: string): boolean {
  return (
    path === "/api/splits" ||
    path === "/api/workspace" ||
    path === "/api/invoices" ||
    path === "/api/oracles/simulate-bad" ||
    path === "/api/oracles/restore" ||
    path === "/api/recurring" ||
    path === "/api/guardian/freeze" ||
    path === "/api/guardian/recover" ||
    path === "/api/passkey/register" ||
    path === "/api/passkey/verify" ||
    path === "/api/vault/transfer" ||
    path === "/api/vault/fill" ||
    path === "/api/links" ||
    path === "/api/safety/limit" ||
    /^\/api\/invoices\/[^/]+\/pay$/.test(path) ||
    /^\/api\/invoices\/[^/]+\/void$/.test(path) ||
    /^\/api\/invoices\/[^/]+\/refund$/.test(path) ||
    /^\/api\/recurring\/[^/]+\/execute$/.test(path) ||
    /^\/api\/recurring\/[^/]+\/pause$/.test(path) ||
    /^\/api\/recurring\/[^/]+\/resume$/.test(path) ||
    /^\/api\/recurring\/[^/]+\/cancel$/.test(path) ||
    /^\/api\/recurring\/[^/]+\/edit$/.test(path) ||
    /^\/api\/recurring\/[^/]+\/simulate-due$/.test(path)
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
  return String((req as SessionRequest).pay4allSessionId || req.ip || "anon");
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
  return normalizeSessionId((req as SessionRequest).pay4allSessionId);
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
    if (!Number.isInteger(bps) || bps <= 0 || bps >= 10_000) {
      throw new Error("Each share must be greater than 0 and less than 100%.");
    }
    const requested = String((rule as { recipient?: unknown })?.recipient || "").trim();
    const recipient = requested || wallets[label];
    if (!recipient || !isStellarAddress(recipient)) {
      throw new Error("Enter valid Stellar wallet addresses for business, tax, and partner.");
    }
    parsed.push({ label, recipient, bps });
  }
  if (parsed.length !== 3) throw new Error("Set the business, tax, and partner shares.");
  parseShareBps(parsed);
  assertUniqueWallets({
    main: parsed.find((rule) => rule.label === "MAIN")?.recipient || "",
    tax: parsed.find((rule) => rule.label === "TAX")?.recipient || "",
    partner: parsed.find((rule) => rule.label === "PARTNER")?.recipient || "",
  });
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
  if (!Number.isFinite(amount) || amount < 0.1 || amount > 10_000) {
    throw new Error("Enter an amount between 0.1 and 10,000 XLM.");
  }
  return amount;
}

function merchantState(live: LiveState, req: express.Request) {
  if (!writeEnabled) {
    const session = sandboxForRead(req);
    return applySandbox(live, session);
  }
  const sessionId = sessionIdFrom(req);
  const overlay = sessionId ? getLiveOverlay(sessionId) : null;
  const invoices = live.invoices.map((inv) => {
    const token = overlay?.checkoutByInvoice[inv.id];
    const meta = overlay?.invoiceMeta[inv.id] || {};
    return { ...inv, ...meta, checkoutToken: token || inv.checkoutToken, allocations: meta.allocations };
  });
  return {
    ...live,
    businessName: overlay?.businessName || live.businessName,
    setupComplete: overlay?.setupComplete ?? Boolean(live.splitRules?.length),
    invoices,
    activity: overlay?.activity || [],
    paymentLinks: overlay?.paymentLinks || [],
    customers: overlay?.customers || [],
    payoutContacts: overlay?.payoutContacts || [],
    recoveryKey: overlay?.recoveryKey || "",
    spendingLimit: overlay?.spendingLimit,
    quotes: { xlmUsd: price14ToUsd(live.oracleHealth.median_price), currencyHint: "" },
    status: {
      ...live.status,
      frozen: live.status.frozen || Boolean(overlay?.frozenLocal),
    },
  };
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
    res.json(merchantState(live, req));
  } catch (err: any) {
    console.error("/api/state error:", err);
    res.status(500).json({ error: "Could not load Pay4All right now. Please try again." });
  }
});

app.post("/api/wallet", (req, res) => {
  if (!rateLimitWrites(req, res)) return;
  if (writeEnabled) {
    res.status(403).json({ error: "This wallet connection is for test workspaces only." });
    return;
  }
  const id = requireSessionId(req, res);
  if (!id) return;
  const { action, address, networkPassphrase } = req.body || {};
  if (action !== "connect" && action !== "disconnect") {
    res.status(400).json({ error: "Choose a wallet action." });
    return;
  }
  if (action === "connect" && (networkPassphrase !== Networks.TESTNET ||
      typeof address !== "string" || address !== address.trim() || !isStellarAddress(address))) {
    res.status(400).json({ error: "Select a valid account on Stellar Testnet." });
    return;
  }
  try {
    const session = getSandboxSession(id);
    const wallets = sandboxBusinessWallet(session, action === "connect" ? address : null);
    res.json({ wallets, linkedWallet: session.externalWallet?.address });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : "Could not update the wallet." });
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
    const shares = parseSharePercents({
      main: req.body?.shares?.main ?? req.body?.mainPct,
      tax: req.body?.shares?.tax ?? req.body?.taxPct,
      partner: req.body?.shares?.partner ?? req.body?.partnerPct,
    });
    const rules = splitRulesFromBody({
      rules: [
        { label: "MAIN", recipient: wallets.main, bps: shares.main * 100 },
        { label: "TAX", recipient: wallets.tax, bps: shares.tax * 100 },
        { label: "PARTNER", recipient: wallets.partner, bps: shares.partner * 100 },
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
    if (!(await liveProof(req, res))) return;
    const sessionId = requireSessionId(req, res);
    if (!sessionId) return;
    const overlay = getLiveOverlay(sessionId);
    if (overlay.frozenLocal) {
      res.status(400).json({ error: "Settings are locked while the account is frozen." });
      return;
    }
    overlay.businessName = businessName;
    overlay.wallets = wallets;
    overlay.splitRules = rules;
    overlay.setupComplete = true;
    const recoveryKey = ensureLiveRecoveryKey(overlay);
    logLiveActivity(overlay, "Split rules updated", `${businessName} wallets and shares were saved.`, "ok");
    saveLiveOverlay();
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
    res.json({
      ok: true,
      businessName,
      wallets,
      rules,
      recoveryKey,
      hash: tx.hash,
      url: explorerTxUrl(tx.hash),
      feeSponsored: tx.feeSponsored,
    });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || String(err) });
  }
});

async function liveCheckoutPayload(token: string) {
  const hit = lookupLiveCheckout(token);
  if (!hit) return null;
  const live = await loadLiveState(true);
  const overlay = getLiveOverlay(hit.sessionId);
  const invoice = live.invoices.find((inv) => inv.id === hit.invoiceId);
  if (!invoice) return null;
  const meta = overlay.invoiceMeta[invoice.id] || {};
  const merged = {
    ...invoice,
    ...meta,
    checkoutToken: token,
    muxedAddress: "",
    allocations: undefined,
    splitRules: undefined,
  };
  return {
    businessName: overlay.businessName || "Pay4All business",
    invoice: merged,
    kind: "invoice",
    paid: Boolean(merged.paid),
    amount: merged.amount,
    currency: merged.currency || "USD",
    localAmount: merged.localAmount || "",
    xlmUsd: price14ToUsd(live.oracleHealth.median_price),
    receipt: merged.paid
      ? {
          invoiceId: merged.id,
          customer: merged.customer,
          amount: merged.amount,
          paidAt: merged.paidAt,
          currency: merged.currency,
          localAmount: merged.localAmount,
          businessName: overlay.businessName,
        }
      : null,
    frozen: live.status.frozen || overlay.frozenLocal,
    protectionPaused: live.status.circuit_broken || !live.oracleHealth.healthy,
    voided: merged.status === "voided",
    refunded: merged.status === "refunded",
    expired: false,
    message:
      merged.status === "voided"
        ? "This invoice was cancelled, so it can no longer be paid."
        : merged.paid
          ? "This invoice is already paid."
          : live.status.circuit_broken || !live.oracleHealth.healthy
            ? "Price safety is paused, so payment is on hold."
            : "",
    practiceMode: false,
  };
}

app.get("/api/checkout/:token", async (req, res) => {
  if (!rateLimitReads(req, res)) return;
  try {
    const found = lookupCheckout(req.params.token);
    const live = await loadLiveState();
    if (found) {
      res.json(checkoutPayload(live, found.session, found.invoice, found.link));
      return;
    }
    const liveView = await liveCheckoutPayload(req.params.token);
    if (!liveView) {
      res.status(404).json({ error: "This checkout link is no longer available." });
      return;
    }
    res.json(liveView);
  } catch (err: any) {
    res.status(400).json({ error: err?.message || String(err) });
  }
});

app.post("/api/checkout/:token/pay", async (req, res) => {
  if (!rateLimitWrites(req, res)) return;
  try {
    if (writeEnabled) {
      res.status(403).json({ error: "Public checkout cannot authorize live payments." });
      return;
    }
    const found = lookupCheckout(req.params.token);
    const live = await loadLiveState();
    if (found) {
      if (found.kind === "link" && found.link) {
        const outcome = sandboxPayLink(live, found.session, found.link.id, clip(req.body?.customer, 80, "Customer"));
        const checkout = checkoutPayload(live, found.session, undefined, found.link);
        if (outcome.settled) {
          checkout.paid = true;
          checkout.receipt = {
            invoiceId: found.link.id,
            customer: clip(req.body?.customer, 80, "Customer"),
            amount: String(outcome.amount || found.link.amount),
            paidAt: new Date().toISOString(),
            currency: found.link.currency,
            localAmount: found.link.localAmount,
            businessName: found.session.businessName,
          };
        }
        res.json(
          sandboxResponse({
            outcome: { settled: outcome.settled, reason: outcome.reason },
            checkout,
            message: outcome.settled
              ? `Payment received by ${found.session.businessName || "the business"}.`
              : "This payment was held because price safety paused it. No money moved.",
          })
        );
        return;
      }
      if (!found.invoice) {
        res.status(404).json({ error: "This checkout link is no longer available." });
        return;
      }
      const outcome = sandboxPayInvoice(live, found.session, found.invoice.id);
      res.json(
        sandboxResponse({
          outcome: { settled: outcome.settled, reason: outcome.reason, invoice_id: outcome.invoice_id },
          checkout: checkoutPayload(live, found.session, found.invoice),
          message: outcome.settled
            ? `Payment received by ${found.session.businessName || "the business"}.`
            : "This payment was held because price safety paused it. No money moved.",
        })
      );
      return;
    }
    res.status(404).json({ error: "This checkout link is no longer available." });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || String(err) });
  }
});

app.post("/api/checkout/:token/topup", async (req, res) => {
  if (!rateLimitWrites(req, res)) return;
  try {
    if (writeEnabled) {
      res.status(400).json({ error: "Top up test wallet is only available in test mode." });
      return;
    }
    const found = lookupCheckout(req.params.token);
    if (!found) {
      res.status(404).json({ error: "This checkout link is no longer available." });
      return;
    }
    const live = await loadLiveState();
    sandboxTopUpCustomer(found.session);
    res.json(
      sandboxResponse({
        checkout: checkoutPayload(live, found.session, found.invoice, found.link),
        message: "Added 10,000 test XLM to the Test Customer Wallet.",
      })
    );
  } catch (err: any) {
    res.status(400).json({ error: err?.message || String(err) });
  }
});

// Use the deployment origin, never an arbitrary Origin supplied by the client.
function passkeyOrigin(req: express.Request) {
  const host = req.get("host") || "";
  const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host);
  const expected = new URL(process.env.PAY4ALL_ORIGIN || ((local && !req.secure ? "http://" : "https://") + host));
  if (req.headers.origin !== expected.origin) throw new Error("Unexpected origin.");
  return expected.origin;
}

app.post("/api/passkey/options", async (req, res) => {
  if (!rateLimitWrites(req, res)) return;
  if (writeEnabled && !(await requireLiveOwner(req, res))) return;
  try {
    const action = req.body?.action;
    let cookie = readCookie(req, SESSION_COOKIE) || sessionIdFrom(req)!;
    const workspace = signedInWorkspace(cookie);
    if (writeEnabled && !readCookie(req, SESSION_COOKIE) && hostIdentityHeaderPresent(req)) {
      // Keep the challenge separate from the verified owner's stable workspace identifier.
      const browser = mintPublicSessionId();
      setSessionCookie(req, res, browser);
      cookie = browser;
    }
    if (writeEnabled && action === "register") {
      res.status(403).json({ error: "Sign in with the configured owner passkey." });
      return;
    }
    if (!writeEnabled && !workspace && action !== "register" && action !== "signin") {
      res.status(401).json({ error: "Sign in before confirming an action." });
      return;
    }
    const key = workspace && (action === "payout" || action === "freeze")
      ? getSandboxSession(workspace).passkey?.credentialIdHex : undefined;
    res.json(await beginPasskey(cookie, passkeyOrigin(req), req.body, key));
  } catch {
    res.status(400).json({ error: "Could not start passkey verification. Open Pay4All in a secure browser and retry." });
  }
});

app.post("/api/passkey/finish", async (req, res) => {
  if (!rateLimitWrites(req, res)) return;
  if (writeEnabled && !(await requireLiveOwner(req, res))) return;
  try {
    const cookie = readCookie(req, SESSION_COOKIE) || sessionIdFrom(req)!;
    const result = await finishPasskey(cookie, passkeyOrigin(req), req.body?.response,
      writeEnabled && ownerPublicKey ? Buffer.from(ownerPublicKey).toString("hex") : undefined);
    if (writeEnabled) {
      const overlay = getLiveOverlay(sessionIdFrom(req)!);
      res.json({
        proof: issueProof(), mode: "live", credentialIdHex: result.credentialIdHex,
        businessName: overlay.businessName, setupComplete: overlay.setupComplete,
      });
      return;
    }
    if (result.action === "payout" || result.action === "freeze") {
      res.json({ verified: true });
      return;
    }
    const id = result.action === "register" ? mintPublicSessionId() : result.record!.id;
    const session = getSandboxSession(id);
    if (result.action === "register") {
      const { MAIN: main, TAX: tax, PARTNER: partner } = configuredWallets();
      const wallets = { main, tax, partner };
      session.passkey = result.passkey;
      sandboxSaveWorkspace(fallbackLiveState(), session, {
        businessName: result.name, wallets,
        rules: rulesFromShares(wallets, { main: 70, tax: 20, partner: 10 }),
      });
    }
    setSessionCookie(req, res, signIn(cookie, id));
    res.json({
      mode: "sandbox", businessName: session.businessName, setupComplete: session.setupComplete,
      credentialIdHex: session.passkey!.credentialIdHex, wallets: session.wallets,
      shares: Object.fromEntries((session.splitRules || []).map(rule => [rule.label.toLowerCase(), rule.bps / 100])),
    });
  } catch {
    res.status(401).json({ error: "Could not verify this passkey. Retry or choose another saved passkey." });
  }
});

app.post("/api/passkey/register", async (req, res) => {
  if (!rateLimitWrites(req, res)) return;
  try {
    const credentialIdHex = clip(req.body?.credentialIdHex, 256, "");
    const publicKeyHex = clip(req.body?.publicKeyHex, 400, "");
    if (!writeEnabled) {
      res.status(400).json({ error: "Use verified passkey registration." });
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
    const splitSessionId = sessionIdFrom(req);
    if (splitSessionId && getLiveOverlay(splitSessionId).frozenLocal) {
      res.status(400).json({ error: "Settings are locked while the account is frozen." });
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
    const currency = parseCurrency(req.body?.currency || "USD");
    const dueAt = parseDueDate(req.body?.dueAt || req.body?.dueDate);
    const splitOverride = req.body?.splitOverride
      ? parseSharePercents(req.body.splitOverride)
      : undefined;
    if (!writeEnabled) {
      const live = await loadLiveState();
      const sessionId = requireSessionId(req, res);
      if (!sessionId) return;
      const session = getSandboxSession(sessionId);
      const invoice = sandboxCreateInvoice(live, session, {
        customer,
        amountXlm: req.body?.amountXlm != null && req.body?.localAmount == null ? Number(req.body.amountXlm) : undefined,
        localAmount: req.body?.localAmount != null ? parseLocalAmount(req.body.localAmount, currency) : undefined,
        currency,
        memoNote: memoNote || "Invoice",
        dueAt,
        splitOverride,
      });
      indexCheckout(sessionId, invoice);
      res.json(
        sandboxResponse({
          invoice,
          checkoutToken: invoice.checkoutToken,
          checkoutPath: `/pay/${invoice.checkoutToken}`,
          message: `Invoice #${invoice.id} is ready to share.`,
        })
      );
      return;
    }
    if (!(await liveProof(req, res))) return;
    const sessionId = requireSessionId(req, res);
    if (!sessionId) return;
    const live = await loadLiveState();
    const localAmount =
      req.body?.localAmount != null
        ? parseLocalAmount(req.body.localAmount, currency)
        : undefined;
    const stroops =
      localAmount != null
        ? quoteLocalToStroops(localAmount, currency, BigInt(live.oracleHealth.median_price || "0"))
        : BigInt(Math.round(parseAmountXlm(req.body?.amountXlm) * 10_000_000));
    if (stroops <= 0n) {
      res.status(400).json({ error: "Amount must be greater than zero." });
      return;
    }
    const tx = await invokeContract({
      contractId: ROUTER_ID,
      method: "create_invoice",
      args: [scString(customer), scI128(stroops), scString(memoNote)],
      signer: ownerKp!,
      sponsor: sponsorKp!,
    });
    const inv = tx.result as any;
    const invoiceId = asString(inv.id);
    const muxed = buildMuxedContractAddress(ROUTER_ID, BigInt(invoiceId));
    const overlay = getLiveOverlay(sessionId);
    const checkoutToken = attachLiveCheckout(sessionId, overlay, invoiceId);
    overlay.invoiceMeta[invoiceId] = {
      currency,
      localAmount: localAmount != null ? String(localAmount) : xlmFromStroops(stroops).toFixed(2),
      dueAt,
      status: "open",
    };
    logLiveActivity(overlay, `Invoice #${invoiceId} created`, `${customer}`, "ok");
    liveCache = null;
    res.json({
      hash: tx.hash,
      url: explorerTxUrl(tx.hash),
      feeSponsored: tx.feeSponsored,
      invoice: {
        ...inv,
        id: invoiceId,
        muxedAddress: muxed.strkey,
        checkoutToken,
        currency,
        localAmount: overlay.invoiceMeta[invoiceId].localAmount,
        dueAt,
        status: "open",
        paid: false,
      },
      checkoutToken,
      checkoutPath: `/pay/${checkoutToken}`,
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
      if (session.frozen) {
        /* customers can still pay while frozen */
      }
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
      const row = session.recurring.find(item => item.id === scheduleId);
      if (!row || !consumeApproval(readCookie(req, SESSION_COOKIE) || "", payoutTarget(row))) {
        res.status(401).json({ error: "Review the payout and confirm it with your passkey." });
        return;
      }
      const schedule = sandboxExecuteRecurring(live, session, scheduleId, {
        simulateDue: Boolean(req.body?.simulateDue),
        confirmOverLimit: Boolean(req.body?.confirmOverLimit),
      });
      res.json(sandboxResponse({ schedule, message: `Payout #${scheduleId} sent.` }));
      return;
    }
    if (!(await liveProof(req, res))) return;
    const row = (await loadLiveState()).recurring.find(item => item.id === scheduleId);
    if (!row || !consumeApproval(readCookie(req, SESSION_COOKIE) || sessionIdFrom(req)!, payoutTarget(row))) {
      res.status(401).json({ error: "Review the payout and confirm it with your passkey." });
      return;
    }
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
      if (!consumeApproval(readCookie(req, SESSION_COOKIE) || "", "freeze")) {
        res.status(401).json({ error: "Confirm Face ID or fingerprint before this action." });
        return;
      }
      const result = sandboxFreeze(live, session, reason);
      res.json(
        sandboxResponse({
          ...result,
          message: "Emergency freeze is on. Payouts and settings are paused. Customers can still pay invoices.",
        })
      );
      return;
    }
    if (!(await liveProof(req, res))) return;
    const freezeSessionId = sessionIdFrom(req);
    if (freezeSessionId) {
      const overlay = getLiveOverlay(freezeSessionId);
      overlay.frozenLocal = true;
      logLiveActivity(overlay, "Account frozen", "Payouts and settings are paused. Customers can still pay invoices.", "warn");
      saveLiveOverlay();
    }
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
    const recoveryKey = String(req.body?.recoveryKey || "");
    if (!writeEnabled) {
      const live = await loadLiveState();
      const sessionId = requireSessionId(req, res);
      if (!sessionId) return;
      const session = getSandboxSession(sessionId);
      const result = sandboxRecover(live, session, recoveryKey);
      res.json(sandboxResponse({ ...result, message: "Account recovered. Payouts are open again." }));
      return;
    }
    const sessionId = requireSessionId(req, res);
    if (!sessionId) return;
    const overlay = getLiveOverlay(sessionId);
    if (!overlay.recoveryKey || overlay.recoveryKey.replace(/\s+/g, "").toUpperCase() !== recoveryKey.replace(/\s+/g, "").toUpperCase()) {
      res.status(400).json({ error: "That recovery key does not match. Enter the key you saved during setup." });
      return;
    }
    overlay.frozenLocal = false;
    saveLiveOverlay();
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
      res.status(400).json({ error: "Use verified passkey sign-in." });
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

app.post("/api/session/reset", (req, res) => {
  if (!rateLimitWrites(req, res)) return;
  signOut(readCookie(req, SESSION_COOKIE) || sessionIdFrom(req)!);
  revokeProof(req.get("x-pay4all-proof"));
  const created = mintPublicSessionId();
  setSessionCookie(req, res, created);
  (req as SessionRequest).pay4allSessionId = created;
  res.json({ ok: true });
});

app.get("/api/session", (req, res) => {
  if (!rateLimitReads(req, res)) return;
  const id = sessionIdFrom(req);
  if (!id) {
    res.json({ ok: false, expired: true });
    return;
  }
  if (!writeEnabled) {
    const exists = signedInWorkspace(readCookie(req, SESSION_COOKIE) || "") === id && sessionExists(id);
    const session = exists ? getSandboxSession(id) : null;
    res.json({
      ok: true,
      exists,
      setupComplete: Boolean(session?.setupComplete),
      expired: !exists,
    });
    return;
  }
  res.json({ ok: true, exists: true, setupComplete: getLiveOverlay(id).setupComplete, expired: false });
});

app.get("/api/export.csv", async (req, res) => {
  if (!rateLimitReads(req, res)) return;
  try {
    if (!writeEnabled) {
      const sessionId = requireSessionId(req, res);
      if (!sessionId) return;
      const csv = csvReport(getSandboxSession(sessionId));
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", "attachment; filename=pay4all-tax-payment-report.csv");
      res.send(csv);
      return;
    }
    const live = await loadLiveState();
    const rows = ["type,id,name,status,currency,local_amount,xlm_amount,business_xlm,tax_xlm,partner_xlm,date"];
    for (const inv of live.invoices) {
      rows.push(["invoice", inv.id, inv.customer, inv.paid ? "paid" : "open", "XLM", "", xlmFromStroops(inv.amount).toFixed(4), "", "", "", ""].join(","));
    }
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", "attachment; filename=pay4all-tax-payment-report.csv");
    res.send(rows.join("\n"));
  } catch (err: any) {
    res.status(400).json({ error: err?.message || String(err) });
  }
});

app.post("/api/invoices/:id/void", async (req, res) => {
  if (!rateLimitWrites(req, res)) return;
  try {
    const invoiceId = clip(req.params.id, 20, "");
    if (!writeEnabled) {
      const sessionId = requireSessionId(req, res);
      if (!sessionId) return;
      const invoice = sandboxVoidInvoice(getSandboxSession(sessionId), invoiceId);
      res.json(sandboxResponse({ invoice, message: `Invoice #${invoiceId} was cancelled.` }));
      return;
    }
    if (!(await liveProof(req, res))) return;
    const sessionId = requireSessionId(req, res);
    if (!sessionId) return;
    const overlay = getLiveOverlay(sessionId);
    overlay.invoiceMeta[invoiceId] = { ...(overlay.invoiceMeta[invoiceId] || {}), status: "voided" };
    logLiveActivity(overlay, `Invoice #${invoiceId} cancelled`, "Checkout link disabled.", "warn");
    res.json({ ok: true, message: `Invoice #${invoiceId} was cancelled.` });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || String(err) });
  }
});

app.post("/api/invoices/:id/refund", async (req, res) => {
  if (!rateLimitWrites(req, res)) return;
  try {
    const invoiceId = clip(req.params.id, 20, "");
    if (!writeEnabled) {
      const sessionId = requireSessionId(req, res);
      if (!sessionId) return;
      const invoice = sandboxRefundInvoice(getSandboxSession(sessionId), invoiceId);
      res.json(sandboxResponse({ invoice, message: `Invoice #${invoiceId} was refunded.` }));
      return;
    }
    res.status(400).json({ error: "Refunds in live mode need a dedicated on-chain refund. Use test mode to try this flow." });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || String(err) });
  }
});

app.post("/api/vault/fill", async (req, res) => {
  if (!rateLimitWrites(req, res)) return;
  try {
    if (writeEnabled) {
      res.status(400).json({ error: "Fill test vault is only available in test mode." });
      return;
    }
    const sessionId = requireSessionId(req, res);
    if (!sessionId) return;
    const vault = sandboxFillVault(getSandboxSession(sessionId), 500);
    res.json(sandboxResponse({ vault: vault.toString(), message: "Added 500 test XLM to the Payout Vault." }));
  } catch (err: any) {
    res.status(400).json({ error: err?.message || String(err) });
  }
});

app.post("/api/vault/transfer", async (req, res) => {
  if (!rateLimitWrites(req, res)) return;
  try {
    const amountXlm = parseAmountXlm(req.body?.amountXlm);
    if (!writeEnabled) {
      const sessionId = requireSessionId(req, res);
      if (!sessionId) return;
      const vault = sandboxTransferToVault(getSandboxSession(sessionId), amountXlm);
      res.json(sandboxResponse({ vault: vault.toString(), message: "Moved money from Business to the Payout Vault." }));
      return;
    }
    res.status(400).json({ error: "Vault transfers in live mode use your real wallets. Use test mode to try this helper." });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || String(err) });
  }
});

app.post("/api/links", async (req, res) => {
  if (!rateLimitWrites(req, res)) return;
  try {
    const title = clip(req.body?.title, 80, "");
    const currency = parseCurrency(req.body?.currency || "USD");
    const localAmount = parseLocalAmount(req.body?.localAmount ?? req.body?.amount, currency);
    if (!writeEnabled) {
      const live = await loadLiveState();
      const sessionId = requireSessionId(req, res);
      if (!sessionId) return;
      const session = getSandboxSession(sessionId);
      const link = sandboxCreateLink(live, session, { title, localAmount, currency });
      indexLinkCheckout(sessionId, link);
      res.json(
        sandboxResponse({
          link,
          checkoutToken: link.checkoutToken,
          checkoutPath: `/pay/${link.checkoutToken}`,
          message: "Payment link is ready to share.",
        })
      );
      return;
    }
    res.status(400).json({ error: "Reusable payment links are available in test mode." });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || String(err) });
  }
});

app.post("/api/safety/limit", async (req, res) => {
  if (!rateLimitWrites(req, res)) return;
  try {
    const amountXlm = parseAmountXlm(req.body?.amountXlm);
    if (!writeEnabled) {
      const sessionId = requireSessionId(req, res);
      if (!sessionId) return;
      const limit = sandboxSetSpendingLimit(getSandboxSession(sessionId), amountXlm);
      res.json(sandboxResponse({ spendingLimit: limit.toString(), message: "Payout limit saved." }));
      return;
    }
    if (!(await liveProof(req, res))) return;
    const sessionId = requireSessionId(req, res);
    if (!sessionId) return;
    const overlay = getLiveOverlay(sessionId);
    overlay.spendingLimit = String(Math.round(amountXlm * 10_000_000));
    saveLiveOverlay();
    res.json({ ok: true, spendingLimit: overlay.spendingLimit });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || String(err) });
  }
});

app.post("/api/recurring/:id/pause", async (req, res) => {
  if (!rateLimitWrites(req, res)) return;
  try {
    if (!writeEnabled) {
      const sessionId = requireSessionId(req, res);
      if (!sessionId) return;
      const schedule = sandboxPauseRecurring(getSandboxSession(sessionId), clip(req.params.id, 20, ""), true);
      res.json(sandboxResponse({ schedule, message: "Payout paused." }));
      return;
    }
    res.status(400).json({ error: "Pause is available in test mode." });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || String(err) });
  }
});

app.post("/api/recurring/:id/resume", async (req, res) => {
  if (!rateLimitWrites(req, res)) return;
  try {
    if (!writeEnabled) {
      const sessionId = requireSessionId(req, res);
      if (!sessionId) return;
      const schedule = sandboxPauseRecurring(getSandboxSession(sessionId), clip(req.params.id, 20, ""), false);
      res.json(sandboxResponse({ schedule, message: "Payout resumed." }));
      return;
    }
    res.status(400).json({ error: "Resume is available in test mode." });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || String(err) });
  }
});

app.post("/api/recurring/:id/cancel", async (req, res) => {
  if (!rateLimitWrites(req, res)) return;
  try {
    if (!writeEnabled) {
      const sessionId = requireSessionId(req, res);
      if (!sessionId) return;
      const schedule = sandboxCancelRecurring(getSandboxSession(sessionId), clip(req.params.id, 20, ""));
      res.json(sandboxResponse({ schedule, message: "Payout cancelled." }));
      return;
    }
    res.status(400).json({ error: "Cancel is available in test mode." });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || String(err) });
  }
});

app.post("/api/recurring/:id/edit", async (req, res) => {
  if (!rateLimitWrites(req, res)) return;
  try {
    if (!writeEnabled) {
      const sessionId = requireSessionId(req, res);
      if (!sessionId) return;
      const schedule = sandboxEditRecurring(getSandboxSession(sessionId), clip(req.params.id, 20, ""), {
        label: req.body?.label,
        amountXlm: req.body?.amountXlm != null ? Number(req.body.amountXlm) : undefined,
        recipient: req.body?.recipient,
        cadence: req.body?.cadence,
      });
      res.json(sandboxResponse({ schedule, message: "Payout updated." }));
      return;
    }
    res.status(400).json({ error: "Edit is available in test mode." });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || String(err) });
  }
});

app.post("/api/recurring/:id/simulate-due", async (req, res) => {
  if (!rateLimitWrites(req, res)) return;
  try {
    if (writeEnabled) {
      res.status(400).json({ error: "Simulate due date is only available in test mode." });
      return;
    }
    const sessionId = requireSessionId(req, res);
    if (!sessionId) return;
    const schedule = sandboxSimulateDue(getSandboxSession(sessionId), clip(req.params.id, 20, ""));
    res.json(sandboxResponse({ schedule, message: "Due date simulated. You can send this payout now." }));
  } catch (err: any) {
    res.status(400).json({ error: err?.message || String(err) });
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
