import { startAuthentication, startRegistration, type PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/browser";
import { clearWorkspace, loadProof, loadWorkspace, saveProof } from "./session";
import type { RecurringPayout, WorkspaceSession } from "./types";

function merchantHeaders(input?: HeadersInit) {
  const headers = new Headers(input);
  const credential = loadWorkspace()?.credentialIdHex;
  if (credential) headers.set("x-pay4all-credential", credential);
  const proof = loadProof();
  if (proof) headers.set("x-pay4all-proof", proof);
  return headers;
}

export async function api(path: string, options: RequestInit = {}) {
  const headers = merchantHeaders(options.headers);
  if (options.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const response = await fetch(path, { ...options, headers, credentials: "include" });
  const data = await response.json().catch(() => ({}));
  if (path === "/api/state" && response.status === 401) {
    clearWorkspace();
    location.replace("/");
  }
  if (!response.ok) throw new Error(data.error || "Something went wrong. Please try again.");
  return data;
}

export async function downloadCsv() {
  const headers = merchantHeaders();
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

type PasskeyAction =
  | { action: "register"; name: string }
  | { action: "signin" | "freeze" }
  | { action: "payout"; payout: Pick<RecurringPayout, "id" | "amount" | "recipient"> };

export async function prepareSignIn(): Promise<PublicKeyCredentialRequestOptionsJSON> {
  return api("/api/passkey/options", { method: "POST", body: JSON.stringify({ action: "signin" }) });
}

type SignInOptions = { options?: PublicKeyCredentialRequestOptionsJSON; phone?: boolean };

export async function useDevicePasskey(input: PasskeyAction, prepared?: SignInOptions) {
  if (!window.isSecureContext || !window.PublicKeyCredential || !navigator.credentials) {
    throw new Error("Open Pay4All over HTTPS in a browser that supports passkeys.");
  }
  // On sign-in, let the click open the browser's passkey picker immediately.
  const optionsJSON = prepared?.options ?? await api("/api/passkey/options", {
    method: "POST", body: JSON.stringify(input),
  });
  if (prepared?.phone) optionsJSON.hints = ["hybrid"];
  let response;
  try {
    response = input.action === "register"
      ? await startRegistration({ optionsJSON })
      : await startAuthentication({ optionsJSON });
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    if (name === "AbortError" || name === "NotAllowedError") {
      if (input.action === "signin") {
        throw new Error("No passkey was selected. Choose the device or password manager where you saved it. New here? Create a workspace first.");
      }
      if (input.action === "register") {
        throw new Error("Your passkey wasn’t saved. Try again and choose where to save it, or select another device.");
      }
      throw new Error("The action wasn’t approved. Use the passkey for this workspace to try again.");
    }
    if (name === "InvalidStateError") throw new Error("This passkey is already saved. Try signing in instead.");
    if (name === "SecurityError") throw new Error("Open Pay4All directly in your browser to use a passkey.");
    throw new Error("Couldn’t use that passkey. Try again or choose another device in the passkey prompt.");
  }
  const result = await api("/api/passkey/finish", { method: "POST", body: JSON.stringify({ response }) });
  if (result.proof) saveProof(result.proof);
  return result;
}

export async function openWorkspace(name?: string, prepared?: SignInOptions): Promise<WorkspaceSession> {
  const result = await useDevicePasskey(name ? { action: "register", name } : { action: "signin" }, prepared);
  const businessName = result.businessName || "Pay4All";
  return {
    id: result.credentialIdHex, credentialIdHex: result.credentialIdHex,
    name: businessName, businessName, passkeyEnabled: true,
    setupComplete: Boolean(result.setupComplete),
    wallets: result.wallets || { main: "", tax: "", partner: "" },
    shares: result.shares || { main: 70, tax: 20, partner: 10 },
    createdAt: new Date().toISOString(),
  };
}
