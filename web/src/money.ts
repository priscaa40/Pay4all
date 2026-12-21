import type { Currency } from "./types";

export const FX_PER_USD: Record<Currency, number> = {
  USD: 1,
  GBP: 0.79,
  EUR: 0.92,
  NGN: 1600,
};

export function price14ToUsd(price?: string): number {
  return Number(price || 0) / 1e14;
}

export function fmtXlm(stroops?: string) {
  const n = Number(stroops || 0) / 1e7;
  return `${n.toLocaleString(undefined, { maximumFractionDigits: 2 })} XLM`;
}

export function xlmNumber(stroops?: string) {
  return Number(stroops || 0) / 1e7;
}

export function fmtLocal(amount: number, currency: Currency) {
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency,
      maximumFractionDigits: currency === "NGN" ? 0 : 2,
    }).format(amount);
  } catch {
    return `${amount.toFixed(2)} ${currency}`;
  }
}

export function localFromXlm(stroops: string | undefined, currency: Currency, xlmUsd: number) {
  return xlmNumber(stroops) * xlmUsd * FX_PER_USD[currency];
}

export function invoiceMoney(invoice: { amount: string; currency?: Currency; localAmount?: string }, xlmUsd: number) {
  const currency = invoice.currency || "USD";
  const local = invoice.localAmount ? Number(invoice.localAmount) : localFromXlm(invoice.amount, currency, xlmUsd);
  return {
    currency,
    localLabel: fmtLocal(local, currency),
    xlmLabel: fmtXlm(invoice.amount),
  };
}

export function deltaLabel(stroops?: string) {
  const n = Number(stroops || 0) / 1e7;
  if (!n) return "";
  const sign = n > 0 ? "+" : "−";
  return `${sign}${Math.abs(n).toLocaleString(undefined, { maximumFractionDigits: 2 })} XLM`;
}
