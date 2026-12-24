import { Contract } from "@stellar/stellar-sdk";
import { generateKeyPairSync, sign } from "node:crypto";
import { balances, challenge, proof, sha, type V } from "../server/network.js";
import { scU64 } from "../server/stellar.js";

// Contract checks use in-memory P-256 keys. Browser passkey registration is a separate test.
export const origin = "http://localhost:5837";
export function testnetOwner() {
  const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const publicKey = pair.publicKey.export({ format: "der", type: "spki" }).subarray(-65);

  async function approval(contract: string, op: V) {
    const { nonce } = await balances(contract);
    const until = Math.floor(Date.now() / 1000) + 180;
    const client = Buffer.from(
      JSON.stringify({
        type: "webauthn.get",
        challenge: challenge(contract, nonce, until, op),
        origin,
        crossOrigin: false,
      }),
    );
    const auth = Buffer.concat([sha(new URL(origin).hostname), Buffer.from([5, 0, 0, 0, 0])]);
    const signature = sign("sha256", Buffer.concat([auth, sha(client)]), pair.privateKey);
    const p = proof({
      authenticatorData: auth.toString("base64url"),
      clientDataJSON: client.toString("base64url"),
      signature: signature.toString("base64url"),
    });
    return new Contract(contract).call("approve", op, scU64(until), p);
  }
  return { publicKey, approval };
}
