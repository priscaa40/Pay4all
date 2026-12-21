import {
  Address,
  BASE_FEE,
  Contract,
  FeeBumpTransaction,
  Keypair,
  Networks,
  StrKey,
  Transaction,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";

export const ONE_USD_14 = 100_000_000_000_000n;
export const XLM_SAC_ID = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
export const PQ_CONTEXT = new TextEncoder().encode("pay4all:pq-guardian:v1");

const RPC_URL = process.env.STELLAR_RPC_URL || "https://soroban-testnet.stellar.org";
const NETWORK = Networks.TESTNET;

function server() {
  return new rpc.Server(RPC_URL, { allowHttp: RPC_URL.startsWith("http://") });
}

export function explorerTxUrl(hash: string) {
  return `https://stellar.expert/explorer/testnet/tx/${hash}`;
}

export function explorerContractUrl(id: string) {
  return `https://stellar.expert/explorer/testnet/contract/${id}`;
}

export function scAddress(value: string) {
  return new Address(value).toScVal();
}

export function scBool(value: boolean) {
  return xdr.ScVal.scvBool(value);
}

export function scBytes(value: Buffer | Uint8Array) {
  return xdr.ScVal.scvBytes(Buffer.from(value));
}

export function scI128(value: bigint | number | string) {
  return nativeToScVal(BigInt(value), { type: "i128" });
}

export function scString(value: string) {
  return nativeToScVal(value, { type: "string" });
}

export function scSymbol(value: string) {
  return nativeToScVal(value, { type: "symbol" });
}

export function scU32(value: number) {
  return nativeToScVal(value, { type: "u32" });
}

export function scU64(value: bigint | number | string) {
  return nativeToScVal(BigInt(value), { type: "u64" });
}

export function buildMuxedContractAddress(contractId: string, id: bigint | number) {
  const contractBytes = StrKey.decodeContract(contractId);
  const mux = Buffer.alloc(8);
  mux.writeBigUInt64BE(BigInt(id));
  const raw = Buffer.concat([Buffer.from(contractBytes), mux]);
  const strkey = StrKey.encodeMuxedContract(raw);
  return {
    strkey,
    scVal: new Address(strkey).toScVal(),
  };
}

export function buildPqFreezeMessage(contractId: string, nonce: bigint) {
  const nonceBytes = Buffer.alloc(8);
  nonceBytes.writeBigUInt64BE(nonce);
  return Buffer.concat([Buffer.from("FREEZE:"), Buffer.from(contractId), Buffer.from(":"), nonceBytes]);
}

export function buildPqRecoverMessage(contractId: string, nonce: bigint, newOwner: string) {
  const nonceBytes = Buffer.alloc(8);
  nonceBytes.writeBigUInt64BE(nonce);
  return Buffer.concat([
    Buffer.from("RECOVER:"),
    Buffer.from(contractId),
    Buffer.from(":"),
    nonceBytes,
    Buffer.from(":"),
    Buffer.from(newOwner),
  ]);
}

export function signPqMlDsa44(message: Buffer, secretHex: string) {
  const secret = Buffer.from(secretHex.replace(/^0x/i, ""), "hex");
  return Buffer.from(ml_dsa44.sign(new Uint8Array(message), new Uint8Array(secret), { context: PQ_CONTEXT }));
}

export async function fundWithFriendbot(publicKey: string) {
  const response = await fetch(`https://friendbot.stellar.org?addr=${encodeURIComponent(publicKey)}`);
  if (!response.ok) {
    throw new Error(`Friendbot could not fund ${publicKey}`);
  }
  return response.json();
}

async function loadAccount(publicKey: string) {
  try {
    return await server().getAccount(publicKey);
  } catch {
    return new (await import("@stellar/stellar-sdk")).Account(publicKey, "0");
  }
}

export async function simulateRead(input: {
  contractId: string;
  method: string;
  args?: xdr.ScVal[];
  sourcePublicKey: string;
}) {
  const account = await loadAccount(input.sourcePublicKey);
  const contract = new Contract(input.contractId);
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: NETWORK })
    .addOperation(contract.call(input.method, ...(input.args || [])))
    .setTimeout(30)
    .build();
  const sim = await server().simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(sim.error || `Could not read ${input.method}`);
  }
  const retval = sim.result?.retval;
  return retval ? scValToNative(retval) : null;
}

export async function invokeContract(input: {
  contractId: string;
  method: string;
  args?: xdr.ScVal[];
  signer: Keypair;
  sponsor?: Keypair;
}) {
  const source = input.sponsor || input.signer;
  const account = await server().getAccount(source.publicKey());
  const contract = new Contract(input.contractId);
  const built = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: NETWORK })
    .addOperation(contract.call(input.method, ...(input.args || [])))
    .setTimeout(60)
    .build();
  const sim = await server().simulateTransaction(built);
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(sim.error || `Could not submit ${input.method}`);
  }
  const assembled = rpc.assembleTransaction(built, sim).build();
  assembled.sign(input.signer);
  if (input.sponsor && input.sponsor.publicKey() !== input.signer.publicKey()) {
    assembled.sign(input.sponsor);
  }

  let toSend: Transaction | FeeBumpTransaction = assembled;
  let feeSponsored = false;
  if (input.sponsor) {
    const feeBump = TransactionBuilder.buildFeeBumpTransaction(
      input.sponsor,
      BASE_FEE,
      assembled,
      NETWORK
    );
    feeBump.sign(input.sponsor);
    toSend = feeBump;
    feeSponsored = true;
  }

  const sent = await server().sendTransaction(toSend);
  if (sent.status === "ERROR") {
    throw new Error("The Stellar network rejected this transaction.");
  }
  const hash = sent.hash;
  for (let i = 0; i < 20; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const got = await server().getTransaction(hash);
    if (got.status === "SUCCESS") {
      return {
        hash,
        feeSponsored,
        result: got.returnValue ? scValToNative(got.returnValue) : null,
      };
    }
    if (got.status === "FAILED") {
      throw new Error("The Stellar transaction failed.");
    }
  }
  throw new Error("Timed out waiting for the Stellar transaction.");
}
