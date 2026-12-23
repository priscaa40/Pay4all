import {
  Account,
  Address,
  Asset,
  Contract,
  FeeBumpTransaction,
  Keypair,
  Networks,
  Operation,
  StrKey,
  Transaction,
  TransactionBuilder,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { readFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { isoCBOR } from "@simplewebauthn/server/helpers";
import { fundWithFriendbot, scAddress, scBool, scBytes, scI128, scSymbol, scU32, scU64 } from "./stellar.js";
export const network = Networks.TESTNET;
const node = new rpc.Server("https://soroban-testnet.stellar.org");
export async function latestLedgerTime() {
  return Number((await node.getLatestLedger()).closeTime);
}
export const token = Asset.native().contractId(network);
export const sha = (x: Uint8Array | string) => createHash("sha256").update(x).digest();
export type V = xdr.ScVal;
export const vector = (...v: V[]) => xdr.ScVal.scvVec(v);
export function record(obj: Record<string, V>) {
  return xdr.ScVal.scvMap(
    Object.keys(obj)
      .sort()
      .map((k) => new xdr.ScMapEntry({ key: scSymbol(k), val: obj[k] })),
  );
}
export const action = (name: string, ...params: V[]) => vector(scSymbol(name), ...params);
export function challenge(contract: string, nonce: string, end: number, op: V) {
  return sha(
    vector(scBytes(sha(network)), scAddress(contract), scU64(nonce), scU64(end), op).toXDR(),
  ).toString("base64url");
}
export function publicKey(key: { format?: string; publicKeyHex: string }) {
  const raw = Buffer.from(key.publicKeyHex, "hex");
  if (key.format !== "cose") throw new InputError("Invalid passkey format.");
  const map = isoCBOR.decodeFirst(raw) as Map<number, Uint8Array>;
  return Buffer.concat([Buffer.from([4]), map.get(-2)!, map.get(-3)!]);
}
// WebAuthn returns DER. Soroban's native P-256 verifier expects compact low-S.
export function compact(der: Buffer) {
  if (der[0] !== 48 || der[1] !== der.length - 2) throw Error("Invalid passkey signature.");
  let p = 2;
  function integer() {
    if (der[p++] !== 2) throw Error("Invalid signature.");
    const len = der[p++];
    if (!len || len > 33 || p + len > der.length) throw Error("Invalid signature.");
    return BigInt("0x" + der.subarray(p, (p += len)).toString("hex"));
  }
  const r = integer(),
    s = integer(),
    order = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
  if (p !== der.length || s >= order || r >= order || !s || !r) throw Error("Invalid signature.");
  return Buffer.from(
    [r, s > order / 2n ? order - s : s].map((b) => b.toString(16).padStart(64, "0")).join(""),
    "hex",
  );
}
export function proof(data: { clientDataJSON: string; authenticatorData: string; signature: string }) {
  const bytes = (v: string) => Buffer.from(v, "base64url");
  return record({
    auth: scBytes(bytes(data.authenticatorData)),
    client: scBytes(bytes(data.clientDataJSON)),
    sig: scBytes(compact(bytes(data.signature))),
  });
}
export class InputError extends Error {}
export async function checkRecipient(address: string) {
  if (StrKey.isValidEd25519PublicKey(address)) return checkAccount(address);
  if (!StrKey.isValidContract(address))
    throw new InputError("Enter a valid Stellar or Payllar receiving address.");
  const expected = JSON.parse(readFileSync("deployments/business.json", "utf8")).wasmHash;
  const code = await node.getContractWasmByContractId(address).catch(() => null);
  if (!code || sha(code).toString("hex") !== expected)
    throw new InputError(
      "This address isn’t a supported Payllar wallet on Testnet. Check the recipient’s address.",
    );
  await balances(address);
}
export async function checkAccount(address: string) {
  if (!StrKey.isValidEd25519PublicKey(address)) throw new InputError("Enter a valid Stellar public address.");
  try {
    await node.getAccount(address);
  } catch {
    throw new InputError(
      "Couldn’t find " +
        address.slice(0, 6) +
        "… on Stellar Testnet. Check the address and activate it on Testnet first.",
    );
  }
}
// Disposable Testnet identities only. A prepared envelope contains the
// signature, so another instance can submit it without possessing the key.
const keys = new Map<string, Promise<Keypair>>();
// Each business and the scheduler get independent transaction sequences.
// All keys are disposable Testnet channels. No business funds are held here.
export async function relay(kind: "SPONSOR" | "PAYER", channel = "") {
  const slot = kind + ":" + channel;
  const local = process.env.PAYLLAR_STORE !== "firestore" && process.env["PAYLLAR_TESTNET_" + kind];
  if (local) return Keypair.fromSecret(local);
  const existing = keys.get(slot);
  if (existing) return existing;
  const task = (async () => {
    const kp = Keypair.random();
    await activateTestWallet(kp.publicKey());
    return kp;
  })().catch((e) => {
    keys.delete(slot);
    throw e;
  });
  if (keys.size >= 128) keys.delete(keys.keys().next().value!);
  keys.set(slot, task);
  return task;
}
export async function activateTestWallet(address: string) {
  await fundWithFriendbot(address).catch(() => {
    throw new InputError("Couldn’t fund a new Testnet wallet. Try again in a moment.");
  });
  for (let n = 0; n < 10; n++) {
    try {
      return await node.getAccount(address);
    } catch {
      await new Promise((r) => setTimeout(r, 900));
    }
  }
  throw new InputError("The new Testnet account isn’t available yet. Try again in a moment.");
}

// Only wrap transactions prepared by Payllar. The SDK adds the Soroban
// resource fee to the inclusion fee for the inner and outer operations.
export async function sponsorTransaction(signed: Transaction) {
  const sponsor = await relay("SPONSOR");
  if (!signed.signatures.length || signed.source === sponsor.publicKey())
    throw new InputError("Choose a separate wallet and sign the payment first.");
  const tx = TransactionBuilder.buildFeeBumpTransaction(sponsor.publicKey(), "1000", signed, network);
  tx.sign(sponsor);
  return tx;
}
export function submission(envelope: string) {
  return TransactionBuilder.fromXDR(envelope, network);
}

export async function build(address: string, op: xdr.Operation) {
  const account = await node.getAccount(address);
  const raw = new TransactionBuilder(account, { fee: "1000", networkPassphrase: network })
    .addOperation(op)
    .setTimeout(150)
    .build();
  const simulation = await node.simulateTransaction(raw);
  if (rpc.Api.isSimulationError(simulation)) {
    console.warn("Testnet preflight", simulation.error.slice(0, 230));
    throw new InputError(
      "Stellar couldn’t approve this action. Check the balance, payment status and signature, then refresh.",
    );
  }
  return rpc.assembleTransaction(raw, simulation).build();
}
export function decode(tx: string) {
  return new Transaction(tx, network);
}
export async function broadcast(tx: Transaction | FeeBumpTransaction) {
  const hash = Buffer.from(tx.hash()).toString("hex");
  let sent = false;
  for (let i = 0; i < 20; i++) {
    if (!sent) {
      const got = await node.getTransaction(hash);
      if (got.status === "SUCCESS")
        return { hash, result: got.returnValue ? scValToNative(got.returnValue) : null };
      if (got.status === "FAILED") throw new InputError("Stellar rejected the transaction.");
      const r = await node.sendTransaction(tx);
      if (r.status === "ERROR") {
        const code = r.errorResult?.result.type;
        console.warn("Stellar submission rejected", code);
        if (code === "txBadSeq")
          throw new InputError("Another transaction went through first. Refresh your balance and try again.");
        throw new InputError("Stellar rejected the transaction. Check the account and retry.");
      }
      sent = r.status === "PENDING" || r.status === "DUPLICATE";
    }
    await new Promise((r) => setTimeout(r, 1000));
    const got = await node.getTransaction(hash);
    if (got.status === "SUCCESS")
      return { hash, result: got.returnValue ? scValToNative(got.returnValue) : null };
    if (got.status === "FAILED") throw new InputError("Stellar rejected the transaction.");
  }
  throw Error("Confirmation pending");
}
export async function execute(op: xdr.Operation, signer?: Keypair) {
  const k = signer || (await relay("SPONSOR"));
  const tx = await build(k.publicKey(), op);
  tx.sign(k);
  return broadcast(signer ? await sponsorTransaction(tx) : tx);
}
export async function deploy(key: Buffer, origin: string, wasmHash: string, salt = randomBytes(32)) {
  const channel = salt.toString("hex");
  const sponsor = await relay("SPONSOR", channel);
  const creation = await build(
    sponsor.publicKey(),
    Operation.createCustomContract({
      address: new Address(sponsor.publicKey()),
      wasmHash: Buffer.from(wasmHash, "hex"),
      salt,
      constructorArgs: [
        scBytes(key),
        scBytes(sha(new URL(origin).hostname)),
        scBytes(Buffer.from(origin)),
        scAddress(token),
      ],
    }),
  );
  creation.sign(sponsor);
  const tx = await broadcast(creation);
  if (!StrKey.isValidContract(tx.result)) throw Error("Invalid contract address");
  keys.delete("SPONSOR:" + channel);
  keys.set("SPONSOR:" + tx.result, Promise.resolve(sponsor));
  return { contract: String(tx.result), hash: tx.hash };
}
export async function read(contract: string, method: string, ...args: V[]) {
  const account = new Account(Keypair.random().publicKey(), "0");
  const raw = new TransactionBuilder(account, { fee: "100", networkPassphrase: network })
    .addOperation(new Contract(contract).call(method, ...args))
    .setTimeout(60)
    .build();
  const r = await node.simulateTransaction(raw);
  if (rpc.Api.isSimulationError(r) || !r.result?.retval) throw Error("Unable to read contract");
  return scValToNative(r.result.retval);
}
export async function balances(contract: string) {
  const [business, reserve, nonce, frozen, limit, entries] = await read(contract, "balances");
  return {
    funds: Object.fromEntries(
      entries.map(([id, value, stopped]: [bigint, bigint, boolean]) => [
        String(id),
        { balance: String(value), stopped },
      ]),
    ) as Record<string, { balance: string; stopped: boolean }>,
    business: String(business),
    reserve: String(reserve),
    nonce: String(nonce),
    frozen: Boolean(frozen),
    limit: String(limit),
  };
}
export type Reserve = {
  id: string;
  name: string;
  target: string;
  date: string;
  mode: "continue" | "stop" | "refill";
};
export const goalsXdr = (reserves: Reserve[]) =>
  vector(
    ...reserves.map((r) =>
      record({
        id: scU64(r.id),
        target: scI128(r.target),
        mode: scU32(["continue", "stop", "refill"].indexOf(r.mode)),
      }),
    ),
  );
export type Rule = { reserveId?: string; label: string; recipient: string; bps: number; save: boolean };
export const rulesXdr = (rules: Rule[]) =>
  vector(
    ...rules.map((r) =>
      record({ dest: scAddress(r.recipient), share: scU32(r.bps), fund: scU64(r.reserveId ?? "0") }),
    ),
  );
export function issue(
  id: string,
  amount: string,
  rules: Rule[],
  reusable: boolean,
  denomination = "XLM",
  rateKey: Buffer = Buffer.alloc(32),
) {
  return action(
    "Issue",
    scU64(id),
    record({
      amount: scI128(amount),
      closed: scBool(false),
      denomination: scSymbol(denomination),
      rate_key: scBytes(rateKey),
      rules: rulesXdr(rules),
      reusable: scBool(reusable),
    }),
  );
}
export async function confirmed(tx: Transaction | FeeBumpTransaction) {
  const hash = Buffer.from(tx.hash()).toString("hex");
  const got = await node.getTransaction(hash);
  return got.status === "SUCCESS"
    ? { hash, result: got.returnValue ? scValToNative(got.returnValue) : null }
    : null;
}

// Read both total and spendable native balance, including the ledger reserve.
export async function walletBalance(address: string) {
  const result = await fetch("https://horizon-testnet.stellar.org/accounts/" + address, {
    signal: AbortSignal.timeout(8000),
  });
  if (!result.ok) throw new InputError("Couldn’t read this wallet’s Testnet balance. Try again.");
  const account = await result.json();
  const native = account.balances.find((v: { asset_type: string }) => v.asset_type === "native");
  const stroops = (n: string) => BigInt(n.replace(".", ""));
  const total = stroops(native.balance);
  const ledgers = await fetch("https://horizon-testnet.stellar.org/ledgers?order=desc&limit=1", {
    signal: AbortSignal.timeout(8000),
  });
  if (!ledgers.ok) throw new InputError("The Testnet minimum balance is unavailable. Please try again.");
  const base = BigInt((await ledgers.json())._embedded.records[0].base_reserve_in_stroops);
  const minimum = base * BigInt(2 + account.subentry_count + account.num_sponsoring - account.num_sponsored);
  return { balance: String(total), available: String(total - minimum - stroops(native.selling_liabilities)) };
}

// Only called for an issued checkout wallet with a confirmed shortfall.
export async function fundCheckout(payer: string) {
  const source = Keypair.random();
  const account = await activateTestWallet(source.publicKey());
  const tx = new TransactionBuilder(account, { fee: "1000", networkPassphrase: network })
    .addOperation(Operation.payment({ destination: payer, asset: Asset.native(), amount: "9998" }))
    .setTimeout(90)
    .build();
  tx.sign(source);
  return broadcast(await sponsorTransaction(tx));
}
