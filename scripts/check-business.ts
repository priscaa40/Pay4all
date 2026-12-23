import { settlement } from "../server/settlement.js";
import { generateKeyPairSync, sign } from "node:crypto";
import { Contract } from "@stellar/stellar-sdk";
import {
  action,
  deploy,
  sha,
  challenge,
  proof,
  balances,
  issue,
  execute,
  relay,
  rulesXdr,
  goalsXdr,
  walletBalance,
} from "../server/network.js";
import { scAddress, scI128, scU64, buildMuxedContractAddress } from "../server/stellar.js";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const origin = "http://localhost:5837";
const kp = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const pub = kp.publicKey.export({ format: "der", type: "spki" }).subarray(-65);
const { contract } = await deploy(
  pub,
  origin,
  JSON.parse(readFileSync("deployments/business.json", "utf8")).wasmHash,
);
console.log("Deployed", contract);
const router = new Contract(contract);
const rules = [
  { label: "Business", recipient: contract, bps: 9000, save: false },
  { label: "Payroll", reserveId: "1", recipient: contract, bps: 1000, save: true },
];
async function owner(op: ReturnType<typeof action>) {
  const state = await balances(contract);
  const until = Math.floor(Date.now() / 1000) + 180;
  const client = Buffer.from(
    JSON.stringify({
      type: "webauthn.get",
      challenge: challenge(contract, state.nonce, until, op),
      origin,
      crossOrigin: false,
    }),
  );
  const auth = Buffer.concat([sha("localhost"), Buffer.from([5, 0, 0, 0, 0])]);
  const signature = sign("sha256", Buffer.concat([auth, sha(client)]), kp.privateKey);
  const p = proof({
    authenticatorData: auth.toString("base64url"),
    clientDataJSON: client.toString("base64url"),
    signature: signature.toString("base64url"),
  });
  const call = router.call("approve", op, scU64(until), p);
  console.log("Approved", await execute(call));
  return call;
}
const first = await owner(
  action(
    "Split",
    rulesXdr(rules),
    goalsXdr([{ id: "1", name: "Payroll", target: "0", date: "", mode: "continue" }]),
  ),
);
await assert.rejects(() => execute(first));
await owner(issue("1", "100000000", rules, false));
const payer = await relay("PAYER");
const pay = router.call(
  "pay",
  scAddress(payer.publicKey()),
  buildMuxedContractAddress(contract, 1).scVal,
  scU64(0),
  settlement(contract, "1", payer.publicKey(), "100000000", 0),
);
const before = await walletBalance(payer.publicKey());
const payment = await execute(pay, payer);
console.log("Confirmed payment", payment);
const receipt = await fetch("https://horizon-testnet.stellar.org/transactions/" + payment.hash, {
  signal: AbortSignal.timeout(12000),
});
assert.ok(receipt.ok, "Horizon could not verify the sponsored transaction");
const recorded = await receipt.json();
assert.equal(recorded.successful, true);
assert.equal(recorded.fee_bump_transaction.hash, payment.hash);
assert.equal(recorded.source_account, payer.publicKey());
assert.equal(recorded.fee_account, (await relay("SPONSOR")).publicKey());
assert.notEqual(recorded.source_account, recorded.fee_account);
assert.ok(BigInt(recorded.fee_charged) > 0n);
const after = await walletBalance(payer.publicKey());
assert.equal(BigInt(before.balance) - BigInt(after.balance), 100000000n);
console.log("Verified Payllar covered the fee and the payer spent exactly 10 XLM");
await assert.rejects(() => execute(pay, payer));
let current = await balances(contract);
console.log(current);
assert.equal(current.business, "90000000");
assert.equal(current.reserve, "10000000");
await owner(action("Save", scU64(1), scI128(10000000)));
await owner(action("Send", scU64(1), scAddress(payer.publicKey()), scI128(10000000)));
assert.equal((await balances(contract)).reserve, "10000000");
console.log("Confirmed balances and approvals");

const { rateAuthority, minorUnits } = await import("../server/settlement.js");
const { quote } = await import("../server/rates.js");
const { checkRecipient } = await import("../server/network.js");
await checkRecipient(contract);
const signer = rateAuthority();
const terms = { currency: "USD", local: "500", secret: signer.secret };
await owner(issue("2", minorUnits(terms.local), rules, false, terms.currency, signer.publicKey));
const q = await quote("USD", "500");
const deadline = Math.floor(Date.now() / 1000) + 150;
const pricedPayment = (until: number, secret: string) =>
  router.call(
    "pay",
    scAddress(payer.publicKey()),
    buildMuxedContractAddress(contract, 2).scVal,
    scU64(0),
    settlement(contract, "2", payer.publicKey(), q.amount, until, { ...terms, secret }),
  );
console.log("Testnet payer funds", await walletBalance(payer.publicKey()));
await assert.rejects(() => execute(pricedPayment(deadline - 300, signer.secret), payer));
await assert.rejects(() => execute(pricedPayment(deadline, rateAuthority().secret), payer));
const paid = await execute(pricedPayment(deadline, signer.secret), payer);
assert.equal(String(paid.result.reduce((a: bigint, b: bigint) => a + b, 0n)), q.amount);
console.log("Verified USD 500 on Testnet", paid.hash, q.amount);

// A reusable fiat link holds the local amount constant across distinct payments.
const shared = rateAuthority();
const term = { currency: "USD", local: "1", secret: shared.secret };
await owner(issue("3", minorUnits(term.local), rules, true, term.currency, shared.publicKey));
for (const ref of [1, 2]) {
  const billing = await quote(term.currency, term.local);
  const call = router.call(
    "pay",
    scAddress(payer.publicKey()),
    buildMuxedContractAddress(contract, 3).scVal,
    scU64(ref),
    settlement(contract, "3", payer.publicKey(), billing.amount, Math.floor(Date.now() / 1000) + 150, term),
  );
  const receipt = await execute(call, payer);
  assert.equal(String(receipt.result.reduce((a: bigint, b: bigint) => a + b, 0n)), billing.amount);
  console.log("Reusable USD link", ref, receipt.hash);
  await assert.rejects(() => execute(call, payer));
}
const { record } = await import("../server/network.js");
const { scBool, scU32 } = await import("../server/stellar.js");
const firstDue = Math.floor(Date.now() / 1000) - 15;
const plan = (n: string, paused = false, closed = false, fund = 0) =>
  record({
    anchor: scU32(new Date(firstDue * 1000).getUTCDate()),
    amount: scI128(n),
    cadence: scU32(1),
    closed: scBool(closed),
    dest: scAddress(payer.publicKey()),
    due: scU64(firstDue),
    paused: scBool(paused),
    fund: scU64(fund),
  });
const run = (id: number, due = firstDue) => execute(router.call("run_due", scU64(id), scU64(due)));
await owner(action("Schedule", scU64(4), plan("2500000")));
const start = await balances(contract);
const execution = await run(4);
assert.deepEqual(execution.result, [BigInt(firstDue + 86400), true]);
assert.equal((await balances(contract)).reserve, start.reserve);
assert.equal(BigInt((await balances(contract)).business), BigInt(start.business) - 2500000n);
await assert.rejects(() => run(4));
await assert.rejects(() => run(4, firstDue + 86400));
console.log(
  "Automatic payment from Available, Reserve preserved, duplicate and early calls rejected",
  execution.hash,
);
const beforeSkip = await balances(contract);
await owner(action("Schedule", scU64(5), plan(String(BigInt(beforeSkip.business) + 1n))));
const skipped = await run(5);
assert.deepEqual(skipped.result, [BigInt(firstDue + 86400), false]);
assert.equal((await balances(contract)).business, beforeSkip.business);
assert.equal((await balances(contract)).reserve, beforeSkip.reserve);
await owner(action("Schedule", scU64(6), plan("1000", true)));
await assert.rejects(() => run(6));
await owner(action("Schedule", scU64(6), plan("1000", false, true)));
await assert.rejects(() => run(6));
console.log("Insufficient funds, paused and cancelled schedules verified");

// Two goals reach their cap in the same receipt. Later only the replenishing one refills.
const savings = [
  { ...rules[0], bps: 6000 },
  { ...rules[1], reserveId: "2", bps: 2000 },
  { ...rules[1], reserveId: "3", bps: 2000 },
];
await owner(
  action(
    "Split",
    rulesXdr(savings),
    goalsXdr([
      { id: "2", name: "Equipment", target: "10000000", mode: "stop", date: "" },
      { id: "3", name: "Buffer", target: "15000000", mode: "refill", date: "" },
    ]),
  ),
);
await owner(issue("7", "100000000", savings, true));
const savePayment = (ref: number) =>
  execute(
    router.call(
      "pay",
      scAddress(payer.publicKey()),
      buildMuxedContractAddress(contract, 7).scVal,
      scU64(ref),
      settlement(contract, "7", payer.publicKey(), "100000000", 0),
    ),
    payer,
  );
const capped = await savePayment(1);
assert.deepEqual(capped.result, [75000000n, 10000000n, 15000000n]);
console.log("Capped savings payment", capped.hash);
await owner(action("Withdraw", scU64(2), scI128(6000000)));
await owner(action("Schedule", scU64(8), plan("5000000", false, false, 3)));
const a = await balances(contract);
const sent = await run(8);
assert.equal(sent.result[1], true);
const b = await balances(contract);
assert.equal(a.business, b.business);
assert.equal(b.funds["3"].balance, "10000000");
assert.deepEqual(a.funds["1"], b.funds["1"]);
console.log("Scheduled from Buffer only", sent.hash);
await owner(action("Schedule", scU64(9), plan("4000001", false, false, 2)));
const short = await run(9);
assert.equal(short.result[1], false);
const unchanged = await balances(contract);
assert.equal(unchanged.business, b.business);
assert.deepEqual(unchanged.funds, b.funds);
console.log("Skipped short reserve with money elsewhere", short.hash);
const replenished = await savePayment(2);
assert.deepEqual(replenished.result, [95000000n, 0n, 5000000n]);
assert.equal((await balances(contract)).funds["2"].balance, "4000000");
console.log("Replenishment and one-time goal verified", replenished.hash);
