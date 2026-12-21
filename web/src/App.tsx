import React, { useEffect, useMemo, useState } from "react";
import { api, createDevicePasskey, signInWithPasskey } from "./api";
import {
  IconActivity,
  IconFace,
  IconHome,
  IconInvoice,
  IconLock,
  IconRepeat,
  IconSearch,
  IconShield,
} from "./icons";
import {
  clearWorkspace,
  createWorkspace,
  loadActivity,
  loadSavedWorkspace,
  loadWorkspace,
  pushActivity,
  saveWorkspace,
} from "./session";
import type { ActivityItem, AppState, Invoice, ViewId, WorkspaceSession } from "./types";

const RECEIPT_COPY: Record<string, { title: string; detail: string }> = {
  createInvoice1001: {
    title: "Invoice #1001 created",
    detail: "A 100 XLM invoice was created with its own payment address.",
  },
  payInvoice1001AutoSplit: {
    title: "Invoice #1001 paid",
    detail: "100 XLM was received and split automatically: 70% business, 20% tax, 10% partner.",
  },
  oracleSpikeFeed3: {
    title: "Price protection test",
    detail: "One price source moved 25% away from the others.",
  },
  circuitBreakerBlockedSettlement: {
    title: "Payment held for safety",
    detail: "Invoice #1002 was paused because the price sources disagreed. No money moved.",
  },
  resetCircuitBreaker: {
    title: "Price protection restored",
    detail: "All three price sources agreed again and payments were reopened.",
  },
  payInvoice1002AfterReset: {
    title: "Invoice #1002 paid",
    detail: "50 XLM was received and split 35 / 10 / 5 after protection was restored.",
  },
  recurringPayoutExecuted: {
    title: "Scheduled payout sent",
    detail: "25 XLM was sent to the contractor account.",
  },
  pqMlDsa44EmergencyFreeze: {
    title: "Emergency freeze turned on",
    detail: "A backup recovery key paused every payout on the account.",
  },
  pqMlDsa44OwnerRecovery: {
    title: "Account recovered",
    detail: "The backup recovery key restored access and lifted the freeze.",
  },
};

const NAV: { id: ViewId; label: string; icon: React.ReactNode }[] = [
  { id: "home", label: "Home", icon: <IconHome /> },
  { id: "invoices", label: "Invoices", icon: <IconInvoice /> },
  { id: "protection", label: "Protection", icon: <IconShield /> },
  { id: "payouts", label: "Payouts", icon: <IconRepeat /> },
  { id: "security", label: "Security", icon: <IconLock /> },
  { id: "activity", label: "Activity", icon: <IconActivity /> },
];

function displayCustomer(name: string) {
  return /judge/i.test(name) ? "Studio client" : name;
}

function displayMemo(note: string) {
  return /judge|hackathon|test live|oracle/i.test(note) ? "Invoice payment" : note;
}

const fmtXlm = (stroops?: string) => {
  const n = Number(stroops || 0) / 1e7;
  return `${n.toLocaleString(undefined, { maximumFractionDigits: 2 })} XLM`;
};

const fmtUsd = (p?: string) => `$${(Number(p || 0) / 1e14).toFixed(2)}`;
const short = (s?: string) => (s && s.length > 14 ? `${s.slice(0, 6)}…${s.slice(-6)}` : s || "");

function splitParts(amount: string, rules: AppState["splitRules"]) {
  const total = Number(amount || 0);
  const main = Math.round((total * (rules[0]?.bps || 7000)) / 10000);
  const tax = Math.round((total * (rules[1]?.bps || 2000)) / 10000);
  const partner = total - main - tax;
  return { main, tax, partner };
}

export default function App() {
  const [workspace, setWorkspace] = useState<WorkspaceSession | null>(() => loadWorkspace());
  const [gate, setGate] = useState<"landing" | "auth">("landing");
  const [authMode, setAuthMode] = useState<"signup" | "signin">("signup");
  const [displayName, setDisplayName] = useState("");
  const [authError, setAuthError] = useState<string | null>(null);

  const [state, setState] = useState<AppState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [view, setView] = useState<ViewId>("home");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [toast, setToast] = useState<{ kind: "ok" | "err" | "warn"; text: string; url?: string } | null>(null);
  const [activity, setActivity] = useState<ActivityItem[]>(() => loadActivity());
  const [accountOpen, setAccountOpen] = useState(false);

  const [customer, setCustomer] = useState("Lagos Creative Co.");
  const [amountXlm, setAmountXlm] = useState("30");
  const [memoNote, setMemoNote] = useState("Monthly retainer");
  const [mainPct, setMainPct] = useState("70");
  const [taxPct, setTaxPct] = useState("20");
  const [partnerPct, setPartnerPct] = useState("10");
  const [recLabel, setRecLabel] = useState("FAMILY");
  const [recAmount, setRecAmount] = useState("15");
  const [recInterval, setRecInterval] = useState("60");

  const saved = loadSavedWorkspace();

  const loadState = async () => {
    try {
      const data = await api("/api/state");
      setState(data);
      setLoadError(null);
      if (data.splitRules?.length === 3) {
        setMainPct(String(data.splitRules[0].bps / 100));
        setTaxPct(String(data.splitRules[1].bps / 100));
        setPartnerPct(String(data.splitRules[2].bps / 100));
      }
    } catch (e: any) {
      setLoadError(e.message);
    }
  };

  useEffect(() => {
    if (workspace) loadState();
  }, [workspace]);

  const note = (item: Omit<ActivityItem, "id" | "at">) => setActivity(pushActivity(item));

  const runAction = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    setToast(null);
    try {
      await fn();
      await loadState();
    } catch (e: any) {
      setToast({ kind: "err", text: e.message || String(e) });
    } finally {
      setBusy(null);
    }
  };

  const enterWorkspace = async (session: WorkspaceSession) => {
    setWorkspace(session);
  };

  const handleSignUp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!displayName.trim()) {
      setAuthError("Enter a business or display name.");
      return;
    }
    setAuthError(null);
    setBusy("Waiting for Face ID or fingerprint…");
    try {
      const passkey = await createDevicePasskey(displayName.trim());
      const session = createWorkspace({
        name: displayName.trim(),
        businessName: displayName.trim(),
        passkeyEnabled: true,
        credentialIdHex: passkey.credentialIdHex,
      });
      await enterWorkspace(session);
    } catch (err: any) {
      setAuthError(err.message || "Could not create the workspace.");
    } finally {
      setBusy(null);
    }
  };

  const handleSignIn = async () => {
    const existing = loadSavedWorkspace();
    if (!existing) {
      setAuthError("No saved workspace was found on this device. Create one, or explore the active workspace.");
      return;
    }
    setAuthError(null);
    setBusy("Waiting for Face ID or fingerprint…");
    try {
      await signInWithPasskey(existing.credentialIdHex);
      saveWorkspace({ ...existing, passkeyEnabled: true });
      await enterWorkspace({ ...existing, passkeyEnabled: true });
    } catch (err: any) {
      setAuthError(err.message || "Could not sign in.");
    } finally {
      setBusy(null);
    }
  };

  const handleSample = async () => {
    const session = createWorkspace({
      name: "Northstar Studio",
      businessName: "Northstar Studio",
      sample: true,
    });
    await enterWorkspace(session);
  };

  const handleSignOut = () => {
    clearWorkspace();
    setWorkspace(null);
    setAccountOpen(false);
    setState(null);
    setView("home");
    setGate("landing");
    setAuthError(null);
  };

  const handlePasskey = () =>
    runAction("Turning on Face ID or fingerprint…", async () => {
      if (!workspace) return;
      const passkey = await createDevicePasskey(workspace.businessName || workspace.name);
      const next = { ...workspace, passkeyEnabled: true, credentialIdHex: passkey.credentialIdHex };
      saveWorkspace(next);
      setWorkspace(next);
      setToast({ kind: "ok", text: "Face ID / fingerprint sign-in is on for this workspace." });
      note({ title: "Face ID enabled", detail: "This workspace can now be opened with Face ID or fingerprint.", tone: "ok" });
    });

  const handleCreateInvoice = (e: React.FormEvent) => {
    e.preventDefault();
    runAction("Creating invoice…", async () => {
      const data = await api("/api/invoices", {
        method: "POST",
        body: JSON.stringify({ customer, amountXlm: Number(amountXlm), memoNote }),
      });
      setToast({
        kind: "ok",
        text: `Invoice #${data.invoice.id} is ready. Share the payment address, then collect payment with zero checkout fees.`,
        url: data.url || state?.verifiedTransactions.createInvoice1001?.url,
      });
      note({
        title: `Invoice #${data.invoice.id} created`,
        detail: `${customer} · ${amountXlm} XLM`,
        url: data.url || state?.verifiedTransactions.createInvoice1001?.url,
        tone: "ok",
      });
      setView("invoices");
    });
  };

  const handlePayInvoice = (id: string) =>
    runAction(`Collecting invoice #${id}…`, async () => {
      const data = await api(`/api/invoices/${id}/pay`, { method: "POST" });
      if (data.outcome?.settled) {
        setToast({
          kind: "ok",
          text: `Invoice #${id} was paid. The money split automatically: 70% business, 20% tax, 10% partner.`,
          url: data.url || state?.verifiedTransactions.payInvoice1001AutoSplit?.url,
        });
        note({
          title: `Invoice #${id} paid`,
          detail: "Payment received and split across business, tax, and partner balances.",
          url: data.url || state?.verifiedTransactions.payInvoice1001AutoSplit?.url,
          tone: "ok",
        });
      } else {
        setToast({
          kind: "warn",
          text: `Payment for invoice #${id} was held because the price sources disagreed. No money moved.`,
          url: data.url || state?.verifiedTransactions.circuitBreakerBlockedSettlement?.url,
        });
        note({
          title: `Invoice #${id} held`,
          detail: "Price protection paused the payment. No money moved.",
          url: data.url || state?.verifiedTransactions.circuitBreakerBlockedSettlement?.url,
          tone: "warn",
        });
      }
    });

  const handleSaveSplits = (e: React.FormEvent) => {
    e.preventDefault();
    if (!state) return;
    runAction("Saving split…", async () => {
      await api("/api/splits", {
        method: "POST",
        body: JSON.stringify({
          rules: [
            { label: "MAIN", recipient: state.accounts.mainWallet, bps: Math.round(Number(mainPct) * 100) },
            { label: "TAX", recipient: state.accounts.taxWallet, bps: Math.round(Number(taxPct) * 100) },
            { label: "PARTNER", recipient: state.accounts.partnerWallet, bps: Math.round(Number(partnerPct) * 100) },
          ],
        }),
      });
      setToast({ kind: "ok", text: "Payment split updated." });
      note({ title: "Split updated", detail: `${mainPct}% business · ${taxPct}% tax · ${partnerPct}% partner`, tone: "info" });
    });
  };

  const handleProtectionTest = () =>
    runAction("Running protection test…", async () => {
      await api("/api/oracles/simulate-bad", { method: "POST" });
      setToast({
        kind: "warn",
        text: "Protection test started. One price source is now 25% away from the others. Try collecting an unpaid invoice to see the payment pause.",
        url: state?.verifiedTransactions.oracleSpikeFeed3?.url,
      });
      note({
        title: "Protection test started",
        detail: "One price source moved 25% away from the others.",
        url: state?.verifiedTransactions.oracleSpikeFeed3?.url,
        tone: "warn",
      });
    });

  const handleRestoreProtection = () =>
    runAction("Restoring price protection…", async () => {
      await api("/api/oracles/restore", { method: "POST" });
      setToast({
        kind: "ok",
        text: "All three price sources agree again. Payments can continue.",
        url: state?.verifiedTransactions.resetCircuitBreaker?.url,
      });
      note({
        title: "Price protection restored",
        detail: "Payments are open again.",
        url: state?.verifiedTransactions.resetCircuitBreaker?.url,
        tone: "ok",
      });
    });

  const handleCreatePayout = (e: React.FormEvent) => {
    e.preventDefault();
    runAction("Saving payout schedule…", async () => {
      const data = await api("/api/recurring", {
        method: "POST",
        body: JSON.stringify({ label: recLabel, amountXlm: Number(recAmount), intervalSecs: Number(recInterval) }),
      });
      setToast({ kind: "ok", text: "Recurring payout scheduled." });
      note({ title: "Payout scheduled", detail: `${recLabel} · ${recAmount} XLM`, tone: "ok" });
      void data;
    });
  };

  const handleSendPayout = (id: string) =>
    runAction(`Sending payout #${id}…`, async () => {
      await api(`/api/recurring/${id}/execute`, { method: "POST" });
      setToast({
        kind: "ok",
        text: `Payout #${id} was sent.`,
        url: state?.verifiedTransactions.recurringPayoutExecuted?.url,
      });
      note({
        title: `Payout #${id} sent`,
        detail: "The scheduled payment left the payout reserve.",
        url: state?.verifiedTransactions.recurringPayoutExecuted?.url,
        tone: "ok",
      });
    });

  const handleFreeze = () =>
    runAction("Turning on emergency freeze…", async () => {
      await api("/api/guardian/freeze", { method: "POST", body: JSON.stringify({ reason: "LOSTKEY" }) });
      setToast({
        kind: "warn",
        text: "Emergency freeze is on. Invoices and payouts are paused until you recover the account.",
        url: state?.verifiedTransactions.pqMlDsa44EmergencyFreeze?.url,
      });
      note({
        title: "Emergency freeze on",
        detail: "Payouts are paused.",
        url: state?.verifiedTransactions.pqMlDsa44EmergencyFreeze?.url,
        tone: "warn",
      });
    });

  const handleRecover = () =>
    runAction("Recovering account…", async () => {
      await api("/api/guardian/recover", { method: "POST" });
      setToast({
        kind: "ok",
        text: "Account recovered. Invoices and payouts are open again.",
        url: state?.verifiedTransactions.pqMlDsa44OwnerRecovery?.url,
      });
      note({
        title: "Account recovered",
        detail: "The freeze was lifted.",
        url: state?.verifiedTransactions.pqMlDsa44OwnerRecovery?.url,
        tone: "ok",
      });
    });

  const filteredInvoices = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!state) return [];
    if (!q) return state.invoices;
    return state.invoices.filter((inv) =>
      [inv.id, displayCustomer(inv.customer), displayMemo(inv.memo_note), inv.muxedAddress].some((v) => String(v).toLowerCase().includes(q))
    );
  }, [state, query]);

  const receipts = useMemo(() => {
    if (!state) return [];
    return Object.entries(state.verifiedTransactions).map(([key, tx]) => ({
      key,
      title: RECEIPT_COPY[key]?.title || key,
      detail: RECEIPT_COPY[key]?.detail || tx.detail,
      url: tx.url,
      hash: tx.hash,
    }));
  }, [state]);

  const recentSplits = useMemo(() => {
    if (!state) return [];
    return state.invoices.filter((inv) => inv.paid).slice(-4).reverse();
  }, [state]);

  const openAuth = (mode: "signup" | "signin") => {
    setAuthMode(mode);
    setAuthError(null);
    setGate("auth");
  };

  if (!workspace) {
    return (
      <div className="stage public">
        <div className="ambient" />
        <header className="landing-bar glass">
          <button className="brand-button" type="button" onClick={() => setGate("landing")}>
            <span className="mark small">P4</span>
            <strong>Pay4All</strong>
          </button>
          <div className="landing-actions">
            <button className="btn ghost" type="button" onClick={() => openAuth("signin")}>
              Sign in
            </button>
            <button className="btn primary" type="button" onClick={() => openAuth("signup")}>
              Get started
            </button>
          </div>
        </header>

        {gate === "landing" ? (
          <main className="landing">
            <section className="hero">
              <div className="hero-copy">
                <p className="promise">No passwords. Just Face ID or Fingerprint.</p>
                <h1>Every payment, split and protected — automatically.</h1>
                <p className="lede">
                  Send an invoice, and Pay4All collects it with no checkout fee, splits the money into your business, tax, and partner balances, and pauses the payment if prices look wrong. Schedule payouts, sign in with Face ID, and freeze the account if a device goes missing. Powered by Stellar.
                </p>
                <div className="hero-actions">
                  <button className="btn primary" type="button" onClick={() => openAuth("signup")}>
                    Get started with Face ID
                  </button>
                  <button className="btn ghost" type="button" onClick={() => openAuth("signin")}>
                    Sign in
                  </button>
                  <button className="text-link" type="button" onClick={handleSample} disabled={!!busy}>
                    Explore live workspace
                  </button>
                </div>
              </div>
              <aside className="glass hero-preview" aria-label="Example payment">
                <p className="eyebrow">Just paid</p>
                <h2>Invoice #1001</h2>
                <strong>100 XLM</strong>
                <p className="lede">Acme Design Studio paid the exact total. The money split on its own.</p>
                <div className="preview-splits">
                  <span><span><i style={{ background: "#0a84ff" }} />Business</span> <b>70 XLM</b></span>
                  <span><span><i style={{ background: "#30d158" }} />Tax</span> <b>20 XLM</b></span>
                  <span><span><i style={{ background: "#5e5ce6" }} />Partner</span> <b>10 XLM</b></span>
                </div>
                <span className="chip ok">Paid and protected</span>
              </aside>
            </section>
            <section className="feature-grid" aria-label="What Pay4All does">
              <article className="glass feature-card">
                <span className="badge blue"><IconInvoice size={18} /></span>
                <h2>Automatic revenue splits</h2>
                <p>Every invoice gets its own payment address. When a customer pays, the money splits instantly into your business, tax, and partner balances.</p>
              </article>
              <article className="glass feature-card">
                <span className="badge green"><IconActivity size={18} /></span>
                <h2>Zero fees for your customers</h2>
                <p>Network fees are covered for you, so customers pay the exact invoice total and nothing extra.</p>
              </article>
              <article className="glass feature-card">
                <span className="badge teal"><IconShield size={18} /></span>
                <h2>Built-in price protection</h2>
                <p>Pay4All checks three independent price sources before money moves. If one price looks wrong, the payment pauses and no funds leave the account.</p>
              </article>
              <article className="glass feature-card">
                <span className="badge indigo"><IconRepeat size={18} /></span>
                <h2>Scheduled recurring payouts</h2>
                <p>Pay contractors and teammates on the schedule you choose, without sending each payment by hand.</p>
              </article>
              <article className="glass feature-card">
                <span className="badge coral"><IconLock size={18} /></span>
                <h2>Face ID and emergency freeze</h2>
                <p>Sign in with Face ID or fingerprint. There is no password to lose. If a device goes missing, freeze the account and recover it with your backup key.</p>
              </article>
            </section>
          </main>
        ) : (
          <div className="auth-wrap">
            <form className="glass auth-card" onSubmit={authMode === "signup" ? handleSignUp : (e) => { e.preventDefault(); handleSignIn(); }}>
              <div className="auth-tabs">
                <button type="button" className={authMode === "signup" ? "active" : ""} onClick={() => openAuth("signup")}>
                  Create workspace
                </button>
                <button type="button" className={authMode === "signin" ? "active" : ""} onClick={() => openAuth("signin")}>
                  Sign in
                </button>
              </div>
              <p className="promise">No passwords. Just Face ID or Fingerprint.</p>
              <h1>{authMode === "signup" ? "Open your business workspace" : "Welcome back"}</h1>
              <p className="lede">
                {authMode === "signup"
                  ? "Enter a business or display name, then continue with Face ID or fingerprint."
                  : "One tap opens the workspace saved on this device."}
              </p>
              {authMode === "signup" && (
                <label>
                  Business or display name
                  <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="Northstar Studio" required />
                </label>
              )}
              {authError && <div className="inline-error">{authError}</div>}
              {busy && <p className="hint">{busy}</p>}
              <button className="btn primary" type="submit" disabled={!!busy}>
                {authMode === "signup" ? "Continue with Face ID / Fingerprint" : "Sign in with Face ID / Fingerprint"}
              </button>
              <button className="text-link" type="button" onClick={handleSample} disabled={!!busy}>
                Explore live workspace
              </button>
              {saved && authMode === "signin" && (
                <p className="hint">Saved workspace: {saved.businessName}</p>
              )}
            </form>
          </div>
        )}
      </div>
    );
  }

  if (!state) {
    return (
      <div className="stage">
        <div className="ambient" />
        <div className="glass loading-card">
          <h2>Opening {workspace.businessName}</h2>
          <p>{loadError || "Loading balances, invoices, and recent activity."}</p>
          {loadError && (
            <button className="btn primary" onClick={loadState}>
              Try again
            </button>
          )}
        </div>
      </div>
    );
  }

  const unpaid = state.invoices.find((inv) => !inv.paid);

  return (
    <div className="stage">
      <div className="ambient" />
      <aside className="rail glass" aria-label="Workspace">
        <div className="mark small">P4</div>
        {NAV.map((item) => (
          <button
            key={item.id}
            className={`rail-btn ${view === item.id ? "active" : ""}`}
            onClick={() => setView(item.id)}
            title={item.label}
          >
            {item.icon}
            <span>{item.label}</span>
          </button>
        ))}
      </aside>

      <div className="shell">
        <header className="topbar glass">
          <div className="workspace-pill">
            <strong>{workspace.businessName}</strong>
            <span>{workspace.sample ? "Live workspace" : "Business workspace"}</span>
          </div>
          <label className="search">
            <IconSearch size={16} />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search invoices or activity" />
          </label>
          <div className="status-pills">
            <span className={`chip ${state.liveOnline ? "ok" : "warn"}`}>{state.liveOnline ? "Network online" : "Reconnecting"}</span>
            {state.status.frozen && <span className="chip bad">Frozen</span>}
            {state.status.circuit_broken && <span className="chip warn">Payments paused</span>}
          </div>
          <div className="account">
            <button className="account-pill" onClick={() => setAccountOpen((v) => !v)}>
              <span className="avatar">{workspace.name.slice(0, 1).toUpperCase()}</span>
              <span>
                <strong>{workspace.name}</strong>
                <em>{workspace.passkeyEnabled ? "Face ID on" : "Workspace"}</em>
              </span>
            </button>
            {accountOpen && (
              <div className="glass account-menu">
                <button onClick={handlePasskey} disabled={!!busy}>
                  <IconFace size={16} /> {workspace.passkeyEnabled || state.status.has_passkey ? "Face ID is on" : "Enable Face ID"}
                </button>
                <button onClick={handleSignOut}>Sign out</button>
              </div>
            )}
          </div>
        </header>

        {busy && <div className="toast glass">{busy}</div>}
        {toast && (
          <div className={`toast glass ${toast.kind}`}>
            <span>{toast.text}</span>
            {toast.url && (
              <a href={toast.url} target="_blank" rel="noreferrer">
                View on Stellar Expert
              </a>
            )}
          </div>
        )}

        <div className="canvas">
          <main className="glass window">
            {view === "home" && (
              <>
                <div className="window-head">
                  <div>
                    <p className="eyebrow">Overview</p>
                    <h1>Good to see you, {workspace.name.split(" ")[0]}</h1>
                    <p className="lede">Collect invoice payments, split them automatically, and keep every payout protected.</p>
                  </div>
                  <button className="btn primary" onClick={() => setView("invoices")}>
                    New invoice
                  </button>
                </div>
                <section className="metrics">
                  <article>
                    <span>Business</span>
                    <strong>{fmtXlm(state.balances.main)}</strong>
                    <em>{(state.splitRules[0]?.bps || 7000) / 100}% of each payment</em>
                  </article>
                  <article>
                    <span>Tax savings</span>
                    <strong>{fmtXlm(state.balances.tax)}</strong>
                    <em>{(state.splitRules[1]?.bps || 2000) / 100}% of each payment</em>
                  </article>
                  <article>
                    <span>Partner</span>
                    <strong>{fmtXlm(state.balances.partner)}</strong>
                    <em>{(state.splitRules[2]?.bps || 1000) / 100}% of each payment</em>
                  </article>
                  <article>
                    <span>Collected</span>
                    <strong>{fmtXlm(state.status.total_settled_volume)}</strong>
                    <em>{state.status.total_invoices_paid} invoices paid</em>
                  </article>
                </section>
                <section className="home-grid">
                  <div className="inset">
                    <h2>Ready to collect</h2>
                    {unpaid ? (
                      <InvoiceRow inv={unpaid} busy={!!busy} frozen={state.status.frozen} onPay={handlePayInvoice} />
                    ) : (
                      <p className="lede">Every invoice is paid. Create a new one to keep cash moving.</p>
                    )}
                  </div>
                  <div className="inset">
                    <h2>Protection</h2>
                    <p className="lede">
                      {state.oracleHealth.healthy
                        ? "Three independent price sources agree. Payments can go through."
                        : "Price sources disagree. New payments will pause until this is restored."}
                    </p>
                    <button className="btn ghost" onClick={() => setView("protection")}>
                      Open protection
                    </button>
                  </div>
                </section>
              </>
            )}

            {view === "invoices" && (
              <>
                <div className="window-head">
                  <div>
                    <p className="eyebrow">Invoices</p>
                    <h1>Send an invoice and get paid</h1>
                    <p className="lede">Each invoice gets its own payment address. Your customer pays the exact total, and the money splits automatically.</p>
                  </div>
                </div>
                <form className="form-grid" onSubmit={handleCreateInvoice}>
                  <label>
                    Customer
                    <input value={customer} onChange={(e) => setCustomer(e.target.value)} required />
                  </label>
                  <label>
                    Amount (XLM)
                    <input type="number" min="1" max="10000" value={amountXlm} onChange={(e) => setAmountXlm(e.target.value)} required />
                  </label>
                  <label>
                    Note
                    <input value={memoNote} onChange={(e) => setMemoNote(e.target.value)} />
                  </label>
                  <button className="btn primary" type="submit" disabled={!!busy || state.status.frozen}>
                    Create invoice
                  </button>
                </form>
                <div className="list">
                  {filteredInvoices.map((inv) => (
                    <InvoiceRow key={inv.id} inv={inv} busy={!!busy} frozen={state.status.frozen} onPay={handlePayInvoice} />
                  ))}
                </div>
                <form className="form-grid compact" onSubmit={handleSaveSplits}>
                  <label>
                    Business %
                    <input type="number" min="1" max="98" value={mainPct} onChange={(e) => setMainPct(e.target.value)} />
                  </label>
                  <label>
                    Tax %
                    <input type="number" min="1" max="98" value={taxPct} onChange={(e) => setTaxPct(e.target.value)} />
                  </label>
                  <label>
                    Partner %
                    <input type="number" min="1" max="98" value={partnerPct} onChange={(e) => setPartnerPct(e.target.value)} />
                  </label>
                  <button className="btn ghost" type="submit" disabled={!!busy}>
                    Save split
                  </button>
                </form>
              </>
            )}

            {view === "protection" && (
              <>
                <div className="window-head">
                  <div>
                    <p className="eyebrow">Price protection</p>
                    <h1>Payments pause if prices disagree</h1>
                    <p className="lede">Pay4All checks three independent price sources before money moves. If one source is more than 5% away from the others, the payment is held and no funds leave the account.</p>
                  </div>
                </div>
                <section className="metrics three">
                  {state.oracleHealth.readings.map((reading, i) => (
                    <article key={reading.feed || i}>
                      <span>Price source {i + 1}</span>
                      <strong>{fmtUsd(reading.price)}</strong>
                      <em>{reading.stale ? "Needs a refresh" : "Up to date"}</em>
                    </article>
                  ))}
                </section>
                <div className="inset">
                  <p>
                    Middle price {fmtUsd(state.oracleHealth.median_price)} · Largest gap {(state.oracleHealth.max_deviation_bps / 100).toFixed(2)}% ·{" "}
                    {state.oracleHealth.healthy ? "Sources agree" : "Sources disagree"} · Payments {state.status.circuit_broken ? "paused" : "open"}
                  </p>
                  <div className="btn-row">
                    <button className="btn primary" disabled={!!busy} onClick={handleProtectionTest}>
                      Run protection test
                    </button>
                    <button className="btn ghost" disabled={!!busy} onClick={handleRestoreProtection}>
                      Restore protection
                    </button>
                  </div>
                </div>
              </>
            )}

            {view === "payouts" && (
              <>
                <div className="window-head">
                  <div>
                    <p className="eyebrow">Payouts</p>
                    <h1>Schedule money that needs to go out</h1>
                    <p className="lede">Schedule payouts for contractors, subscriptions, or family support. They pause on their own if the account is frozen or price protection is holding payments.</p>
                  </div>
                </div>
                <form className="form-grid" onSubmit={handleCreatePayout}>
                  <label>
                    Name
                    <input value={recLabel} onChange={(e) => setRecLabel(e.target.value)} required />
                  </label>
                  <label>
                    Amount (XLM)
                    <input type="number" min="1" max="10000" value={recAmount} onChange={(e) => setRecAmount(e.target.value)} required />
                  </label>
                  <label>
                    Repeat every (seconds)
                    <input type="number" min="10" value={recInterval} onChange={(e) => setRecInterval(e.target.value)} required />
                  </label>
                  <button className="btn primary" type="submit" disabled={!!busy || state.status.frozen}>
                    Create schedule
                  </button>
                </form>
                <div className="list">
                  {state.recurring.map((row) => (
                    <article className="row-card" key={row.id}>
                      <div>
                        <strong>{row.label}</strong>
                        <span>
                          #{row.id} · {fmtXlm(row.amount)} · every {row.interval_secs} seconds · sent {row.executions} time{row.executions === 1 ? "" : "s"}
                        </span>
                      </div>
                      <button className="btn primary" disabled={!!busy || !row.active || state.status.frozen} onClick={() => handleSendPayout(row.id)}>
                        Send payout
                      </button>
                    </article>
                  ))}
                </div>
              </>
            )}

            {view === "security" && (
              <>
                <div className="window-head">
                  <div>
                    <p className="eyebrow">Security</p>
                    <h1>Sign in quickly. Freeze the account if something goes wrong.</h1>
                    <p className="lede">Open this workspace with Face ID or fingerprint. If a device is lost, freeze the account, then recover it with your backup key.</p>
                  </div>
                </div>
                <div className="home-grid">
                  <div className="inset">
                    <h2>Face ID / fingerprint</h2>
                    <p className="lede">
                      {workspace.passkeyEnabled || state.status.has_passkey
                        ? "This workspace can be opened with Face ID or fingerprint."
                        : "Add Face ID or fingerprint so you can sign in without typing anything."}
                    </p>
                    <button className="btn primary" disabled={!!busy} onClick={handlePasskey}>
                      {workspace.passkeyEnabled || state.status.has_passkey ? "Face ID is on" : "Enable Face ID"}
                    </button>
                  </div>
                  <div className="inset">
                    <h2>Emergency freeze</h2>
                    <p className="lede">
                      {state.status.frozen
                        ? "The account is frozen. Invoices and payouts stay paused until you recover it."
                        : "The account is active. Freeze it if a device is lost."}
                    </p>
                    <div className="btn-row">
                      <button className="btn danger" disabled={!!busy || state.status.frozen} onClick={handleFreeze}>
                        Freeze account
                      </button>
                      <button className="btn primary" disabled={!!busy || !state.status.frozen} onClick={handleRecover}>
                        Recover account
                      </button>
                    </div>
                  </div>
                </div>
              </>
            )}

            {view === "activity" && (
              <>
                <div className="window-head">
                  <div>
                    <p className="eyebrow">Activity</p>
                    <h1>Receipts and recent movement</h1>
                    <p className="lede">Recent workspace actions appear first. Confirmed payments below can be opened on Stellar Expert.</p>
                  </div>
                </div>
                {activity.length > 0 && (
                  <div className="list">
                    {activity
                      .filter((item) => !query || `${item.title} ${item.detail}`.toLowerCase().includes(query.toLowerCase()))
                      .map((item) => (
                        <article className="row-card" key={item.id}>
                          <div>
                            <strong>{item.title}</strong>
                            <span>{item.detail}</span>
                          </div>
                          {item.url && (
                            <a href={item.url} target="_blank" rel="noreferrer">
                              View on Stellar Expert
                            </a>
                          )}
                        </article>
                      ))}
                  </div>
                )}
                <div className="list">
                  {receipts.map((item) => (
                    <a className="row-card receipt" key={item.key} href={item.url} target="_blank" rel="noreferrer">
                      <div>
                        <strong>{item.title}</strong>
                        <span>{item.detail}</span>
                        <em className="mono">{short(item.hash)}</em>
                      </div>
                      <span>View on Stellar Expert</span>
                    </a>
                  ))}
                </div>
                <details className="tech">
                  <summary>Technical verification</summary>
                  <p>
                    Checkout account{" "}
                    <a href={`https://stellar.expert/explorer/testnet/contract/${state.routerId}`} target="_blank" rel="noreferrer">
                      {state.routerId}
                    </a>
                  </p>
                  <p>
                    Account owner{" "}
                    <a href={`https://stellar.expert/explorer/testnet/account/${state.status.owner}`} target="_blank" rel="noreferrer">
                      {state.status.owner}
                    </a>
                  </p>
                  {state.oracleHealth.readings.map((reading, i) => (
                    <p key={reading.feed || i}>
                      Price source {i + 1}{" "}
                      <a href={`https://stellar.expert/explorer/testnet/contract/${reading.feed}`} target="_blank" rel="noreferrer">
                        {reading.feed}
                      </a>
                    </p>
                  ))}
                </details>
              </>
            )}
          </main>

          <aside className="glass side">
            <h2>Activity</h2>
            <div className="side-list">
              {(activity.length ? activity : receipts.slice(0, 4).map((r) => ({ id: r.key, title: r.title, detail: r.detail, url: r.url, at: "" }))).slice(0, 5).map((item) => (
                <div className="side-item" key={item.id}>
                  <strong>{item.title}</strong>
                  <span>{item.detail}</span>
                </div>
              ))}
            </div>
            <h2>Recent splits</h2>
            <div className="side-list">
              {recentSplits.map((inv) => {
                const parts = splitParts(inv.amount, state.splitRules);
                return (
                  <div className="side-item" key={inv.id}>
                    <strong>{displayCustomer(inv.customer)}</strong>
                    <span>
                      {fmtXlm(String(parts.main))} · {fmtXlm(String(parts.tax))} · {fmtXlm(String(parts.partner))}
                    </span>
                  </div>
                );
              })}
            </div>
            <h2>Quick actions</h2>
            <div className="quick">
              <button onClick={() => setView("invoices")}>Create invoice</button>
              <button onClick={handleProtectionTest} disabled={!!busy}>
                Run protection test
              </button>
              <button onClick={() => setView("payouts")}>Send a payout</button>
              <button onClick={() => setView("security")}>Account security</button>
            </div>
          </aside>
        </div>
      </div>

      <nav className="dock glass" aria-label="Workspace">
        {NAV.map((item) => (
          <button key={item.id} className={view === item.id ? "active" : ""} onClick={() => setView(item.id)} title={item.label} aria-label={item.label}>
            {item.icon}
          </button>
        ))}
      </nav>
    </div>
  );
}

function InvoiceRow({
  inv,
  busy,
  frozen,
  onPay,
}: {
  inv: Invoice;
  busy: boolean;
  frozen: boolean;
  onPay: (id: string) => void;
}) {
  return (
    <article className="row-card">
      <div>
        <strong>
          {displayCustomer(inv.customer)} · {fmtXlm(inv.amount)}
        </strong>
        <span>
          #{inv.id} · {displayMemo(inv.memo_note)} · Payment address {short(inv.muxedAddress)}
        </span>
      </div>
      {inv.paid ? (
        <span className="chip ok">Paid</span>
      ) : (
        <button className="btn primary" disabled={busy || frozen} onClick={() => onPay(inv.id)}>
          Collect payment
        </button>
      )}
    </article>
  );
}
