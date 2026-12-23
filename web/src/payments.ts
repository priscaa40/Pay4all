import { startAuthentication } from "@simplewebauthn/browser";
import { api } from "./api";
import { readTestnetWallet } from "./wallet";
export type Reserve = {
  id: string;
  name: string;
  date: string;
  mode: "continue" | "stop" | "refill";
  target: string;
  balance: string;
  stopped: boolean;
};
export function newReserve(name = ""): Reserve {
  const bytes = crypto.getRandomValues(new Uint32Array(2));
  return {
    id: String((bytes[0] % 65535) * 4294967296 + bytes[1] + 1),
    name,
    date: "",
    mode: "continue",
    target: "0",
    balance: "0",
    stopped: false,
  };
}
export type Rule = { reserveId?: string; label: string; recipient: string; bps: number; save: boolean };
export type Customer = { id: string; name: string; email: string; phone: string };
export type Inv = {
  customerId?: string;
  id: string;
  customer: string;
  amount: string;
  note: string;
  due: string;
  token: string;
  status: string;
  reusable: boolean;
  created: string;
  rules: Rule[];
  hash: string;
  quote?: { currency: string; local: string };
};
export type Schedule = {
  reserveId?: string;
  id: string;
  label: string;
  amount: string;
  recipient: string;
  due: number;
  cadence: string;
  paused: boolean;
  closed: boolean;
};
export type Entry = {
  reserveId?: string;
  scheduleLabel?: string;
  at: string;
  kind: string;
  hash: string;
  amount?: string;
  target?: string;
  invoice?: string;
  allocations?: string[];
};
export type State = {
  reserves: Reserve[];
  name: string;
  examplesInUse?: string[];
  contract: string;
  business: string;
  external?: string;
  reserve: string;
  frozen: boolean;
  limit: string;
  rules: Rule[];
  history: Entry[];
  schedules: Schedule[];
  customers: Customer[];
  invoices: Inv[];
  backup?: boolean;
  funded?: boolean;
  needsSync?: boolean;
};
export const post = (path: string, data: unknown = {}) =>
  api("/api/" + path, { method: "POST", body: JSON.stringify(data) });
// Keep the last stroop when a wallet holds more than Number.MAX_SAFE_INTEGER.
export function xlmDigits(amount: bigint, exact = true): string {
  if (amount < 0n) return "−" + xlmDigits(-amount, exact);
  if (!exact && amount > 0n && amount < 100000n) return "<0.01";
  const units = exact ? amount : (amount + 50000n) / 100000n;
  const scale = exact ? 10000000n : 100n;
  const whole = (units / scale).toLocaleString("en");
  const decimals = String(units % scale).padStart(exact ? 7 : 2, "0");
  const fraction = exact ? decimals.replace(/0+$/, "") : decimals;
  return whole + (fraction ? "." + fraction : "");
}
export const fmt = (n?: string | bigint) => xlmDigits(BigInt(n || 0)) + " XLM";
export const raw = (n: string) => {
  const digits = n.padStart(8, "0");
  const fraction = digits.slice(-7).replace(/0+$/, "");
  return digits.slice(0, -7) + (fraction ? "." + fraction : "");
};
export const short = (s: string) => s.slice(0, 6) + "…" + s.slice(-5);
export const reason = (e: unknown) => (e instanceof Error ? e.message : "Please try again.");
export const explorer = (hash: string) => "https://stellar.expert/explorer/testnet/tx/" + hash;
export async function approve(input: unknown, phase: (s: string) => void) {
  phase("Preparing your request…");
  const request = await post("prepare", input);
  phase("Approve with your passkey");
  const credential = await startAuthentication({
    optionsJSON: {
      challenge: request.challenge,
      timeout: 120000,
      rpId: location.hostname,
      userVerification: "required",
      allowCredentials: [{ id: request.credential, type: "public-key" }],
    },
  }).catch(() => {
    throw Error("Approval cancelled. If no prompt appeared, try Chrome.");
  });
  phase("Verifying with Stellar Testnet…");
  await post("approve", { id: request.id, response: credential.response });
  phase("Confirming on Stellar…");
  return post("submit", { id: request.id });
}
export async function deposit(
  phase: (s: string) => void,
  amount: string,
  expected: string,
  reserveId?: string,
) {
  const ext = await import("@stellar/varial-sdk");
  phase("Connect your Testnet wallet…");
  const wallet = await readTestnetWallet(ext);
  if (expected && expected !== wallet.address) throw Error("Choose the wallet for your receiving address.");
  const { id, tx } = await post("deposit", {
    ...wallet,
    source: "external",
    amount,
    destination: reserveId ? "reserve" : "available",
    reserveId,
  });
  phase("Review and sign in your wallet…");
  const result = await ext.signTransaction(tx, wallet);
  if (result.error || !result.signedTxXdr) throw Error("Your wallet didn’t sign the transaction.");
  await readTestnetWallet(ext, wallet.address);
  phase("Confirming on Stellar…");
  await post("deposit/authorize", { id, signed: result.signedTxXdr });
  const sent = await post("submit", { id });
  return { ...sent, id };
}

export function sourceFor(data: State, id?: string) {
  if (!id) return { name: "Available balance", balance: data.business };
  const fund = data.reserves.find((r) => r.id === id);
  if (!fund) throw Error("Unknown payment source.");
  return fund;
}
export function unitsOf(amount: string) {
  if (!/^\d{1,8}(\.\d{1,7})?$/.test(amount)) return 0n;
  const [whole, fraction = ""] = amount.split(".");
  return BigInt(whole) * 10000000n + BigInt(fraction.padEnd(7, "0"));
}
export function splitValues(amount: string, rules: Rule[], reserves: Reserve[]) {
  const total = BigInt(amount);
  const parts = rules.map((r) => {
    const n = (total * BigInt(r.bps)) / 10000n;
    const fund = r.reserveId && reserves.find((f) => f.id === r.reserveId);
    if (!fund || fund.mode === "continue") return n;
    const gap = BigInt(fund.target) - BigInt(fund.balance);
    return fund.stopped || gap <= 0n ? 0n : gap < n ? gap : n;
  });
  if (parts.length) parts[0] = total - parts.slice(1).reduce((a, b) => a + b, 0n);
  return parts;
}
