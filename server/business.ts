import { quote } from "./rates.js";
import { randomBytes } from "node:crypto";
import { Contract, StrKey, xdr } from "@stellar/stellar-sdk";
import {
  action,
  balances,
  build,
  challenge,
  checkAccount,
  relay,
  InputError,
  issue,
  network,
  proof,
  record,
  rulesXdr,
  type Rule,
  type V,
} from "./network.js";
import { buildMuxedContractAddress, scAddress, scBool, scBytes, scI128, scU64 } from "./stellar.js";
export type Invoice = {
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
type Quote = { currency: string; local: string; price: number; expires: number };
export type Schedule = {
  id: string;
  label: string;
  recipient: string;
  amount: string;
  due: number;
  cadence: string;
  paused: boolean;
  closed: boolean;
};
type Change = {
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
  id: string;
  change: Change;
  op?: string;
  until: number;
  challenge?: string;
  tx?: string;
  signer?: "PAYER" | "SPONSOR" | "external";
  token?: string;
  nonce?: string;
};
export type Entry = {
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
  contract: string;
  rules: Rule[];
  invoices: Invoice[];
  schedules: Schedule[];
  history: Entry[];
  pending: Record<string, Attempt>;
  backup?: boolean;
  funded?: boolean;
  lastQuote?: Awaited<ReturnType<typeof quote>>;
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
export function normalizeRules(contract: string, input: Rule[]): Rule[] {
  need(Array.isArray(input) && input.length >= 1 && input.length <= 8, "Choose up to eight destinations.");
  const seen = new Set<string>();
  const rows = input.map((row, i) => {
    const save = row.save === true;
    const recipient = String(row.recipient || "").trim();
    const label =
      i === 0
        ? "Business"
        : save
          ? "Reserve"
          : String(row.label || "")
              .trim()
              .slice(0, 32);
    need(!save || i > 0, "Business must be the first destination.");
    need(
      label && Number.isInteger(row.bps) && row.bps > 0 && row.bps <= 10000,
      "Add a name and a positive percentage to each destination.",
    );
    const dest = save ? contract : recipient;
    need(
      save || (i === 0 && dest === contract) || StrKey.isValidEd25519PublicKey(dest),
      "Enter a public receiving address for " + label + ".",
    );
    need(!seen.has(save ? "reserve" : dest), "Each destination must be different.");
    seen.add(save ? "reserve" : dest);
    return { label, recipient: dest, save, bps: row.bps };
  });
  need(rows.reduce((sum, r) => sum + r.bps, 0) === 10000, "Shares must add up to 100%.");
  return rows;
}
function planXdr(s: Schedule) {
  return record({
    amount: scI128(s.amount),
    closed: scBool(s.closed),
    dest: scAddress(s.recipient),
    due: scU64(s.due),
    paused: scBool(s.paused),
  });
}
export function advance(due: number, cadence: string, now: number) {
  const date = new Date(due * 1000);
  do {
    if (cadence === "monthly") {
      const day = date.getUTCDate();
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
      await Promise.all(rows.filter((r) => r.recipient !== contract).map((r) => checkAccount(r.recipient)));
      change.rules = rows;
      change.name = text(input.name, 80);
      op = action("Split", rulesXdr(rows));
      break;
    }
    case "Issue": {
      const rules = input.rules ? normalizeRules(contract, input.rules) : b.rules;
      if (input.rules)
        await Promise.all(
          rules.filter((r) => r.recipient !== contract).map((r) => checkAccount(r.recipient)),
        );
      const inv: Invoice = {
        id: numeric(),
        amount: amount(input.amount),
        customer: text(input.customer),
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
      if (input.currency && input.currency !== "XLM") {
        need(!inv.reusable, "Use XLM for reusable links.");
        const q = b.lastQuote;
        need(
          q &&
            q.currency === input.currency &&
            q.local === input.local &&
            q.amount === inv.amount &&
            q.expires === input.expires &&
            q.expires > now + 30,
          "The rate changed. Refresh the quote and review the new amount.",
        );
        inv.quote = q;
      }
      need(
        divide(inv.amount, rules).every((n) => BigInt(n) > 0n),
        "Increase the amount so every destination receives at least one stroop.",
      );
      change.invoice = inv;
      op = issue(inv.id, inv.amount, rules, inv.reusable, inv.quote?.expires);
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
      change.amount = n;
      if (input.kind === "Send" || input.kind === "Transfer") {
        const dest = text(input.target, 60);
        await checkAccount(dest);
        change.target = dest;
        op = action(input.kind, scAddress(dest), scI128(n));
      } else {
        op = action(input.kind, scI128(n));
        if (input.kind === "Withdraw") change.target = b.rules[0].recipient;
      }
      if (["Send", "Withdraw"].includes(input.kind) && BigInt(state.limit) > 0n)
        need(BigInt(n) <= BigInt(state.limit), "This exceeds your Reserve limit.");
      if (["Send", "Withdraw"].includes(input.kind))
        need(BigInt(n) <= BigInt(state.reserve), "Insufficient funds in Reserve.");
      if (["Save", "Transfer"].includes(input.kind))
        need(BigInt(n) <= BigInt(state.business), "Insufficient funds in Business.");
      break;
    }
    case "Schedule":
    case "Pause":
    case "Resume":
    case "Cancel":
    case "Run": {
      const old = b.schedules.find((row) => row.id === input.id && !row.closed);
      need(old || (input.kind === "Schedule" && !input.id), "Schedule not found.");
      let s: Schedule;
      if (input.kind === "Schedule") {
        s = {
          id: old?.id || numeric(),
          recipient: text(input.target, 60),
          amount: amount(input.amount),
          cadence: String(input.cadence),
          due: Number(input.due),
          paused: false,
          closed: false,
          label: text(input.label, 60),
        };
        need(
          s.label &&
            ["daily", "weekly", "monthly"].includes(s.cadence) &&
            Number.isSafeInteger(s.due) &&
            s.due > 0 &&
            s.due < now + 315360000,
          "Check the schedule and date.",
        );
        await checkAccount(s.recipient);
      } else {
        s = { ...old! };
        if (input.kind === "Cancel") s.closed = true;
        else if (input.kind !== "Run") s.paused = input.kind === "Pause";
      }
      if (input.kind === "Run") {
        if (BigInt(state.limit) > 0n)
          need(BigInt(s.amount) <= BigInt(state.limit), "This exceeds your Reserve limit.");
        need(s.due <= now && !s.paused, "This payment is not due yet.");
        need(BigInt(s.amount) <= BigInt(state.reserve), "Add funds to Reserve first.");
        s.due = advance(s.due, s.cadence, now);
        change.amount = s.amount;
        change.target = s.recipient;
        op = action("Run", scU64(s.id), scU64(s.due), scAddress(s.recipient), scI128(s.amount));
      } else op = action("Schedule", scU64(s.id), planXdr(s));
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
  const sponsor = await relay("SPONSOR");
  const tx = await build(sponsor.publicKey(), call);
  tx.sign(sponsor);
  a.tx = tx.toXDR();
  a.signer = "SPONSOR";
}
export async function preparePayment(b: Business, input: any, invoice?: Invoice): Promise<Attempt> {
  const external = input.source === "external";
  const funded = external ? null : await relay("PAYER");
  const payer = funded ? funded.publicKey() : String(input.address);
  if (external) {
    need(input.networkPassphrase === network, "Switch your wallet to Stellar Testnet.");
    await checkAccount(payer);
  }
  const router = new Contract(b.contract);
  const until = Math.floor(Date.now() / 1000) + 150;
  const reference = invoice?.reusable ? numeric() : "0";
  let call: xdr.Operation, change: Change;
  if (invoice) {
    need(invoice.status === "open", "This payment is closed.");
    if (invoice.quote) {
      need(invoice.quote.expires > Date.now() / 1000 + 15, "This quote has expired. Ask for a new invoice.");
      const fresh = await quote(invoice.quote.currency, invoice.quote.local);
      need(
        Math.abs(fresh.price / invoice.quote.price - 1) <= 0.05,
        "The rate has changed. Ask for a new invoice.",
      );
    }
    if (!external) {
      need(BigInt(invoice.amount) <= 1000_0000000n, "Use your own wallet for payments above 1,000 XLM.");
      const recent = b.history
        .filter((x) => x.kind === "Payment" && x.funded && Date.parse(x.at) > Date.now() - 86400000)
        .reduce((v, x) => v + BigInt(x.amount!), 0n);
      need(
        recent + BigInt(invoice.amount) <= 2000_0000000n,
        "The test wallet limit has been reached. Use your own wallet.",
      );
    }
    call = router.call(
      "pay",
      scAddress(payer),
      buildMuxedContractAddress(b.contract, BigInt(invoice.id)).scVal,
      scU64(reference),
    );
    change = { kind: "Payment", amount: invoice.amount, target: payer, reference, voidId: invoice.id };
  } else {
    need(external && payer === b.rules[0]?.recipient, "Connect the saved Business wallet.");
    const n = amount(input.amount);
    call = router.call("deposit", scAddress(payer), scI128(n));
    change = { kind: "Deposit", amount: n, target: payer };
  }
  const tx = await build(payer, call);
  if (funded) tx.sign(funded);
  return {
    id: uid(),
    change,
    until,
    token: invoice?.token,
    tx: tx.toXDR(),
    signer: external ? "external" : "PAYER",
  };
}
export function apply(b: Business, a: Attempt, hash: string) {
  const c = a.change;
  if (b.history.some((h) => h.hash === hash)) return;
  const row: Entry = {
    id: a.id,
    at: new Date().toISOString(),
    kind: c.kind,
    hash,
    amount: c.amount,
    target: c.target,
  };
  if (c.rules) b.rules = c.rules;
  if (c.backup) b.backup = true;
  if (c.kind === "Fund") b.funded = true;
  if (c.invoice) {
    c.invoice.hash = hash;
    b.invoices.unshift(c.invoice);
    row.invoice = c.invoice.id;
  }
  if (c.schedule) {
    b.schedules = [c.schedule, ...b.schedules.filter((s) => s.id !== c.schedule!.id)];
  }
  if (c.voidId) {
    const inv = b.invoices.find((x) => x.id === c.voidId)!;
    row.invoice = inv.id;
    if (c.kind === "Payment") {
      if (!inv.reusable) inv.status = "paid";
      row.funded = a.signer === "PAYER";
      row.reference = c.reference;
      row.allocations = divide(inv.amount, inv.rules);
    } else inv.status = "void";
  }
  b.history.unshift(row);
  delete b.pending[a.id];
}
