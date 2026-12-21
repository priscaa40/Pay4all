// @ts-expect-error Cursor identity helper ships as JavaScript without a declaration file.
import { getIdentity } from "../cursor/identity.js";

export type ViewerIdentity = {
  verified?: boolean;
  kind?: string;
  email?: string;
  emailVerified?: boolean;
  userId?: number;
};

function configuredOwnerEmail(): string {
  return String(process.env.PAY4ALL_OWNER_EMAIL || "").trim().toLowerCase();
}

function configuredOwnerUserId(): string {
  return String(process.env.PAY4ALL_OWNER_USER_ID || "").trim();
}

export function ownerIdentityConfigured(): boolean {
  return Boolean(configuredOwnerEmail() || configuredOwnerUserId());
}

export function identityIsConfiguredOwner(identity: ViewerIdentity | null | undefined): boolean {
  if (!identity?.verified) return false;
  if (identity.kind && identity.kind !== "person") return false;
  const ownerEmail = configuredOwnerEmail();
  const ownerUserId = configuredOwnerUserId();
  if (!ownerEmail && !ownerUserId) return false;

  const email = String(identity.email || "").trim().toLowerCase();
  const emailMatches = Boolean(ownerEmail && identity.emailVerified && email && email === ownerEmail);
  const userIdMatches = Boolean(ownerUserId && identity.userId && String(identity.userId) === ownerUserId);
  return emailMatches || userIdMatches;
}

export async function requestIsConfiguredOwner(req: unknown): Promise<boolean> {
  if (!ownerIdentityConfigured()) return false;
  const identity = (await getIdentity(req)) as ViewerIdentity;
  return identityIsConfiguredOwner(identity);
}
