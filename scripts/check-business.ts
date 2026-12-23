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
  { label: "Reserve", recipient: contract, bps: 1000, save: true },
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
const first = await owner(action("Split", rulesXdr(rules)));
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
console.log("Confirmed payment", await execute(pay, payer));
await assert.rejects(() => execute(pay, payer));
let current = await balances(contract);
console.log(current);
assert.equal(current.business, "90000000");
assert.equal(current.reserve, "10000000");
await owner(action("Save", scI128(10000000)));
await owner(action("Send", scAddress(payer.publicKey()), scI128(10000000)));
assert.equal((await balances(contract)).reserve, "10000000");
console.log("Confirmed balances and approvals");

const { rateAuthority, minorUnits } = await import("../server/settlement.js");
const { quote } = await import("../server/rates.js");
const { walletBalance, checkRecipient } = await import("../server/network.js");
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
assert.equal(String(paid.result), q.amount);
console.log("Verified USD 500 on Testnet", paid.hash, q.amount);
