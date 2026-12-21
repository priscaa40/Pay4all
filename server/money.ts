export const STROOPS = 10_000_000n;
export const PRICE_SCALE = 100_000_000_000_000n; // 1e14, SEP-40 style

export type Currency = "USD" | "GBP" | "EUR" | "NGN";

export const CURRENCIES: Currency[] = ["USD", "GBP", "EUR", "NGN"];

/** Units of local currency per 1 USD. */
export const FX_PER_USD: Record<Currency, number> = {
  USD: 1,
  GBP: 0.79,
  EUR: 0.92,
  NGN: 1600,
};

export const PRACTICE_FEED_USD = [0.182, 0.181, 0.183] as const;

export function isCurrency(value: unknown): value is Currency {
  return CURRENCIES.includes(String(value || "").toUpperCase() as Currency);
}

export function normalizeCurrency(value: unknown): Currency {
  const next = String(value || "USD").toUpperCase();
  return isCurrency(next) ? next : "USD";
}

export function usdToPrice14(usd: number): bigint {
  return BigInt(Math.round(usd * Number(PRICE_SCALE)));
}

export function price14ToUsd(price: bigint | string): number {
  const n = typeof price === "bigint" ? price : BigInt(String(price || "0"));
  return Number(n) / Number(PRICE_SCALE);
}

export function practiceFeedPrices14(): [bigint, bigint, bigint] {
  return [
    usdToPrice14(PRACTICE_FEED_USD[0]),
    usdToPrice14(PRACTICE_FEED_USD[1]),
    usdToPrice14(PRACTICE_FEED_USD[2]),
  ];
}

export function localToUsd(amount: number, currency: Currency): number {
  return amount / FX_PER_USD[currency];
}

export function usdToLocal(usd: number, currency: Currency): number {
  return usd * FX_PER_USD[currency];
}

export function xlmFromLocal(amount: number, currency: Currency, xlmUsd: number): number {
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  if (!Number.isFinite(xlmUsd) || xlmUsd <= 0) return 0;
  return localToUsd(amount, currency) / xlmUsd;
}

export function localFromXlm(xlm: number, currency: Currency, xlmUsd: number): number {
  if (!Number.isFinite(xlm) || !Number.isFinite(xlmUsd) || xlmUsd <= 0) return 0;
  return usdToLocal(xlm * xlmUsd, currency);
}

export function stroopsFromXlm(xlm: number): bigint {
  return BigInt(Math.round(xlm * Number(STROOPS)));
}

export function xlmFromStroops(stroops: bigint | string): number {
  const n = typeof stroops === "bigint" ? stroops : BigInt(String(stroops || "0"));
  return Number(n) / Number(STROOPS);
}

export function formatLocal(amount: number, currency: Currency): string {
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

export function quoteLocalToStroops(amount: number, currency: Currency, medianPrice14: bigint): bigint {
  const xlmUsd = price14ToUsd(medianPrice14);
  const xlm = xlmFromLocal(amount, currency, xlmUsd);
  return stroopsFromXlm(xlm);
}
