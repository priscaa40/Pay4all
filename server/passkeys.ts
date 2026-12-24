import { randomBytes } from "node:crypto";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { findCredential, persistSessions, type Workspace } from "./workspaces.js";
import { state, type Ceremony } from "./request-state.js";

function prune() {
  for (const map of [state().logins, state().pending]) {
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
}

export function signIn(previous: string, workspace: string) {
  signOut(previous);
  const cookie = randomBytes(32).toString("hex");
  const credential = state().sessions.get(workspace)?.passkey?.credentialIdHex;
  if (!credential) throw new Error("Passkey missing.");
  state().logins.set(cookie, {
    workspace,
    credential,
    expires: Date.now() + 12 * 60 * 60_000,
  });
  return cookie;
}

export async function beginPasskey(cookie: string, origin: string, input: Partial<Ceremony>) {
  prune();
  const { action } = input;
  if (!action || !["register", "signin"].includes(action)) throw new Error("Invalid passkey action.");
  const name = String(input.name || "")
    .trim()
    .slice(0, 80);
  if (action === "register" && !name) throw new Error("Enter your business name.");
  const rpID = new URL(origin).hostname;
  const options =
    action === "register"
      ? await generateRegistrationOptions({
          rpName: "Payllar",
          rpID,
          timeout: 120_000,
          userName: name,
          userDisplayName: name,
          attestationType: "none",
          supportedAlgorithmIDs: [-7],
          authenticatorSelection: { residentKey: "required", userVerification: "required" },
        })
      : await generateAuthenticationOptions({
          rpID,
          timeout: 120_000,
          userVerification: "required",
        });
  state().pending.set(cookie, {
    action,
    origin,
    name,
    challenge: options.challenge,
    expires: Date.now() + 180_000,
  });
  return options;
}

export async function finishPasskey(
  cookie: string,
  origin: string,
  response: RegistrationResponseJSON | AuthenticationResponseJSON,
) {
  const request = state().pending.get(cookie);
  state().pending.delete(cookie);
  if (!request || request.expires <= Date.now() || request.origin !== origin)
    throw new Error("Expired sign-in.");
  const checks = {
    expectedOrigin: origin,
    expectedRPID: new URL(origin).hostname,
    expectedChallenge: request.challenge,
    requireUserVerification: true,
  };
  if (request.action === "register") {
    const result = await verifyRegistrationResponse({
      ...checks,
      response: response as RegistrationResponseJSON,
      supportedAlgorithmIDs: [-7],
    });
    if (!result.verified) throw new Error("Registration failed.");
    const { credential } = result.registrationInfo;
    const credentialIdHex = Buffer.from(credential.id, "base64url").toString("hex");
    if (findCredential(credentialIdHex)) throw new Error("Credential already enrolled.");
    const passkey: NonNullable<Workspace["passkey"]> = {
      credentialIdHex,
      publicKeyHex: Buffer.from(credential.publicKey).toString("hex"),
      format: "cose",
      counter: credential.counter,
      registeredAt: String(Math.floor(Date.now() / 1000)),
    };
    return { action: request.action, name: request.name, passkey } as const;
  }

  const id = Buffer.from(response.id, "base64url").toString("hex");
  if (request.action !== "signin") throw new Error("Invalid sign-in.");
  const record = findCredential(id);
  const key = record?.session.passkey;
  if (!record || !key || key.format !== "cose") throw new Error("Unknown passkey.");
  const publicKey = new Uint8Array(Buffer.from(key.publicKeyHex, "hex"));
  const result = await verifyAuthenticationResponse({
    ...checks,
    response: response as AuthenticationResponseJSON,
    credential: { id: response.id, publicKey, counter: key.counter },
  });
  if (!result.verified) throw new Error("Sign-in failed.");
  key.counter = result.authenticationInfo.newCounter;
  persistSessions();
  return { action: request.action, record, credentialIdHex: id } as const;
}
