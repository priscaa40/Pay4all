import { useState } from "react";
import { fmtXlm, xlmNumber } from "./money";
import { IconFace, IconInvoice, IconShield } from "./icons";
import type { AppState, Invoice, ViewId } from "./types";

function InvoiceList({ invoices, open }: { invoices: Invoice[]; open: (item: Invoice) => void }) {
  return <div className="compact-list">{invoices.map(inv => (
    <button key={inv.id} onClick={() => open(inv)}>
      <span className="monogram">{inv.customer[0]?.toUpperCase()}</span>
      <span>{inv.customer}<small>#{inv.id} · {inv.memo_note || "Invoice"}</small></span>
      <span>{fmtXlm(inv.amount)}<small>{inv.status === "voided" ? "Cancelled" : inv.status === "refunded" ? "Refunded" : inv.paid ? "Paid" : "Pending"}</small></span>
    </button>
  ))}</div>;
}

export function Customers({ invoices, query, open, create }: {
  invoices: Invoice[]; query: string; open: (inv: Invoice) => void; create: (name: string) => void;
}) {
  const [selected, setSelected] = useState("");
  const groups = new Map<string, Invoice[]>();
  for (const inv of invoices.slice().reverse()) {
    const key = inv.customer.trim().toLowerCase();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(inv);
  }
  const matches = [...groups.entries()].filter(([key]) => key.includes(query.trim().toLowerCase()));
  const current = groups.get(selected);
  if (current) return <section className="inset account-detail">
    <button className="text-link" onClick={() => setSelected("")}>← All customers</button>
    <div className="panel-heading"><h2>{current[0].customer}</h2>
      <button className="btn primary" onClick={() => create(current[0].customer)}>New invoice</button>
    </div>
    <InvoiceList invoices={current} open={open}/>
  </section>;
  return <section className="inset">
    {!matches.length && <p className="lede">{groups.size ? "No customers match your search." : "Customers appear here when you create their first invoice."}</p>}
    <div className="compact-list">{matches.map(([key, rows]) => {
      const paid = rows.filter(r => r.paid && r.status !== "refunded");
      const total = paid.reduce((sum, row) => sum + xlmNumber(row.amount), 0);
      return <button key={key} onClick={() => setSelected(key)}>
        <span className="monogram">{rows[0].customer[0]?.toUpperCase()}</span>
        <span>{rows[0].customer}<small>{rows.length} {rows.length === 1 ? "invoice" : "invoices"}</small></span>
        <span>{total.toLocaleString("en", { maximumFractionDigits: 2 })} XLM<small>Received</small></span>
      </button>;
    })}</div>
  </section>;
}

export function Wallets({ state, details, edit, copy }: {
  state: AppState; details?: boolean; edit: () => void; copy: (address: string, note: string) => void;
}) {
  const names = ["Business", "Tax", "Partner"];
  const shares = ["MAIN", "TAX", "PARTNER"].map(label => (state.splitRules.find(rule => rule.label === label)?.bps ?? 0) / 100);
  return <section className="inset wallet-panel">
    <div className="panel-heading"><h2>{details ? "Incoming payments" : "Wallets & splits"}</h2>
      <button className="text-link" onClick={edit}>{details ? "Edit shares" : "Manage"} →</button>
    </div>
    <div className="pay-strip" aria-hidden="true" style={{ gridTemplateColumns: shares.map(p => p + "fr").join(" ") }}><i/><i/><i/></div>
    {names.map((name, i) => {
      const wallet = ["main", "tax", "partner"][i];
      const address = state.accounts[wallet + "Wallet"];
      return <div className="share-line" key={wallet}>
        <span><i/>{name} <small>· {shares[i]}%</small>
          {details && address && <code className="mono">{address}</code>}
        </span>
        <span>{fmtXlm(state.balances[wallet])}
          {details && address && <button className="text-link" onClick={() => copy(address, name + " wallet copied.")}>Copy address</button>}
        </span>
      </div>;
    })}
    {details && <div className="share-line"><span>Payout vault</span><span>{fmtXlm(state.balances.vault || state.balances.routerReserve)}</span></div>}
  </section>;
}

export function Overview({ state, go, open, draft, blank, copy }: {
  state: AppState; go: (view: ViewId) => void; open: (inv: Invoice) => void;
  draft: () => void; blank: () => void; copy: (address: string, note: string) => void;
}) {
  const first = state.mode === "sandbox" && !state.invoices.length && !state.recurring.length && !state.paymentLinks?.length;
  const pending = state.invoices.filter(inv => !inv.paid && inv.status !== "voided" && inv.status !== "refunded").length;
  const active = state.recurring.filter(row => row.active).length;
  return <>
    {first ? <section className="inset welcome-invoice">
      <h2>Send your first invoice</h2>
      <p>Start with a draft for $120. You can change the customer, amount and payment split before you create it.</p>
      <div className="btn-row">
        <button className="btn primary" onClick={draft}><IconInvoice size={17}/> Review draft invoice →</button>
        <button className="text-link" onClick={blank}>Start from scratch</button>
      </div>
    </section> : <section className="inset overview-totals">
      <div><small>Received</small><strong>{fmtXlm(state.status.total_settled_volume)}</strong></div>
      <button onClick={() => go("invoices")}>{pending} pending {pending === 1 ? "invoice" : "invoices"} →</button>
      <button onClick={() => go("payouts")}>{active} active {active === 1 ? "payout" : "payouts"} →</button>
    </section>}
    <div className="home-layout">
      {state.invoices.length ? <section className="inset">
        <div className="panel-heading"><h2>Recent invoices</h2>
          <button className="text-link" onClick={() => go("invoices")}>View all →</button></div>
        <InvoiceList invoices={state.invoices.slice(-5).reverse()} open={open}/>
      </section> : <section className="inset getting-started">
        <h2>Getting started</h2>
        <div><IconFace/><span>Sign in with your passkey<small>Use it each time you return to this workspace.</small></span></div>
        <button onClick={() => go("wallets")}><IconInvoice/>Review your payment split <span>→</span></button>
        <button onClick={() => go("safety")}><IconShield/>Review recovery options <span>→</span></button>
      </section>}
      <Wallets state={state} edit={() => go("wallets")} copy={copy}/>
    </div>
    {!first && !!state.activity?.length && <section className="inset"><h2>Recent activity</h2>
      {state.activity.slice(0, 6).map(item => <div className="activity-row" key={item.id}>
        <strong>{item.title}</strong><span>{item.detail}</span>
      </div>)}
    </section>}
  </>;
}
