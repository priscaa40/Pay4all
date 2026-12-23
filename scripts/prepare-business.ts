import { Keypair, Operation } from "@stellar/stellar-sdk";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { execute, sha } from "../server/network.js";
import { fundWithFriendbot } from "../server/stellar.js";
import { config } from "dotenv";
const file = ".env.testnet";
if (!existsSync(file)) {
  const keys = ["SPONSOR", "PAYER"].map(
    (kind) => "PAY4ALL_TESTNET_" + kind + "=" + Keypair.random().secret(),
  );
  writeFileSync(file, keys.join("\n") + "\n", { mode: 0o600, flag: "wx" });
}
config({ path: file, quiet: true });
for (const kind of ["SPONSOR", "PAYER"]) {
  const address = Keypair.fromSecret(process.env["PAY4ALL_TESTNET_" + kind]!).publicKey();
  const r = await fetch("https://horizon-testnet.stellar.org/accounts/" + address);
  if (r.status === 404) await fundWithFriendbot(address);
  else if (!r.ok) throw Error("Check Testnet connectivity");
}
const wasm = readFileSync("target/wasm32v1-none/release/pay4all_business.wasm");
const hash = sha(wasm).toString("hex");
const tx = await execute(Operation.uploadContractWasm({ wasm }));
if (Buffer.from(tx.result).toString("hex") !== hash) throw Error("WASM hash mismatch");
writeFileSync(
  "deployments/business.json",
  JSON.stringify({ network: "Testnet", wasmHash: hash, upload: tx.hash }, null, 2) + "\n",
);
console.log("Confirmed Testnet upload", tx.hash);
