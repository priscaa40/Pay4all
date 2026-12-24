import { InputError } from "./network.js";
type Point = { source: string; usd: number; time: number };
export function median(points: Point[], now: number) {
  if (
    points.length !== 3 ||
    new Set(points.map((x) => x.source)).size !== 3 ||
    points.some(
      (x) =>
        !Number.isFinite(x.usd) ||
        x.usd <= 0 ||
        !Number.isFinite(x.time) ||
        x.time < now - 300 ||
        x.time > now + 30,
    )
  )
    throw new InputError("A price is missing or stale. Try again shortly or choose XLM.");
  const mid = points.map((x) => x.usd).sort((a, b) => a - b)[1];
  if (points.some((x) => Math.abs(x.usd - mid) > mid * 0.05))
    throw new InputError("The price sources disagree. Conversion is paused.");
  return mid;
}
async function json(url: string) {
  const r = await fetch(url, { signal: AbortSignal.timeout(6500), headers: { "user-agent": "Payllar/1.0" } });
  if (!r.ok) throw Error("No quote");
  return r.json() as Promise<any>;
}
let cache: { at: number; points: Point[]; fx: Record<string, number> } | undefined;
async function prices() {
  const now = Math.floor(Date.now() / 1000);
  if (cache && now - cache.at < 45) return cache;
  const [cb, kr, bs, fx] = await Promise.all([
    json("https://api.exchange.coinbase.com/products/XLM-USD/ticker"),
    json("https://api.kraken.com/0/public/Trades?pair=XLMUSD&count=1"),
    json("https://www.bitstamp.net/api/v2/ticker/xlmusd/"),
    json("https://api.frankfurter.dev/v2/rates?base=USD&quotes=GBP,EUR,NGN").catch(() => []),
  ]);
  const trade = kr.result.XXLMZUSD[0];
  const points = [
    { source: "Coinbase", usd: +cb.price, time: Date.parse(cb.time) / 1000 },
    { source: "Kraken", usd: +trade[0], time: +trade[2] },
    { source: "Bitstamp", usd: +bs.last, time: +bs.timestamp },
  ];
  median(points, now);
  const rates: Record<string, number> = { USD: 1 };
  for (const row of fx)
    if (
      row.base === "USD" &&
      ["GBP", "EUR", "NGN"].includes(row.quote) &&
      row.rate > 0 &&
      Math.abs(Date.parse(row.date) / 1000 - now) < 4 * 86400
    )
      rates[row.quote] = row.rate;
  cache = { at: now, points, fx: rates };
  return cache;
}
export async function quote(currency: string, local: string) {
  if (
    !["USD", "GBP", "EUR", "NGN"].includes(currency) ||
    !/^\d{1,8}(\.\d{1,2})?$/.test(local) ||
    Number(local) <= 0
  )
    throw new InputError("Enter a valid currency amount.");
  try {
    const { points, fx } = await prices();
    const price = median(points, Math.floor(Date.now() / 1000)) * fx[currency];
    if (!Number.isFinite(price) || price <= 0) throw Error("Missing rate");
    const n = Math.round((Number(local) * 1e7) / price);
    if (!Number.isSafeInteger(n) || n <= 0) throw new InputError("Enter a smaller amount.");
    return { currency, local, price, amount: String(n) };
  } catch (e) {
    if (e instanceof InputError) throw e;
    throw new InputError("A fresh rate is unavailable. Try again or choose XLM.");
  }
}

export async function displayRates() {
  const { points, fx, at } = await prices();
  const usd = median(points, Math.floor(Date.now() / 1000));
  return { at, rates: Object.fromEntries(Object.entries(fx).map(([unit, rate]) => [unit, usd * rate])) };
}
