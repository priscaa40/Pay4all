import { randomBytes } from "node:crypto";
import {
  generateAuthenticationOptions, generateRegistrationOptions,
  verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticationResponseJSON, type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { isoCBOR } from "@simplewebauthn/server/helpers";
import { findCredential, persistSessions, type SandboxSession } from "./sandbox.js";
import { uncompressedKeyFromStored } from "./webauthn.js";
import { state, type Ceremony } from "./request-state.js";

function prune() {
  for (const map of [state().logins, state().pending, state().approvals]) {
    for (const [key, value] of map) if (value.expires <= Date.now()) map.delete(key);
  }
}

export function signedInWorkspace(cookie: string) {
  const login = state().logins.get(cookie);
  return login && login.expires > Date.now() ? login.workspace : null;
}

export function signOut(cookie: string) {
  state().logins.delete(cookie);
  state().pending.delete(cookie);
  state().approvals.delete(cookie);
}

export function signIn(previous: string, workspace: string) {
  signOut(previous);
  const cookie = randomBytes(32).toString("hex");
  state().logins.set(cookie, { workspace, expires: Date.now() + 12 * 60 * 60_000 });
  return cookie;
}

export function payoutTarget(row: { id: string; amount: string; recipient: string }) {
  return JSON.stringify(["payout", String(row.id), String(row.amount), String(row.recipient)]);
}

export function consumeApproval(cookie: string, target: string) {
  const approval = state().approvals.get(cookie);
  state().approvals.delete(cookie);
  return Boolean(approval && approval.expires > Date.now() && approval.target === target);
}

export async function beginPasskey(
  cookie: string, origin: string, input: Partial<Ceremony> & { payout?: Parameters<typeof payoutTarget>[0] },
  currentKey?: string,
) {
  prune();
  const { action } = input;
  if (!action || !["register", "signin", "payout", "freeze"].includes(action)) throw new Error("Invalid passkey action.");
  if (action === "payout" && !input.payout) throw new Error("Select a payout.");
  const name = String(input.name || "").trim().slice(0, 80);
  if (action === "register" && !name) throw new Error("Enter your business name.");
  const rpID = new URL(origin).hostname;
  const target = action === "payout" ? payoutTarget(input.payout!) : action;
  const options = action === "register"
    ? await generateRegistrationOptions({
        rpName: "Pay4All", rpID, timeout: 120_000, userName: name, userDisplayName: name,
        attestationType: "none", supportedAlgorithmIDs: [-7],
        authenticatorSelection: { residentKey: "required", userVerification: "required" },
      })
    : await generateAuthenticationOptions({
        rpID, timeout: 120_000, userVerification: "required",
        allowCredentials: currentKey ? [{ id: Buffer.from(currentKey, "hex").toString("base64url") }] : undefined,
      });
  state().approvals.delete(cookie);
  state().pending.set(cookie, { action, origin, name, target, challenge: options.challenge, expires: Date.now() + 180_000 });
  return options;
}

// Older workspaces and the configured live owner use P-256 SPKI or uncompressed keys.
function coseFromP256(hex: string) {
  const raw = uncompressedKeyFromStored(hex);
  if (!raw) throw new Error("Invalid P-256 public key.");
  return isoCBOR.encode(new Map<number, number | Uint8Array>([
    [1, 2], [3, -7], [-1, 1], [-2, raw.subarray(1, 33)], [-3, raw.subarray(33)],
  ]));
}

export async function finishPasskey(
  cookie: string, origin: string, response: RegistrationResponseJSON | AuthenticationResponseJSON,
  ownerKey?: string,
) {
  const request = state().pending.get(cookie);
  state().pending.delete(cookie);
  if (!request || request.expires <= Date.now() || request.origin !== origin) throw new Error("Expired sign-in.");
  const checks = {
    expectedOrigin: origin, expectedRPID: new URL(origin).hostname,
    expectedChallenge: request.challenge, requireUserVerification: true,
  };
  if (request.action === "register") {
    if (ownerKey) throw new Error("Owner sign-in required.");
    const result = await verifyRegistrationResponse({
      ...checks, response: response as RegistrationResponseJSON, supportedAlgorithmIDs: [-7],
    });
    if (!result.verified) throw new Error("Registration failed.");
    const { credential } = result.registrationInfo;
    const credentialIdHex = Buffer.from(credential.id, "base64url").toString("hex");
    if (findCredential(credentialIdHex)) throw new Error("Credential already enrolled.");
    const passkey: NonNullable<SandboxSession["passkey"]> = {
      credentialIdHex, publicKeyHex: Buffer.from(credential.publicKey).toString("hex"), format: "cose",
      counter: credential.counter, registeredAt: String(Math.floor(Date.now() / 1000)),
    };
    return { action: request.action, name: request.name, passkey } as const;
  }

  const id = Buffer.from(response.id, "base64url").toString("hex");
  const record = ownerKey ? undefined : findCredential(id);
  const key = record?.session.passkey;
  if (!ownerKey && (!record || !key)) throw new Error("Unknown passkey.");
  const publicKey = key?.format === "cose"
    ? new Uint8Array(Buffer.from(key.publicKeyHex, "hex"))
    : coseFromP256(ownerKey || key!.publicKeyHex);
  const result = await verifyAuthenticationResponse({
    ...checks, response: response as AuthenticationResponseJSON,
    credential: { id: response.id, publicKey, counter: key?.counter ?? 0 },
  });
  if (!result.verified) throw new Error("Sign-in failed.");
  if (key) {
    key.counter = result.authenticationInfo.newCounter;
    persistSessions();
  }
  if (request.action !== "signin") {
    if (!ownerKey && signedInWorkspace(cookie) !== record?.id) throw new Error("Wrong workspace.");
    state().approvals.set(cookie, { target: request.target, expires: Date.now() + 60_000 });
  }
  return { action: request.action, record, credentialIdHex: id } as const;
}
