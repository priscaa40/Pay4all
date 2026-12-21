import { createHash, createPublicKey, verify as cryptoVerify } from "node:crypto";

function hexToBytes(hex: string): Buffer | null {
  const clean = String(hex || "").trim().replace(/^0x/i, "");
  if (!/^[0-9a-f]+$/i.test(clean) || clean.length % 2 !== 0) return null;
  return Buffer.from(clean, "hex");
}

function b64urlToBuffer(value: string): Buffer {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((value.length + 3) % 4);
  return Buffer.from(padded, "base64");
}

function bufferToB64url(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function uncompressedKeyFromStored(publicKeyHex: string): Buffer | null {
  const bytes = hexToBytes(publicKeyHex);
  if (!bytes) return null;
  if (bytes.length === 65 && bytes[0] === 0x04) return bytes;
  if (bytes.length > 65) {
    const tail = bytes.subarray(bytes.length - 65);
    if (tail[0] === 0x04) return Buffer.from(tail);
  }
  return null;
}

function spkiFromUncompressed(raw: Buffer) {
  const prefix = Buffer.from("3059301306072a8648ce3d020106082a8648ce3d030107034200", "hex");
  return createPublicKey({
    key: Buffer.concat([prefix, raw]),
    format: "der",
    type: "spki",
  });
}

export function verifyWebAuthnAssertion(input: {
  publicKeyHex: string;
  challengeHex: string;
  clientDataJSONHex: string;
  authenticatorDataHex: string;
  signatureHex: string;
  expectedOrigin?: string;
}): boolean {
  const rawKey = uncompressedKeyFromStored(input.publicKeyHex);
  const clientDataJSON = hexToBytes(input.clientDataJSONHex);
  const authenticatorData = hexToBytes(input.authenticatorDataHex);
  const signature = hexToBytes(input.signatureHex);
  const challenge = hexToBytes(input.challengeHex);
  if (!rawKey || !clientDataJSON || !authenticatorData || !signature || !challenge) return false;

  let clientData: { type?: string; challenge?: string; origin?: string };
  try {
    clientData = JSON.parse(clientDataJSON.toString("utf8"));
  } catch {
    return false;
  }
  if (clientData.type !== "webauthn.get") return false;
  if (clientData.challenge !== bufferToB64url(challenge)) return false;
  if (input.expectedOrigin && clientData.origin && clientData.origin !== input.expectedOrigin) {
    const local = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(clientData.origin);
    if (!local) return false;
  }

  const clientHash = createHash("sha256").update(clientDataJSON).digest();
  const signed = Buffer.concat([authenticatorData, clientHash]);
  try {
    return cryptoVerify(
      "sha256",
      signed,
      { key: spkiFromUncompressed(rawKey), dsaEncoding: "der" },
      signature
    );
  } catch {
    return false;
  }
}

export function decodeClientChallenge(clientDataJSONHex: string): string | null {
  const bytes = hexToBytes(clientDataJSONHex);
  if (!bytes) return null;
  try {
    const parsed = JSON.parse(bytes.toString("utf8"));
    if (!parsed?.challenge) return null;
    return b64urlToBuffer(String(parsed.challenge)).toString("hex");
  } catch {
    return null;
  }
}
