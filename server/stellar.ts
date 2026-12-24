import { Address, nativeToScVal, StrKey, xdr } from "@stellar/stellar-sdk";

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

export async function fundWithFriendbot(publicKey: string) {
  const response = await fetch(`https://friendbot.stellar.org?addr=${encodeURIComponent(publicKey)}`, {
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) {
    throw new Error(`Friendbot could not fund ${publicKey}`);
  }
  return response.json();
}
