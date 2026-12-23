import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { rpc } from "@stellar/stellar-sdk";
import { checkAccount } from "../server/network.js";

const manifest = JSON.parse(readFileSync("deployments/business.json", "utf8"));
const recipients: string[] = JSON.parse(readFileSync("deployments/recipients.json", "utf8"));
const server = new rpc.Server("https://soroban-testnet.stellar.org");
const wasm = await server.getContractWasmByHash(Buffer.from(manifest.wasmHash, "hex"));
const hash = createHash("sha256").update(wasm).digest("hex");
if (hash !== manifest.wasmHash || manifest.network !== "Testnet") throw Error("Unexpected contract code.");
console.log("Verified business contract on Stellar Testnet", hash);
await Promise.all(recipients.map(checkAccount));
console.log("Verified", recipients.length, "optional Testnet receiving addresses.");
