import { getApiSessionId, loadProof, saveProof } from "./session";

export class PasskeyError extends Error {
  code: "cancelled" | "unavailable" | "failed";
  constructor(message: string, code: "cancelled" | "unavailable" | "failed") {
    super(message);
    this.code = code;
  }
}

export async function api(path: string, options: RequestInit = {}) {
  const headers = new Headers(options.headers || {});
  headers.set("x-pay4all-session", getApiSessionId());
  const proof = loadProof();
  if (proof) headers.set("x-pay4all-proof", proof);
  if (options.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const response = await fetch(path, { ...options, headers, credentials: "include" });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Something went wrong. Please try again.");
  return data;
}

export async function downloadCsv() {
  const headers = new Headers();
  headers.set("x-pay4all-session", getApiSessionId());
  const proof = loadProof();
  if (proof) headers.set("x-pay4all-proof", proof);
  const response = await fetch("/api/export.csv", { headers, credentials: "include" });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || "Could not export the report.");
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "pay4all-tax-payment-report.csv";
  link.click();
  URL.revokeObjectURL(url);
}

export function toHex(buf: ArrayBuffer | Uint8Array): string {
  const arr = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  return Array.from(arr)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  const clean = hex.replace(/[^0-9a-f]/gi, "");
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function webAuthnAvailable(): boolean {
  return Boolean(window.PublicKeyCredential && navigator.credentials);
}

export async function platformPasskeyAvailable(): Promise<boolean> {
  if (!window.PublicKeyCredential || !navigator.credentials) return false;
  if (typeof PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable !== "function") {
    return false;
  }
  try {
    return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
  } catch {
    return false;
  }
}

function passkeyFailure(err: unknown): PasskeyError {
  const name = err && typeof err === "object" && "name" in err ? String((err as { name: string }).name) : "";
  if (name === "NotAllowedError" || name === "AbortError") {
    return new PasskeyError("Face ID or fingerprint was cancelled. Try again when you are ready.", "cancelled");
  }
  if (name === "NotSupportedError") {
    return new PasskeyError("This browser or device cannot use Face ID or fingerprint.", "unavailable");
  }
  if (name === "SecurityError") {
    return new PasskeyError("Face ID needs a secure browser address. Open Pay4All from a trusted https page and try again.", "failed");
  }
  return new PasskeyError("Face ID or fingerprint could not be confirmed. Try again.", "failed");
}

async function serverChallenge() {
  const data = await api("/api/passkey/challenge");
  if (!data?.challengeId || !data?.challengeHex) {
    throw new PasskeyError("Could not start Face ID or fingerprint. Try again.", "failed");
  }
  return data as { challengeId: string; challengeHex: string };
}

export async function createDevicePasskey(displayName: string) {
  if (!webAuthnAvailable()) {
    throw new PasskeyError("This browser or device cannot use Face ID or fingerprint.", "unavailable");
  }
  const challenge = await serverChallenge();
  let cred: PublicKeyCredential | null = null;
  try {
    cred = (await navigator.credentials.create({
      publicKey: {
        challenge: hexToBytes(challenge.challengeHex),
        rp: { name: "Pay4All" },
        user: {
          id: crypto.getRandomValues(new Uint8Array(16)),
          name: displayName || "Pay4All workspace",
          displayName: displayName || "Pay4All workspace",
        },
        pubKeyCredParams: [
          { alg: -7, type: "public-key" },
          { alg: -257, type: "public-key" },
        ],
        authenticatorSelection: {
          userVerification: "required",
          residentKey: "preferred",
        },
        timeout: 60000,
        attestation: "none",
      },
    })) as PublicKeyCredential | null;
  } catch (err) {
    throw passkeyFailure(err);
  }
  if (!cred) {
    throw new PasskeyError("Face ID or fingerprint was cancelled. Try again when you are ready.", "cancelled");
  }
  const resp = cred.response as AuthenticatorAttestationResponse;
  const spki = resp.getPublicKey?.();
  if (!spki) {
    throw new PasskeyError("This device did not return a Face ID key. Try again.", "failed");
  }
  const credentialIdHex = toHex(cred.rawId);
  const publicKeyHex = toHex(spki);
  await api("/api/passkey/register", {
    method: "POST",
    body: JSON.stringify({ credentialIdHex, publicKeyHex }),
  });
  return { credentialIdHex, publicKeyHex };
}

export async function verifyPasskey(credentialIdHex?: string) {
  if (!webAuthnAvailable()) {
    throw new PasskeyError("This browser or device cannot use Face ID or fingerprint.", "unavailable");
  }
  const challenge = await serverChallenge();
  let assertion: PublicKeyCredential | null = null;
  try {
    assertion = (await navigator.credentials.get({
      publicKey: {
        challenge: hexToBytes(challenge.challengeHex),
        allowCredentials: credentialIdHex
          ? [{ id: hexToBytes(credentialIdHex), type: "public-key" as const }]
          : undefined,
        timeout: 60000,
        userVerification: "required",
      },
    })) as PublicKeyCredential | null;
  } catch (err) {
    throw passkeyFailure(err);
  }
  if (!assertion) {
    throw new PasskeyError("Face ID or fingerprint was cancelled. Try again when you are ready.", "cancelled");
  }
  const resp = assertion.response as AuthenticatorAssertionResponse;
  const data = await api("/api/passkey/verify", {
    method: "POST",
    body: JSON.stringify({
      challengeId: challenge.challengeId,
      credentialIdHex: toHex(assertion.rawId),
      clientDataJSONHex: toHex(resp.clientDataJSON),
      authenticatorDataHex: toHex(resp.authenticatorData),
      signatureHex: toHex(resp.signature),
    }),
  });
  if (!data?.proof) {
    throw new PasskeyError("Face ID or fingerprint could not be confirmed. Try again.", "failed");
  }
  saveProof(data.proof);
  return data.proof as string;
}
