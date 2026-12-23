import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { api } from "./api";

const currencies = ["USD", "GBP", "EUR", "NGN"];
const preference = "payllar-display-currency";
type Rates = { at: number; rates: Record<string, number> };
const Exchange = createContext<{
  unit: string;
  choose: (unit: string) => void;
  rates?: Rates;
  error: boolean;
}>({ unit: "USD", choose: () => {}, error: false });

export function CurrencyProvider({ children }: { children: ReactNode }) {
  const [unit, setUnit] = useState(() => {
    const saved = localStorage.getItem(preference);
    return saved && currencies.includes(saved) ? saved : "USD";
  });
  const [rates, setRates] = useState<Rates>();
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    async function refresh() {
      if (document.hidden) return;
      try {
        const latest: Rates = await api("/api/rates");
        if (active) {
          setRates(latest);
          setError(false);
        }
      } catch {
        if (active) {
          setRates(undefined);
          setError(true);
        }
      }
    }
    void refresh();
    const timer = setInterval(refresh, 60000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      active = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);
  return (
    <Exchange.Provider
      value={{
        unit,
        choose: (u) => {
          localStorage.setItem(preference, u);
          setUnit(u);
        },
        rates,
        error,
      }}
    >
      {children}
    </Exchange.Provider>
  );
}

export function CurrencyPicker() {
  const { unit, choose } = useContext(Exchange);
  return (
    <select
      aria-label="Display currency"
      className="currency-select"
      value={unit}
      onChange={(e) => choose(e.target.value)}
    >
      {currencies.map((c) => (
        <option key={c}>{c}</option>
      ))}
    </select>
  );
}

export function Equivalent({ amount, primary = false }: { amount: string | bigint; primary?: boolean }) {
  const { unit, rates, error } = useContext(Exchange);
  const rate = rates?.rates[unit];
  if (!rate || !rates)
    return primary && (error || rates) ? <small className="equivalent">{unit} rate unavailable</small> : null;
  const value = (Number(amount) * rate) / 1e7;
  const pretty = (n: number) =>
    n.toLocaleString("en", { style: "currency", currency: unit, currencyDisplay: "narrowSymbol" });
  return (
    <small
      className="equivalent"
      title={"Current estimate · Rate checked " + new Date(rates.at * 1000).toLocaleTimeString()}
    >
      {value > 0 && value < 0.01 ? "<" + pretty(0.01) : "≈ " + pretty(value)} {unit}
    </small>
  );
}
