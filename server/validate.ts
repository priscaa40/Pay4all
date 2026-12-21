import { StrKey } from "@stellar/stellar-sdk";
import { isCurrency, type Currency } from "./money.js";

export function isStellarAddress(value: string): boolean {
  try {
    return StrKey.isValidEd25519PublicKey(String(value || "").trim());
  } catch {
    return false;
  }
}

export function clip(value: unknown, max: number, fallback = ""): string {
  const text = String(value ?? fallback).trim() || fallback;
  return text.slice(0, max);
}

export function parsePositiveNumber(value: unknown, label: string, min: number, max: number): number {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < min || amount > max) {
    throw new Error(`Enter ${label} between ${min} and ${max}.`);
  }
  return amount;
}

export function parseLocalAmount(value: unknown, currency: Currency): number {
  const max = currency === "NGN" ? 20_000_000 : 50_000;
  return parsePositiveNumber(value, `an amount in ${currency}`, 0.01, max);
}

export function parseSharePercents(shares: { main?: unknown; tax?: unknown; partner?: unknown }) {
  const main = Number(shares.main);
  const tax = Number(shares.tax);
  const partner = Number(shares.partner);
  if (![main, tax, partner].every((n) => Number.isInteger(n))) {
    throw new Error("Each share must be a whole number.");
  }
  if (main <= 0 || tax <= 0 || partner <= 0) {
    throw new Error("Business, tax, and partner shares must each be greater than 0.");
  }
  if (main + tax + partner !== 100) {
    throw new Error("Business, tax, and partner shares must add up to exactly 100%.");
  }
  return { main, tax, partner };
}

export function parseShareBps(rules: { bps: number }[]) {
  if (rules.length !== 3) throw new Error("Set the business, tax, and partner shares.");
  const percents = rules.map((rule) => {
    if (!Number.isInteger(rule.bps) || rule.bps <= 0 || rule.bps >= 10_000) {
      throw new Error("Each share must be greater than 0 and less than 100%.");
    }
    if (rule.bps % 100 !== 0) {
      throw new Error("Each share must be a whole number.");
    }
    return rule.bps / 100;
  });
  return parseSharePercents({ main: percents[0], tax: percents[1], partner: percents[2] });
}

export function assertUniqueWallets(wallets: { main: string; tax: string; partner: string }) {
  const values = [wallets.main, wallets.tax, wallets.partner].map((v) => v.trim());
  if (values.some((v) => !isStellarAddress(v))) {
    throw new Error("Enter valid Stellar wallet addresses for business, tax, and partner.");
  }
  if (new Set(values).size !== 3) {
    throw new Error("Business, tax, and partner wallets must be different addresses.");
  }
}

export function parseCurrency(value: unknown): Currency {
  const next = String(value || "USD").toUpperCase();
  if (!isCurrency(next)) throw new Error("Choose USD, GBP, EUR, or NGN.");
  return next;
}

export function parseDueDate(value: unknown): string | undefined {
  const raw = String(value || "").trim();
  if (!raw) return undefined;
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) throw new Error("Enter a valid due date.");
  return date.toISOString();
}

export function recoveryKeysMatch(saved: string, entered: string): boolean {
  const a = String(saved || "").replace(/\s+/g, "").toUpperCase();
  const b = String(entered || "").replace(/\s+/g, "").toUpperCase();
  return Boolean(a) && a === b;
}
