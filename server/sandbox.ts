import { randomBytes } from "node:crypto";
import { buildMuxedContractAddress } from "./stellar.js";

export const ONE_USD_14 = 100_000_000_000_000n;
export const SPIKED_USD_14 = (ONE_USD_14 * 125n) / 100n;

export type SplitRule = { label: string; recipient: string; bps: number };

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
  sandbox?: boolean;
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
  businessName?: string;
  setupComplete?: boolean;
};

type SandboxInvoice = Invoice;
type SandboxRecurring = RecurringPayout;

export type WorkspaceWallets = {
  main: string;
  tax: string;
  partner: string;
};

export type SandboxSession = {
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
  passkey: { registeredAt: string; credentialIdHex: string; publicKeyHex: string } | null;
  balanceDelta: Record<string, bigint>;
  settledVolumeDelta: bigint;
  invoicesPaidDelta: bigint;
  nextInvoiceId: number;
  nextRecurringId: number;
  updatedAt: number;
};

const sessions = new Map<string, SandboxSession>();
const checkoutIndex = new Map<string, { sessionId: string; invoiceId: string }>();
const SESSION_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_SESSIONS = 500;

function emptyDelta(): Record<string, bigint> {
  return {
    main: 0n,
    tax: 0n,
    partner: 0n,
    contractor: 0n,
    payer: 0n,
    routerReserve: 0n,
  };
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
    balanceDelta: emptyDelta(),
    settledVolumeDelta: 0n,
    invoicesPaidDelta: 0n,
    nextInvoiceId: 1001,
    nextRecurringId: 1,
    updatedAt: Date.now(),
  };
}

function pruneSessions() {
  const now = Date.now();
  for (const [id, session] of sessions) {
    if (now - session.updatedAt > SESSION_TTL_MS) {
      for (const invoice of session.invoices) {
        if (invoice.checkoutToken) checkoutIndex.delete(invoice.checkoutToken);
      }
      sessions.delete(id);
    }
  }
  if (sessions.size <= MAX_SESSIONS) return;
  const oldest = [...sessions.entries()].sort((a, b) => a[1].updatedAt - b[1].updatedAt);
  for (const [id, session] of oldest.slice(0, sessions.size - MAX_SESSIONS)) {
    for (const invoice of session.invoices) {
      if (invoice.checkoutToken) checkoutIndex.delete(invoice.checkoutToken);
    }
    sessions.delete(id);
  }
}

export function getSandboxSession(sessionId: string): SandboxSession {
  pruneSessions();
  const existing = sessions.get(sessionId);
  if (existing) {
    existing.updatedAt = Date.now();
    return existing;
  }
  const created = createSandboxSession();
  sessions.set(sessionId, created);
  return created;
}

export function resetSandboxSession(sessionId: string): SandboxSession {
  const previous = sessions.get(sessionId);
  if (previous) {
    for (const invoice of previous.invoices) {
      if (invoice.checkoutToken) checkoutIndex.delete(invoice.checkoutToken);
    }
  }
  const created = createSandboxSession();
  sessions.set(sessionId, created);
  return created;
}

export function normalizeSessionId(raw: unknown): string | null {
  const value = String(raw || "").trim();
  if (value === "anonymous") return null;
  if (/^[a-zA-Z0-9_-]{8,80}$/.test(value)) return value;
  return null;
}

export function isStellarAddress(value: string): boolean {
  return /^G[A-Z2-7]{55}$/.test(value);
}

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

function evaluateSandboxOracles(live: LiveState, session: SandboxSession) {
  const readings = (live.oracleHealth.readings || []).map((reading, index) => {
    if (index === 2 && session.feed3Spiked) {
      return { ...reading, price: SPIKED_USD_14.toString(), stale: false };
    }
    return { ...reading };
  });

  if (readings.length < 3) {
    return {
      healthy: live.oracleHealth.healthy && !session.feed3Spiked,
      median_price: live.oracleHealth.median_price,
      max_deviation_bps: session.feed3Spiked ? 2500 : live.oracleHealth.max_deviation_bps,
      reason: session.feed3Spiked ? "OUTLIER" : live.oracleHealth.reason,
      readings,
    };
  }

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

export function applySandbox(live: LiveState, session: SandboxSession): LiveState {
  const splitRules = session.splitRules || defaultRules(session, live);
  const oracleHealth = evaluateSandboxOracles(live, session);
  const wallets = session.wallets;

  return {
    ...live,
    mode: "sandbox",
    writeEnabled: false,
    businessName: session.businessName,
    setupComplete: session.setupComplete,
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
    invoices: session.invoices.map((inv) => ({ ...inv })),
    recurring: session.recurring.map((row) => ({ ...row })),
    passkey: session.passkey
      ? { registeredAt: session.passkey.registeredAt, credentialIdHex: session.passkey.credentialIdHex }
      : null,
    balances: {
      main: session.balanceDelta.main.toString(),
      tax: session.balanceDelta.tax.toString(),
      partner: session.balanceDelta.partner.toString(),
      contractor: session.balanceDelta.contractor.toString(),
      payer: "0",
      routerReserve: session.balanceDelta.routerReserve.toString(),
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
  };
}

function findInvoice(session: SandboxSession, id: string): Invoice | undefined {
  return session.invoices.find((inv) => inv.id === id);
}

function currentSplits(live: LiveState, session: SandboxSession): SplitRule[] {
  return session.splitRules || defaultRules(session, live);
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

export function sandboxSaveWorkspace(
  live: LiveState,
  session: SandboxSession,
  input: { businessName: string; wallets: WorkspaceWallets; rules: SplitRule[] }
) {
  const name = input.businessName.trim();
  if (!name) throw new Error("Enter a business name.");
  if (!isStellarAddress(input.wallets.main) || !isStellarAddress(input.wallets.tax) || !isStellarAddress(input.wallets.partner)) {
    throw new Error("Enter valid Stellar wallet addresses for business, tax, and partner.");
  }
  const total = input.rules.reduce((sum, rule) => sum + Number(rule.bps), 0);
  if (total !== 10_000) throw new Error("Payment shares must add up to exactly 100%.");
  session.businessName = name.slice(0, 80);
  session.wallets = { ...input.wallets };
  session.splitRules = input.rules.map((rule) => ({
    label: rule.label,
    recipient: rule.recipient,
    bps: Number(rule.bps),
  }));
  session.setupComplete = true;
  void live;
  return {
    businessName: session.businessName,
    wallets: session.wallets,
    splitRules: session.splitRules,
    setupComplete: true,
  };
}

export function sandboxCreateInvoice(
  live: LiveState,
  session: SandboxSession,
  input: { customer: string; amountXlm: number; memoNote: string }
) {
  const stroops = BigInt(Math.round(Number(input.amountXlm) * 10_000_000));
  if (stroops <= 0n) throw new Error("Amount must be greater than zero.");
  if (session.frozen) throw new Error("The account is frozen, so new invoices are paused.");
  if (!session.setupComplete) throw new Error("Finish workspace setup before creating invoices.");
  const id = String(session.nextInvoiceId++);
  const muxedAddress = live.routerId
    ? buildMuxedContractAddress(live.routerId, BigInt(id)).strkey
    : `W${id}`;
  const checkoutToken = randomBytes(16).toString("hex");
  const invoice: Invoice = {
    id,
    customer: input.customer,
    memo_note: input.memoNote,
    amount: stroops.toString(),
    paid: false,
    muxedAddress,
    settled_median_price: "0",
    checkoutToken,
    sandbox: true,
  };
  session.invoices.push(invoice);
  return invoice;
}

export function indexCheckout(sessionId: string, invoice: Invoice) {
  if (invoice.checkoutToken) {
    checkoutIndex.set(invoice.checkoutToken, { sessionId, invoiceId: invoice.id });
  }
}

export function lookupCheckout(token: string): { session: SandboxSession; invoice: Invoice; sessionId: string } | null {
  pruneSessions();
  const clean = String(token || "").trim().toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(clean)) return null;
  const hit = checkoutIndex.get(clean);
  if (!hit) return null;
  const session = sessions.get(hit.sessionId);
  if (!session) return null;
  const invoice = session.invoices.find((inv) => inv.id === hit.invoiceId);
  if (!invoice) return null;
  session.updatedAt = Date.now();
  return { session, invoice, sessionId: hit.sessionId };
}

export function sandboxPayInvoice(live: LiveState, session: SandboxSession, id: string) {
  const invoice = findInvoice(session, id);
  if (!invoice) throw new Error("Invoice not found.");
  if (invoice.paid) throw new Error("This invoice is already paid.");
  if (session.frozen) {
    throw new Error("Payments are paused while the emergency freeze is on.");
  }

  const view = applySandbox(live, session);
  if (session.circuitBroken) {
    return {
      settled: false,
      invoice_id: id,
      reason: session.breakerReason || "BREAKER",
      muxedAddress: invoice.muxedAddress,
    };
  }
  if (!view.oracleHealth.healthy) {
    session.circuitBroken = true;
    session.breakerReason = view.oracleHealth.reason || "OUTLIER";
    return {
      settled: false,
      invoice_id: id,
      reason: session.breakerReason,
      muxedAddress: invoice.muxedAddress,
    };
  }

  const amount = asBigInt(invoice.amount);
  const rules = currentSplits(live, session);
  const parts = splitAmount(amount, rules);
  session.balanceDelta.main += parts.main;
  session.balanceDelta.tax += parts.tax;
  session.balanceDelta.partner += parts.partner;
  session.settledVolumeDelta += amount;
  session.invoicesPaidDelta += 1n;

  invoice.paid = true;
  invoice.paidAt = new Date().toISOString();
  invoice.settled_median_price = view.oracleHealth.median_price || ONE_USD_14.toString();

  return {
    settled: true,
    invoice_id: id,
    reason: "OK",
    muxedAddress: invoice.muxedAddress,
    allocations: {
      main: parts.main.toString(),
      tax: parts.tax.toString(),
      partner: parts.partner.toString(),
    },
    rules,
  };
}

export function sandboxSetSplits(live: LiveState, session: SandboxSession, rules: SplitRule[]) {
  const total = rules.reduce((sum, rule) => sum + Number(rule.bps), 0);
  if (total !== 10_000) throw new Error("Payment shares must add up to exactly 100%.");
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
  }
  void live;
  return session.splitRules;
}

export function sandboxSimulateBadPrice(session: SandboxSession) {
  session.feed3Spiked = true;
}

export function sandboxRestore(session: SandboxSession) {
  session.feed3Spiked = false;
  session.circuitBroken = false;
  session.breakerReason = "NONE";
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
  if (session.frozen) throw new Error("The account is frozen, so new schedules are paused.");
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
    next_due_at: String(Math.floor(Date.now() / 1000)),
    executions: 0,
    active: true,
    sandbox: true,
  };
  session.recurring.push(schedule);
  if (session.balanceDelta.routerReserve < stroops) {
    session.balanceDelta.routerReserve += stroops;
  }
  void live;
  return schedule;
}

export function sandboxExecuteRecurring(live: LiveState, session: SandboxSession, id: string) {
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

  const amount = asBigInt(schedule.amount);
  if (session.balanceDelta.routerReserve < amount) {
    session.balanceDelta.routerReserve += amount;
  }
  session.balanceDelta.routerReserve -= amount;
  session.balanceDelta.contractor += amount;

  schedule.executions += 1;
  schedule.next_due_at = String(Math.floor(Date.now() / 1000) + Number(schedule.interval_secs));
  return schedule;
}

export function sandboxRegisterPasskey(session: SandboxSession, credentialIdHex: string, publicKeyHex: string) {
  if (!/^[0-9a-fA-F]+$/.test(credentialIdHex) || credentialIdHex.length < 8) {
    throw new Error("Face ID or fingerprint is not set up on this device yet.");
  }
  if (!/^[0-9a-fA-F]+$/.test(publicKeyHex) || publicKeyHex.length < 130) {
    throw new Error("That device could not be saved. Try Face ID or fingerprint again.");
  }
  session.passkey = {
    registeredAt: String(Math.floor(Date.now() / 1000)),
    credentialIdHex,
    publicKeyHex,
  };
  return {
    registeredAt: session.passkey.registeredAt,
    credentialIdHex: session.passkey.credentialIdHex.slice(0, 32),
  };
}

export function sandboxFreeze(live: LiveState, session: SandboxSession, reason: string) {
  if (session.frozen) throw new Error("The emergency freeze is already on.");
  session.frozen = true;
  session.freezeReason = (reason || "LOSTKEY").toUpperCase().slice(0, 9);
  session.pqNonceBump += 1;
  void live;
  return {
    nonce: String(session.pqNonceBump - 1),
    signatureBytes: 2420,
  };
}

export function sandboxRecover(live: LiveState, session: SandboxSession) {
  if (!session.frozen) throw new Error("The account is not frozen.");
  session.frozen = false;
  session.freezeReason = "NONE";
  session.pqNonceBump += 1;
  void live;
  return {
    nonce: String(session.pqNonceBump - 1),
    signatureBytes: 2420,
  };
}

export function checkoutPayload(live: LiveState, session: SandboxSession, invoice: Invoice) {
  const rules = currentSplits(live, session);
  const amount = asBigInt(invoice.amount);
  const parts = splitAmount(amount, rules);
  return {
    businessName: session.businessName || "Pay4All business",
    invoice,
    paid: invoice.paid,
    amount: invoice.amount,
    splitRules: rules,
    wallets: session.wallets,
    receipt: invoice.paid
      ? {
          invoiceId: invoice.id,
          customer: invoice.customer,
          amount: invoice.amount,
          paidAt: invoice.paidAt,
          allocations: {
            main: parts.main.toString(),
            tax: parts.tax.toString(),
            partner: parts.partner.toString(),
          },
          rules,
        }
      : null,
    frozen: session.frozen,
    protectionPaused: session.circuitBroken,
  };
}
