import { randomBytes } from "node:crypto";

type Challenge = { bytes: Buffer; expires: number };
type Proof = { expires: number };

const challenges = new Map<string, Challenge>();
const proofs = new Map<string, Proof>();
const CHALLENGE_TTL_MS = 2 * 60 * 1000;
const PROOF_TTL_MS = 15 * 60 * 1000;

function prune(now = Date.now()) {
  for (const [id, challenge] of challenges) {
    if (challenge.expires < now) challenges.delete(id);
  }
  for (const [token, proof] of proofs) {
    if (proof.expires < now) proofs.delete(token);
  }
}

function hexToBytes(hex: string): Buffer | null {
  const clean = String(hex || "").trim().replace(/^0x/i, "");
  if (!/^[0-9a-f]+$/i.test(clean) || clean.length % 2 !== 0) return null;
  return Buffer.from(clean, "hex");
}

export function parseOwnerPublicKey(hex: string | undefined): Uint8Array | null {
  if (!hex) return null;
  const bytes = hexToBytes(hex);
  if (!bytes || bytes.length !== 65 || bytes[0] !== 0x04) return null;
  return new Uint8Array(bytes);
}

let cachedKey: CryptoKey | null = null;
let cachedHex = "";

export async function ownerVerifyKey(raw: Uint8Array | null): Promise<CryptoKey | null> {
  if (!raw) return null;
  const hex = Buffer.from(raw).toString("hex");
  if (cachedKey && cachedHex === hex) return cachedKey;
  const rawKey = new Uint8Array(raw);
  cachedKey = await crypto.subtle.importKey(
    "raw",
    rawKey,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"]
  );
  cachedHex = hex;
  return cachedKey;
}

export function issueChallenge(): { challengeId: string; challengeHex: string } {
  prune();
  const challengeId = randomBytes(16).toString("hex");
  const bytes = randomBytes(32);
  challenges.set(challengeId, { bytes, expires: Date.now() + CHALLENGE_TTL_MS });
  return { challengeId, challengeHex: bytes.toString("hex") };
}

export async function verifyOwnerSignature(input: {
  key: CryptoKey;
  challengeId: string;
  signatureHex: string;
}): Promise<string | null> {
  const challenge = challenges.get(input.challengeId);
  challenges.delete(input.challengeId);
  if (!challenge || challenge.expires < Date.now()) return null;
  const signature = hexToBytes(input.signatureHex);
  if (!signature || signature.length < 64 || signature.length > 80) return null;
  const ok = await crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    input.key,
    new Uint8Array(signature),
    new Uint8Array(challenge.bytes)
  );
  if (!ok) return null;
  prune();
  const token = randomBytes(32).toString("hex");
  proofs.set(token, { expires: Date.now() + PROOF_TTL_MS });
  return token;
}

export function issueProof(): string {
  prune();
  const token = randomBytes(32).toString("hex");
  proofs.set(token, { expires: Date.now() + PROOF_TTL_MS });
  return token;
}

export function consumeChallenge(challengeId: string): Buffer | null {
  const challenge = challenges.get(challengeId);
  challenges.delete(challengeId);
  if (!challenge || challenge.expires < Date.now()) return null;
  return challenge.bytes;
}

export function hasLiveProof(token: string | undefined): boolean {
  if (!token) return false;
  prune();
  const proof = proofs.get(token);
  if (!proof || proof.expires < Date.now()) {
    proofs.delete(token);
    return false;
  }
  return true;
}

export function revokeProof(token: string | undefined) {
  if (token) proofs.delete(token);
}
