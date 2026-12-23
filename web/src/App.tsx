import { useEffect, useState } from "react";
import { api, downloadCsv } from "./api";
import { clearWorkspace, loadWorkspace, saveWorkspace } from "./session";
import { parsePath } from "./routes";
import { Welcome, Wordmark } from "./Welcome";
import { IconHome, IconInvoice, IconCustomers, IconWallet, IconRepeat } from "./icons";
import { Checkout } from "./Checkout";
import { Distribution, Splits } from "./Splits";
import { QrCode } from "./QrCode";
import {
  approve,
  post,
  walletTx,
  fmt,
  raw,
  explorer,
  short,
  reason,
  type State,
  type Inv,
  type Schedule,
  type Entry,
  type Rule,
} from "./payments";
import type { WorkspaceSession } from "./types";
import "./live.css";
const views = [
  ["home", "Overview", IconHome],
  ["invoices", "Invoices", IconInvoice],
  ["customers", "Customers", IconCustomers],
  ["wallets", "Wallets & splits", IconWallet],
  ["reserve", "Reserve", IconRepeat],
] as const;
const labels: Record<string, string> = {
  Payment: "Received",
  Split: "Split updated",
  Issue: "Invoice created",
  Save: "Added",
  Deposit: "Added",
  Send: "Sent",
  Transfer: "Sent",
  Withdraw: "Transferred",
  Run: "Sent",
  Schedule: "Scheduled",
  Cancel: "Cancelled",
  Resume: "Resumed",
  Pause: "Paused",
  Void: "Voided",
  Freeze: "Frozen",
  Unfreeze: "Unfrozen",
  Limit: "Limit updated",
  Backup: "Recovery enabled",
  Created: "Workspace created",
  Fund: "Test funds added",
  Recover: "Recovered",
};
const sum = (items: Entry[]) => items.reduce((a, x) => a + BigInt(x.amount || 0), 0n);
const date = (d: Date) => new Date(d.valueOf() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
function Activity({ items }: { items: Entry[] }) {
  return (
    <div className="activity">
      {items.length === 0 && <p>Transactions will appear here.</p>}
      {items.map((x) => (
        <a className="line" key={x.hash} href={explorer(x.hash)} target="_blank" rel="noreferrer">
          <span>
            {labels[x.kind] || x.kind}
            <small>
              {new Date(x.at).toLocaleDateString()}{" "}
              {x.kind === "Withdraw" ? "· To Business" : x.target ? "· " + short(x.target) : ""}
            </small>
          </span>
          <b>{x.amount && fmt(x.amount)} ↗</b>
        </a>
      ))}
    </div>
  );
}
export default function App() {
  const route = parsePath(location.pathname);
  if (route.name === "pay") return <Checkout token={route.token} />;
  return <Dashboard />;
}
function Dashboard() {
  const route = parsePath(location.pathname);
  const [workspace, open] = useState<WorkspaceSession | null>(loadWorkspace);
  const [view, select] = useState<string>(
    route.name === "app" ? route.view : route.name === "setup" ? "home" : "landing",
  );
  const [data, set] = useState<State>();
  const [busy, phase] = useState("");
  const [error, fail] = useState("");
  const [msg, tell] = useState("");
  const [menu, popup] = useState(false);
  const [panel, show] = useState("");
  const [selected, pick] = useState("");
  const [customer, client] = useState("");
  const [search, filter] = useState("");
  const [editing, edit] = useState<Schedule>();
  const [currency, currencySet] = useState("XLM");
  const [quote, quoteSet] = useState<{ price: number; amount: string; local: string; expires: number }>();
  const [draft, draftInvoice] = useState(false);
  const [custom, setCustom] = useState<Rule[]>();
  const [review, confirm] = useState<Record<string, any>>();
  function go(id: string) {
    history.pushState({}, "", id === "landing" ? "/" : "/" + id);
    select(id);
    show("");
    filter("");
    popup(false);
    fail("");
    tell("");
    confirm(undefined);
    window.scrollTo(0, 0);
  }
  useEffect(() => {
    function back() {
      const r = parsePath(location.pathname);
      select(r.name === "app" ? r.view : "landing");
      show("");
      popup(false);
    }
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, []);
  async function load(sync = false) {
    if (sync) await post("sync");
    const next = await api("/api/state");
    set(next);
    return next as State;
  }
  useEffect(() => {
    if (workspace && view !== "landing")
      void load()
        .then((d) => {
          if (d.needsSync) void load(true).catch(() => {});
        })
        .catch((e) => fail(reason(e)));
  }, [workspace, view]);
  useEffect(() => {
    if (!data?.rules?.length) return;
    const refresh = () => {
      if (!document.hidden && !busy) void load().catch(() => {});
    };
    window.addEventListener("focus", refresh);
    const timer = setInterval(refresh, 60000);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [busy, data?.contract, data?.rules?.length]);
  async function run(work: () => Promise<any>, after?: (d: State) => void) {
    if (busy) return;
    try {
      phase("Preparing…");
      fail("");
      tell("");
      const result = await work();
      phase("Checking balances…");
      const updated = await load();
      confirm(undefined);
      show("");
      after?.(updated);
      if (result?.hash) tell(result.hash);
    } catch (e) {
      fail(reason(e));
    } finally {
      phase("");
    }
  }
  function action(input: Record<string, unknown>, after?: (d: State) => void) {
    void run(() => approve(input, phase), after);
  }
  function newInvoice(name = "", link = false) {
    setCustom(undefined);
    client(name);
    draftInvoice(link);
    currencySet("XLM");
    quoteSet(undefined);
    show("new");
  }
  function detail(id: string) {
    pick(id);
    show("detail");
  }
  function schedule(s?: Schedule) {
    edit(s);
    show("schedule");
  }
  async function logout() {
    try {
      await post("session/reset");
      clearWorkspace();
      open(null);
      set(undefined);
      go("landing");
    } catch (e) {
      fail(reason(e));
    }
  }
  if (view === "landing" || !workspace)
    return (
      <Welcome
        workspace={workspace}
        onOpen={(s) => {
          saveWorkspace(s);
          open(s);
          go("home");
        }}
      />
    );
  const ready = !!data?.rules?.length;
  const nav = views.map(([id, title, Icon]) => (
    <button
      className={view === id ? "active" : ""}
      aria-current={view === id ? "page" : undefined}
      key={id}
      onClick={() => go(id)}
    >
      <Icon />
      <span>{id === "wallets" ? "Wallets" : title}</span>
    </button>
  ));
  const info = (
    <>
      {busy && (
        <div className="live-note" role="status">
          {busy}
        </div>
      )}
      {error && (
        <div className="live-note error" role="alert">
          {error}{" "}
          <button className="plain" onClick={() => run(() => post("sync"))}>
            Refresh
          </button>
        </div>
      )}
      {msg && (
        <div className="live-note">
          <a href={explorer(msg)} target="_blank" rel="noreferrer">
            Confirmed on Stellar ↗
          </a>
          <button className="plain" aria-label="Dismiss" onClick={() => tell("")}>
            ×
          </button>
        </div>
      )}
    </>
  );
  const header = (
    <header className="workspace-header">
      <button className="brand-button" onClick={() => go("landing")}>
        <Wordmark />
      </button>
      {ready && (
        <nav className="workspace-tabs">
          {views.map(([id, title]) => (
            <button key={id} aria-current={view === id ? "page" : undefined} onClick={() => go(id)}>
              {title}
            </button>
          ))}
        </nav>
      )}
      <div className="status-pills">
        <span className="chip warn">Testnet</span>
        {data?.frozen && <span className="chip bad">Frozen</span>}
      </div>
      <div className="account">
        <button className="account-pill" aria-label="Account" onClick={() => popup(!menu)}>
          <span className="avatar">{(data?.name || workspace.businessName)[0].toUpperCase()}</span>
        </button>
        {menu && (
          <div className="account-menu glass">
            {ready && (
              <>
                <button
                  onClick={() => {
                    go("invoices");
                    show("links");
                  }}
                >
                  Payment links
                </button>
                <button onClick={() => go("safety")}>Security</button>
                <button onClick={() => go("settings")}>Settings</button>
              </>
            )}
            <button onClick={logout}>Sign out</button>
          </div>
        )}
      </div>
    </header>
  );
  const frame = (children: React.ReactNode) => (
    <div className="stage merchant live">
      <div className="ambient" />
      <div className="shell">
        {header}
        {info}
        <fieldset disabled={!!busy} className="surface">
          {children}
        </fieldset>
        {ready && <nav className="dock">{nav}</nav>}
      </div>
    </div>
  );
  if (!data)
    return frame(
      <div className="sheet setup-sheet glass">
        {error ? "Workspace unavailable" : "Opening your workspace…"}
      </div>,
    );
  const d = data;
  if (!ready || panel === "split")
    return frame(
      <Splits
        recover={(file) =>
          run(async () => {
            const result = await (await import("./recovery")).recover(file, phase);
            const next = { businessName: result.businessName, credentialIdHex: result.credentialIdHex };
            saveWorkspace(next);
            open(next);
            return result;
          })
        }
        data={d}
        busy={busy}
        cancel={ready ? () => show("") : undefined}
        save={(rules, name) => action({ kind: "Split", rules, name }, () => go("home"))}
      />,
    );
  const payments = d.history.filter((x) => x.kind === "Payment");
  const invoices = d.invoices.filter((i) => !i.reusable);
  const customers = Array.from(new Set(invoices.map((i) => i.customer)));
  const inv = d.invoices.find((i) => i.id === selected);
  const main = d.rules[0].recipient;
  const smart = main === d.contract;
  const plans = d.schedules.filter((x) => !x.closed);
  const find = (s: string) => s.toLowerCase().includes(search.toLowerCase());
  const title = views.find((x) => x[0] === view)?.[1] || (view === "safety" ? "Security" : "Settings");
  const invoiceList = (items: Inv[]) => (
    <div className="compact-list">
      {!items.length && <p>No invoices here yet.</p>}
      {items.map((i) => (
        <button key={i.id} onClick={() => detail(i.id)}>
          <span className="monogram">{i.customer[0]}</span>
          <span>
            {i.customer}
            <small>{i.note || new Date(i.created).toLocaleDateString()}</small>
          </span>
          <span>
            {fmt(i.amount)}
            <small>
              {i.reusable
                ? payments.filter((p) => p.invoice === i.id).length + " payments"
                : i.status === "void"
                  ? "Cancelled"
                  : i.status === "paid"
                    ? "Paid"
                    : "Pending"}
            </small>
          </span>
        </button>
      ))}
    </div>
  );
  const close = (
    <button
      type="button"
      className="plain"
      onClick={() => {
        show("");
        confirm(undefined);
        fail("");
      }}
    >
      ← Back
    </button>
  );
  const searchBox = (
    <input
      type="search"
      placeholder="Search"
      aria-label="Search"
      value={search}
      onChange={(e) => filter(e.target.value)}
    />
  );
  const viewTitle = (
    <div className="panel-heading workspace-title">
      <h1>{view === "home" ? d.name : title}</h1>
      <div className="btn-row">
        <button className="btn" onClick={() => run(() => post("sync"))}>
          Refresh
        </button>
        {["home", "invoices", "customers"].includes(view) && (
          <button className="btn primary" onClick={() => newInvoice()}>
            New invoice
          </button>
        )}
      </div>
    </div>
  );
  const wallet = (
    <section className="glass sheet">
      <div className="panel-heading">
        <h2>Payment split</h2>
        <button className="plain" onClick={() => show("split")}>
          Edit split
        </button>
      </div>
      <Distribution rules={d.rules} />
    </section>
  );
  const reserve = (
    <section className="glass sheet">
      <div>
        <span className="eyebrow">{view === "reserve" ? "Available" : "Reserve"}</span>
        <strong className="big">{fmt(d.reserve)}</strong>
      </div>
      <div className="btn-row">
        <button className="btn primary" onClick={() => show("add")}>
          Add funds
        </button>
        <button className="btn" onClick={() => show("send")}>
          Send
        </button>
        <button className="btn" onClick={() => show("withdraw")}>
          Move to Business
        </button>
      </div>
    </section>
  );
  function formData(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    return Object.fromEntries(new FormData(e.currentTarget));
  }
  const focused = (content: React.ReactNode) => (
    <div className="sheet glass focused">
      {close}
      {content}
    </div>
  );
  function content() {
    if (review)
      return focused(
        <>
          <h2>Review transfer</h2>
          <strong className="big">{review.amount} XLM</strong>
          <p>
            From {["Save", "Deposit", "Transfer"].includes(review.kind) ? "Business" : "Reserve"} to{" "}
            {review.target || (["Save", "Deposit"].includes(review.kind) ? "Reserve" : "Business")}
          </p>
          {review.kind === "Withdraw" && <code>{main}</code>}
          {["Send", "Run", "Withdraw"].includes(review.kind) && (
            <p>
              Remaining in Reserve ·{" "}
              {fmt(BigInt(d.reserve) - BigInt(Math.round(Number(review.amount) * 1e7)))}
            </p>
          )}
          <button
            className="btn primary"
            onClick={() =>
              review.kind === "Deposit" ? run(() => walletTx("", phase, review.amount, main)) : action(review)
            }
          >
            {review.kind === "Deposit" ? "Approve in wallet" : "Approve with passkey"}
          </button>
        </>,
      );
    if (["add", "send", "transfer", "withdraw"].includes(panel)) {
      const send = panel === "send" || panel === "transfer";
      const fromBusiness = panel === "add" || panel === "transfer";
      const kind =
        panel === "add"
          ? smart
            ? "Save"
            : "Deposit"
          : panel === "send"
            ? "Send"
            : panel === "transfer"
              ? "Transfer"
              : "Withdraw";
      return focused(
        <form onSubmit={(e) => confirm({ ...formData(e), kind })}>
          <h2>{panel === "add" ? "Add to Reserve" : panel === "withdraw" ? "Move to Business" : "Send"}</h2>
          <p>Available · {fmt(fromBusiness ? d.business : d.reserve)}</p>
          {send && (
            <label>
              Receiving address
              <input name="target" required placeholder="G…" pattern="G[A-Z2-7]{55}" />
            </label>
          )}
          <label>
            Amount (XLM)
            <input
              name="amount"
              type="number"
              step="0.0000001"
              min="0.0000001"
              max={raw(fromBusiness ? d.business : d.reserve)}
              required
            />
          </label>
          <button className="btn primary">Review transfer</button>
        </form>,
      );
    }
    if (panel === "new")
      return focused(
        <form
          onSubmit={async (e) => {
            const values = formData(e);
            if (currency !== "XLM" && (!quote || quote.expires * 1000 <= Date.now() + 30000)) {
              try {
                phase("Checking rates…");
                fail("");
                quoteSet(await post("quote", { currency, local: values.amount }));
              } catch (e) {
                fail(reason(e));
              } finally {
                phase("");
              }
              return;
            }
            action(
              {
                kind: "Issue",
                ...values,
                ...(custom ? { rules: custom } : {}),
                currency,
                ...(quote ? { amount: raw(quote.amount), local: quote.local, expires: quote.expires } : {}),
                reusable: draft,
              },
              (n) => detail(n.invoices[0].id),
            );
          }}
        >
          <h2>{draft ? "New payment link" : "New invoice"}</h2>
          <label>
            {draft ? "Link title" : "Customer"}
            <input name="customer" maxLength={100} defaultValue={customer} list="names" required />
          </label>
          <datalist id="names">
            {customers.map((name) => (
              <option key={name}>{name}</option>
            ))}
          </datalist>
          {!draft && (
            <label>
              Currency
              <select
                value={currency}
                onChange={(e) => {
                  currencySet(e.target.value);
                  quoteSet(undefined);
                }}
              >
                {["XLM", "USD", "NGN", "GBP", "EUR"].map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </label>
          )}
          <label>
            Amount ({currency})
            <input
              name="amount"
              type="number"
              step={currency === "XLM" ? "0.0000001" : "0.01"}
              min={currency === "XLM" ? "0.0000001" : "0.01"}
              onChange={() => quoteSet(undefined)}
              required
            />
          </label>
          {currency !== "XLM" &&
            (quote ? (
              <p>
                {fmt(quote.amount)} · Pay by {new Date(quote.expires * 1000).toLocaleTimeString()}{" "}
                <button type="button" className="plain" onClick={() => quoteSet(undefined)}>
                  Refresh quote
                </button>
              </p>
            ) : (
              <p>The XLM quote expires in 15 minutes. For longer payment windows, choose XLM.</p>
            ))}
          {!draft && (
            <label>
              Due date
              <input name="due" type="date" />
            </label>
          )}
          <label>
            Note
            <input name="note" maxLength={240} />
          </label>
          <div className="line">
            <b>Payment split</b>
            {d.rules.length > 1 && (
              <button type="button" className="plain" onClick={() => setCustom(custom ? undefined : d.rules)}>
                {custom ? "Use default split" : draft ? "Edit for this link" : "Edit for this invoice"}
              </button>
            )}
          </div>
          {custom && (
            <div className="rule">
              {custom.slice(1).map((r, index) => (
                <div key={index} className="line">
                  <span>{r.label}</span>
                  <label className="percent">
                    <input
                      aria-label={r.label + " percentage"}
                      type="number"
                      step="0.01"
                      min="0.01"
                      max="99.99"
                      required
                      value={r.bps / 100 || ""}
                      onChange={(event) => {
                        const bps = Math.round(Number(event.target.value) * 100);
                        const changed = custom.map((item, i) => (i === index + 1 ? { ...item, bps } : item));
                        changed[0] = {
                          ...changed[0],
                          bps: Math.max(0, 10000 - changed.slice(1).reduce((sum, item) => sum + item.bps, 0)),
                        };
                        setCustom(changed);
                      }}
                    />{" "}
                    %
                  </label>
                </div>
              ))}
              {custom[0].bps === 0 && <p role="alert">Leave a share for Business.</p>}
            </div>
          )}
          <Distribution rules={custom || d.rules} />
          <button className="btn primary" disabled={custom?.[0].bps === 0}>
            {draft ? "Create link" : currency !== "XLM" && !quote ? "Review quote" : "Create invoice"}
          </button>
        </form>,
      );
    if (panel === "detail" && inv) {
      const link = location.origin + "/pay/" + inv.token;
      return focused(
        <>
          <h2>{inv.customer}</h2>
          <strong className="big">{fmt(inv.amount)}</strong>
          <p>{inv.note}</p>
          {inv.quote && (
            <p>
              {inv.quote.currency} {inv.quote.local} · Quote expires{" "}
              {new Date(inv.quote.expires * 1000).toLocaleString()}
            </p>
          )}
          {inv.status === "open" ? (
            <>
              <QrCode value={link} />
              <div className="btn-row">
                <button
                  className="btn primary"
                  onClick={async (e) => {
                    const b = e.currentTarget;
                    await navigator.clipboard.writeText(link);
                    b.textContent = "Copied";
                  }}
                >
                  Copy link
                </button>
                <a className="btn" href={link} target="_blank" rel="noreferrer">
                  Open checkout ↗
                </a>
                <button className="btn" onClick={() => action({ kind: "Void", id: inv.id })}>
                  {inv.reusable ? "Close link" : "Void invoice"}
                </button>
              </div>
            </>
          ) : (
            <b>{inv.status === "paid" ? "Paid" : "Cancelled"}</b>
          )}
          <Distribution rules={inv.rules} amount={inv.amount} />
          <Activity items={d.history.filter((h) => h.invoice === inv.id)} />
        </>,
      );
    }
    if (panel === "schedule")
      return focused(
        <form
          onSubmit={(e) => {
            const v = formData(e);
            action({
              ...v,
              kind: "Schedule",
              id: editing?.id,
              due: Math.floor(new Date(String(v.due)).valueOf() / 1000),
            });
          }}
        >
          <h2>{editing ? "Edit schedule" : "Schedule payment"}</h2>
          <label>
            Name
            <input name="label" defaultValue={editing?.label} required />
          </label>
          <label>
            Receiving address
            <input name="target" defaultValue={editing?.recipient} pattern="G[A-Z2-7]{55}" required />
          </label>
          <label>
            Amount (XLM)
            <input
              type="number"
              name="amount"
              step="0.0000001"
              min="0.0000001"
              defaultValue={editing && raw(editing.amount)}
              required
            />
          </label>
          <label>
            First payment · local time
            <input
              name="due"
              type="datetime-local"
              defaultValue={date(editing ? new Date(editing.due * 1000) : new Date())}
              required
            />
          </label>
          <label>
            Repeat
            <select name="cadence" defaultValue={editing?.cadence || "monthly"}>
              <option value="daily">Daily</option>
              <option value="weekly">Weekly</option>
              <option value="monthly">Monthly</option>
            </select>
          </label>
          <p>You’ll approve each payment before it’s sent.</p>
          <button className="btn primary">Save schedule</button>
        </form>,
      );
    if (view === "home")
      return (
        <>
          {viewTitle}
          <section className="overview-totals">
            {[
              ["Received", fmt(sum(payments))],
              ["Business", fmt(d.business)],
              ["Reserve", fmt(d.reserve)],
            ].map(([name, value]) => (
              <div key={name}>
                <span>{name}</span>
                <strong>{value}</strong>
              </div>
            ))}
          </section>
          <div className="home-layout">
            <section className="sheet glass">
              <div className="panel-heading">
                <h2>Recent invoices</h2>
                <button className="plain" onClick={() => go("invoices")}>
                  View all →
                </button>
              </div>
              {invoices.length ? (
                invoiceList(invoices.slice(0, 5))
              ) : (
                <div className="empty">
                  <IconInvoice size={34} />
                  <h3>Create your first invoice</h3>
                  <p>Share a link or QR code. Each payment follows the split you choose.</p>
                  <button className="btn primary" onClick={() => newInvoice()}>
                    Create invoice
                  </button>
                </div>
              )}
            </section>
            {wallet}
          </div>
          <section className="sheet glass">
            <h2>Activity</h2>
            <Activity items={d.history.slice(0, 6)} />
          </section>
        </>
      );
    if (view === "invoices")
      return (
        <>
          {viewTitle}
          <section className="sheet glass">
            <div className="panel-heading">
              <div className="btn-row">
                <button className={"btn " + (panel !== "links" ? "primary" : "")} onClick={() => show("")}>
                  Invoices
                </button>
                <button
                  className={"btn " + (panel === "links" ? "primary" : "")}
                  onClick={() => show("links")}
                >
                  Payment links
                </button>
              </div>
              {panel === "links" && (
                <button className="btn primary" onClick={() => newInvoice("", true)}>
                  New payment link
                </button>
              )}
            </div>
            {searchBox}
            {invoiceList(
              d.invoices.filter((i) => i.reusable === (panel === "links") && find(i.customer + " " + i.note)),
            )}
          </section>
        </>
      );
    if (view === "customers") {
      const names = customers.filter(find);
      return (
        <>
          {viewTitle}
          <section className="sheet glass">
            {panel === "customer" ? (
              <>
                {close}
                <div className="panel-heading">
                  <h2>{customer}</h2>
                  <button className="btn" onClick={() => newInvoice(customer)}>
                    Invoice again
                  </button>
                </div>
                {invoiceList(invoices.filter((i) => i.customer === customer))}
              </>
            ) : (
              <>
                {searchBox}
                {!names.length && <p>Customers appear when you create an invoice.</p>}
                {names.map((name) => {
                  const ids = invoices.filter((i) => i.customer === name).map((i) => i.id);
                  return (
                    <button
                      className="choice"
                      key={name}
                      onClick={() => {
                        client(name);
                        show("customer");
                      }}
                    >
                      <span>
                        {name}
                        <small>
                          {ids.length} invoice{ids.length === 1 ? "" : "s"}
                        </small>
                      </span>
                      {fmt(sum(payments.filter((x) => ids.includes(x.invoice || ""))))} →
                    </button>
                  );
                })}
              </>
            )}
          </section>
        </>
      );
    }
    if (view === "wallets")
      return (
        <>
          {viewTitle}
          <div className="home-layout">
            <section className="sheet glass">
              <div>
                <span className="eyebrow">Business</span>
                <strong className="big">{fmt(d.business)}</strong>
              </div>
              <small>Receiving address · {smart ? "Pay4All" : "External wallet"}</small>
              <code>{main}</code>
              <div className="btn-row">
                <button className="btn" onClick={() => navigator.clipboard.writeText(main)}>
                  Copy address
                </button>
                {smart && (
                  <button className="btn" onClick={() => show("transfer")}>
                    Send
                  </button>
                )}
                {smart && !d.funded && (
                  <button
                    className="btn"
                    onClick={() =>
                      run(async () => {
                        const { id } = await post("fund");
                        return post("submit", { id });
                      })
                    }
                  >
                    Get 25 test XLM
                  </button>
                )}
              </div>
            </section>
            {wallet}
          </div>
          {reserve}
          <section className="sheet glass">
            <h2>Activity</h2>
            <Activity items={d.history} />
          </section>
        </>
      );
    if (view === "reserve")
      return (
        <>
          {viewTitle}
          <div className="home-layout">
            {reserve}
            <section className="sheet glass">
              <h2>Automatic split</h2>
              <p>
                {d.rules.some((r) => r.save)
                  ? d.rules.find((r) => r.save)!.bps / 100 + "% of each new payment goes to Reserve."
                  : "Choose how much of each payment to set aside."}
              </p>
              <button className="btn" onClick={() => show("split")}>
                Edit split
              </button>
            </section>
          </div>
          <section className="glass sheet">
            <div className="panel-heading">
              <h2>Scheduled payments</h2>
              <button className="btn primary" onClick={() => schedule()}>
                Schedule payment
              </button>
            </div>
            {!plans.length && <p>No upcoming payments.</p>}
            {plans.map((s) => (
              <div className="rule" key={s.id}>
                <div className="line">
                  <span>
                    <b>{s.label}</b>
                    <small>
                      {s.paused ? "Paused" : s.cadence + " · " + new Date(s.due * 1000).toLocaleString()}
                    </small>
                  </span>
                  <b>{fmt(s.amount)}</b>
                </div>
                <code>{s.recipient}</code>
                {BigInt(s.amount) > BigInt(d.reserve) && (
                  <p>Short by {fmt(BigInt(s.amount) - BigInt(d.reserve))}</p>
                )}
                <div className="btn-row">
                  <button
                    className="btn primary"
                    disabled={s.paused || s.due * 1000 > Date.now() || BigInt(s.amount) > BigInt(d.reserve)}
                    onClick={() =>
                      confirm({ kind: "Run", id: s.id, target: s.recipient, amount: raw(s.amount) })
                    }
                  >
                    Send now
                  </button>
                  <button className="btn" onClick={() => schedule(s)}>
                    Edit
                  </button>
                  <button
                    className="btn"
                    onClick={() => action({ kind: s.paused ? "Resume" : "Pause", id: s.id })}
                  >
                    {s.paused ? "Resume" : "Pause"}
                  </button>
                  <button className="btn" onClick={() => action({ kind: "Cancel", id: s.id })}>
                    Cancel schedule
                  </button>
                </div>
              </div>
            ))}
          </section>
          <section className="sheet glass">
            <h2>Reserve activity</h2>
            <Activity
              items={d.history
                .filter(
                  (x) =>
                    ["Run", "Send", "Deposit", "Save", "Withdraw"].includes(x.kind) ||
                    (x.allocations && d.invoices.find((i) => i.id === x.invoice)?.rules.some((r) => r.save)),
                )
                .map((x) =>
                  x.allocations
                    ? {
                        ...x,
                        kind: "Save",
                        amount:
                          x.allocations[
                            d.invoices.find((i) => i.id === x.invoice)!.rules.findIndex((r) => r.save)
                          ],
                      }
                    : x,
                )}
            />
          </section>
        </>
      );
    if (view === "safety")
      return (
        <>
          {viewTitle}
          <section className="sheet glass">
            <h2>{d.frozen ? "Business frozen" : "Emergency freeze"}</h2>
            <p>
              Pause checkout, transfers and changes to this workspace. External wallets remain under their
              owner’s control.
            </p>
            <button className="btn" onClick={() => action({ kind: d.frozen ? "Unfreeze" : "Freeze" })}>
              {d.frozen ? "Unfreeze" : "Freeze business"}
            </button>
          </section>
          <section className="sheet glass">
            <h2>Account recovery</h2>
            <p>
              Download a private recovery file and approve it with your passkey. Store it offline. Anyone with
              the file can replace your passkey. A new file replaces the previous one.
            </p>
            <button
              className="btn"
              onClick={() => run(async () => (await import("./recovery")).backup(d.contract, phase))}
            >
              {d.backup ? "Replace recovery file" : "Create recovery file"}
            </button>
            {d.backup && (
              <small>
                Recovery enabled. On a new device, create a passkey, then choose Recover an existing workspace
                during setup.
              </small>
            )}
          </section>
          <section className="sheet glass">
            <h2>Reserve limit</h2>
            <form onSubmit={(e) => action({ kind: "Limit", ...formData(e) })}>
              <label>
                Maximum per transfer (XLM) · 0 for no limit
                <input name="amount" type="number" min="0" step="0.0000001" defaultValue={raw(d.limit)} />
              </label>
              <button className="btn">Save limit</button>
            </form>
          </section>
        </>
      );
    return (
      <>
        {viewTitle}
        <section className="glass sheet">
          <h2>{d.name}</h2>
          <div className="btn-row">
            <button className="btn" onClick={() => show("split")}>
              Business details & split
            </button>
            <button className="btn" onClick={() => go("safety")}>
              Security
            </button>
            <button className="btn" onClick={() => downloadCsv().catch((e) => fail(reason(e)))}>
              Download CSV
            </button>
            <button className="btn" onClick={logout}>
              Sign out
            </button>
          </div>
        </section>
      </>
    );
  }
  return frame(<main className="window">{content()}</main>);
}
