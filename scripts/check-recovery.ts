import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { Contract, Networks } from "@stellar/stellar-sdk";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  action, balances, checkRecipient, deploy, execute, InputError, network, sha, vector,
} from "../server/network.js";
import { scAddress, scBool, scBytes, scI128, scU64 } from "../server/stellar.js";
import { origin, testnetOwner } from "./testnet-owner.js";

const manifest = JSON.parse(readFileSync("deployments/business.json", "utf8"));
assert.equal(network, Networks.TESTNET);
assert.equal(manifest.network, "Testnet");
const original = testnetOwner();
const replacement = testnetOwner();
const { contract, hash } = await deploy(original.publicKey, origin, manifest.wasmHash);
console.log("Testnet contract", contract);
console.log("Deployment", hash);
await checkRecipient(contract);

const backup = ml_dsa44.keygen();
const register = action("Backup", scBytes(backup.publicKey));
console.log("Recovery key registered", (await execute(await original.approval(contract, register))).hash);
const freeze = action("Freeze", scBool(true));
console.log("Frozen", (await execute(await original.approval(contract, freeze))).hash);
const frozen = await balances(contract);
assert.equal(frozen.frozen, true);

// Use the same harmless setting change before and after recovery.
const limit = action("Limit", scI128(10_000_000));
const blocked = await original.approval(contract, limit);
await assert.rejects(() => execute(blocked), InputError);
assert.deepEqual(await balances(contract), frozen);
console.log("Confirmed the frozen account rejected a change to its transfer limit");

const message = vector(
  scBytes(sha(network)), scAddress(contract), scU64(frozen.nonce), scBytes(replacement.publicKey),
).toXDR();
const signature = ml_dsa44.sign(message, backup.secretKey, {
  context: new TextEncoder().encode("Payllar recovery v1"),
});
const recover = new Contract(contract).call("recover", scBytes(replacement.publicKey), scBytes(signature));
console.log("Recovered", (await execute(recover)).hash);
const recovered = await balances(contract);
assert.equal(recovered.frozen, false);
assert.equal(BigInt(recovered.nonce), BigInt(frozen.nonce) + 1n);

// Sign again against the current nonce so the old key cannot fail just because its approval expired.
const oldApproval = await original.approval(contract, limit);
await assert.rejects(() => execute(oldApproval), InputError);
assert.deepEqual(await balances(contract), recovered);
const updated = await execute(await replacement.approval(contract, limit));
assert.equal((await balances(contract)).limit, "10000000");
console.log("Original key rejected. Replacement key set a 1 XLM reserve transfer limit", updated.hash);
