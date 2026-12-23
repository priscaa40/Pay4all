import { createPrivateKey, generateKeyPairSync, sign } from "node:crypto";
import { network, record, sha, vector } from "./network.js";
import { scAddress, scBytes, scI128, scSymbol, scU64 } from "./stellar.js";

// This key attests to a conversion for one invoice. It is never an account
// signer, a wallet credential or a substitute for the payer's authorization.
export function rateAuthority() {
  const pair = generateKeyPairSync("ed25519");
  return {
    publicKey: pair.publicKey.export({ type: "spki", format: "der" }).subarray(-32),
    secret: pair.privateKey.export({ type: "pkcs8", format: "der" }).toString("base64"),
  };
}
export const minorUnits = (value: string) => {
  const [whole, part = ""] = value.split(".");
  return String(BigInt(whole) * 100n + BigInt(part.padEnd(2, "0")));
};
export function settlement(
  contract: string,
  id: string,
  payer: string,
  amount: string,
  until: number,
  fiat?: { currency: string; local: string; secret: string },
) {
  const signature = fiat
    ? sign(
        null,
        vector(
          scBytes(sha(network)),
          scAddress(contract),
          scU64(id),
          scSymbol(fiat.currency),
          scI128(minorUnits(fiat.local)),
          scAddress(payer),
          scI128(amount),
          scU64(until),
        ).toXDR(),
        createPrivateKey({ key: Buffer.from(fiat.secret, "base64"), format: "der", type: "pkcs8" }),
      )
    : Buffer.alloc(64);
  return record({ amount: scI128(amount), until: scU64(until), signature: scBytes(signature) });
}
