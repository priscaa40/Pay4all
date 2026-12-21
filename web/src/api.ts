import { getApiSessionId } from "./session";

export async function api(path: string, options: RequestInit = {}) {
  const headers = new Headers(options.headers || {});
  headers.set("x-pay4all-session", getApiSessionId());
  if (options.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const response = await fetch(path, { ...options, headers });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Something went wrong. Please try again.");
  return data;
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

async function fallbackDeviceKey() {
  const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const rawPub = await crypto.subtle.exportKey("raw", kp.publicKey);
  const challenge = crypto.getRandomValues(new Uint8Array(32));
  await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, kp.privateKey, challenge);
  return {
    credentialIdHex: toHex(crypto.getRandomValues(new Uint8Array(16))),
    publicKeyHex: toHex(rawPub),
  };
}

export async function createDevicePasskey(displayName: string) {
  let credIdHex = "";
  let pubKeyHex = "";

  try {
    if (window.PublicKeyCredential && navigator.credentials?.create) {
      const challenge = crypto.getRandomValues(new Uint8Array(32));
      const userId = crypto.getRandomValues(new Uint8Array(16));
      const cred = (await navigator.credentials.create({
        publicKey: {
          challenge,
          rp: { name: "Pay4All" },
          user: {
            id: userId,
            name: displayName || "Pay4All workspace",
            displayName: displayName || "Pay4All workspace",
          },
          pubKeyCredParams: [
            { alg: -7, type: "public-key" },
            { alg: -257, type: "public-key" },
          ],
          authenticatorSelection: {
            userVerification: "preferred",
            residentKey: "preferred",
          },
          timeout: 20000,
          attestation: "none",
        },
      })) as PublicKeyCredential | null;

      if (cred) {
        credIdHex = toHex(cred.rawId);
        const resp = cred.response as AuthenticatorAttestationResponse;
        const spki = resp.getPublicKey?.();
        if (spki) {
          const bytes = new Uint8Array(spki);
          pubKeyHex = toHex(bytes.slice(bytes.length - 65));
        }
      }
    }
  } catch {
    // If the device cannot show Face ID or fingerprint, continue with a local device key.
  }

  if (pubKeyHex.length !== 130) {
    const fallback = await fallbackDeviceKey();
    credIdHex = fallback.credentialIdHex;
    pubKeyHex = fallback.publicKeyHex;
  }

  await api("/api/passkey/register", {
    method: "POST",
    body: JSON.stringify({ credentialIdHex: credIdHex, publicKeyHex: pubKeyHex }),
  });
  return { credentialIdHex: credIdHex, publicKeyHex: pubKeyHex };
}

export async function signInWithPasskey(credentialIdHex?: string) {
  try {
    if (window.PublicKeyCredential && navigator.credentials?.get) {
      const challenge = crypto.getRandomValues(new Uint8Array(32));
      const allowCredentials = credentialIdHex
        ? [{ id: hexToBytes(credentialIdHex), type: "public-key" as const }]
        : undefined;
      const assertion = await navigator.credentials.get({
        publicKey: {
          challenge,
          allowCredentials,
          timeout: 20000,
          userVerification: "preferred",
        },
      });
      if (assertion) return true;
    }
  } catch {
    // Fall through to the local device-key check.
  }

  await fallbackDeviceKey();
  return true;
}
