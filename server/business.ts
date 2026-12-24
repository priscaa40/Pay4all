import { minorUnits, rateAuthority, settlement } from "./settlement.js";
import { quote } from "./rates.js";
import { randomBytes } from "node:crypto";
import { Contract, StrKey, xdr } from "@stellar/stellar-sdk";
import {
  action,
  balances,
  build,
  challenge,
  checkAccount,
  checkRecipient,
  walletBalance,
  fundCheckout,
  relay,
  InputError,
  issue,
  network,
  proof,
  record,
  rulesXdr,
  goalsXdr,
  type Reserve,
  type Rule,
  type V,
} from "./network.js";
import { buildMuxedContractAddress, scAddress, scBool, scBytes, scI128, scU32, scU64 } from "./stellar.js";
export type Customer = { id: string; name: string; email: string; phone: string };
export type Invoice = {
  customerId?: string;
  id: string;
  customer: string;
  note: string;
  amount: string;
  due: string;
  token: string;
  rules: Rule[];
  reusable: boolean;
  status: "open" | "void" | "paid";
  hash: string;
  created: string;
  quote?: Quote;
};
type Quote = { currency: string; local: string };
export type Schedule = {
  reserveId?: string;
  id: string;
  label: string;
  recipient: string;
  amount: string;
  due: number;
  cadence: string;
  anchor: number;
  paused: boolean;
  closed: boolean;
};
type Change = {
  reserveId?: string;
  reserves?: Reserve[];
  rateSecret?: string;
  kind: string;
  amount?: string;
  target?: string;
  rules?: Rule[];
  invoice?: Invoice;
  voidId?: string;
  schedule?: Schedule;
  backup?: boolean;
  name?: string;
  reference?: string;
};
export type Attempt = {
  preview?: {
    address: string;
    available: string;
    amount: string;
    shortfall?: string;
  };
  id: string;
  change: Change;
  op?: string;
  until: number;
  challenge?: string;
  tx?: string;
  signer?: "PAYER" | "SPONSOR" | "external" | "test";
  sponsored?: string;
  token?: string;
  nonce?: string;
};
export type Entry = {
  reserveId?: string;
  scheduleLabel?: string;
  id: string;
  kind: string;
  at: string;
  hash: string;
  amount?: string;
  target?: string;
  invoice?: string;
  reference?: string;
  funded?: boolean;
  allocations?: string[];
};
export type Business = {
  reserves: Reserve[];
  contract: string;
  rules: Rule[];
  invoices: Invoice[];
  schedules: Schedule[];
  history: Entry[];
  pending: Record<string, Attempt>;
  backup?: boolean;
  funded?: boolean;
  customers: Customer[];
  rateKeys: Record<string, string>;
};
export const uid = () => randomBytes(16).toString("hex");
const numeric = () => randomBytes(6).readUIntBE(0, 6).toString();
export function need(value: unknown, message: string): asserts value {
  if (!value) throw new InputError(message);
}
export function amount(raw: unknown, zero = false) {
  const value = String(raw ?? "").trim();
  need(/^\d{1,8}(\.\d{1,7})?$/.test(value), "Enter an XLM amount with up to 7 decimal places.");
  const [whole, part = ""] = value.split(".");
  const n = BigInt(whole) * 10000000n + BigInt(part.padEnd(7, "0"));
  need(n > 0n || zero, "Amount must be greater than zero.");
  return String(n);
}
export function divide(total: string, rules: Rule[]) {
  const parts = rules.map((r) => (BigInt(total) * BigInt(r.bps)) / 10000n);
  parts[0] += BigInt(total) - parts.reduce((a, b) => a + b, 0n);
  return parts.map(String);
}
export function normalizeReserves(input: Reserve[], previous: Reserve[]) {
  need(Array.isArray(input), "Check your reserves.");
  const ids = new Set<string>();
  const names = new Set<string>();
  const result = input.map((r) => {
    const name = String(r.name || "").trim();
    need(typeof r.id === "string" && /^[1-9]\d{0,14}$/.test(r.id) && !ids.has(r.id), "Check the reserve ID.");
    need(
      name &&
        name.length <= 32 &&
        !names.has(name.toLowerCase()) &&
        !["available", "available balance", "receiving address"].includes(name.toLowerCase()),
      "Choose a unique name for each reserve.",
    );
    need(typeof r.target === "string" && /^(0|[1-9]\d{0,14})$/.test(r.target), "Check the target amount.");
    need(
      ["continue", "stop", "refill"].includes(r.mode) && (r.target !== "0" || r.mode === "continue"),
      "Choose how to save after the target.",
    );
    need(
      typeof r.date === "string" &&
        (!r.date ||
          (/^\d{4}-\d{2}-\d{2}$/.test(r.date) &&
            Number.isFinite(Date.parse(r.date)) &&
            new Date(r.date).toISOString().slice(0, 10) === r.date)),
      "Check the target date.",
    );
    ids.add(r.id);
    names.add(name.toLowerCase());
    return { id: r.id, name, target: r.target, date: r.date, mode: r.mode };
  });
  need(
    previous.every((r) => ids.has(r.id)),
    "Refresh your reserves before saving.",
  );
  return result;
}
function checkReserves(rules: Rule[], reserves: Reserve[]) {
  for (const r of rules)
    if (r.save)
      need(
        reserves.some((f) => f.id === r.reserveId && f.name === r.label),
        "Select a valid reserve for this share.",
      );
}
export function normalizeRules(contract: string, input: Rule[]): Rule[] {
  need(Array.isArray(input) && input.length >= 1 && input.length <= 8, "Choose up to eight destinations.");
  const seen = new Set<string>();
  const rows = input.map((row, i) => {
    const save = row.save === true;
    const recipient = String(row.recipient || "").trim();
    const label =
      i === 0
        ? "Receiving address"
        : String(row.label || "")
            .trim()
            .slice(0, 32);
    need(
      !save || (i > 0 && typeof row.reserveId === "string" && /^[1-9]\d{0,14}$/.test(row.reserveId)),
      "Select a reserve.",
    );
    need(
      label && Number.isInteger(row.bps) && row.bps > 0 && row.bps <= 10000,
      "Add a name and a positive percentage to each destination.",
    );
    const dest = save ? contract : recipient;
    need(
      save ||
        (i === 0 && dest === contract) ||
        StrKey.isValidEd25519PublicKey(dest) ||
        (i > 0 && dest !== contract && StrKey.isValidContract(dest)),
      "Enter a public receiving address for " + label + ".",
    );
    need(!seen.has(save ? "reserve" + row.reserveId : dest), "Each destination must be different.");
    seen.add(save ? "reserve" + row.reserveId : dest);
    return { label, recipient: dest, save, bps: row.bps, ...(save && { reserveId: row.reserveId }) };
  });
  need(rows.reduce((sum, r) => sum + r.bps, 0) === 10000, "Shares must add up to 100%.");
  return rows;
}
function planXdr(s: Schedule) {
  return record({
    amount: scI128(s.amount),
    anchor: scU32(s.anchor),
    cadence: scU32(["daily", "weekly", "monthly"].indexOf(s.cadence) + 1),
    closed: scBool(s.closed),
    dest: scAddress(s.recipient),
    due: scU64(s.due),
    fund: scU64(s.reserveId ?? "0"),
    paused: scBool(s.paused),
  });
}
export function advance(due: number, cadence: string, now: number, anchor?: number) {
  const date = new Date(due * 1000);
  const day = anchor ?? date.getUTCDate();
  do {
    if (cadence === "monthly") {
      date.setUTCDate(1);
      date.setUTCMonth(date.getUTCMonth() + 1);
      const end = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
      date.setUTCDate(Math.min(day, end));
    } else date.setUTCDate(date.getUTCDate() + (cadence === "weekly" ? 7 : 1));
  } while (date.getTime() <= now * 1000);
  return date.getTime() / 1000;
}
export async function ownerAction(b: Business, input: any): Promise<Attempt> {
  const now = Math.floor(Date.now() / 1000),
    until = now + 180;
  const change: Change = { kind: input.kind };
  let op: V;
  const { contract } = b;

  const text = (raw: unknown, max = 100) =>
    String(raw || "")
      .trim()
      .slice(0, max);
  const state = await balances(contract);
  need(!state.frozen || input.kind === "Unfreeze", "This business is frozen.");
  need(b.rules.length || input.kind === "Split", "Finish setup first.");
  switch (input.kind) {
    case "Split": {
      const rows = normalizeRules(contract, input.rules);
      await Promise.all(rows.filter((r) => r.recipient !== contract).map((r) => checkRecipient(r.recipient)));
      const reserves = normalizeReserves(input.reserves, b.reserves);
      checkReserves(rows, reserves);
      need(
        !b.schedules.some((p) => !p.closed && p.recipient === rows[0].recipient),
        "Change or cancel payments to this address before making it your receiving address.",
      );
      change.reserves = reserves;
      change.rules = rows;
      change.name = text(input.name, 80);
      op = action("Split", rulesXdr(rows), goalsXdr(reserves));
      break;
    }
    case "Issue": {
      const rules = input.rules ? normalizeRules(contract, input.rules) : b.rules;
      checkReserves(rules, b.reserves);
      if (input.rules)
        await Promise.all(
          rules.filter((r) => r.recipient !== contract).map((r) => checkRecipient(r.recipient)),
        );
      const customer = b.customers.find((row) => row.id === input.customerId);
      const reusable = input.reusable === true;
      need(reusable || customer, "Choose or add a customer first.");
      const currency = String(input.currency);
      const fiat = currency !== "XLM";
      const estimate = fiat ? await quote(currency, String(input.amount)) : undefined;
      const inv: Invoice = {
        id: numeric(),
        amount: estimate ? estimate.amount : amount(input.amount),
        customer: reusable ? text(input.customer) : customer!.name,
        customerId: reusable ? undefined : customer!.id,
        note: text(input.note, 240),
        due: text(input.due, 10),
        token: uid(),
        rules,
        reusable: input.reusable === true,
        status: "open",
        hash: "",
        created: new Date().toISOString(),
      };
      need(inv.customer, "Enter a customer name or link title.");
      if (inv.due)
        need(
          /^\d{4}-\d{2}-\d{2}$/.test(inv.due) && !Number.isNaN(Date.parse(inv.due)),
          "Enter a valid due date.",
        );
      const authority = estimate ? rateAuthority() : undefined;
      if (estimate && authority) {
        inv.quote = { currency, local: estimate.local };
        change.rateSecret = authority.secret;
      }
      need(
        divide(inv.amount, rules).every((n) => BigInt(n) > 0n),
        "Increase the amount so every destination receives at least one stroop.",
      );
      change.invoice = inv;
      op = issue(
        inv.id,
        estimate ? minorUnits(estimate.local) : inv.amount,
        rules,
        inv.reusable,
        currency,
        authority?.publicKey,
      );
      break;
    }
    case "Void": {
      const inv = b.invoices.find((v) => v.id === input.id && v.status === "open");
      need(inv, "This invoice is no longer open.");
      change.voidId = inv.id;
      op = action("Void", scU64(inv.id));
      break;
    }
    case "Limit":
    case "Save":
    case "Withdraw":
    case "Send":
    case "Transfer": {
      const n = amount(input.amount, input.kind === "Limit");
      const reserveId = ["Save", "Send", "Withdraw"].includes(input.kind)
        ? String(input.reserveId)
        : undefined;
      if (reserveId) {
        need(b.reserves.some((f) => f.id === reserveId) && state.funds[reserveId], "Choose a reserve.");
        change.reserveId = reserveId;
      }
      change.amount = n;
      if (input.kind === "Send" || input.kind === "Transfer") {
        const dest = text(input.target, 60);
        need(
          dest !== contract && dest !== b.rules[0].recipient,
          "Choose another recipient. Use Transfer to move money between your own balances.",
        );
        await checkRecipient(dest);
        change.target = dest;
        op = action(input.kind, ...(reserveId ? [scU64(reserveId)] : []), scAddress(dest), scI128(n));
      } else {
        op = action(input.kind, ...(reserveId ? [scU64(reserveId)] : []), scI128(n));
        if (input.kind === "Withdraw") change.target = b.rules[0].recipient;
      }
      if (["Send", "Withdraw"].includes(input.kind) && BigInt(state.limit) > 0n)
        need(BigInt(n) <= BigInt(state.limit), "This exceeds your Reserve limit.");
      if (["Send", "Withdraw"].includes(input.kind))
        need(BigInt(n) <= BigInt(state.funds[reserveId!].balance), "There isn’t enough in this reserve.");
      if (["Save", "Transfer"].includes(input.kind))
        need(BigInt(n) <= BigInt(state.business), "There isn’t enough in your available balance.");
      break;
    }
    case "Schedule":
    case "Pause":
    case "Resume":
    case "Cancel": {
      const old = b.schedules.find((row) => row.id === input.id && !row.closed);
      need(old || (input.kind === "Schedule" && !input.id), "Schedule not found.");
      let s: Schedule;
      if (input.kind === "Schedule") {
        const reserveId = input.reserveId;
        if (reserveId !== undefined) {
          need(
            b.reserves.some((f) => f.id === reserveId),
            "Select a payment source.",
          );
          need(
            !BigInt(state.limit) || BigInt(amount(input.amount)) <= BigInt(state.limit),
            "This payment exceeds your reserve transfer limit.",
          );
        }
        s = {
          reserveId,
          id: old?.id || numeric(),
          recipient: text(input.target, 60),
          amount: amount(input.amount),
          cadence: String(input.cadence),
          due: Number(input.due),
          anchor: new Date(Number(input.due) * 1000).getUTCDate(),
          paused: false,
          closed: false,
          label: text(input.label, 60),
        };
        need(
          s.label &&
            ["daily", "weekly", "monthly"].includes(s.cadence) &&
            Number.isSafeInteger(s.due) &&
            s.due >= now - 300 &&
            s.due < now + 315360000,
          "Check the schedule and date.",
        );
        need(
          s.recipient !== contract && s.recipient !== b.rules[0].recipient,
          "Choose another recipient. You can’t schedule a payment to your own wallet.",
        );
        await checkRecipient(s.recipient);
      } else {
        s = { ...old! };
        if (input.kind === "Cancel") s.closed = true;
        else s.paused = input.kind === "Pause";
        if (input.kind === "Resume" && s.due <= now) s.due = advance(s.due, s.cadence, now, s.anchor);
      }
      op = action("Schedule", scU64(s.id), planXdr(s));
      change.schedule = s;
      break;
    }
    case "Freeze":
    case "Unfreeze":
      op = action("Freeze", scBool(input.kind === "Freeze"));
      break;
    case "Backup": {
      const key = Buffer.from(input.publicKey, "base64url");
      need(key.length === 1312, "Invalid recovery key.");
      op = action("Backup", scBytes(key));
      change.backup = true;
      break;
    }
    default:
      throw new InputError("Unknown action.");
  }
  return {
    id: uid(),
    change,
    until,
    op: op.toXDR("base64"),
    nonce: state.nonce,
    challenge: challenge(contract, state.nonce, until, op),
  };
}
export async function prepareOwner(b: Business, a: Attempt, response: any) {
  need(a.op && a.challenge && a.until * 1000 > Date.now(), "Approval expired. Try again.");
  const info = JSON.parse(Buffer.from(response.clientDataJSON, "base64url").toString());
  need(info.challenge === a.challenge, "This approval is for another action.");
  const call = new Contract(b.contract).call(
    "approve",
    xdr.ScVal.fromXDR(a.op, "base64"),
    scU64(a.until),
    proof(response),
  );
  const sponsor = await relay("SPONSOR", b.contract);
  const tx = await build(sponsor.publicKey(), call);
  tx.sign(sponsor);
  a.tx = tx.toXDR();
  a.signer = "SPONSOR";
}
export async function preparePayment(b: Business, input: any, invoice?: Invoice): Promise<Attempt> {
  const external = input.source === "external";
  need(external || (invoice && input.source === "test"), "Choose a Testnet wallet.");
  if (invoice) need(invoice.status === "open", "This payment is closed.");
  const payer = String(input.address);
  if (external) {
    need(input.networkPassphrase === network, "Switch your wallet to Stellar Testnet.");
    await checkAccount(payer);
  }
  const router = new Contract(b.contract);
  const until = Math.floor(Date.now() / 1000) + 150;
  const reference = invoice?.reusable ? numeric() : "0";
  let call: xdr.Operation, change: Change;
  let preview: Attempt["preview"];
  if (invoice) {
    need(
      !invoice.rules.some((r) => r.recipient === payer),
      "Use a different wallet to pay. This wallet is a recipient.",
    );
    const terms = invoice.quote;
    const current = terms ? await quote(terms.currency, terms.local) : undefined;
    const value = current?.amount ?? invoice.amount;
    need(
      divide(value, invoice.rules).every((n) => BigInt(n) > 0n),
      "This payment is too small for the selected split.",
    );
    let funds = await walletBalance(payer);
    if (!external && input.fund === true && BigInt(funds.available) < BigInt(value)) {
      await fundCheckout(payer);
      funds = await walletBalance(payer);
    }
    preview = { address: payer, amount: value, available: funds.available };
    if (BigInt(funds.available) < BigInt(value)) {
      preview.shortfall = String(BigInt(value) - BigInt(funds.available));
      return { id: uid(), until, change: { kind: "Payment" }, preview };
    }
    const secret = b.rateKeys[invoice.id];
    need(!terms || secret, "This invoice cannot be quoted. Contact the business.");
    call = router.call(
      "pay",
      scAddress(payer),
      buildMuxedContractAddress(b.contract, BigInt(invoice.id)).scVal,
      scU64(reference),
      settlement(b.contract, invoice.id, payer, value, until, terms ? { ...terms, secret } : undefined),
    );
    change = { kind: "Payment", amount: value, target: payer, reference, voidId: invoice.id };
  } else {
    need(external && payer === b.rules[0]?.recipient, "Connect the saved Receiving address.");
    const n = amount(input.amount);
    const reserveId = input.reserveId;
    need(
      (input.destination === "available" && reserveId === undefined) ||
        (input.destination === "reserve" && b.reserves.some((r) => r.id === reserveId)),
      "Select a destination.",
    );
    call = router.call("deposit", scAddress(payer), scI128(n), scU64(reserveId ?? "0"));
    change = { kind: reserveId ? "Deposit" : "TopUp", amount: n, target: payer, reserveId };
  }
  const tx = await build(payer, call);
  return {
    id: uid(),
    change,
    until,
    token: invoice?.token,
    preview,
    tx: tx.toXDR(),
    signer: external ? "external" : "test",
  };
}
export function apply(b: Business, a: Attempt, hash: string, allocations?: string[]) {
  const c = a.change;
  if (b.history.some((h) => h.hash === hash)) return;
  const row: Entry = {
    id: a.id,
    at: new Date().toISOString(),
    kind: c.kind,
    hash,
    amount: c.amount,
    target: c.target,
    reserveId: c.reserveId ?? c.schedule?.reserveId,
  };
  if (c.rules) b.rules = c.rules;
  if (c.reserves) b.reserves = c.reserves;
  if (c.backup) b.backup = true;
  if (c.kind === "Fund") b.funded = true;
  if (c.invoice) {
    if (c.rateSecret) b.rateKeys[c.invoice.id] = c.rateSecret;
    c.invoice.hash = hash;
    b.invoices.unshift(c.invoice);
    row.invoice = c.invoice.id;
  }
  if (c.schedule) {
    row.scheduleLabel = c.schedule.label;
    b.schedules = [c.schedule, ...b.schedules.filter((s) => s.id !== c.schedule!.id)];
  }
  if (c.voidId) {
    const inv = b.invoices.find((x) => x.id === c.voidId)!;
    row.invoice = inv.id;
    if (c.kind === "Payment") {
      if (!inv.reusable) inv.status = "paid";
      row.funded = a.signer === "test";
      row.reference = c.reference;
      need(
        allocations &&
          allocations.length === inv.rules.length &&
          allocations.every((n) => /^\d+$/.test(n)) &&
          allocations.reduce((sum, n) => sum + BigInt(n), 0n) === BigInt(c.amount!),
        "The network did not confirm the payment split.",
      );
      row.allocations = allocations;
      if (!inv.reusable) inv.amount = c.amount!;
    } else inv.status = "void";
    if (inv.status !== "open") delete b.rateKeys[inv.id];
  }
  b.history.unshift(row);
  delete b.pending[a.id];
}

export function addCustomer(
  b: Pick<Business, "customers">,
  input: { name?: unknown; email?: unknown; phone?: unknown },
) {
  const name = String(input.name ?? "").trim();
  const email = String(input.email ?? "").trim();
  const phone = String(input.phone ?? "").trim();
  need(name && name.length <= 100, "Enter the customer’s name.");
  need(
    !email || (email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)),
    "Enter a valid email address.",
  );
  need(
    !phone || (phone.length <= 32 && /^[+() 0-9.-]+$/.test(phone) && phone.replace(/\D/g, "").length >= 5),
    "Check the phone number.",
  );
  need(
    !b.customers.some((c) =>
      email
        ? c.email.toLowerCase() === email.toLowerCase()
        : c.name.toLowerCase() === name.toLowerCase() && c.phone === phone,
    ),
    "This customer is already saved. Choose them from the directory.",
  );
  const customer = { id: uid(), name, email, phone };
  b.customers.unshift(customer);
  return customer;
}
