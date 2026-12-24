import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { approve, post } from "./payments";
import { loadWorkspace } from "./session";
const encode = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
const bytes = (value: string) =>
  Uint8Array.from(atob(value.replaceAll("-", "+").replaceAll("_", "/")), (ch) => ch.charCodeAt(0));
const context = new TextEncoder().encode("Payllar recovery v1");
export async function backup(contract: string, phase: (s: string) => void) {
  const { publicKey, secretKey } = ml_dsa44.keygen();
  // Only the public key goes to the API. Save before the signature prompt so
  // the backup remains available even if the browser loses connectivity.
  const file = {
    version: 1,
    origin: location.origin,
    contract,
    credential: loadWorkspace()!.credentialIdHex,
    secret: encode(secretKey),
  };
  const url = URL.createObjectURL(new Blob([JSON.stringify(file)], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = "Payllar-" + contract.slice(0, 8) + "-recovery.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 8000);
  return approve({ kind: "Backup", publicKey: encode(publicKey) }, phase);
}
export async function recover(input: File, phase: (s: string) => void) {
  if (input.size > 12000) throw Error("Choose your Payllar recovery file.");
  const file = JSON.parse(await input.text());
  if (file.version !== 1 || file.origin !== location.origin || !file.secret)
    throw Error("Use the file created on this site.");
  const identity = { credential: file.credential, contract: file.contract };
  phase("Checking the recovery file…");
  const { message, pending } = await post("recovery/message", identity);
  if (!pending) {
    const signature = ml_dsa44.sign(bytes(message), bytes(file.secret), { context });
    await post("recovery/prepare", { ...identity, signature: encode(signature) });
  }
  phase("Confirming your new passkey on Stellar…");
  return post("recovery/finish", identity);
}
