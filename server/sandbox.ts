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
  sandbox?: boolean;
};

export type RecurringPayout = {
  id: string;
  label: string;
  recipient: string;
  amount: string;
  interval_secs: string;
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
};

type SandboxInvoice = Invoice;
type SandboxRecurring = RecurringPayout;

export type SandboxSession = {
  invoices: SandboxInvoice[];
  paidLiveIds: Record<string, string>;
  splitRules: SplitRule[] | null;
  feed3Spiked: boolean;
  circuitBroken: boolean;
  breakerReason: string;
  frozen: boolean;
  freezeReason: string;
  pqNonceBump: number;
  recurring: SandboxRecurring[];
  recurringExec: Record<string, number>;
  passkey: { registeredAt: string; credentialIdHex: string } | null;
  balanceDelta: Record<string, bigint>;
  settledVolumeDelta: bigint;
  invoicesPaidDelta: bigint;
  nextInvoiceId: number;
  nextRecurringId: number;
  updatedAt: number;
};

const sessions = new Map<string, SandboxSession>();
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
    paidLiveIds: {},
    splitRules: null,
    feed3Spiked: false,
    circuitBroken: false,
    breakerReason: "NONE",
    frozen: false,
    freezeReason: "NONE",
    pqNonceBump: 0,
    recurring: [],
    recurringExec: {},
    passkey: null,
    balanceDelta: emptyDelta(),
    settledVolumeDelta: 0n,
    invoicesPaidDelta: 0n,
    nextInvoiceId: 2001,
    nextRecurringId: 101,
    updatedAt: Date.now(),
  };
}

function pruneSessions() {
  const now = Date.now();
  for (const [id, session] of sessions) {
    if (now - session.updatedAt > SESSION_TTL_MS) sessions.delete(id);
  }
  if (sessions.size <= MAX_SESSIONS) return;
  const oldest = [...sessions.entries()].sort((a, b) => a[1].updatedAt - b[1].updatedAt);
  for (const [id] of oldest.slice(0, sessions.size - MAX_SESSIONS)) {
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

function asBigInt(value: unknown): bigint {
  try {
    return BigInt(String(value ?? "0"));
  } catch {
    return 0n;
  }
}

function addBalance(live: string, delta: bigint): string {
  const next = asBigInt(live) + delta;
  return (next < 0n ? 0n : next).toString();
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

export function applySandbox(live: LiveState, session: SandboxSession): LiveState {
  const splitRules = session.splitRules || live.splitRules;
  const oracleHealth = evaluateSandboxOracles(live, session);
  const invoices: Invoice[] = [
    ...live.invoices.map((inv) => {
      const settled = session.paidLiveIds[String(inv.id)];
      if (!settled) return { ...inv, id: String(inv.id) };
      return {
        ...inv,
        id: String(inv.id),
        paid: true,
        settled_median_price: settled,
        sandbox: true,
      };
    }),
    ...session.invoices,
  ];

  const recurring: RecurringPayout[] = [
    ...live.recurring.map((row) => {
      const extra = session.recurringExec[String(row.id)] || 0;
      return {
        ...row,
        id: String(row.id),
        executions: Number(row.executions || 0) + extra,
      };
    }),
    ...session.recurring,
  ];

  return {
    ...live,
    mode: "sandbox",
    writeEnabled: false,
    splitRules,
    oracleHealth,
    invoices,
    recurring,
    passkey: session.passkey || live.passkey,
    balances: {
      main: addBalance(live.balances.main, session.balanceDelta.main),
      tax: addBalance(live.balances.tax, session.balanceDelta.tax),
      partner: addBalance(live.balances.partner, session.balanceDelta.partner),
      contractor: addBalance(live.balances.contractor, session.balanceDelta.contractor),
      payer: addBalance(live.balances.payer, session.balanceDelta.payer),
      routerReserve: addBalance(live.balances.routerReserve, session.balanceDelta.routerReserve),
    },
    status: {
      ...live.status,
      frozen: session.frozen || live.status.frozen,
      freeze_reason: session.frozen ? session.freezeReason : live.status.freeze_reason,
      circuit_broken: session.circuitBroken || live.status.circuit_broken,
      breaker_reason: session.circuitBroken ? session.breakerReason : live.status.breaker_reason,
      pq_nonce: String(asBigInt(live.status.pq_nonce) + BigInt(session.pqNonceBump)),
      total_settled_volume: (asBigInt(live.status.total_settled_volume) + session.settledVolumeDelta).toString(),
      total_invoices_paid: (asBigInt(live.status.total_invoices_paid) + session.invoicesPaidDelta).toString(),
      has_passkey: Boolean(session.passkey) || live.status.has_passkey,
    },
  };
}

function findInvoice(live: LiveState, session: SandboxSession, id: string): Invoice | undefined {
  const sandboxInv = session.invoices.find((inv) => inv.id === id);
  if (sandboxInv) return sandboxInv;
  const liveInv = live.invoices.find((inv) => String(inv.id) === id);
  if (!liveInv) return undefined;
  if (session.paidLiveIds[id]) {
    return { ...liveInv, paid: true, settled_median_price: session.paidLiveIds[id] };
  }
  return liveInv;
}

function currentSplits(live: LiveState, session: SandboxSession): SplitRule[] {
  return session.splitRules || live.splitRules;
}

function splitAmount(amount: bigint, rules: SplitRule[]): { main: bigint; tax: bigint; partner: bigint } {
  const mainBps = BigInt(rules[0]?.bps ?? 7000);
  const taxBps = BigInt(rules[1]?.bps ?? 2000);
  const partnerBps = BigInt(rules[2]?.bps ?? 1000);
  const main = (amount * mainBps) / 10_000n;
  const tax = (amount * taxBps) / 10_000n;
  const partner = (amount * partnerBps) / 10_000n;
  const remainder = amount - (main + tax + partner);
  return { main: main + remainder, tax, partner };
}

export function sandboxCreateInvoice(
  live: LiveState,
  session: SandboxSession,
  input: { customer: string; amountXlm: number; memoNote: string }
) {
  const stroops = BigInt(Math.round(Number(input.amountXlm) * 10_000_000));
  if (stroops <= 0n) throw new Error("Amount must be greater than zero.");
  if (session.frozen || live.status.frozen) throw new Error("The account is frozen, so new invoices are paused.");
  const id = String(Math.max(session.nextInvoiceId, 2001));
  session.nextInvoiceId = Number(id) + 1;
  const muxedAddress = buildMuxedContractAddress(live.routerId, BigInt(id)).strkey;
  const invoice: Invoice = {
    id,
    customer: input.customer,
    memo_note: input.memoNote,
    amount: stroops.toString(),
    paid: false,
    muxedAddress,
    settled_median_price: "0",
    sandbox: true,
  };
  session.invoices.push(invoice);
  return invoice;
}

export function sandboxPayInvoice(live: LiveState, session: SandboxSession, id: string) {
  const invoice = findInvoice(live, session, id);
  if (!invoice) throw new Error("Invoice not found.");
  if (invoice.paid) throw new Error("This invoice is already paid.");
  if (session.frozen || live.status.frozen) {
    throw new Error("Payments are paused while the emergency freeze is on.");
  }

  const view = applySandbox(live, session);
  if (session.circuitBroken || live.status.circuit_broken) {
    return {
      settled: false,
      invoice_id: id,
      reason: session.breakerReason !== "NONE" ? session.breakerReason : live.status.breaker_reason || "BREAKER",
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
  const parts = splitAmount(amount, currentSplits(live, session));
  session.balanceDelta.payer -= amount;
  session.balanceDelta.main += parts.main;
  session.balanceDelta.tax += parts.tax;
  session.balanceDelta.partner += parts.partner;
  session.settledVolumeDelta += amount;
  session.invoicesPaidDelta += 1n;

  const median = view.oracleHealth.median_price || ONE_USD_14.toString();
  const sandboxInv = session.invoices.find((inv) => inv.id === id);
  if (sandboxInv) {
    sandboxInv.paid = true;
    sandboxInv.settled_median_price = median;
  } else {
    session.paidLiveIds[id] = median;
  }

  return {
    settled: true,
    invoice_id: id,
    reason: "OK",
    muxedAddress: invoice.muxedAddress,
    allocations: parts,
  };
}

export function sandboxSetSplits(live: LiveState, session: SandboxSession, rules: SplitRule[]) {
  const total = rules.reduce((sum, rule) => sum + Number(rule.bps), 0);
  if (total !== 10_000) throw new Error("Split percentages must add up to exactly 100%.");
  session.splitRules = rules.map((rule, index) => {
    const label = (rule.label || ["MAIN", "TAX", "PARTNER"][index] || "SHARE").toUpperCase().slice(0, 9);
    const expected = live.splitRules.find((item) => item.label === label) || live.splitRules[index];
    return {
      label,
      recipient: expected?.recipient || "",
      bps: Number(rule.bps),
    };
  });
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

export function sandboxCreateRecurring(
  live: LiveState,
  session: SandboxSession,
  input: { label: string; amountXlm: number; intervalSecs: number }
) {
  if (session.frozen || live.status.frozen) throw new Error("The account is frozen, so new schedules are paused.");
  const stroops = BigInt(Math.round(Number(input.amountXlm) * 10_000_000));
  if (stroops <= 0n) throw new Error("Amount must be greater than zero.");
  const id = String(session.nextRecurringId++);
  const schedule: RecurringPayout = {
    id,
    label: (input.label || "PAYOUT").toUpperCase().slice(0, 9),
    recipient: live.accounts.contractorWallet || "",
    amount: stroops.toString(),
    interval_secs: String(Math.max(10, Number(input.intervalSecs) || 60)),
    next_due_at: String(Math.floor(Date.now() / 1000)),
    executions: 0,
    active: true,
    sandbox: true,
  };
  session.recurring.push(schedule);
  return schedule;
}

export function sandboxExecuteRecurring(live: LiveState, session: SandboxSession, id: string) {
  if (session.frozen || live.status.frozen) throw new Error("Payouts are paused while the emergency freeze is on.");
  const view = applySandbox(live, session);
  if (session.circuitBroken || live.status.circuit_broken || !view.oracleHealth.healthy) {
    if (!view.oracleHealth.healthy) {
      session.circuitBroken = true;
      session.breakerReason = view.oracleHealth.reason || "OUTLIER";
    }
    throw new Error("Price protection is holding payments, so this payout did not go out.");
  }

  const sandboxRow = session.recurring.find((row) => row.id === id);
  const liveRow = live.recurring.find((row) => String(row.id) === id);
  const schedule = sandboxRow || liveRow;
  if (!schedule) throw new Error("Schedule not found.");
  if (!schedule.active) throw new Error("This schedule is no longer active.");

  const amount = asBigInt(schedule.amount);
  const reserve = asBigInt(live.balances.routerReserve) + session.balanceDelta.routerReserve;
  if (reserve < amount) {
    // Keep payouts usable even if the live reserve is low.
    session.balanceDelta.routerReserve += amount;
  }
  session.balanceDelta.routerReserve -= amount;
  session.balanceDelta.contractor += amount;

  if (sandboxRow) {
    sandboxRow.executions += 1;
    sandboxRow.next_due_at = String(Math.floor(Date.now() / 1000) + Number(sandboxRow.interval_secs));
    return sandboxRow;
  }
  session.recurringExec[id] = (session.recurringExec[id] || 0) + 1;
  return {
    ...liveRow!,
    executions: Number(liveRow!.executions || 0) + session.recurringExec[id],
  };
}

export function sandboxRegisterPasskey(
  session: SandboxSession,
  credentialIdHex: string,
  publicKeyHex: string
) {
  if (!/^[0-9a-fA-F]+$/.test(credentialIdHex) || credentialIdHex.length < 8) {
    throw new Error("Face ID or fingerprint is not set up on this device yet.");
  }
  if (!/^[0-9a-fA-F]{130}$/.test(publicKeyHex)) {
    throw new Error("That device could not be saved. Try Face ID or fingerprint again.");
  }
  session.passkey = {
    registeredAt: String(Math.floor(Date.now() / 1000)),
    credentialIdHex: credentialIdHex.slice(0, 32),
  };
  return session.passkey;
}

export function sandboxFreeze(live: LiveState, session: SandboxSession, reason: string) {
  if (session.frozen || live.status.frozen) throw new Error("The emergency freeze is already on.");
  session.frozen = true;
  session.freezeReason = (reason || "LOSTKEY").toUpperCase().slice(0, 9);
  session.pqNonceBump += 1;
  return {
    nonce: String(asBigInt(live.status.pq_nonce) + BigInt(session.pqNonceBump - 1)),
    signatureBytes: 2420,
  };
}

export function sandboxRecover(live: LiveState, session: SandboxSession) {
  if (!session.frozen && !live.status.frozen) throw new Error("The account is not frozen.");
  session.frozen = false;
  session.freezeReason = "NONE";
  session.pqNonceBump += 1;
  return {
    nonce: String(asBigInt(live.status.pq_nonce) + BigInt(session.pqNonceBump - 1)),
    signatureBytes: 2420,
  };
}
