import { CurrencyProvider, CurrencyPicker, Equivalent } from "./Currency";
import { InvoiceEditor, CustomerForm } from "./InvoiceEditor";
import { ReserveDetail, ReserveEditor, Reserves, reserveEntries } from "./Reserves";
import { Money } from "./Money";
import { Address, Busy, Copy, Hash } from "./Controls";
import { useEffect, useRef, useState } from "react";
import { api, downloadCsv } from "./api";
import { clearWorkspace, loadWorkspace, saveWorkspace } from "./session";
import { parsePath } from "./routes";
import { Welcome, Wordmark } from "./Welcome";
import { IconHome, IconInvoice, IconCustomers, IconWallet, IconActivity, IconRepeat } from "./icons";
import { Checkout } from "./Checkout";
import { Distribution, Splits } from "./Splits";
import { QrCode } from "./QrCode";
import {
  approve,
  sourceFor,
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
import { Overview, RecentActivity } from "./Overview";
import "./live.css";
import "./overview.css";
const views = [
  ["home", "Overview", IconHome],
  ["payments", "Payments", IconInvoice],
  ["customers", "Customers", IconCustomers],
  ["transfers", "Transfers", IconRepeat],
  ["reserves", "Reserves", IconWallet],
  ["activity", "Activity", IconActivity],
] as const;
const labels: Record<string, string> = {
  Payment: "Customer payment",
  Split: "Split updated",
  Issue: "Invoice created",
  Save: "Added to reserve",
  Deposit: "Added to reserve",
  TopUp: "Funds added",
  Skipped: "Payment skipped",
  Send: "Sent",
  Transfer: "Sent",
  Withdraw: "Withdrawn from reserve",
  Run: "Scheduled payment sent",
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
        <div className="line activity-row" key={x.hash}>
          <span>
            {label(x)}
            <small>
              {new Date(x.at).toLocaleDateString()}{" "}
              {x.kind === "Withdraw" ? "· To receiving address" : x.target ? "· " + short(x.target) : ""}
            </small>
          </span>
          <b>
            {x.amount && fmt(x.amount)}
            {x.amount && x.kind !== "Skipped" && <Equivalent amount={x.amount} />}
          </b>
          <a className="tx-link" href={explorer(x.hash)} target="_blank" rel="noreferrer" title={x.hash}>
            {short(x.hash)} ↗
          </a>
        </div>
      ))}
    </div>
  );
}
export default function App() {
  const route = parsePath(location.pathname);
  if (route.name === "pay")
    return (
      <CurrencyProvider>
        <Checkout token={route.token} />
      </CurrencyProvider>
    );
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
  const [reserveId, setReserveId] = useState("");
  const [selected, pick] = useState("");
  const [customer, client] = useState("");
  const [search, filter] = useState("");
  const [editing, edit] = useState<Schedule>();
  const [draft, draftInvoice] = useState(false);
  useEffect(() => {
    window.scrollTo(0, 0);
    fail("");
  }, [panel]);
  function go(id: string) {
    history.pushState({}, "", id === "landing" ? "/" : "/" + id);
    select(id);
    setReserveId("");
    show("");
    filter("");
    popup(false);
    fail("");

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
        save={(rules, name, reserves) =>
          action({ kind: "Split", rules, name, reserves }, () => {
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
  const hasReserve = d.reserves.length > 0;
  const activeReserve = d.reserves.find((r) => r.id === reserveId);
  const find = (s: string) => s.toLowerCase().includes(search.trim().toLowerCase());
  const title = views.find((x) => x[0] === view)?.[1] || (view === "safety" ? "Security" : "Settings");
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
  const descriptions: Record<string, string> = {
    payments: "Create and track invoices and payment links.",
    customers: "Manage your customers and their payment history.",
    transfers: "Send XLM now or schedule payments from your available balance or a reserve.",
    reserves: "Set money aside automatically or save towards a goal.",
    activity: "Track your payments and transfers. Select a transaction hash to view it on Stellar.",
  };
  const viewTitle = (
    <div className="panel-heading workspace-title">
      <div>
        <h1>{view === "home" ? "Welcome back, " + d.name : title}</h1>
        {descriptions[view] && <p>{descriptions[view]}</p>}
      </div>
      <div className="btn-row">
        {view === "home" && (
          <button className="plain create-link" onClick={() => newInvoice("", true)}>
            <svg
              width="17"
              height="17"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M10 13a5 5 0 0 0 7 0l4-4a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7 0l-4 4a5 5 0 0 0 7 7l2-2" />
            </svg>
            Payment link
          </button>
        )}
        {view === "customers" && (
          <button className="btn primary" onClick={addCustomer}>
            Add customer
          </button>
        )}
        {["home", "payments"].includes(view) && (
          <button className="btn primary" onClick={() => newInvoice("", links)}>
            {view === "home" && <span aria-hidden="true">＋</span>}
            {links ? "New payment link" : "New invoice"}
          </button>
        )}
        {["transfers", "reserves", "activity"].includes(view) && (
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
        <div>
          <h2>Payment split</h2>
          <p>Choose how each customer payment is divided.</p>
        </div>
        <button className="plain" onClick={() => show("split")}>
          Edit split
        </button>
      </div>
      <Distribution rules={d.rules} addresses={view === "transfers"} />
    </section>
  );
  function content() {
    if (panel === "businessDetails")
      return (
        <section className="glass sheet focused compact">
          <div className="panel-heading">
            <h2>Business details</h2>
            <button className="plain" onClick={() => show("")}>
              Cancel
            </button>
          </div>
          <form
            onSubmit={(e) => {
              const name = String(formData(e).name).trim();
              if (!name) return fail("Enter your business name.");
              action({ kind: "Split", name, rules: d.rules, reserves: d.reserves });
            }}
          >
            <label>
              Business name
              <input name="name" defaultValue={d.name} autoComplete="organization" maxLength={80} required />
            </label>
            <small>Customers see this name when they open a payment link or invoice.</small>
            <button className="btn primary">Authorize with passkey</button>
          </form>
        </section>
      );

    if (panel === "newReserve" || (panel === "editReserve" && activeReserve))
      return (
        <ReserveEditor
          data={d}
          existing={panel === "editReserve" ? activeReserve : undefined}
          busy={busy}
          cancel={() => show(panel === "editReserve" ? "reserveDetail" : "")}
          save={(reserves, rules) => action({ kind: "Split", rules, reserves, name: d.name })}
        />
      );
    if (panel === "reserveDetail" && activeReserve)
      return (
        <>
          <ReserveDetail data={d} fund={activeReserve} open={show} schedule={() => schedule()} />
          <section className="sheet glass">
            <h2>Activity</h2>
            <Activity items={reserveEntries(d, activeReserve.id)} />
          </section>
        </>
      );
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
    if (["save", "withdraw", "send", "transfer", "schedule", "topup"].includes(panel))
      return (
        <Money
          panel={panel}
          initialReserve={view === "reserves" ? activeReserve?.id : undefined}
          edit={panel === "schedule" ? editing : undefined}
          data={d}
          busy={busy}
          cancel={() => show(view === "reserves" && activeReserve ? "reserveDetail" : "")}
          confirm={(v) =>
            v.kind === "Deposit" || v.kind === "TopUp"
              ? run(() => deposit(phase, v.amount, main, v.reserveId))
              : action(v)
          }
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
              {!inv.quote && <Equivalent amount={inv.amount} />}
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
              <Distribution
                rules={inv.rules}
                amount={inv.amount}
                reserves={d.reserves}
                allocations={!inv.reusable ? settled[0]?.allocations : undefined}
              />
              {inv.status === "open" && inv.rules.some((r) => r.save) && (
                <small>Actual amounts depend on the reserve balances at checkout.</small>
              )}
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
          <Overview
            data={d}
            labels={labels}
            next={next}
            hasReserve={hasReserve}
            go={go}
            schedule={() => {
              go("transfers");
              schedule();
            }}
            refresh={() => run(() => post("sync"))}
            edit={() => show("split")}
          />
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
            <div className="payment-totals">
              <div>
                <small>Total received before splits</small>
                <strong>{fmt(sum(payments))}</strong>
                <Equivalent amount={sum(payments)} />
              </div>
              <div>
                <small>Unpaid invoices</small>
                <strong>{outstanding.length}</strong>
              </div>
            </div>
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
                ? "Share one link and accept payments from multiple customers."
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
    if (view === "transfers")
      return (
        <>
          {viewTitle}
          <div className="ledger-grid">
            <section className="sheet glass">
              <div>
                <span className="eyebrow">Available</span>
                <strong className="big">{fmt(d.business)}</strong>
                <Equivalent amount={d.business} primary />
              </div>
              <div>
                {d.external !== undefined && (
                  <>
                    <small>External wallet</small>
                    <b>{fmt(d.external)}</b>
                    <Equivalent amount={d.external} />
                  </>
                )}
                <small>Receiving address</small>
                <Address value={main} />
              </div>
              <div className="btn-row">
                <button className="btn primary" onClick={() => show("transfer")}>
                  Send XLM
                </button>
                {!smart && (
                  <button className="btn" onClick={() => show("topup")}>
                    Add funds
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
              <button className="plain" onClick={() => go("reserves")}>
                View reserves →
              </button>
            </section>
            {split}
          </div>
          <section className="glass sheet">
            <div className="panel-heading">
              <div>
                <h2>Scheduled payments</h2>
                <p>Approve once with your passkey. Each payment uses only the balance you choose.</p>
              </div>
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
                    <small>From {sourceFor(d, s.reserveId).name}</small>
                    <small>
                      {s.paused ? "Paused" : s.cadence + " · " + new Date(s.due * 1000).toLocaleString()}
                    </small>
                  </span>
                  <span>
                    <b>{fmt(s.amount)}</b>
                    <Equivalent amount={s.amount} />
                  </span>
                </div>
                <Address value={s.recipient} />
                {BigInt(s.amount) > BigInt(sourceFor(d, s.reserveId).balance) && (
                  <p>
                    Add {fmt(BigInt(s.amount) - BigInt(sourceFor(d, s.reserveId).balance))} before the due
                    date to avoid a skipped payment.
                  </p>
                )}
                <div className="btn-row">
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
        </>
      );
    if (view === "reserves")
      return (
        <>
          {viewTitle}
          <Reserves
            data={d}
            create={() => {
              setReserveId("");
              show("newReserve");
            }}
            open={(id) => {
              setReserveId(id);
              show("reserveDetail");
            }}
          />
        </>
      );
    if (view === "activity")
      return (
        <>
          {viewTitle}
          <div className="overview history-page">
            <RecentActivity data={d} labels={labels} go={go} full />
          </div>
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
            <h2>Reserve transfer limit</h2>
            <p>This applies to withdrawals, transfers and scheduled payments from every reserve.</p>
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
        <section className="glass preferences" aria-label="Workspace settings">
          <div className="pref-group">
            <h2>Business</h2>
            <div>
              <span>
                <b>{d.name}</b>
                <small>Business name</small>
              </span>
              <button className="plain" onClick={() => show("businessDetails")}>
                Edit details
              </button>
            </div>
            <div>
              <span>
                <b>Receiving address and payment split</b>
                <Address value={main} />
                <small>{d.rules.map((r) => r.label + " " + r.bps / 100 + "%").join(" · ")}</small>
              </span>
              <button className="plain" onClick={() => show("split")}>
                Edit split
              </button>
            </div>
          </div>
          <div className="pref-group">
            <h2>Preferences</h2>
            <div>
              <span>
                <b>Display currency</b>
                <small>Show current estimates alongside XLM on this device.</small>
              </span>
              <CurrencyPicker />
            </div>
            <div>
              <span>
                <b>Transaction history</b>
                <small>Download a record of your payments and transfers.</small>
              </span>
              <button className="plain" onClick={() => downloadCsv().catch((e) => fail(reason(e)))}>
                Download CSV
              </button>
            </div>
          </div>
          <div className="pref-group">
            <h2>Account</h2>
            <div>
              <span>
                <b>Security</b>
                <small>Account recovery, transfer limits and emergency freeze.</small>
              </span>
              <button className="plain" onClick={() => go("safety")}>
                Manage security
              </button>
            </div>
            <div>
              <span>
                <b>Current session</b>
                <small>Sign out of Payllar on this device.</small>
              </span>
              <button className="plain" onClick={logout}>
                Sign out
              </button>
            </div>
          </div>
        </section>
      </>
    );
  }
  return frame(
    <CurrencyProvider>
      <main className="window">{content()}</main>
    </CurrencyProvider>,
  );
}
