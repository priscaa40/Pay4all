import { requestState, state } from "./request-state.js";
import { randomBytes } from "node:crypto";
import { buildMuxedContractAddress } from "./stellar.js";
import {
  PRACTICE_FEED_USD,
  STROOPS,
  normalizeCurrency,
  practiceFeedPrices14,
  price14ToUsd,
  quoteLocalToStroops,
  usdToPrice14,
  xlmFromStroops,
  type Currency,
} from "./money.js";
import { loadStore, saveStore, type StoredCheckout } from "./store.js";
import {
  assertUniqueWallets,
  isStellarAddress,
  parseShareBps,
  parseSharePercents,
  recoveryKeysMatch,
} from "./validate.js";

export const ONE_USD_14 = 100_000_000_000_000n;
export const SPIKED_USD_14 = (ONE_USD_14 * 125n) / 100n;
export const START_CUSTOMER_STROOPS = 10_000n * STROOPS;
export const CUSTOMER_TOPUP_STROOPS = 10_000n * STROOPS;
export const START_VAULT_STROOPS = 500n * STROOPS;
export const DEFAULT_PAYOUT_LIMIT_STROOPS = 500n * STROOPS;

export type SplitRule = { label: string; recipient: string; bps: number };

export type InvoiceStatus = "open" | "paid" | "voided" | "refunded";

export type Invoice = {
  id: string;
  customer: string;
  memo_note: string;
  amount: string;
  paid: boolean;
  muxedAddress: string;
  settled_median_price: string;
  checkoutToken?: string;
  paidAt?: string;
  sandbox?: boolean;
  status?: InvoiceStatus;
  currency?: Currency;
  localAmount?: string;
  dueAt?: string;
  splitRules?: SplitRule[];
  allocations?: { main: string; tax: string; partner: string };
  refundedAt?: string;
  voidedAt?: string;
};

export type RecurringPayout = {
  id: string;
  label: string;
  recipient: string;
  amount: string;
  interval_secs: string;
  cadence?: "daily" | "weekly" | "monthly";
  next_due_at: string;
  executions: number;
  active: boolean;
  paused?: boolean;
  sandbox?: boolean;
};

export type PaymentLink = {
  id: string;
  title: string;
  amount: string;
  currency: Currency;
  localAmount: string;
  checkoutToken: string;
  payments: number;
  active: boolean;
  createdAt: string;
};

export type SavedCustomer = {
  name: string;
  totalPaid: string;
  payments: number;
  lastPaidAt?: string;
};

export type PayoutContact = {
  name: string;
  wallet: string;
};

export type ActivityItem = {
  id: string;
  title: string;
  detail: string;
  at: string;
  tone?: "ok" | "warn" | "info";
};

export type FeedReading = {
  feed: string;
  price: string;
  timestamp: string;
  stale: boolean;
};

export type LiveState = {
  writeEnabled: boolean;
  mode: "live" | "sandbox";
  network: string;
  routerId: string;
  tokenId: string;
  feeds: Record<string, unknown>;
  accounts: Record<string, string>;
  balances: Record<string, string>;
  status: {
    owner: string;
    frozen: boolean;
    freeze_reason: string;
    circuit_broken: boolean;
    breaker_reason: string;
    pq_nonce: string;
    total_settled_volume: string;
    total_invoices_paid: string;
    has_passkey: boolean;
    next_invoice_id?: string;
    next_recurring_id?: string;
  };
  splitRules: SplitRule[];
  oracleHealth: {
    healthy: boolean;
    median_price: string;
    max_deviation_bps: number;
    reason: string;
    readings: FeedReading[];
  };
  invoices: Invoice[];
  recurring: RecurringPayout[];
  passkey: { registeredAt: string; credentialIdHex: string } | null;
  verifiedTransactions: Record<
    string,
    { hash: string; url: string; feeSponsored: boolean; detail: string }
  >;
  liveOnline: boolean;
  liveError?: string;
  practiceWallets?: Record<string, string>;
  linkedWallet?: string;
  businessName?: string;
  setupComplete?: boolean;
  activity?: ActivityItem[];
  paymentLinks?: PaymentLink[];
  customers?: SavedCustomer[];
  payoutContacts?: PayoutContact[];
  recoveryKey?: string;
  spendingLimit?: string;
  quotes?: { xlmUsd: number; currencyHint: string };
};

type SandboxInvoice = Invoice;
type SandboxRecurring = RecurringPayout;

export type WorkspaceWallets = {
  main: string;
  tax: string;
  partner: string;
};

export type WalletBooks = {
  main: bigint;
  tax: bigint;
  partner: bigint;
  vault: bigint;
  customer: bigint;
};

export type SandboxSession = {
  externalWallet?: { address: string; previous: string };
  invoices: SandboxInvoice[];
  splitRules: SplitRule[] | null;
  wallets: WorkspaceWallets | null;
  businessName: string;
  setupComplete: boolean;
  feed3Spiked: boolean;
  circuitBroken: boolean;
  breakerReason: string;
  frozen: boolean;
  freezeReason: string;
  pqNonceBump: number;
  recurring: SandboxRecurring[];
  passkey: { registeredAt: string; credentialIdHex: string; publicKeyHex: string; format?: "cose"; counter?: number } | null;
  books: WalletBooks;
  recipientBooks: Record<string, bigint>;
  settledVolumeDelta: bigint;
  invoicesPaidDelta: bigint;
  nextInvoiceId: number;
  nextRecurringId: number;
  nextLinkId: number;
  updatedAt: number;
  activity: ActivityItem[];
  paymentLinks: PaymentLink[];
  customers: SavedCustomer[];
  payoutContacts: PayoutContact[];
  recoveryKey: string;
  spendingLimit: bigint;
  lastBalanceDelta: Record<string, string>;
};

export type LiveOverlay = {
  businessName: string;
  setupComplete: boolean;
  wallets: WorkspaceWallets | null;
  splitRules: SplitRule[] | null;
  recoveryKey: string;
  spendingLimit: string;
  activity: ActivityItem[];
  checkoutByInvoice: Record<string, string>;
  invoiceMeta: Record<string, Partial<Invoice>>;
  paymentLinks: PaymentLink[];
  customers: SavedCustomer[];
  payoutContacts: PayoutContact[];
  frozenLocal: boolean;
};

const liveOverlays = new Map<string, LiveOverlay>();
const MAX_SESSIONS = 500;
let loaded = false;

function emptyBooks(): WalletBooks {
  return {
    main: 0n,
    tax: 0n,
    partner: 0n,
    vault: START_VAULT_STROOPS,
    customer: START_CUSTOMER_STROOPS,
  };
}

function newRecoveryKey(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const chunk = () =>
    Array.from({ length: 4 }, () => alphabet[randomBytes(1)[0] % alphabet.length]).join("");
  return `P4A-${chunk()}-${chunk()}-${chunk()}`;
}

export function bigintReplacer(_key: string, value: unknown) {
  return typeof value === "bigint" ? { __bigint: value.toString() } : value;
}

export function reviveBigints(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reviveBigints);
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    if (typeof obj.__bigint === "string") return BigInt(obj.__bigint);
    const next: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) next[k] = reviveBigints(v);
    return next;
  }
  return value;
}

function persistNow() {
  const current = requestState.getStore();
  if (current) {
    current.dirty = true;
    return;
  }
  const snapshotSessions: Record<string, unknown> = {};
  for (const [id, session] of state().sessions) {
    snapshotSessions[id] = JSON.parse(JSON.stringify(session, bigintReplacer));
  }
  const overlays: Record<string, unknown> = {};
  for (const [id, overlay] of liveOverlays) overlays[id] = overlay;
  const index: Record<string, StoredCheckout> = {};
  for (const [token, hit] of state().checkoutIndex) index[token] = hit;
  saveStore({ sessions: snapshotSessions, checkoutIndex: index, liveOverlays: overlays });
}

function ensureLoaded() {
  if (requestState.getStore()) return;
  if (loaded) return;
  loaded = true;
  const snap = loadStore();
  for (const [id, raw] of Object.entries(snap.sessions || {})) {
    state().sessions.set(id, reviveBigints(raw) as SandboxSession);
  }
  for (const [token, hit] of Object.entries(snap.checkoutIndex || {})) {
    state().checkoutIndex.set(token, hit);
  }
  for (const [id, overlay] of Object.entries(snap.liveOverlays || {})) {
    liveOverlays.set(id, overlay as LiveOverlay);
  }
}

export function persistSessions() {
  ensureLoaded();
  persistNow();
}

export function createSandboxSession(): SandboxSession {
  return {
    invoices: [],
    splitRules: null,
    wallets: null,
    businessName: "",
    setupComplete: false,
    feed3Spiked: false,
    circuitBroken: false,
    breakerReason: "NONE",
    frozen: false,
    freezeReason: "NONE",
    pqNonceBump: 0,
    recurring: [],
    passkey: null,
    books: emptyBooks(),
    recipientBooks: {},
    settledVolumeDelta: 0n,
    invoicesPaidDelta: 0n,
    nextInvoiceId: 1001,
    nextRecurringId: 1,
    nextLinkId: 1,
    updatedAt: Date.now(),
    activity: [],
    paymentLinks: [],
    customers: [],
    payoutContacts: [],
    recoveryKey: "",
    spendingLimit: DEFAULT_PAYOUT_LIMIT_STROOPS,
    lastBalanceDelta: {},
  };
}

function pruneSessions() {
  if (state().sessions.size <= MAX_SESSIONS) return;
  const oldest = [...state().sessions.entries()].filter(([, session]) => !session.passkey).sort((a, b) => a[1].updatedAt - b[1].updatedAt);
  for (const [id, session] of oldest.slice(0, state().sessions.size - MAX_SESSIONS)) {
    for (const invoice of session.invoices) {
      if (invoice.checkoutToken) state().checkoutIndex.delete(invoice.checkoutToken);
    }
    for (const link of session.paymentLinks) state().checkoutIndex.delete(link.checkoutToken);
    state().sessions.delete(id);
  }
}

export function getSandboxSession(sessionId: string): SandboxSession {
  ensureLoaded();
  pruneSessions();
  const existing = state().sessions.get(sessionId);
  if (existing) {
    existing.updatedAt = Date.now();
    if (!existing.books) existing.books = emptyBooks();
    if (!existing.activity) existing.activity = [];
    if (!existing.paymentLinks) existing.paymentLinks = [];
    if (!existing.customers) existing.customers = [];
    if (!existing.payoutContacts) existing.payoutContacts = [];
    if (!existing.recipientBooks) existing.recipientBooks = {};
    if (!existing.spendingLimit) existing.spendingLimit = DEFAULT_PAYOUT_LIMIT_STROOPS;
    return existing;
  }
  const created = createSandboxSession();
  state().sessions.set(sessionId, created);
  persistNow();
  return created;
}

export function sessionExists(sessionId: string): boolean {
  ensureLoaded();
  return state().sessions.has(sessionId);
}

export function resetSandboxSession(sessionId: string): SandboxSession {
  ensureLoaded();
  const previous = state().sessions.get(sessionId);
  if (previous) {
    for (const invoice of previous.invoices) {
      if (invoice.checkoutToken) state().checkoutIndex.delete(invoice.checkoutToken);
    }
    for (const link of previous.paymentLinks || []) state().checkoutIndex.delete(link.checkoutToken);
  }
  const created = createSandboxSession();
  state().sessions.set(sessionId, created);
  persistNow();
  return created;
}

export function normalizeSessionId(raw: unknown): string | null {
  const value = String(raw || "").trim();
  if (value === "anonymous") return null;
  if (/^[a-zA-Z0-9_-]{8,80}$/.test(value)) return value;
  return null;
}

export { isStellarAddress };

function asBigInt(value: unknown): bigint {
  try {
    return BigInt(String(value ?? "0"));
  } catch {
    return 0n;
  }
}

function medianOfThree(a: bigint, b: bigint, c: bigint): bigint {
  const arr = [a, b, c].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
  return arr[1];
}

export function logActivity(
  session: SandboxSession,
  title: string,
  detail: string,
  tone: ActivityItem["tone"] = "info"
) {
  session.activity.unshift({
    id: randomBytes(8).toString("hex"),
    title,
    detail,
    at: new Date().toISOString(),
    tone,
  });
  session.activity = session.activity.slice(0, 80);
}

function snapshotDeltas(session: SandboxSession, before: WalletBooks) {
  session.lastBalanceDelta = {
    main: (session.books.main - before.main).toString(),
    tax: (session.books.tax - before.tax).toString(),
    partner: (session.books.partner - before.partner).toString(),
    vault: (session.books.vault - before.vault).toString(),
    customer: (session.books.customer - before.customer).toString(),
  };
}

function copyBooks(session: SandboxSession): WalletBooks {
  return { ...session.books };
}

function practiceReadings(live: LiveState, session: SandboxSession): FeedReading[] {
  const prices = practiceFeedPrices14();
  const spiked = (prices[2] * 125n) / 100n;
  const feeds = (live.oracleHealth.readings || []).map((r) => r.feed);
  const fallback = ["practice-feed-1", "practice-feed-2", "practice-feed-3"];
  return [0, 1, 2].map((index) => ({
    feed: feeds[index] || fallback[index],
    price: (index === 2 && session.feed3Spiked ? spiked : prices[index]).toString(),
    timestamp: String(Math.floor(Date.now() / 1000)),
    stale: false,
  }));
}

function evaluateSandboxOracles(live: LiveState, session: SandboxSession) {
  const readings = practiceReadings(live, session);
  const prices = readings.map((r) => asBigInt(r.price));
  const median = medianOfThree(prices[0], prices[1], prices[2]);
  let maxDev = 0;
  if (median > 0n) {
    for (const price of prices) {
      const diff = price >= median ? price - median : median - price;
      const bps = Number((diff * 10_000n) / median);
      if (bps > maxDev) maxDev = bps;
    }
  }
  const healthy = maxDev <= 500 && readings.every((r) => !r.stale && asBigInt(r.price) > 0n);
  return {
    healthy,
    median_price: median.toString(),
    max_deviation_bps: maxDev,
    reason: healthy ? "OK" : "OUTLIER",
    readings,
  };
}

function defaultRules(session: SandboxSession, live: LiveState): SplitRule[] {
  const wallets = session.wallets;
  return [
    { label: "MAIN", recipient: wallets?.main || live.accounts.mainWallet || "", bps: 7000 },
    { label: "TAX", recipient: wallets?.tax || live.accounts.taxWallet || "", bps: 2000 },
    { label: "PARTNER", recipient: wallets?.partner || live.accounts.partnerWallet || "", bps: 1000 },
  ];
}

export function invoiceDueTag(invoice: Invoice, now = Date.now()): "due-soon" | "overdue" | null {
  if (invoice.paid || invoice.status === "voided" || invoice.status === "refunded" || !invoice.dueAt) return null;
  const due = new Date(invoice.dueAt).getTime();
  if (Number.isNaN(due)) return null;
  if (due < now) return "overdue";
  if (due - now <= 48 * 60 * 60 * 1000) return "due-soon";
  return null;
}

export function applySandbox(live: LiveState, session: SandboxSession): LiveState {
  const splitRules = session.splitRules || defaultRules(session, live);
  const oracleHealth = evaluateSandboxOracles(live, session);
  const wallets = session.wallets;
  const xlmUsd = price14ToUsd(oracleHealth.median_price);

  return {
    ...live,
    mode: "sandbox",
    writeEnabled: false,
    businessName: session.businessName,
    setupComplete: session.setupComplete,
    linkedWallet: session.externalWallet?.address,
    practiceWallets: {
      mainWallet: live.accounts.mainWallet || "",
      taxWallet: live.accounts.taxWallet || "",
      partnerWallet: live.accounts.partnerWallet || "",
      contractorWallet: live.accounts.contractorWallet || "",
    },
    accounts: {
      ...live.accounts,
      mainWallet: wallets?.main || "",
      taxWallet: wallets?.tax || "",
      partnerWallet: wallets?.partner || "",
    },
    splitRules,
    oracleHealth,
    invoices: session.invoices.map((inv) => ({
      ...inv,
      status: inv.status || (inv.paid ? "paid" : "open"),
    })),
    recurring: session.recurring.map((row) => ({ ...row })),
    passkey: session.passkey
      ? { registeredAt: session.passkey.registeredAt, credentialIdHex: session.passkey.credentialIdHex }
      : null,
    balances: {
      main: session.books.main.toString(),
      tax: session.books.tax.toString(),
      partner: session.books.partner.toString(),
      contractor: "0",
      payer: session.books.customer.toString(),
      routerReserve: session.books.vault.toString(),
      vault: session.books.vault.toString(),
      customer: session.books.customer.toString(),
    },
    status: {
      ...live.status,
      frozen: session.frozen,
      freeze_reason: session.frozen ? session.freezeReason : "NONE",
      circuit_broken: session.circuitBroken,
      breaker_reason: session.circuitBroken ? session.breakerReason : "NONE",
      pq_nonce: String(session.pqNonceBump),
      total_settled_volume: session.settledVolumeDelta.toString(),
      total_invoices_paid: session.invoicesPaidDelta.toString(),
      has_passkey: Boolean(session.passkey),
    },
    verifiedTransactions: {},
    activity: session.activity.map((item) => ({ ...item })),
    paymentLinks: session.paymentLinks.map((link) => ({ ...link })),
    customers: session.customers.map((row) => ({ ...row })),
    payoutContacts: session.payoutContacts.map((row) => ({ ...row })),
    recoveryKey: session.recoveryKey,
    spendingLimit: session.spendingLimit.toString(),
    quotes: { xlmUsd, currencyHint: `1 XLM ≈ $${xlmUsd.toFixed(3)}` },
    lastBalanceDelta: session.lastBalanceDelta,
  } as LiveState & { lastBalanceDelta: Record<string, string> };
}

function findInvoice(session: SandboxSession, id: string): Invoice | undefined {
  return session.invoices.find((inv) => inv.id === id);
}

function currentSplits(live: LiveState, session: SandboxSession, invoice?: Invoice): SplitRule[] {
  return invoice?.splitRules || session.splitRules || defaultRules(session, live);
}

export function splitAmount(amount: bigint, rules: SplitRule[]): { main: bigint; tax: bigint; partner: bigint } {
  const mainBps = BigInt(rules.find((r) => r.label === "MAIN")?.bps ?? rules[0]?.bps ?? 7000);
  const taxBps = BigInt(rules.find((r) => r.label === "TAX")?.bps ?? rules[1]?.bps ?? 2000);
  const partnerBps = BigInt(rules.find((r) => r.label === "PARTNER")?.bps ?? rules[2]?.bps ?? 1000);
  const main = (amount * mainBps) / 10_000n;
  const tax = (amount * taxBps) / 10_000n;
  const partner = amount - main - tax;
  void partnerBps;
  return { main, tax, partner };
}

function rememberCustomer(session: SandboxSession, name: string, paidStroops?: bigint) {
  const clean = name.trim();
  if (!clean) return;
  const existing = session.customers.find((row) => row.name.toLowerCase() === clean.toLowerCase());
  if (!existing) {
    session.customers.push({
      name: clean,
      totalPaid: (paidStroops || 0n).toString(),
      payments: paidStroops ? 1 : 0,
      lastPaidAt: paidStroops ? new Date().toISOString() : undefined,
    });
    return;
  }
  if (paidStroops) {
    existing.totalPaid = (asBigInt(existing.totalPaid) + paidStroops).toString();
    existing.payments += 1;
    existing.lastPaidAt = new Date().toISOString();
  }
}

function rememberContact(session: SandboxSession, name: string, wallet: string) {
  const existing = session.payoutContacts.find((row) => row.wallet === wallet);
  if (existing) {
    existing.name = name || existing.name;
    return;
  }
  session.payoutContacts.push({ name: name || "Payout contact", wallet });
}

function ensureRecoveryKey(session: SandboxSession) {
  if (!session.recoveryKey) session.recoveryKey = newRecoveryKey();
}

export function rulesFromShares(
  wallets: WorkspaceWallets,
  shares: { main: number; tax: number; partner: number }
): SplitRule[] {
  return [
    { label: "MAIN", recipient: wallets.main, bps: shares.main * 100 },
    { label: "TAX", recipient: wallets.tax, bps: shares.tax * 100 },
    { label: "PARTNER", recipient: wallets.partner, bps: shares.partner * 100 },
  ];
}

// This selects the Business recipient for future test payments. The wallet
// never replaces the passkey as the workspace owner or authorizes a transfer.
export function sandboxBusinessWallet(session: SandboxSession, address: string | null) {
  if (session.frozen) throw new Error("Unfreeze the workspace before changing wallets.");
  if (!session.wallets || !session.splitRules?.some(rule => rule.label === "MAIN")) {
    throw new Error("Finish setting up your workspace first.");
  }
  const main = address ?? session.externalWallet?.previous;
  if (!main || !isStellarAddress(main)) throw new Error("Choose a valid Stellar account.");
  const wallets = { ...session.wallets, main };
  assertUniqueWallets(wallets);
  // Preserve the original recipients on invoices that predate saved rule snapshots.
  for (const invoice of session.invoices) {
    if (!invoice.splitRules && !invoice.paid && invoice.status !== "voided") {
      invoice.splitRules = session.splitRules.map(rule => ({ ...rule }));
    }
  }
  if (address) {
    session.externalWallet = { address, previous: session.externalWallet?.previous ?? session.wallets.main };
  } else {
    delete session.externalWallet;
  }
  session.wallets = wallets;
  session.splitRules = session.splitRules.map(rule => rule.label === "MAIN" ? { ...rule, recipient: main } : rule);
  logActivity(session, address ? "Testnet wallet linked" : "Wallet disconnected",
    address ? "New invoices use this address for the Business share." : "Your previous Business address was restored.", "ok");
  persistNow();
  return wallets;
}

export function sandboxSaveWorkspace(
  live: LiveState,
  session: SandboxSession,
  input: { businessName: string; wallets: WorkspaceWallets; rules: SplitRule[] }
) {
  if (session.frozen) throw new Error("Settings are locked while the account is frozen.");
  const name = input.businessName.trim();
  if (!name) throw new Error("Enter a business name.");
  assertUniqueWallets(input.wallets);
  parseShareBps(input.rules);
  session.businessName = name.slice(0, 80);
  if (session.externalWallet?.address !== input.wallets.main) delete session.externalWallet;
  session.wallets = { ...input.wallets };
  session.splitRules = input.rules.map((rule) => ({
    label: rule.label,
    recipient: rule.recipient,
    bps: Number(rule.bps),
  }));
  session.setupComplete = true;
  ensureRecoveryKey(session);
  logActivity(session, "Split rules updated", `${name} wallets and shares were saved.`, "ok");
  persistNow();
  void live;
  return {
    businessName: session.businessName,
    wallets: session.wallets,
    splitRules: session.splitRules,
    setupComplete: true,
    recoveryKey: session.recoveryKey,
  };
}

function quoteAmount(
  live: LiveState,
  session: SandboxSession,
  input: { amountXlm?: number; localAmount?: number; currency?: Currency }
): { stroops: bigint; currency: Currency; localAmount: string } {
  const view = applySandbox(live, session);
  const currency = normalizeCurrency(input.currency);
  if (input.localAmount != null) {
    const stroops = quoteLocalToStroops(Number(input.localAmount), currency, asBigInt(view.oracleHealth.median_price));
    if (stroops <= 0n) throw new Error("Amount must be greater than zero.");
    const xlm = xlmFromStroops(stroops);
    if (xlm < 0.1 || xlm > 10_000) throw new Error("That amount converts to an XLM total outside the allowed range.");
    return { stroops, currency, localAmount: String(input.localAmount) };
  }
  const stroops = BigInt(Math.round(Number(input.amountXlm) * 10_000_000));
  if (stroops <= 0n) throw new Error("Amount must be greater than zero.");
  const xlm = xlmFromStroops(stroops);
  if (xlm < 0.1 || xlm > 10_000) throw new Error("Enter an amount between 0.1 and 10,000 XLM.");
  const usd = xlm * price14ToUsd(view.oracleHealth.median_price);
  return { stroops, currency: "USD", localAmount: usd.toFixed(2) };
}

export function sandboxCreateInvoice(
  live: LiveState,
  session: SandboxSession,
  input: {
    customer: string;
    amountXlm?: number;
    memoNote: string;
    currency?: Currency;
    localAmount?: number;
    dueAt?: string;
    splitOverride?: { main: number; tax: number; partner: number };
  }
) {
  if (!session.setupComplete) throw new Error("Finish workspace setup before creating invoices.");
  const quoted = quoteAmount(live, session, input);
  const id = String(session.nextInvoiceId++);
  const muxedAddress = live.routerId
    ? buildMuxedContractAddress(live.routerId, BigInt(id)).strkey
    : `W${id}`;
  const checkoutToken = randomBytes(16).toString("hex");
  let splitRules = currentSplits(live, session).map(rule => ({ ...rule }));
  if (input.splitOverride) {
    const shares = parseSharePercents(input.splitOverride);
    if (!session.wallets) throw new Error("Save workspace wallets before customizing a split.");
    splitRules = rulesFromShares(session.wallets, shares);
  }
  const invoice: Invoice = {
    id,
    customer: input.customer,
    memo_note: input.memoNote,
    amount: quoted.stroops.toString(),
    paid: false,
    muxedAddress,
    settled_median_price: "0",
    checkoutToken,
    sandbox: true,
    status: "open",
    currency: quoted.currency,
    localAmount: quoted.localAmount,
    dueAt: input.dueAt,
    splitRules,
  };
  session.invoices.push(invoice);
  rememberCustomer(session, input.customer);
  logActivity(session, `Invoice #${id} created`, `${input.customer} · ${quoted.localAmount} ${quoted.currency}`, "ok");
  persistNow();
  return invoice;
}

export function indexCheckout(sessionId: string, invoice: Invoice) {
  if (invoice.checkoutToken) {
    state().checkoutIndex.set(invoice.checkoutToken, { sessionId, kind: "invoice", targetId: invoice.id });
    persistNow();
  }
}

export function indexLinkCheckout(sessionId: string, link: PaymentLink) {
  state().checkoutIndex.set(link.checkoutToken, { sessionId, kind: "link", targetId: link.id });
  persistNow();
}

export function lookupCheckout(token: string): {
  session: SandboxSession;
  invoice?: Invoice;
  link?: PaymentLink;
  sessionId: string;
  kind: "invoice" | "link";
} | null {
  ensureLoaded();
  const clean = String(token || "").trim().toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(clean)) return null;
  const hit = state().checkoutIndex.get(clean);
  if (!hit) return null;
  const session = state().sessions.get(hit.sessionId);
  if (!session) return null;
  session.updatedAt = Date.now();
  if (hit.kind === "link") {
    const link = session.paymentLinks.find((row) => row.id === hit.targetId);
    if (!link) return null;
    return { session, link, sessionId: hit.sessionId, kind: "link" };
  }
  const invoice = session.invoices.find((inv) => inv.id === hit.targetId);
  if (!invoice) return null;
  return { session, invoice, sessionId: hit.sessionId, kind: "invoice" };
}

function settlePayment(
  live: LiveState,
  session: SandboxSession,
  amount: bigint,
  rules: SplitRule[],
  customer: string
) {
  if (session.books.customer < amount) {
    throw new Error(
      `Test Customer Wallet has ${xlmFromStroops(session.books.customer).toFixed(2)} XLM, but this payment needs ${xlmFromStroops(amount).toFixed(2)} XLM.`
    );
  }
  const view = applySandbox(live, session);
  if (session.circuitBroken || !view.oracleHealth.healthy) {
    if (!view.oracleHealth.healthy) {
      session.circuitBroken = true;
      session.breakerReason = view.oracleHealth.reason || "OUTLIER";
    }
    return { settled: false as const, reason: session.breakerReason || "BREAKER", view };
  }
  const before = copyBooks(session);
  const parts = splitAmount(amount, rules);
  session.books.customer -= amount;
  session.books.main += parts.main;
  session.books.tax += parts.tax;
  session.books.partner += parts.partner;
  session.settledVolumeDelta += amount;
  session.invoicesPaidDelta += 1n;
  rememberCustomer(session, customer, amount);
  snapshotDeltas(session, before);
  return { settled: true as const, reason: "OK", view, parts };
}

export function sandboxPayInvoice(live: LiveState, session: SandboxSession, id: string) {
  const invoice = findInvoice(session, id);
  if (!invoice) throw new Error("Invoice not found.");
  if (invoice.status === "voided") throw new Error("This invoice was cancelled, so it can no longer be paid.");
  if (invoice.status === "refunded") throw new Error("This invoice was refunded.");
  if (invoice.paid) throw new Error("This invoice is already paid.");

  const amount = asBigInt(invoice.amount);
  const rules = currentSplits(live, session, invoice);
  const result = settlePayment(live, session, amount, rules, invoice.customer);
  if (!result.settled) {
    persistNow();
    return {
      settled: false,
      invoice_id: id,
      reason: result.reason,
      muxedAddress: invoice.muxedAddress,
    };
  }

  invoice.paid = true;
  invoice.status = "paid";
  invoice.paidAt = new Date().toISOString();
  invoice.settled_median_price = result.view.oracleHealth.median_price;
  invoice.allocations = {
    main: result.parts.main.toString(),
    tax: result.parts.tax.toString(),
    partner: result.parts.partner.toString(),
  };
  logActivity(
    session,
    `Invoice #${id} paid`,
    `${invoice.customer} paid. Business ${xlmFromStroops(result.parts.main).toFixed(2)} · Tax ${xlmFromStroops(result.parts.tax).toFixed(2)} · Partner ${xlmFromStroops(result.parts.partner).toFixed(2)} XLM`,
    "ok"
  );
  persistNow();
  return {
    settled: true,
    invoice_id: id,
    reason: "OK",
    muxedAddress: invoice.muxedAddress,
    allocations: invoice.allocations,
    rules,
  };
}

export function sandboxPayLink(live: LiveState, session: SandboxSession, linkId: string, customer = "Customer") {
  const link = session.paymentLinks.find((row) => row.id === linkId);
  if (!link) throw new Error("Payment link not found.");
  if (!link.active) throw new Error("This payment link is no longer active.");
  const view = applySandbox(live, session);
  const amount = quoteLocalToStroops(Number(link.localAmount), link.currency, asBigInt(view.oracleHealth.median_price));
  const rules = currentSplits(live, session);
  const result = settlePayment(live, session, amount, rules, customer);
  if (!result.settled) {
    persistNow();
    return { settled: false, reason: result.reason, link };
  }
  link.payments += 1;
  link.amount = amount.toString();
  logActivity(
    session,
    "Reusable link paid",
    `${link.title} · ${customer} · Business ${xlmFromStroops(result.parts.main).toFixed(2)} · Tax ${xlmFromStroops(result.parts.tax).toFixed(2)} · Partner ${xlmFromStroops(result.parts.partner).toFixed(2)} XLM`,
    "ok"
  );
  persistNow();
  return { settled: true, reason: "OK", link, allocations: result.parts, amount: amount.toString() };
}

export function sandboxVoidInvoice(session: SandboxSession, id: string) {
  const invoice = findInvoice(session, id);
  if (!invoice) throw new Error("Invoice not found.");
  if (invoice.paid) throw new Error("Paid invoices cannot be cancelled. Use refund instead.");
  if (invoice.status === "voided") throw new Error("This invoice is already cancelled.");
  invoice.status = "voided";
  invoice.voidedAt = new Date().toISOString();
  logActivity(session, `Invoice #${id} cancelled`, `${invoice.customer} can no longer pay this checkout link.`, "warn");
  persistNow();
  return invoice;
}

export function sandboxRefundInvoice(session: SandboxSession, id: string) {
  const invoice = findInvoice(session, id);
  if (!invoice) throw new Error("Invoice not found.");
  if (!invoice.paid || invoice.status === "refunded") throw new Error("Only a paid invoice can be refunded.");
  const amount = asBigInt(invoice.amount);
  const parts = invoice.allocations
    ? {
        main: asBigInt(invoice.allocations.main),
        tax: asBigInt(invoice.allocations.tax),
        partner: asBigInt(invoice.allocations.partner),
      }
    : splitAmount(amount, invoice.splitRules || session.splitRules || []);
  if (session.books.main < parts.main || session.books.tax < parts.tax || session.books.partner < parts.partner) {
    throw new Error("The split wallets do not have enough to reverse this payment.");
  }
  const before = copyBooks(session);
  session.books.main -= parts.main;
  session.books.tax -= parts.tax;
  session.books.partner -= parts.partner;
  session.books.customer += amount;
  invoice.status = "refunded";
  invoice.refundedAt = new Date().toISOString();
  snapshotDeltas(session, before);
  logActivity(session, `Invoice #${id} refunded`, `${invoice.customer} received ${xlmFromStroops(amount).toFixed(2)} XLM back.`, "warn");
  persistNow();
  return invoice;
}

export function sandboxSetSplits(live: LiveState, session: SandboxSession, rules: SplitRule[]) {
  if (session.frozen) throw new Error("Settings are locked while the account is frozen.");
  parseShareBps(rules);
  session.splitRules = rules.map((rule, index) => {
    const label = (rule.label || ["MAIN", "TAX", "PARTNER"][index] || "SHARE").toUpperCase();
    const recipient =
      rule.recipient ||
      (label === "MAIN" ? session.wallets?.main : label === "TAX" ? session.wallets?.tax : session.wallets?.partner) ||
      "";
    if (recipient && !isStellarAddress(recipient)) {
      throw new Error("Enter valid Stellar wallet addresses for business, tax, and partner.");
    }
    return { label, recipient, bps: Number(rule.bps) };
  });
  if (session.wallets) {
    session.wallets = {
      main: session.splitRules.find((r) => r.label === "MAIN")?.recipient || session.wallets.main,
      tax: session.splitRules.find((r) => r.label === "TAX")?.recipient || session.wallets.tax,
      partner: session.splitRules.find((r) => r.label === "PARTNER")?.recipient || session.wallets.partner,
    };
    assertUniqueWallets(session.wallets);
    if (session.externalWallet?.address !== session.wallets.main) delete session.externalWallet;
  }
  logActivity(session, "Split rules updated", "Payment shares were saved.", "ok");
  persistNow();
  void live;
  return session.splitRules;
}

export function sandboxSimulateBadPrice(session: SandboxSession) {
  session.feed3Spiked = true;
  logActivity(session, "Price safety check paused", "One price source moved away from the others.", "warn");
  persistNow();
}

export function sandboxRestore(session: SandboxSession) {
  session.feed3Spiked = false;
  session.circuitBroken = false;
  session.breakerReason = "NONE";
  logActivity(session, "Price safety check resumed", "Payments can continue.", "ok");
  persistNow();
}

const CADENCE_SECS: Record<string, number> = {
  daily: 86_400,
  weekly: 604_800,
  monthly: 2_592_000,
};

export function cadenceFromInterval(intervalSecs: number): "daily" | "weekly" | "monthly" {
  if (intervalSecs >= 2_000_000) return "monthly";
  if (intervalSecs >= 400_000) return "weekly";
  return "daily";
}

export function sandboxCreateRecurring(
  live: LiveState,
  session: SandboxSession,
  input: { label: string; amountXlm: number; intervalSecs: number; recipient: string; cadence?: string }
) {
  if (session.frozen) throw new Error("Payouts are paused while the emergency freeze is on.");
  const stroops = BigInt(Math.round(Number(input.amountXlm) * 10_000_000));
  if (stroops <= 0n) throw new Error("Amount must be greater than zero.");
  const recipient = String(input.recipient || "").trim();
  if (!isStellarAddress(recipient)) throw new Error("Enter a valid recipient wallet address.");
  const label = String(input.label || "").trim();
  if (!label) throw new Error("Enter a payout name.");
  const cadence = (input.cadence && CADENCE_SECS[input.cadence] ? input.cadence : cadenceFromInterval(input.intervalSecs)) as
    | "daily"
    | "weekly"
    | "monthly";
  const intervalSecs = CADENCE_SECS[cadence] || Math.max(86_400, Number(input.intervalSecs) || 86_400);
  const id = String(session.nextRecurringId++);
  const schedule: RecurringPayout = {
    id,
    label: label.slice(0, 40),
    recipient,
    amount: stroops.toString(),
    interval_secs: String(intervalSecs),
    cadence,
    next_due_at: String(Math.floor(Date.now() / 1000) + intervalSecs),
    executions: 0,
    active: true,
    paused: false,
    sandbox: true,
  };
  session.recurring.push(schedule);
  rememberContact(session, label, recipient);
  logActivity(session, "Payout scheduled", `${label} · ${xlmFromStroops(stroops).toFixed(2)} XLM · ${cadence}`, "ok");
  persistNow();
  void live;
  return schedule;
}

export function sandboxExecuteRecurring(
  live: LiveState,
  session: SandboxSession,
  id: string,
  opts: { simulateDue?: boolean; confirmOverLimit?: boolean } = {}
) {
  if (session.frozen) throw new Error("Payouts are paused while the emergency freeze is on.");
  const view = applySandbox(live, session);
  if (session.circuitBroken || !view.oracleHealth.healthy) {
    if (!view.oracleHealth.healthy) {
      session.circuitBroken = true;
      session.breakerReason = view.oracleHealth.reason || "OUTLIER";
    }
    throw new Error("Price protection is holding payments, so this payout did not go out.");
  }

  const schedule = session.recurring.find((row) => row.id === id);
  if (!schedule) throw new Error("Schedule not found.");
  if (!schedule.active) throw new Error("This schedule is no longer active.");
  if (schedule.paused) throw new Error("This payout is paused. Resume it before sending.");

  const now = Math.floor(Date.now() / 1000);
  if (!opts.simulateDue && Number(schedule.next_due_at) > now) {
    throw new Error("This payout is not due yet. In test mode you can simulate the due date first.");
  }

  const amount = asBigInt(schedule.amount);
  if (amount > session.spendingLimit && !opts.confirmOverLimit) {
    throw new Error(
      `This payout is above your ${xlmFromStroops(session.spendingLimit).toFixed(0)} XLM single-payout limit. Confirm it to continue.`
    );
  }
  if (session.books.vault < amount) {
    throw new Error(
      `Payout Vault has ${xlmFromStroops(session.books.vault).toFixed(2)} XLM, but this payout needs ${xlmFromStroops(amount).toFixed(2)} XLM. Top up your vault first.`
    );
  }

  const before = copyBooks(session);
  session.books.vault -= amount;
  session.recipientBooks[schedule.recipient] = (session.recipientBooks[schedule.recipient] || 0n) + amount;
  snapshotDeltas(session, before);

  schedule.executions += 1;
  schedule.next_due_at = String(now + Number(schedule.interval_secs));
  logActivity(session, `Payout #${id} sent`, `${schedule.label} · ${xlmFromStroops(amount).toFixed(2)} XLM`, "ok");
  persistNow();
  return schedule;
}

export function sandboxPauseRecurring(session: SandboxSession, id: string, paused: boolean) {
  if (session.frozen) throw new Error("Payouts are paused while the emergency freeze is on.");
  const schedule = session.recurring.find((row) => row.id === id);
  if (!schedule) throw new Error("Schedule not found.");
  if (!schedule.active) throw new Error("This schedule is no longer active.");
  schedule.paused = paused;
  logActivity(session, paused ? `Payout #${id} paused` : `Payout #${id} resumed`, schedule.label, paused ? "warn" : "ok");
  persistNow();
  return schedule;
}

export function sandboxCancelRecurring(session: SandboxSession, id: string) {
  if (session.frozen) throw new Error("Payouts are paused while the emergency freeze is on.");
  const schedule = session.recurring.find((row) => row.id === id);
  if (!schedule) throw new Error("Schedule not found.");
  schedule.active = false;
  schedule.paused = true;
  logActivity(session, `Payout #${id} cancelled`, schedule.label, "warn");
  persistNow();
  return schedule;
}

export function sandboxEditRecurring(
  session: SandboxSession,
  id: string,
  input: { label?: string; amountXlm?: number; recipient?: string; cadence?: string }
) {
  if (session.frozen) throw new Error("Payouts are paused while the emergency freeze is on.");
  const schedule = session.recurring.find((row) => row.id === id);
  if (!schedule) throw new Error("Schedule not found.");
  if (!schedule.active) throw new Error("This schedule is no longer active.");
  if (input.label) schedule.label = input.label.slice(0, 40);
  if (input.amountXlm != null) {
    const stroops = BigInt(Math.round(Number(input.amountXlm) * 10_000_000));
    if (stroops <= 0n) throw new Error("Amount must be greater than zero.");
    schedule.amount = stroops.toString();
  }
  if (input.recipient) {
    if (!isStellarAddress(input.recipient)) throw new Error("Enter a valid recipient wallet address.");
    schedule.recipient = input.recipient;
  }
  if (input.cadence && CADENCE_SECS[input.cadence]) {
    schedule.cadence = input.cadence as "daily" | "weekly" | "monthly";
    schedule.interval_secs = String(CADENCE_SECS[input.cadence]);
  }
  logActivity(session, `Payout #${id} updated`, schedule.label, "info");
  persistNow();
  return schedule;
}

export function sandboxSimulateDue(session: SandboxSession, id: string) {
  const schedule = session.recurring.find((row) => row.id === id);
  if (!schedule) throw new Error("Schedule not found.");
  schedule.next_due_at = String(Math.floor(Date.now() / 1000) - 1);
  persistNow();
  return schedule;
}

export function sandboxFillVault(session: SandboxSession, amountXlm = 500) {
  const stroops = BigInt(Math.round(amountXlm * 10_000_000));
  const before = copyBooks(session);
  session.books.vault += stroops;
  snapshotDeltas(session, before);
  logActivity(session, "Payout vault topped up", `Added ${amountXlm} test XLM to the Payout Vault.`, "ok");
  persistNow();
  return session.books.vault;
}

export function sandboxTopUpCustomer(session: SandboxSession) {
  const before = copyBooks(session);
  session.books.customer += CUSTOMER_TOPUP_STROOPS;
  snapshotDeltas(session, before);
  logActivity(session, "Test customer wallet topped up", "Added 10,000 test XLM to the Test Customer Wallet.", "ok");
  persistNow();
  return session.books.customer;
}

export function sandboxTransferToVault(session: SandboxSession, amountXlm: number) {
  if (session.frozen) throw new Error("Transfers are paused while the emergency freeze is on.");
  const stroops = BigInt(Math.round(Number(amountXlm) * 10_000_000));
  if (stroops <= 0n) throw new Error("Amount must be greater than zero.");
  if (session.books.main < stroops) {
    throw new Error(
      `Business wallet has ${xlmFromStroops(session.books.main).toFixed(2)} XLM, but this transfer needs ${xlmFromStroops(stroops).toFixed(2)} XLM.`
    );
  }
  const before = copyBooks(session);
  session.books.main -= stroops;
  session.books.vault += stroops;
  snapshotDeltas(session, before);
  logActivity(session, "Payout vault topped up", `Moved ${amountXlm} XLM from Business to the Payout Vault.`, "ok");
  persistNow();
  return session.books.vault;
}

export function sandboxSetSpendingLimit(session: SandboxSession, amountXlm: number) {
  if (session.frozen) throw new Error("Settings are locked while the account is frozen.");
  const stroops = BigInt(Math.round(Number(amountXlm) * 10_000_000));
  if (stroops <= 0n) throw new Error("Enter a payout limit greater than zero.");
  session.spendingLimit = stroops;
  logActivity(session, "Payout limit updated", `Single payouts above ${amountXlm} XLM now need extra confirmation.`, "info");
  persistNow();
  return session.spendingLimit;
}

export function sandboxCreateLink(
  live: LiveState,
  session: SandboxSession,
  input: { title: string; localAmount: number; currency: Currency }
) {
  if (!session.setupComplete) throw new Error("Finish workspace setup before creating payment links.");
  const title = input.title.trim();
  if (!title) throw new Error("Enter a name for this payment link.");
  const quoted = quoteAmount(live, session, { localAmount: input.localAmount, currency: input.currency });
  const link: PaymentLink = {
    id: String(session.nextLinkId++),
    title: title.slice(0, 80),
    amount: quoted.stroops.toString(),
    currency: quoted.currency,
    localAmount: quoted.localAmount,
    checkoutToken: randomBytes(16).toString("hex"),
    payments: 0,
    active: true,
    createdAt: new Date().toISOString(),
  };
  session.paymentLinks.push(link);
  logActivity(session, "Payment link created", `${link.title} · ${link.localAmount} ${link.currency}`, "ok");
  persistNow();
  return link;
}

export function findCredential(credentialIdHex: string) {
  ensureLoaded();
  for (const [id, session] of state().sessions) {
    if (session.passkey?.credentialIdHex === credentialIdHex) return { id, session };
  }
}

export function sandboxFreeze(live: LiveState, session: SandboxSession, reason: string) {
  if (session.frozen) throw new Error("The emergency freeze is already on.");
  session.frozen = true;
  session.freezeReason = (reason || "LOSTKEY").toUpperCase().slice(0, 9);
  session.pqNonceBump += 1;
  logActivity(session, "Account frozen", "Payouts and settings are paused. Customers can still pay invoices.", "warn");
  persistNow();
  void live;
  return {
    nonce: String(session.pqNonceBump - 1),
    signatureBytes: 2420,
  };
}

export function sandboxRecover(live: LiveState, session: SandboxSession, recoveryKey: string) {
  if (!session.frozen) throw new Error("The account is not frozen.");
  if (!recoveryKeysMatch(session.recoveryKey, recoveryKey)) {
    throw new Error("That recovery key does not match. Enter the key you saved during setup.");
  }
  session.frozen = false;
  session.freezeReason = "NONE";
  session.pqNonceBump += 1;
  logActivity(session, "Account recovered", "The freeze was lifted with the recovery key.", "ok");
  persistNow();
  void live;
  return {
    nonce: String(session.pqNonceBump - 1),
    signatureBytes: 2420,
  };
}

function checkoutStatusMessage(session: SandboxSession, invoice?: Invoice, link?: PaymentLink) {
  if (invoice?.status === "voided") return "This invoice was cancelled, so it can no longer be paid.";
  if (invoice?.status === "refunded") return "This invoice was refunded.";
  if (invoice?.paid) return "This invoice is already paid.";
  if (link && !link.active) return "This payment link is no longer active.";
  if (session.circuitBroken) return "Price safety is paused, so payment is on hold.";
  return "";
}

export function checkoutPayload(live: LiveState, session: SandboxSession, invoice?: Invoice, link?: PaymentLink) {
  const view = applySandbox(live, session);
  const currency = invoice?.currency || link?.currency || "USD";
  const localAmount = invoice?.localAmount || link?.localAmount || "0";
  const amount = invoice?.amount || link?.amount || "0";
  const paid = Boolean(invoice?.paid);
  const blocked = checkoutStatusMessage(session, invoice, link);
  const publicInvoice = invoice
    ? {
        id: invoice.id,
        customer: invoice.customer,
        memo_note: invoice.memo_note,
        amount: invoice.amount,
        paid: invoice.paid,
        muxedAddress: "",
        settled_median_price: invoice.settled_median_price,
        checkoutToken: invoice.checkoutToken,
        paidAt: invoice.paidAt,
        status: invoice.status,
        currency: invoice.currency,
        localAmount: invoice.localAmount,
        dueAt: invoice.dueAt,
      }
    : {
        id: link?.id || "",
        customer: "",
        memo_note: link?.title || "",
        amount,
        paid: false,
        muxedAddress: "",
        settled_median_price: "0",
        checkoutToken: link?.checkoutToken,
        currency,
        localAmount,
      };
  return {
    businessName: session.businessName || "Pay4All business",
    invoice: publicInvoice,
    link: link || null,
    kind: link ? "link" : "invoice",
    paid,
    amount,
    currency,
    localAmount,
    xlmUsd: view.quotes?.xlmUsd,
    receipt: paid && invoice
      ? {
          invoiceId: invoice.id,
          customer: invoice.customer,
          amount: invoice.amount,
          paidAt: invoice.paidAt,
          currency: invoice.currency,
          localAmount: invoice.localAmount,
          businessName: session.businessName,
        }
      : null,
    frozen: session.frozen,
    protectionPaused: session.circuitBroken || !view.oracleHealth.healthy,
    voided: invoice?.status === "voided",
    refunded: invoice?.status === "refunded",
    expired: false,
    message: blocked,
    customerBalance: session.books.customer.toString(),
    practiceMode: true,
  };
}

export function csvReport(session: SandboxSession): string {
  const rows = [
    [
      "type",
      "id",
      "name",
      "status",
      "currency",
      "local_amount",
      "xlm_amount",
      "business_xlm",
      "tax_xlm",
      "partner_xlm",
      "date",
    ].join(","),
  ];
  for (const inv of session.invoices) {
    rows.push(
      [
        "invoice",
        inv.id,
        csvCell(inv.customer),
        inv.status || (inv.paid ? "paid" : "open"),
        inv.currency || "USD",
        inv.localAmount || "",
        xlmFromStroops(inv.amount).toFixed(4),
        inv.allocations ? xlmFromStroops(inv.allocations.main).toFixed(4) : "",
        inv.allocations ? xlmFromStroops(inv.allocations.tax).toFixed(4) : "",
        inv.allocations ? xlmFromStroops(inv.allocations.partner).toFixed(4) : "",
        inv.paidAt || inv.voidedAt || "",
      ].join(",")
    );
  }
  for (const row of session.recurring) {
    rows.push(
      [
        "payout",
        row.id,
        csvCell(row.label),
        row.active ? (row.paused ? "paused" : "scheduled") : "cancelled",
        "XLM",
        "",
        xlmFromStroops(row.amount).toFixed(4),
        "",
        "",
        "",
        row.next_due_at,
      ].join(",")
    );
  }
  return rows.join("\n");
}

function csvCell(value: string) {
  const text = String(value || "");
  if (/[",\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

export function emptyLiveOverlay(): LiveOverlay {
  return {
    businessName: "",
    setupComplete: false,
    wallets: null,
    splitRules: null,
    recoveryKey: "",
    spendingLimit: DEFAULT_PAYOUT_LIMIT_STROOPS.toString(),
    activity: [],
    checkoutByInvoice: {},
    invoiceMeta: {},
    paymentLinks: [],
    customers: [],
    payoutContacts: [],
    frozenLocal: false,
  };
}

export function getLiveOverlay(sessionId: string): LiveOverlay {
  ensureLoaded();
  const existing = liveOverlays.get(sessionId);
  if (existing) return existing;
  const created = emptyLiveOverlay();
  liveOverlays.set(sessionId, created);
  persistNow();
  return created;
}

export function saveLiveOverlay() {
  persistNow();
}

export function ensureLiveRecoveryKey(overlay: LiveOverlay) {
  if (!overlay.recoveryKey) overlay.recoveryKey = newRecoveryKey();
  persistNow();
  return overlay.recoveryKey;
}

export function logLiveActivity(overlay: LiveOverlay, title: string, detail: string, tone: ActivityItem["tone"] = "info") {
  overlay.activity.unshift({
    id: randomBytes(8).toString("hex"),
    title,
    detail,
    at: new Date().toISOString(),
    tone,
  });
  overlay.activity = overlay.activity.slice(0, 80);
  persistNow();
}

export function attachLiveCheckout(sessionId: string, overlay: LiveOverlay, invoiceId: string): string {
  const existing = overlay.checkoutByInvoice[invoiceId];
  if (existing) return existing;
  const token = randomBytes(16).toString("hex");
  overlay.checkoutByInvoice[invoiceId] = token;
  state().checkoutIndex.set(token, { sessionId, kind: "invoice", targetId: invoiceId });
  persistNow();
  return token;
}

export function lookupLiveCheckout(token: string): { sessionId: string; invoiceId: string } | null {
  ensureLoaded();
  const clean = String(token || "").trim().toLowerCase();
  const hit = state().checkoutIndex.get(clean);
  if (!hit || hit.kind !== "invoice") return null;
  if (!liveOverlays.has(hit.sessionId) && !state().sessions.has(hit.sessionId)) return null;
  return { sessionId: hit.sessionId, invoiceId: hit.targetId };
}

export function practicePriceNote() {
  return PRACTICE_FEED_USD;
}

export function usdPrice14(usd: number) {
  return usdToPrice14(usd);
}
