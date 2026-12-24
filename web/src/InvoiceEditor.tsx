import { Equivalent } from "./Currency";
import { useState, useEffect } from "react";
import { unitsOf, type Customer, type Rule, type State, fmt, reason, post } from "./payments";
import { Steps } from "./Controls";
import { Distribution } from "./Splits";

export function CustomerForm({
  save,
  cancel,
}: {
  save: (fields: Record<string, FormDataEntryValue>) => void;
  cancel: () => void;
}) {
  return (
    <form
      className="customer-form"
      onSubmit={(e) => {
        e.preventDefault();
        save(Object.fromEntries(new FormData(e.currentTarget)));
      }}
    >
      <h2>Add customer</h2>
      <label>
        Customer name
        <input name="name" autoComplete="name" required maxLength={100} />
      </label>
      <div className="input-pair">
        <label>
          Email (optional)
          <input name="email" type="email" autoComplete="email" maxLength={254} />
        </label>
        <label>
          Phone (optional)
          <input name="phone" type="tel" autoComplete="tel" maxLength={32} />
        </label>
      </div>
      <div className="btn-row">
        <button type="button" className="btn" onClick={cancel}>
          Cancel
        </button>
        <button className="btn primary">Save customer</button>
      </div>
    </form>
  );
}

type Props = {
  data: State;
  initial: string;
  link: boolean;
  busy: string;
  cancel: () => void;
  createCustomer: (fields: Record<string, FormDataEntryValue>, done: (customer: Customer) => void) => void;
  issue: (input: Record<string, unknown>) => void;
};
export function InvoiceEditor({ data, initial, link, busy, cancel, createCustomer, issue }: Props) {
  const [id, choose] = useState(initial);
  const [adding, add] = useState(false);
  const [query, search] = useState("");
  const [expanded, expand] = useState(false);
  const [title, setTitle] = useState("");
  const [currency, setCurrency] = useState("XLM");
  const [amount, setAmount] = useState("");
  const [due, setDue] = useState("");
  const [note, setNote] = useState("");
  const [estimate, price] = useState<{ amount: string; local: string; currency: string }>();
  const [error, fail] = useState("");
  const [retry, refresh] = useState(0);
  const [custom, change] = useState<Rule[]>();
  const [review, showReview] = useState(false);
  const customer = data.customers.find((c) => c.id === id);
  const matches = data.customers.filter((c) =>
    [c.name, c.phone, c.email].join(" ").toLowerCase().includes(query.toLowerCase()),
  );
  const rules = custom ?? data.rules;
  const fiat = currency !== "XLM";
  const valid = Number(amount) > 0 && (fiat ? /^\d{1,8}(\.\d{1,2})?$/ : /^\d{1,8}(\.\d{1,7})?$/).test(amount);
  const current = estimate?.local === amount && estimate.currency === currency ? estimate : undefined;
  const shareOK = rules.every((r) => r.bps > 0);
  useEffect(() => {
    let active = true;
    price(undefined);
    fail("");
    if (!fiat || !valid) return;
    const timer = setTimeout(async () => {
      try {
        const result = await post("quote", { currency, local: amount });
        if (active) price(result);
      } catch (e) {
        if (active) fail(reason(e));
      }
    }, 350);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [amount, currency, valid, fiat, retry]);
  const name = link ? "payment link" : "invoice";
  const value = valid ? (fiat ? current?.amount : String(unitsOf(amount))) : undefined;
  const summary = (
    <>
      <div className="line">
        <h2>Payment split</h2>
        {!review && rules.length > 1 && (
          <button className="plain" type="button" onClick={() => change(custom ? undefined : data.rules)}>
            {custom ? "Use default split" : "Edit for this " + name}
          </button>
        )}
      </div>
      {custom && !review && (
        <div className="rule">
          {custom.slice(1).map((r, index) => (
            <div key={index} className="line">
              <span>{r.label}</span>
              <label className="percent">
                <input
                  type="number"
                  min="0.01"
                  max="99.99"
                  step="0.01"
                  required
                  aria-label={r.label + " percentage"}
                  value={r.bps / 100 || ""}
                  onChange={(e) => {
                    const next = custom.map((a, i) =>
                      i === index + 1 ? { ...a, bps: Math.round(Number(e.target.value) * 100) } : a,
                    );
                    next[0] = {
                      ...next[0],
                      bps: Math.max(0, 10000 - next.slice(1).reduce((t, v) => t + v.bps, 0)),
                    };
                    change(next);
                  }}
                />{" "}
                %
              </label>
            </div>
          ))}
        </div>
      )}
      {!shareOK && <p role="alert">Leave a positive share for each destination.</p>}
      <Distribution rules={rules} amount={value} reserves={data.reserves} />
      {rules.some(
        (r) => r.save && data.reserves.some((f) => f.id === r.reserveId && f.mode !== "continue"),
      ) && (
        <small>Shares are estimates. Once a goal is full, its share goes to your receiving address.</small>
      )}
      {fiat && (
        <small>
          Your customer pays in XLM. We calculate the equivalent of {amount || "the amount"} {currency} at
          checkout.
        </small>
      )}
    </>
  );
  if (adding)
    return (
      <section className="sheet glass focused compact">
        <CustomerForm
          cancel={() => add(false)}
          save={(fields) =>
            createCustomer(fields, (c) => {
              choose(c.id);
              search("");
              expand(false);
              add(false);
            })
          }
        />
      </section>
    );
  return (
    <section className="glass sheet compact editor">
      <div className="panel-heading">
        <h2>
          {review ? "Review " : "New "}
          {name}
        </h2>
        <button type="button" className="plain" onClick={cancel}>
          Cancel
        </button>
      </div>
      <Steps step={review ? (busy ? 2 : 1) : 0} />
      {review ? (
        <>
          <div className="editor-columns">
            <div className="stack">
              <span className="eyebrow">{link ? "Link title" : "Customer"}</span>
              <h2>{link ? title : customer?.name}</h2>
              <strong className="big">
                {amount} {currency}
              </strong>
              {!fiat && value && <Equivalent amount={value} />}
              {fiat && current && <small>Estimated value · {fmt(current.amount)}</small>}
              {due && <p>Due {due}</p>}
              {note && <p>{note}</p>}
            </div>
            <div className="stack">{summary}</div>
          </div>
          <div className="btn-row editor-actions">
            <button className="btn" type="button" onClick={() => showReview(false)}>
              Edit
            </button>
            <button
              type="button"
              className="btn primary"
              onClick={() =>
                issue({
                  kind: "Issue",
                  reusable: link,
                  customer: title,
                  customerId: id,
                  currency,
                  amount,
                  due,
                  note,
                  rules,
                })
              }
            >
              Authorize with passkey
            </button>
          </div>
        </>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (valid && (!fiat || current) && shareOK && (link ? title.trim() : customer)) showReview(true);
          }}
        >
          <div className="editor-columns">
            <div className="stack">
              {link ? (
                <label>
                  Link title
                  <input value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={100} />
                </label>
              ) : (
                <div
                  className="customer-picker"
                  onBlur={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget)) expand(false);
                  }}
                >
                  <div className="line">
                    <label htmlFor="customer-search">Customer</label>
                    <button type="button" className="plain" onClick={() => add(true)}>
                      + Add customer
                    </button>
                  </div>
                  <input
                    id="customer-search"
                    autoComplete="off"
                    placeholder="Search customers"
                    value={customer?.name ?? query}
                    onFocus={() => expand(true)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") expand(false);
                    }}
                    onChange={(e) => {
                      choose("");
                      search(e.target.value);
                      expand(true);
                    }}
                  />
                  {expanded && (
                    <div className="suggestions">
                      {matches.length === 0 && (
                        <small>
                          {query ? "No matching customer." : "Add your first customer to create an invoice."}
                        </small>
                      )}
                      {matches.map((c) => (
                        <button
                          type="button"
                          key={c.id}
                          onClick={() => {
                            choose(c.id);
                            expand(false);
                            search("");
                          }}
                        >
                          <b>{c.name}</b>
                          <small>{c.email || c.phone}</small>
                        </button>
                      ))}
                      <button type="button" className="plain" onClick={() => add(true)}>
                        + Add new customer
                      </button>
                      <button type="button" className="plain" onClick={() => expand(false)}>
                        Close
                      </button>
                    </div>
                  )}
                  {customer && <small>{customer.email || customer.phone}</small>}
                </div>
              )}
              <div className="input-pair price-pair">
                <label>
                  Amount ({currency})
                  <input
                    value={amount}
                    inputMode="decimal"
                    type="number"
                    required
                    min={fiat ? "0.01" : "0.0000001"}
                    step={fiat ? "0.01" : "0.0000001"}
                    onFocus={() => expand(false)}
                    onChange={(e) => setAmount(e.target.value)}
                  />
                </label>
                <label>
                  Currency
                  <select value={currency} onChange={(e) => setCurrency(e.target.value)}>
                    {["XLM", "USD", "GBP", "EUR", "NGN"].map((unit) => (
                      <option key={unit}>{unit}</option>
                    ))}
                  </select>
                </label>
              </div>
              {!fiat && value && <Equivalent amount={value} />}
              {fiat && valid && (
                <div aria-live="polite" className="estimate">
                  {error ? (
                    <span role="alert">
                      {error}{" "}
                      <button type="button" onClick={() => refresh(retry + 1)} className="plain">
                        Retry
                      </button>
                    </span>
                  ) : current ? (
                    "≈ " + fmt(current.amount)
                  ) : (
                    "Checking the exchange rate…"
                  )}
                </div>
              )}
              {!link && (
                <label>
                  Due date (optional)
                  <input type="date" value={due} onChange={(e) => setDue(e.target.value)} />
                </label>
              )}
              <label>
                Note (optional)
                <input maxLength={240} value={note} onChange={(e) => setNote(e.target.value)} />
              </label>
            </div>
            <div className="stack">{summary}</div>
          </div>
          <div className="btn-row editor-actions">
            <button
              className="btn primary"
              disabled={!valid || !shareOK || !!(fiat && !current) || !(link ? title.trim() : customer)}
            >
              Proceed
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
