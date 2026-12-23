import {
  startAuthentication,
  startRegistration,
  type PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/browser";
import { clearWorkspace, loadWorkspace } from "./session";
import type { WorkspaceSession } from "./types";

function merchantHeaders(input?: HeadersInit) {
  const headers = new Headers(input);
  const credential = loadWorkspace()?.credentialIdHex;
  if (credential) headers.set("x-pay4all-credential", credential);
  return headers;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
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
  if (!response.ok)
    throw new ApiError(data.error || "Something went wrong. Please try again.", response.status);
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
  link.download = "pay4all-transactions.csv";
  link.click();
  URL.revokeObjectURL(url);
}

type PasskeyAction = { action: "register"; name: string } | { action: "signin" };

export async function prepareSignIn(): Promise<PublicKeyCredentialRequestOptionsJSON> {
  return api("/api/passkey/options", { method: "POST", body: JSON.stringify({ action: "signin" }) });
}

type SignInOptions = { options?: PublicKeyCredentialRequestOptionsJSON; phone?: boolean };

export async function useDevicePasskey(input: PasskeyAction, prepared?: SignInOptions) {
  if (!window.isSecureContext || !window.PublicKeyCredential || !navigator.credentials) {
    throw new Error("Open Pay4All over HTTPS in a browser that supports passkeys.");
  }
  // On sign-in, let the click open the browser's passkey picker immediately.
  const optionsJSON =
    prepared?.options ??
    (await api("/api/passkey/options", {
      method: "POST",
      body: JSON.stringify(input),
    }));
  if (prepared?.phone) optionsJSON.hints = ["hybrid"];
  let response;
  try {
    response =
      input.action === "register"
        ? await startRegistration({ optionsJSON })
        : await startAuthentication({ optionsJSON });
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    if (name === "AbortError" || name === "NotAllowedError") {
      if (input.action === "signin") {
        throw new Error(
          "No passkey was selected. If no prompt appeared, try another browser, such as Chrome.",
        );
      }
      if (input.action === "register") {
        throw new Error(
          "Passkey setup didn’t finish. If no prompt appeared, try another browser, such as Chrome.",
        );
      }
    }
    if (name === "InvalidStateError")
      throw new Error("This passkey is already saved. Try signing in instead.");
    if (name === "SecurityError") throw new Error("Open Pay4All directly in your browser to use a passkey.");
    throw new Error("Couldn’t use that passkey. Try again or choose another device in the passkey prompt.");
  }
  const result = await api("/api/passkey/finish", { method: "POST", body: JSON.stringify({ response }) });
  return result;
}

export async function openWorkspace(name?: string, prepared?: SignInOptions): Promise<WorkspaceSession> {
  const result = await useDevicePasskey(name ? { action: "register", name } : { action: "signin" }, prepared);
  if (!result.credentialIdHex || !result.businessName)
    throw Error("Sign-in did not return a business account.");
  return { businessName: result.businessName, credentialIdHex: result.credentialIdHex };
}
