import { InvoiceEditor, CustomerForm } from "./InvoiceEditor";
import { Money } from "./Money";
import { Address, Busy, Copy, Steps, Hash } from "./Controls";
import { useEffect, useRef, useState } from "react";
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
  deposit,
  fmt,
  raw,
  explorer,
  short,
  reason,
  type State,
  type Inv,
  type Schedule,
  type Entry,
  type Customer,
} from "./payments";
import type { WorkspaceSession } from "./types";
import "./live.css";
const views = [
  ["home", "Overview", IconHome],
  ["payments", "Payments", IconInvoice],
  ["customers", "Customers", IconCustomers],
  ["wallet", "Wallet", IconWallet],
  ["reserve", "Reserve", IconRepeat],
] as const;
const labels: Record<string, string> = {
  Payment: "Customer payment",
  Split: "Split updated",
  Issue: "Invoice created",
  Save: "Added to Reserve",
  Deposit: "Added to Reserve",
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
function Activity({ items, invoices = [] }: { items: Entry[]; invoices?: Inv[] }) {
  const links = new Set(invoices.filter((i) => i.reusable).map((i) => i.id));
  function label(entry: Entry) {
    if (entry.invoice && links.has(entry.invoice)) {
      if (entry.kind === "Issue") return "Payment link created";
      if (entry.kind === "Void") return "Payment link closed";
    }
    return labels[entry.kind] || entry.kind;
  }
  return (
    <div className="activity">
      {items.length === 0 && <p>Transactions will appear here.</p>}
      {items.map((x) => (
        <a className="line" key={x.hash} href={explorer(x.hash)} target="_blank" rel="noreferrer">
          <span>
            {label(x)}
            <small>
              {new Date(x.at).toLocaleDateString()}{" "}
              {x.kind === "Withdraw" ? "· To Business wallet" : x.target ? "· " + short(x.target) : ""}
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
  const requestNumber = useRef(0);
  const [busy, phase] = useState("");
  const [error, fail] = useState("");

  const [menu, popup] = useState(false);
  const [panel, show] = useState("");
  const [selected, pick] = useState("");
  const [customer, client] = useState("");
  const [search, filter] = useState("");
  const [editing, edit] = useState<Schedule>();
  const [draft, draftInvoice] = useState(false);
  const [review, confirm] = useState<{ id: string; target: string; amount: string }>();
  useEffect(() => {
    window.scrollTo(0, 0);
    fail("");
  }, [panel, review]);
  function go(id: string) {
    history.pushState({}, "", id === "landing" ? "/" : "/" + id);
    select(id);
    show("");
    filter("");
    popup(false);
    fail("");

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
    const ticket = ++requestNumber.current;
    if (sync) await post("sync");
    const next = await api("/api/state");
    if (ticket === requestNumber.current) set(next);
    return next as State;
  }
  useEffect(() => {
    if (!workspace || view === "landing") return;
    let active = true;
    const initial = load();
    const ticket = requestNumber.current;
    void initial
      .then((d) => {
        if (active && ticket === requestNumber.current && d.needsSync) void load(true).catch(() => {});
      })
      .catch((e) => {
        if (active && ticket === requestNumber.current) fail(reason(e));
      });
    return () => {
      active = false;
    };
  }, [workspace, view]);
  useEffect(() => {
    if (!workspace || view === "landing" || !data?.rules?.length) return;
    const refresh = () => {
      if (!document.hidden && !busy) void load().catch(() => {});
    };
    window.addEventListener("focus", refresh);
    const timer = setInterval(refresh, 60000);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [busy, workspace, view, data?.contract, data?.rules?.length]);
  async function run(work: () => Promise<any>, after?: (d: State) => void) {
    if (busy) return;
    try {
      phase("Preparing…");
      fail("");
      await work();
      phase("Checking balances…");
      const updated = await load();
      confirm(undefined);
      show("");
      after?.(updated);
    } catch (e) {
      fail(reason(e));
    } finally {
      phase("");
    }
  }
  function action(input: Record<string, unknown>, after?: (d: State) => void) {
    void run(() => approve(input, phase), after);
  }
  function newInvoice(customerId = "", link = false) {
    client(customerId);
    draftInvoice(link);
    fail("");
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
    requestNumber.current++;
    phase("Signing out…");
    try {
      await post("session/reset");
      clearWorkspace();
      open(null);
      set(undefined);
      go("landing");
    } catch (e) {
      fail(reason(e));
    } finally {
      phase("");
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
      <span>{title}</span>
    </button>
  ));
  const info = (
    <>
      <Busy message={busy || (!data && !error ? "Opening your workspace…" : "")} />
      {error && (
        <div className="live-note error" role="alert">
          {error}
          <button type="button" className="plain" onClick={() => (data ? fail("") : location.reload())}>
            {data ? "Dismiss" : "Retry"}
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
        {error ? (
          <button className="btn" onClick={() => location.reload()}>
            Try again
          </button>
        ) : (
          "Opening your workspace…"
        )}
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
        save={(rules, name) =>
          action({ kind: "Split", rules, name }, () => {
            if (!ready) go("home");
          })
        }
      />,
    );
  const payments = d.history.filter((x) => x.kind === "Payment");
  const invoices = d.invoices.filter((i) => !i.reusable);
  const outstanding = invoices.filter((i) => i.status === "open");
  const inv = d.invoices.find((i) => i.id === selected);
  const main = d.rules[0].recipient;
  const smart = main === d.contract;
  const plans = d.schedules.filter((x) => !x.closed).sort((a, b) => a.due - b.due);
  const next = plans.find((s) => !s.paused);
  const hasReserve = d.rules.some((r) => r.save) || BigInt(d.reserve) > 0n || plans.length > 0;
  const find = (s: string) => s.toLowerCase().includes(search.trim().toLowerCase());
  const title =
    view === "wallet"
      ? "Business wallet"
      : views.find((x) => x[0] === view)?.[1] || (view === "safety" ? "Security" : "Settings");
  const price = (i: Inv) => (i.quote ? i.quote.local + " " + i.quote.currency : fmt(i.amount));
  const links = panel === "links";
  const addCustomer = () => {
    go("customers");
    show("addCustomer");
  };
  function formData(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    return Object.fromEntries(new FormData(e.currentTarget));
  }
  function openCustomer(id: string) {
    client(id);
    show("customer");
  }
  async function createCustomer(
    fields: Record<string, FormDataEntryValue>,
    done: (customer: Customer) => void,
  ) {
    if (busy) return;
    phase("Saving customer…");
    fail("");
    try {
      const c = await post("customers", fields);
      requestNumber.current++;
      set((old) => old && { ...old, customers: [c, ...old.customers.filter((x) => x.id !== c.id)] });
      done(c);
    } catch (e) {
      fail(reason(e));
    } finally {
      phase("");
    }
  }
  const invoiceList = (items: Inv[], empty = "No invoices yet.") => (
    <div className="records">
      {items.length === 0 && <p>{empty}</p>}
      {items.map((i) => (
        <button key={i.id} onClick={() => detail(i.id)}>
          <span className="monogram">{i.customer[0]}</span>
          <span>
            {i.customer}
            <small>
              {i.reusable
                ? "Reusable link"
                : i.due
                  ? "Due " + i.due
                  : new Date(i.created).toLocaleDateString()}
            </small>
          </span>
          <span className="record-value">
            {price(i)}
            <small>
              {i.status === "void"
                ? "Closed"
                : i.status === "paid"
                  ? "Paid"
                  : i.reusable
                    ? "Active"
                    : "Unpaid"}
            </small>
          </span>
        </button>
      ))}
    </div>
  );
  const viewTitle = (
    <div className="panel-heading workspace-title">
      <h1>{view === "home" ? "Welcome back, " + d.name : title}</h1>
      <div className="btn-row">
        {view === "home" && (
          <>
            <button className="btn" onClick={addCustomer}>
              Add customer
            </button>
            <button className="btn" onClick={() => newInvoice("", true)}>
              Payment link
            </button>
          </>
        )}
        {view === "customers" && (
          <button className="btn primary" onClick={addCustomer}>
            Add customer
          </button>
        )}
        {["home", "payments"].includes(view) && (
          <button className="btn primary" onClick={() => newInvoice("", links)}>
            {links ? "New payment link" : "New invoice"}
          </button>
        )}
        {["wallet", "reserve"].includes(view) && (
          <button className="btn" onClick={() => run(() => post("sync"))}>
            Refresh
          </button>
        )}
      </div>
    </div>
  );
  const split = (
    <section className="glass sheet">
      <div className="panel-heading">
        <h2>Payment split</h2>
        <button className="plain" onClick={() => show("split")}>
          Edit split
        </button>
      </div>
      <Distribution rules={d.rules} addresses={view === "wallet"} />
    </section>
  );
  const reserve = (
    <section className="glass sheet">
      <div>
        <span className="eyebrow">Available</span>
        <strong className="big">{fmt(d.reserve)}</strong>
      </div>
      <div className="btn-row">
        <button className="btn" onClick={() => show("move")}>
          Transfer between balances
        </button>
        <button className="btn" onClick={() => show("send")}>
          Send to a recipient
        </button>
      </div>
    </section>
  );
  const refresh = (
    <button className="plain" onClick={() => run(() => post("sync"))}>
      Refresh
    </button>
  );
  function content() {
    if (panel === "new")
      return (
        <InvoiceEditor
          data={d}
          initial={customer}
          link={draft}
          busy={busy}
          cancel={() => show(draft && view === "payments" ? "links" : "")}
          createCustomer={createCustomer}
          issue={(input) => action(input, (n) => detail(n.invoices[0].id))}
        />
      );
    if (panel === "addCustomer")
      return (
        <section className="sheet glass focused compact">
          <CustomerForm
            cancel={() => show("")}
            save={(fields) => createCustomer(fields, (c) => openCustomer(c.id))}
          />
        </section>
      );
    if (review)
      return (
        <section className="sheet glass focused compact">
          <h2>Review scheduled payment</h2>
          <Steps step={busy ? 2 : 1} labels={["Schedule", "Review", "Authorize"]} />
          <strong className="big">{review.amount} XLM</strong>
          <small>From Reserve to</small>
          <code>{review.target}</code>
          <div className="btn-row">
            <button className="btn" onClick={() => confirm(undefined)}>
              Cancel
            </button>
            <button className="btn primary" onClick={() => action({ kind: "Run", id: review.id })}>
              Authorize with passkey
            </button>
          </div>
        </section>
      );
    if (["move", "send", "transfer", "schedule"].includes(panel))
      return (
        <Money
          panel={panel}
          edit={panel === "schedule" ? editing : undefined}
          data={d}
          busy={busy}
          cancel={() => show("")}
          confirm={(v) => (v.kind === "Deposit" ? run(() => deposit(phase, v.amount, main)) : action(v))}
        />
      );
    if (panel === "detail" && inv) {
      const link = location.origin + "/pay/" + inv.token;
      const settled = payments.filter((p) => p.invoice === inv.id);
      return (
        <section className="glass sheet compact">
          <div className="panel-heading">
            <h2>
              {inv.reusable ? "Payment link" : "Invoice"} ·{" "}
              {inv.status === "void"
                ? "Closed"
                : inv.status === "paid"
                  ? "Paid"
                  : inv.reusable
                    ? "Active"
                    : "Unpaid"}
            </h2>
            <button
              className="plain"
              onClick={() =>
                show(view === "customers" ? "customer" : view === "payments" && inv.reusable ? "links" : "")
              }
            >
              Back
            </button>
          </div>
          <div className="editor-columns">
            <div className="stack">
              <h2>{inv.customer}</h2>
              <strong className="big">{price(inv)}</strong>
              {inv.quote && (
                <small>
                  {inv.status === "paid" ? "Paid" : "Estimated at issue"} · {fmt(inv.amount)}
                  {inv.status === "open" && ". The XLM amount updates at checkout."}
                </small>
              )}
              <p>
                #{inv.id}
                {inv.due ? " · Due " + inv.due : ""}
              </p>
              {inv.note && <p>{inv.note}</p>}
              <Distribution rules={inv.rules} amount={inv.amount} />
              <Hash value={inv.hash} label={inv.reusable ? "Link on Stellar" : "Invoice on Stellar"} />
              {settled.map((x) => (
                <Hash key={x.hash} value={x.hash} label={"Paid " + fmt(x.amount)} />
              ))}
            </div>
            {inv.status === "open" && (
              <div className="stack share-box">
                <QrCode value={link} />
                <code>{link}</code>
                <div className="btn-row">
                  <Copy className="btn primary" label="Copy link" value={link} />
                  <a className="btn" href={link} target="_blank" rel="noreferrer">
                    Open checkout ↗
                  </a>
                </div>
                <button
                  className="plain"
                  onClick={() => action({ kind: "Void", id: inv.id }, () => detail(inv.id))}
                >
                  {inv.reusable ? "Close link" : "Void invoice"}
                </button>
              </div>
            )}
          </div>
        </section>
      );
    }
    if (view === "home")
      return (
        <>
          {viewTitle}
          <div className="ledger-grid overview-grid">
            <section className="sheet glass">
              <div className="panel-heading">
                <h2>Balances</h2>
                {refresh}
              </div>
              <div className="balance-pair">
                <button onClick={() => go("wallet")}>
                  <small>Business wallet ↗</small>
                  <strong>{fmt(d.business)}</strong>
                </button>
                {hasReserve && (
                  <button onClick={() => go("reserve")}>
                    <small>Reserve ↗</small>
                    <strong>{fmt(d.reserve)}</strong>
                  </button>
                )}
              </div>
            </section>
            <section className="sheet glass">
              <div className="panel-heading">
                <h2>Customer payments</h2>
                <button className="plain" onClick={() => go("payments")}>
                  View payments
                </button>
              </div>
              <div className="balance-pair">
                <div>
                  <small>Total received before splits</small>
                  <strong>{fmt(sum(payments))}</strong>
                </div>
                <button onClick={() => go("payments")}>
                  <small>Unpaid invoices ↗</small>
                  <strong>{outstanding.length}</strong>
                </button>
              </div>
            </section>
            <div className="stack">
              <section className="sheet glass">
                <div className="panel-heading">
                  <h2>Unpaid invoices</h2>
                  <button className="plain" onClick={() => go("payments")}>
                    All invoices
                  </button>
                </div>
                {invoiceList(outstanding.slice(0, 3), "You have no unpaid invoices.")}
              </section>
              <section className="sheet glass">
                <div className="panel-heading">
                  <h2>Recent activity</h2>
                  <button className="plain" onClick={() => go("wallet")}>
                    View all
                  </button>
                </div>
                <Activity invoices={d.invoices} items={d.history.slice(0, 4)} />
              </section>
            </div>
            <div className="stack">
              {split}
              <section className="sheet glass">
                <div className="panel-heading">
                  <h2>Scheduled payments</h2>
                  <button className="plain" onClick={() => go("reserve")}>
                    View Reserve
                  </button>
                </div>
                {next ? (
                  <>
                    <div className="line">
                      <span>
                        {next.label}
                        <small>
                          {next.due * 1000 <= Date.now()
                            ? "Due now"
                            : new Date(next.due * 1000).toLocaleString()}
                        </small>
                      </span>
                      <b>{fmt(next.amount)}</b>
                    </div>
                    {BigInt(next.amount) > BigInt(d.reserve) && (
                      <p>
                        Reserve needs another {fmt(BigInt(next.amount) - BigInt(d.reserve))} for this payment.
                      </p>
                    )}
                  </>
                ) : (
                  <p>{plans.length ? "All schedules are paused." : "No upcoming payments."}</p>
                )}
                <button
                  className="btn"
                  onClick={() => {
                    go("reserve");
                    schedule();
                  }}
                >
                  Schedule payment
                </button>
              </section>
            </div>
          </div>
        </>
      );
    if (view === "payments") {
      const rows = d.invoices.filter(
        (i) => i.reusable === links && find([i.customer, i.id, i.note].join(" ")),
      );
      return (
        <>
          {viewTitle}
          <section className="sheet glass">
            <div className="subnav">
              {["Invoices", "Payment links"].map((label, i) => (
                <button
                  key={label}
                  aria-pressed={links === !!i}
                  onClick={() => {
                    filter("");
                    show(i ? "links" : "");
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
            <p>
              {links
                ? "Share one link and accept multiple payments for the same amount."
                : "Request a one-time payment from a customer."}
            </p>
            <input
              type="search"
              aria-label="Search payments"
              placeholder={links ? "Search payment links" : "Search invoices"}
              value={search}
              onChange={(e) => filter(e.target.value)}
            />
            {invoiceList(rows, search ? "No results." : links ? "No payment links yet." : "No invoices yet.")}
          </section>
        </>
      );
    }
    if (view === "customers") {
      const person = d.customers.find((c) => c.id === customer);
      if (panel === "customer" && person) {
        const rows = invoices.filter((i) => i.customerId === person.id);
        return (
          <section className="sheet glass">
            <div className="panel-heading">
              <h2>{person.name}</h2>
              <button className="plain" onClick={() => show("")}>
                All customers
              </button>
            </div>
            {person.email && <a href={"mailto:" + person.email}>{person.email}</a>}
            {person.phone && <a href={"tel:" + person.phone}>{person.phone}</a>}
            <div className="line">
              <p>
                {rows.filter((i) => i.status === "paid").length} paid ·{" "}
                {rows.filter((i) => i.status === "open").length} unpaid
              </p>
              <button className="btn primary" onClick={() => newInvoice(person.id)}>
                New invoice
              </button>
            </div>
            {invoiceList(rows)}
          </section>
        );
      }
      const people = d.customers.filter((c) => find([c.name, c.email, c.phone].join(" ")));
      return (
        <>
          {viewTitle}
          <section className="sheet glass">
            <input
              type="search"
              aria-label="Search customers"
              placeholder="Search by name, email or phone"
              value={search}
              onChange={(e) => filter(e.target.value)}
            />
            <div className="records">
              {!people.length && (
                <p>{search ? "No matching customers." : "Add your first customer to get started."}</p>
              )}
              {people.map((c) => (
                <button key={c.id} onClick={() => openCustomer(c.id)}>
                  <span className="monogram">{c.name[0]}</span>
                  <span>
                    {c.name}
                    <small>{c.email || c.phone}</small>
                  </span>
                  <span className="record-value">View →</span>
                </button>
              ))}
            </div>
          </section>
        </>
      );
    }
    if (view === "wallet")
      return (
        <>
          {viewTitle}
          <div className="ledger-grid">
            <section className="sheet glass">
              <div>
                <span className="eyebrow">{smart ? "Pay4All wallet" : "External wallet"}</span>
                <strong className="big">{fmt(d.business)}</strong>
              </div>
              <div>
                <small>Receiving address</small>
                <Address value={main} />
              </div>
              <div className="btn-row">
                {smart && (
                  <button className="btn primary" onClick={() => show("transfer")}>
                    Send XLM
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
              <button className="plain" onClick={() => go("reserve")}>
                View Reserve →
              </button>
            </section>
            {split}
          </div>
          <section className="sheet glass">
            <h2>Activity</h2>
            <Activity invoices={d.invoices} items={d.history} />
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
                <Address value={s.recipient} />
                {BigInt(s.amount) > BigInt(d.reserve) && (
                  <p>Short by {fmt(BigInt(s.amount) - BigInt(d.reserve))}</p>
                )}
                <div className="btn-row">
                  <button
                    className="btn primary"
                    disabled={s.paused || s.due * 1000 > Date.now() || BigInt(s.amount) > BigInt(d.reserve)}
                    onClick={() => confirm({ id: s.id, target: s.recipient, amount: raw(s.amount) })}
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
