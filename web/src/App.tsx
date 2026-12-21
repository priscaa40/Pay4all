import React, { useEffect, useMemo, useState } from "react";
import { api, createDevicePasskey, PasskeyError, verifyPasskey, webAuthnAvailable } from "./api";
import {
  IconActivity,
  IconFace,
  IconHome,
  IconInvoice,
  IconLock,
  IconRepeat,
  IconSearch,
  IconSettings,
  IconShield,
} from "./icons";
import {
  clearActivity,
  clearWorkspace,
  createWorkspace,
  loadActivity,
  loadSavedWorkspace,
  loadWorkspace,
  pushActivity,
  saveWorkspace,
  startFreshApiSession,
} from "./session";
import type {
  ActivityItem,
  AppState,
  CheckoutView,
  Invoice,
  RecurringPayout,
  ViewId,
  WorkspaceSession,
} from "./types";

const NAV: { id: ViewId; label: string; icon: React.ReactNode }[] = [
  { id: "home", label: "Home", icon: <IconHome /> },
  { id: "invoices", label: "Invoices", icon: <IconInvoice /> },
  { id: "payouts", label: "Payouts", icon: <IconRepeat /> },
  { id: "protection", label: "Protect", icon: <IconShield /> },
  { id: "security", label: "Security", icon: <IconLock /> },
  { id: "activity", label: "Activity", icon: <IconActivity /> },
  { id: "settings", label: "Settings", icon: <IconSettings /> },
];

const fmtXlm = (stroops?: string) => {
  const n = Number(stroops || 0) / 1e7;
  return `${n.toLocaleString(undefined, { maximumFractionDigits: 2 })} XLM`;
};

const short = (s?: string) => (s && s.length > 14 ? `${s.slice(0, 6)}…${s.slice(-6)}` : s || "");

function checkoutPath() {
  const match = window.location.pathname.match(/^\/checkout\/([0-9a-f]{32})$/i);
  return match ? match[1].toLowerCase() : null;
}

function sharePct(bps?: number, fallback = 0) {
  return ((bps ?? fallback) / 100).toLocaleString(undefined, { maximumFractionDigits: 2 });
}

function cadenceLabel(row: RecurringPayout) {
  if (row.cadence === "weekly") return "Weekly";
  if (row.cadence === "monthly") return "Monthly";
  if (row.cadence === "daily") return "Daily";
  const secs = Number(row.interval_secs || 0);
  if (secs >= 2_000_000) return "Monthly";
  if (secs >= 400_000) return "Weekly";
  return "Daily";
}

function ruleFor(state: AppState, label: string, fallbackBps: number) {
  return state.splitRules.find((rule) => rule.label === label) || { label, recipient: "", bps: fallbackBps };
}

export default function App() {
  const token = checkoutPath();
  if (token) return <CustomerCheckout token={token} />;
  return <MerchantApp />;
}

function CustomerCheckout({ token }: { token: string }) {
  const [data, setData] = useState<CheckoutView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showVerify, setShowVerify] = useState(false);

  const load = async () => {
    try {
      const next = await api(`/api/checkout/${token}`);
      setData(next);
      setError(null);
    } catch (err: any) {
      setError(err.message || "This checkout link is no longer available.");
    }
  };

  useEffect(() => {
    load();
  }, [token]);

  const pay = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await api(`/api/checkout/${token}/pay`, { method: "POST" });
      setData(result.checkout);
    } catch (err: any) {
      setError(err.message || "Payment could not be completed.");
    } finally {
      setBusy(false);
    }
  };

  const amount = data ? fmtXlm(data.invoice.amount) : "";
  const receipt = data?.receipt;

  return (
    <div className="stage public checkout-stage">
      <div className="ambient" />
      <header className="landing-bar glass">
        <div className="brand-button">
          <span className="mark small">P4</span>
          <strong>Pay4All</strong>
        </div>
        <span className="chip">Customer checkout</span>
      </header>
      <main className="checkout-wrap">
        <section className="glass checkout-card">
          {!data && !error && <p className="lede">Opening this payment request…</p>}
          {error && <div className="inline-error">{error}</div>}
          {data && !receipt && (
            <>
              <p className="eyebrow">Pay this invoice</p>
              <h1>
                Pay {data.businessName} · {amount} · $0 network fee
              </h1>
              <p className="lede">
                You are paying {data.businessName} for invoice #{data.invoice.id}
                {data.invoice.memo_note ? ` · ${data.invoice.memo_note}` : ""}. The business receives the payment. You pay the exact total.
              </p>
              <div className="inset pay-summary">
                <span>Amount due</span>
                <strong>{amount}</strong>
                <em>Customer: {data.invoice.customer}</em>
              </div>
              {data.frozen && <div className="inline-error">This business has paused payments.</div>}
              {data.protectionPaused && <div className="inline-error">Price protection is holding payments right now.</div>}
              <button className="btn primary" type="button" disabled={busy || data.frozen || data.paid} onClick={pay}>
                {busy ? "Paying…" : "Pay Now"}
              </button>
            </>
          )}
          {data && receipt && (
            <PaymentReceipt
              businessName={data.businessName}
              invoice={data.invoice}
              receipt={receipt}
              showVerify={showVerify}
              onToggleVerify={() => setShowVerify((v) => !v)}
            />
          )}
        </section>
      </main>
    </div>
  );
}

function PaymentReceipt({
  businessName,
  invoice,
  receipt,
  showVerify,
  onToggleVerify,
}: {
  businessName: string;
  invoice: Invoice;
  receipt: NonNullable<CheckoutView["receipt"]>;
  showVerify: boolean;
  onToggleVerify: () => void;
}) {
  const main = receipt.rules.find((rule) => rule.label === "MAIN");
  const tax = receipt.rules.find((rule) => rule.label === "TAX");
  const partner = receipt.rules.find((rule) => rule.label === "PARTNER");
  return (
    <>
      <p className="eyebrow">Payment receipt</p>
      <h1>Paid {fmtXlm(receipt.amount)}</h1>
      <p className="lede">
        {invoice.customer} paid {businessName}. Here is exactly how this payment was shared.
      </p>
      <div className="list">
        <article className="row-card">
          <div>
            <strong>Business · {sharePct(main?.bps, 7000)}%</strong>
            <span>{short(main?.recipient)}</span>
          </div>
          <b>{fmtXlm(receipt.allocations.main)}</b>
        </article>
        <article className="row-card">
          <div>
            <strong>Tax · {sharePct(tax?.bps, 2000)}%</strong>
            <span>{short(tax?.recipient)}</span>
          </div>
          <b>{fmtXlm(receipt.allocations.tax)}</b>
        </article>
        <article className="row-card">
          <div>
            <strong>Partner · {sharePct(partner?.bps, 1000)}%</strong>
            <span>{short(partner?.recipient)}</span>
          </div>
          <b>{fmtXlm(receipt.allocations.partner)}</b>
        </article>
      </div>
      <button className="text-link" type="button" onClick={onToggleVerify}>
        {showVerify ? "Hide verification details" : "Verification details"}
      </button>
      {showVerify && (
        <div className="tech">
          <p>Invoice #{invoice.id}</p>
          <p>Payment address {invoice.muxedAddress}</p>
          {invoice.paidAt && <p>Paid at {new Date(invoice.paidAt).toLocaleString()}</p>}
          <p>Practice checkout on Stellar Testnet. No customer network fee.</p>
        </div>
      )}
    </>
  );
}

function MerchantApp() {
  const [workspace, setWorkspace] = useState<WorkspaceSession | null>(() => loadWorkspace());
  const [gate, setGate] = useState<"landing" | "auth">("landing");
  const [authMode, setAuthMode] = useState<"signup" | "signin">("signup");
  const [displayName, setDisplayName] = useState("");
  const [authError, setAuthError] = useState<string | null>(null);
  const [canUsePasskey] = useState(() => webAuthnAvailable());

  const [state, setState] = useState<AppState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [view, setView] = useState<ViewId>("home");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [toast, setToast] = useState<{ kind: "ok" | "err" | "warn"; text: string } | null>(null);
  const [activity, setActivity] = useState<ActivityItem[]>(() => loadActivity());
  const [accountOpen, setAccountOpen] = useState(false);

  const [customer, setCustomer] = useState("");
  const [amountXlm, setAmountXlm] = useState("");
  const [memoNote, setMemoNote] = useState("");
  const [createdInvoice, setCreatedInvoice] = useState<Invoice | null>(null);

  const [setupName, setSetupName] = useState("");
  const [setupMain, setSetupMain] = useState("");
  const [setupTax, setSetupTax] = useState("");
  const [setupPartner, setSetupPartner] = useState("");
  const [mainPct, setMainPct] = useState("70");
  const [taxPct, setTaxPct] = useState("20");
  const [partnerPct, setPartnerPct] = useState("10");

  const [recLabel, setRecLabel] = useState("");
  const [recAmount, setRecAmount] = useState("");
  const [recCadence, setRecCadence] = useState<"daily" | "weekly" | "monthly">("monthly");
  const [recRecipient, setRecRecipient] = useState("");

  const [freezeOpen, setFreezeOpen] = useState(false);
  const [recoverOpen, setRecoverOpen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);

  const saved = loadSavedWorkspace();

  const loadState = async () => {
    try {
      const data = await api("/api/state");
      setState(data);
      setLoadError(null);
      if (data.splitRules?.length === 3) {
        setMainPct(String((data.splitRules.find((r: { label: string }) => r.label === "MAIN")?.bps || 7000) / 100));
        setTaxPct(String((data.splitRules.find((r: { label: string }) => r.label === "TAX")?.bps || 2000) / 100));
        setPartnerPct(String((data.splitRules.find((r: { label: string }) => r.label === "PARTNER")?.bps || 1000) / 100));
      }
      if (workspace && data.setupComplete && !workspace.setupComplete) {
        const next = {
          ...workspace,
          setupComplete: true,
          businessName: data.businessName || workspace.businessName,
          wallets: {
            main: data.accounts.mainWallet || workspace.wallets.main,
            tax: data.accounts.taxWallet || workspace.wallets.tax,
            partner: data.accounts.partnerWallet || workspace.wallets.partner,
          },
        };
        saveWorkspace(next);
        setWorkspace(next);
      }
    } catch (e: any) {
      setLoadError(e.message);
    }
  };

  useEffect(() => {
    if (workspace) loadState();
  }, [workspace?.id]);

  useEffect(() => {
    if (!workspace) return;
    const id = window.setInterval(() => {
      loadState();
    }, 4000);
    return () => window.clearInterval(id);
  }, [workspace?.id]);

  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast(null), 4200);
    return () => window.clearTimeout(id);
  }, [toast]);

  useEffect(() => {
    if (!workspace) return;
    setSetupName(workspace.businessName);
    setSetupMain(workspace.wallets.main);
    setSetupTax(workspace.wallets.tax);
    setSetupPartner(workspace.wallets.partner);
    setMainPct(String(workspace.shares.main));
    setTaxPct(String(workspace.shares.tax));
    setPartnerPct(String(workspace.shares.partner));
  }, [workspace?.id]);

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

  const confirmPasskey = async () => {
    if (!workspace) throw new Error("Sign in first.");
    if (workspace.practiceMode) return;
    await verifyPasskey(workspace.credentialIdHex);
  };

  const handleSignUp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!displayName.trim()) {
      setAuthError("Enter a business name.");
      return;
    }
    setAuthError(null);
    setBusy("Waiting for Face ID or fingerprint…");
    try {
      startFreshApiSession();
      const passkey = await createDevicePasskey(displayName.trim());
      await verifyPasskey(passkey.credentialIdHex);
      const session = createWorkspace({
        name: displayName.trim(),
        businessName: displayName.trim(),
        passkeyEnabled: true,
        credentialIdHex: passkey.credentialIdHex,
      });
      setWorkspace(session);
    } catch (err: any) {
      setAuthError(err.message || "Could not create the workspace.");
    } finally {
      setBusy(null);
    }
  };

  const handlePracticeSignUp = () => {
    if (!displayName.trim()) {
      setAuthError("Enter a business name.");
      return;
    }
    startFreshApiSession();
    const session = createWorkspace({
      name: displayName.trim(),
      businessName: displayName.trim(),
      practiceMode: true,
    });
    setWorkspace(session);
  };

  const handleSignIn = async () => {
    const existing = loadSavedWorkspace();
    if (!existing) {
      setAuthError("No saved workspace was found on this device. Create one to get started.");
      return;
    }
    setAuthError(null);
    setBusy("Waiting for Face ID or fingerprint…");
    try {
      if (existing.practiceMode) {
        throw new PasskeyError("This saved workspace uses practice mode. Continue with the practice-mode button.", "unavailable");
      }
      await verifyPasskey(existing.credentialIdHex);
      saveWorkspace({ ...existing, passkeyEnabled: true });
      setWorkspace({ ...existing, passkeyEnabled: true });
    } catch (err: any) {
      setAuthError(err.message || "Could not sign in.");
    } finally {
      setBusy(null);
    }
  };

  const handlePracticeSignIn = () => {
    const existing = loadSavedWorkspace();
    if (!existing) {
      setAuthError("No saved workspace was found on this device. Create one to get started.");
      return;
    }
    saveWorkspace(existing);
    setWorkspace(existing);
  };

  const handleSignOut = () => {
    clearWorkspace();
    clearActivity();
    setWorkspace(null);
    setAccountOpen(false);
    setState(null);
    setActivity([]);
    setView("home");
    setGate("landing");
    setAuthError(null);
    setCreatedInvoice(null);
  };

  const fillPracticeWallets = () => {
    const wallets = state?.practiceWallets;
    if (!wallets) return;
    setSetupMain(wallets.mainWallet || "");
    setSetupTax(wallets.taxWallet || "");
    setSetupPartner(wallets.partnerWallet || "");
  };

  const saveSetup = (e: React.FormEvent) => {
    e.preventDefault();
    if (!workspace) return;
    const main = Number(mainPct);
    const tax = Number(taxPct);
    const partner = Number(partnerPct);
    if (main + tax + partner !== 100) {
      setToast({ kind: "err", text: "Business, tax, and partner shares must add up to 100%." });
      return;
    }
    runAction("Saving workspace…", async () => {
      await api("/api/workspace", {
        method: "POST",
        body: JSON.stringify({
          businessName: setupName.trim(),
          wallets: { main: setupMain.trim(), tax: setupTax.trim(), partner: setupPartner.trim() },
          shares: { main, tax, partner },
        }),
      });
      const next = {
        ...workspace,
        businessName: setupName.trim(),
        name: setupName.trim(),
        setupComplete: true,
        wallets: { main: setupMain.trim(), tax: setupTax.trim(), partner: setupPartner.trim() },
        shares: { main, tax, partner },
      };
      saveWorkspace(next);
      setWorkspace(next);
      setToast({ kind: "ok", text: "Workspace saved." });
      note({ title: "Workspace saved", detail: `${setupName.trim()} is ready to send invoices.`, tone: "ok" });
      setView("home");
    });
  };

  const handleCreateInvoice = (e: React.FormEvent) => {
    e.preventDefault();
    runAction("Creating invoice…", async () => {
      const data = await api("/api/invoices", {
        method: "POST",
        body: JSON.stringify({ customer, amountXlm: Number(amountXlm), memoNote }),
      });
      setCreatedInvoice(data.invoice);
      setCustomer("");
      setAmountXlm("");
      setMemoNote("");
      setToast({ kind: "ok", text: `Invoice #${data.invoice.id} is ready. Share the checkout link with your customer.` });
      note({
        title: `Invoice #${data.invoice.id} created`,
        detail: `${data.invoice.customer} · ${fmtXlm(data.invoice.amount)}`,
        tone: "ok",
      });
      setView("invoices");
    });
  };

  const copyCheckout = async (invoice: Invoice) => {
    if (!invoice.checkoutToken) return;
    const url = `${window.location.origin}/checkout/${invoice.checkoutToken}`;
    await navigator.clipboard.writeText(url);
    setToast({ kind: "ok", text: "Checkout link copied." });
  };

  const openCheckout = (invoice: Invoice) => {
    if (!invoice.checkoutToken) return;
    window.open(`/checkout/${invoice.checkoutToken}`, "_blank", "noopener,noreferrer");
  };

  const handleCreatePayout = (e: React.FormEvent) => {
    e.preventDefault();
    runAction("Saving payout schedule…", async () => {
      await api("/api/recurring", {
        method: "POST",
        body: JSON.stringify({
          label: recLabel,
          amountXlm: Number(recAmount),
          cadence: recCadence,
          recipient: recRecipient,
        }),
      });
      setToast({ kind: "ok", text: "Payout schedule saved. Use Send now when you want to pay immediately." });
      note({ title: "Payout scheduled", detail: `${recLabel} · ${recAmount} XLM · ${recCadence}`, tone: "ok" });
      setRecLabel("");
      setRecAmount("");
      setRecRecipient("");
    });
  };

  const handleSendPayout = (id: string) =>
    runAction(`Sending payout #${id}…`, async () => {
      await api(`/api/recurring/${id}/execute`, { method: "POST" });
      setToast({ kind: "ok", text: `Payout #${id} was sent now.` });
      note({ title: `Payout #${id} sent`, detail: "This payout was sent manually.", tone: "ok" });
    });

  const handleProtectionTest = () =>
    runAction("Running protection test…", async () => {
      await api("/api/oracles/simulate-bad", { method: "POST" });
      setToast({ kind: "warn", text: "Protection test started. New customer payments will pause until you restore protection." });
      note({ title: "Protection test started", detail: "One price source was moved away from the others.", tone: "warn" });
    });

  const handleRestoreProtection = () =>
    runAction("Restoring price protection…", async () => {
      await api("/api/oracles/restore", { method: "POST" });
      setToast({ kind: "ok", text: "Price protection is active again. Payments can continue." });
      note({ title: "Price protection restored", detail: "Payments are open again.", tone: "ok" });
    });

  const handleFreeze = () =>
    runAction("Turning on emergency freeze…", async () => {
      await confirmPasskey();
      await api("/api/guardian/freeze", { method: "POST", body: JSON.stringify({ reason: "LOSTKEY" }) });
      setFreezeOpen(false);
      setToast({ kind: "warn", text: "Emergency freeze is on. Invoices and payouts are paused until you recover the account." });
      note({ title: "Emergency freeze on", detail: "Payouts are paused.", tone: "warn" });
    });

  const handleRecover = () =>
    runAction("Recovering account…", async () => {
      await confirmPasskey();
      await api("/api/guardian/recover", { method: "POST" });
      setRecoverOpen(false);
      setToast({ kind: "ok", text: "Account recovered. Invoices and payouts are open again." });
      note({ title: "Account recovered", detail: "The freeze was lifted from this signed-in workspace.", tone: "ok" });
    });

  const filteredInvoices = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!state) return [];
    if (!q) return state.invoices;
    return state.invoices.filter((inv) =>
      [inv.id, inv.customer, inv.memo_note, inv.muxedAddress].some((v) => String(v).toLowerCase().includes(q))
    );
  }, [state, query]);

  const filteredActivity = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return activity;
    return activity.filter((item) => `${item.title} ${item.detail}`.toLowerCase().includes(q));
  }, [activity, query]);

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
          {gate === "landing" ? (
            <button className="btn primary" type="button" onClick={() => openAuth("signup")}>
              Get started
            </button>
          ) : (
            <button className="btn ghost" type="button" onClick={() => setGate("landing")}>
              Back
            </button>
          )}
        </header>

        {gate === "landing" ? (
          <main className="landing">
            <section className="hero">
              <div className="hero-copy">
                <h1>Get paid. Stay protected.</h1>
                <p className="lede">Fee-free invoices, automatic sharing to your wallets, and Face ID sign-in.</p>
                <div className="hero-actions">
                  <button className="btn primary" type="button" onClick={() => openAuth("signup")}>
                    Get started
                  </button>
                  <button className="text-link" type="button" onClick={() => openAuth("signin")}>
                    Sign in
                  </button>
                </div>
              </div>
            </section>
            <section className="feature-grid" aria-label="What Pay4All does">
              <article className="glass feature-card">
                <span className="badge blue"><IconInvoice size={18} /></span>
                <h2>Invoices with a checkout link</h2>
                <p>Send a customer a clear payment page. They pay the exact total with no network fee.</p>
              </article>
              <article className="glass feature-card">
                <span className="badge green"><IconRepeat size={18} /></span>
                <h2>Money goes where you choose</h2>
                <p>Each payment is shared across your business, tax, and partner wallets using the percentages you set.</p>
              </article>
              <article className="glass feature-card">
                <span className="badge teal"><IconShield size={18} /></span>
                <h2>Face ID and price protection</h2>
                <p>Sign in with Face ID or fingerprint. If prices look wrong, payments pause before money moves.</p>
              </article>
            </section>
          </main>
        ) : (
          <div className="auth-wrap">
            <form
              className="glass auth-card"
              onSubmit={
                authMode === "signup"
                  ? handleSignUp
                  : (e) => {
                      e.preventDefault();
                      handleSignIn();
                    }
              }
            >
              <p className="promise">No passwords. Just Face ID or fingerprint.</p>
              <h1>{authMode === "signup" ? "Create your workspace" : "Welcome back"}</h1>
              <p className="lede">
                {authMode === "signup"
                  ? "Enter your business name, then continue with Face ID or fingerprint."
                  : "Use Face ID or fingerprint to open the workspace saved on this device."}
              </p>
              {authMode === "signup" && (
                <label>
                  Business name
                  <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="Your business name" required />
                </label>
              )}
              {authError && <div className="inline-error">{authError}</div>}
              {busy && <p className="hint">{busy}</p>}
              {canUsePasskey ? (
                <button className="btn primary" type="submit" disabled={!!busy}>
                  {authMode === "signup" ? "Continue with Face ID / fingerprint" : "Sign in with Face ID / fingerprint"}
                </button>
              ) : (
                <>
                  <div className="inline-error">This browser or device cannot use Face ID or fingerprint.</div>
                  <button
                    className="btn primary"
                    type="button"
                    disabled={!!busy}
                    onClick={authMode === "signup" ? handlePracticeSignUp : handlePracticeSignIn}
                  >
                    {authMode === "signup" ? "Continue in practice mode" : "Sign in with practice mode"}
                  </button>
                </>
              )}
              {canUsePasskey && saved?.practiceMode && authMode === "signin" && (
                <button className="btn ghost" type="button" onClick={handlePracticeSignIn}>
                  Sign in with practice mode
                </button>
              )}
              <button
                className="text-link"
                type="button"
                onClick={() => openAuth(authMode === "signup" ? "signin" : "signup")}
              >
                {authMode === "signup" ? "Already have a workspace? Sign in" : "Need a workspace? Create one"}
              </button>
              {saved && authMode === "signin" && <p className="hint">Saved workspace: {saved.businessName}</p>}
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
          <p>{loadError || "Loading your workspace."}</p>
          {loadError && (
            <button className="btn primary" onClick={loadState}>
              Try again
            </button>
          )}
        </div>
      </div>
    );
  }

  const needsSetup = !workspace.setupComplete && !state.setupComplete;
  const collected = fmtXlm(state.status.total_settled_volume);
  const mainRule = ruleFor(state, "MAIN", 7000);
  const taxRule = ruleFor(state, "TAX", 2000);
  const partnerRule = ruleFor(state, "PARTNER", 1000);
  const protectionOk = state.oracleHealth.healthy && !state.status.circuit_broken;
  const showSearch = view === "invoices" || view === "activity";

  if (needsSetup) {
    return (
      <div className="stage public">
        <div className="ambient" />
        <header className="landing-bar glass">
          <div className="brand-button">
            <span className="mark small">P4</span>
            <strong>Pay4All</strong>
          </div>
          <span className="chip">Testnet practice</span>
        </header>
        <div className="auth-wrap">
          <form className="glass auth-card setup-card" onSubmit={saveSetup}>
            <p className="eyebrow">First-time setup</p>
            <h1>Set up {workspace.businessName}</h1>
            <p className="lede">Add the wallets that should receive each payment, then choose how the money is shared. You can change this later in Settings.</p>
            <label>
              Business name
              <input value={setupName} onChange={(e) => setSetupName(e.target.value)} placeholder="Your business name" required />
            </label>
            <label>
              Business wallet
              <input value={setupMain} onChange={(e) => setSetupMain(e.target.value)} placeholder="G…" required />
            </label>
            <label>
              Tax wallet
              <input value={setupTax} onChange={(e) => setSetupTax(e.target.value)} placeholder="G…" required />
            </label>
            <label>
              Partner wallet
              <input value={setupPartner} onChange={(e) => setSetupPartner(e.target.value)} placeholder="G…" required />
            </label>
            <button className="btn ghost" type="button" onClick={fillPracticeWallets}>
              Use practice wallets
            </button>
            <div className="share-grid">
              <label>
                Business %
                <input type="number" min="0" max="100" value={mainPct} onChange={(e) => setMainPct(e.target.value)} />
              </label>
              <label>
                Tax %
                <input type="number" min="0" max="100" value={taxPct} onChange={(e) => setTaxPct(e.target.value)} />
              </label>
              <label>
                Partner %
                <input type="number" min="0" max="100" value={partnerPct} onChange={(e) => setPartnerPct(e.target.value)} />
              </label>
            </div>
            {toast && <div className={`inline-error ${toast.kind === "ok" ? "ok" : ""}`}>{toast.text}</div>}
            {busy && <p className="hint">{busy}</p>}
            <button className="btn primary" type="submit" disabled={!!busy}>
              Save and open workspace
            </button>
          </form>
        </div>
      </div>
    );
  }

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
          </div>
          {showSearch && (
            <label className="search">
              <IconSearch size={16} />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search"
              />
            </label>
          )}
          <div className="status-pills">
            <span className="chip">Testnet</span>
            {workspace.practiceMode && <span className="chip warn">Practice mode</span>}
            {state.status.frozen && <span className="chip bad">Frozen</span>}
            {!protectionOk && <span className="chip warn">Payments paused</span>}
          </div>
          <div className="account">
            <button className="account-pill" onClick={() => setAccountOpen((v) => !v)} aria-label="Account">
              <span className="avatar">{workspace.businessName.slice(0, 1).toUpperCase()}</span>
              <span className="account-meta">
                <em>{workspace.passkeyEnabled ? "Face ID on" : workspace.practiceMode ? "Practice mode" : "Face ID off"}</em>
              </span>
            </button>
            {accountOpen && (
              <div className="glass account-menu">
                <button type="button" onClick={() => { setView("settings"); setAccountOpen(false); }}>
                  <IconSettings size={16} /> Settings
                </button>
                <button type="button" onClick={handleSignOut}>Sign out</button>
              </div>
            )}
          </div>
        </header>

        {busy && <div className="toast glass">{busy}</div>}
        {toast && (
          <div className={`toast glass ${toast.kind}`}>
            <span>{toast.text}</span>
          </div>
        )}

        <div className="canvas">
          <main className="glass window">
            {view === "home" && (
              <>
                <div className="window-head">
                  <div>
                    <p className="eyebrow">Home</p>
                    <h1>Your balance</h1>
                  </div>
                </div>
                <section className="balance-card inset">
                  <span>Collected</span>
                  <strong>{collected}</strong>
                  <em>
                    Business {fmtXlm(state.balances.main)} · Tax {fmtXlm(state.balances.tax)} · Partner {fmtXlm(state.balances.partner)}
                  </em>
                </section>
                <button className="btn primary create-btn" type="button" onClick={() => setView("invoices")}>
                  + Create invoice
                </button>
                <section className="home-grid">
                  <div className="inset">
                    <h2>Open invoices</h2>
                    {state.invoices.filter((inv) => !inv.paid).length === 0 ? (
                      <p className="lede">No open invoices yet. Create one and share the checkout link.</p>
                    ) : (
                      <div className="list">
                        {state.invoices
                          .filter((inv) => !inv.paid)
                          .slice(-3)
                          .reverse()
                          .map((inv) => (
                            <InvoiceRow key={inv.id} inv={inv} onCopy={copyCheckout} onOpen={openCheckout} />
                          ))}
                      </div>
                    )}
                  </div>
                  <div className="inset">
                    <h2>Price protection</h2>
                    <p className="lede">
                      {protectionOk
                        ? "Price protection: Active — all checks normal."
                        : "Price protection: Paused — payments are on hold until checks are normal again."}
                    </p>
                    <button className="btn ghost" type="button" onClick={() => setView("protection")}>
                      View protection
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
                    <h1>Create an invoice</h1>
                    <p className="lede">Your customer gets a checkout link. They pay you. You do not collect the payment from this screen.</p>
                  </div>
                </div>
                <form className="form-grid" onSubmit={handleCreateInvoice}>
                  <label>
                    Customer
                    <input value={customer} onChange={(e) => setCustomer(e.target.value)} placeholder="Customer name" required />
                  </label>
                  <label>
                    Amount (XLM)
                    <input type="number" min="1" max="10000" value={amountXlm} onChange={(e) => setAmountXlm(e.target.value)} placeholder="Amount" required />
                  </label>
                  <label>
                    Note
                    <input value={memoNote} onChange={(e) => setMemoNote(e.target.value)} placeholder="Optional note" />
                  </label>
                  <button className="btn primary" type="submit" disabled={!!busy || state.status.frozen}>
                    Create invoice
                  </button>
                </form>
                {createdInvoice && (
                  <div className="inset share-card">
                    <h2>Share invoice #{createdInvoice.id}</h2>
                    <p className="lede">
                      {createdInvoice.customer} · {fmtXlm(createdInvoice.amount)}. Send this checkout link so your customer can pay.
                    </p>
                    <div className="btn-row">
                      <button className="btn primary" type="button" onClick={() => copyCheckout(createdInvoice)}>
                        Copy link
                      </button>
                      <button className="btn ghost" type="button" onClick={() => openCheckout(createdInvoice)}>
                        Open customer checkout
                      </button>
                    </div>
                  </div>
                )}
                <div className="list">
                  {filteredInvoices.length === 0 && <p className="lede">No invoices yet.</p>}
                  {filteredInvoices
                    .slice()
                    .reverse()
                    .map((inv) => (
                      <InvoiceRow key={inv.id} inv={inv} onCopy={copyCheckout} onOpen={openCheckout} />
                    ))}
                </div>
              </>
            )}

            {view === "payouts" && (
              <>
                <div className="window-head">
                  <div>
                    <p className="eyebrow">Payouts</p>
                    <h1>Schedule money going out</h1>
                    <p className="lede">Save a daily, weekly, or monthly payout. Send now pays immediately. The schedule is for the next due date.</p>
                  </div>
                </div>
                <form className="form-grid payout-form" onSubmit={handleCreatePayout}>
                  <label>
                    Name
                    <input value={recLabel} onChange={(e) => setRecLabel(e.target.value)} placeholder="Family support" required />
                  </label>
                  <label>
                    Amount (XLM)
                    <input type="number" min="1" max="10000" value={recAmount} onChange={(e) => setRecAmount(e.target.value)} placeholder="Amount" required />
                  </label>
                  <label>
                    Repeats
                    <select value={recCadence} onChange={(e) => setRecCadence(e.target.value as "daily" | "weekly" | "monthly")}>
                      <option value="daily">Daily</option>
                      <option value="weekly">Weekly</option>
                      <option value="monthly">Monthly</option>
                    </select>
                  </label>
                  <label>
                    Recipient wallet
                    <input value={recRecipient} onChange={(e) => setRecRecipient(e.target.value)} placeholder="G…" required />
                  </label>
                  <button className="btn primary" type="submit" disabled={!!busy || state.status.frozen}>
                    Save schedule
                  </button>
                </form>
                <div className="list">
                  {state.recurring.length === 0 && <p className="lede">No payouts scheduled yet.</p>}
                  {state.recurring.map((row) => (
                    <article className="row-card" key={row.id}>
                      <div>
                        <strong>{row.label}</strong>
                        <span>
                          {fmtXlm(row.amount)} · {cadenceLabel(row)} · {short(row.recipient)} · sent {row.executions} time{row.executions === 1 ? "" : "s"}
                        </span>
                      </div>
                      <button className="btn primary" disabled={!!busy || !row.active || state.status.frozen} onClick={() => handleSendPayout(row.id)}>
                        Send now
                      </button>
                    </article>
                  ))}
                </div>
              </>
            )}

            {view === "protection" && (
              <>
                <div className="window-head">
                  <div>
                    <p className="eyebrow">Protection</p>
                    <h1>Price protection</h1>
                    <p className="lede">Pay4All checks independent price sources before money moves. If a price looks wrong, the payment pauses and no funds leave.</p>
                  </div>
                </div>
                <div className="inset">
                  <p className="status-line">
                    {protectionOk
                      ? "Price protection: Active — all checks normal"
                      : "Price protection: Paused — payments are on hold until checks are normal again"}
                  </p>
                </div>
                <details className="tech" open={toolsOpen} onToggle={(e) => setToolsOpen((e.target as HTMLDetailsElement).open)}>
                  <summary>Developer / Judge Testnet tools</summary>
                  <p>These controls are only for Testnet judging. They are not part of everyday checkout.</p>
                  <div className="btn-row">
                    <button className="btn ghost" type="button" disabled={!!busy} onClick={handleProtectionTest}>
                      Simulate a bad price
                    </button>
                    <button className="btn ghost" type="button" disabled={!!busy} onClick={handleRestoreProtection}>
                      Restore protection
                    </button>
                  </div>
                </details>
              </>
            )}

            {view === "security" && (
              <>
                <div className="window-head">
                  <div>
                    <p className="eyebrow">Security</p>
                    <h1>Face ID and emergency freeze</h1>
                    <p className="lede">This workspace opens with Face ID or fingerprint. If a device is lost, freeze the account from a signed-in session.</p>
                  </div>
                </div>
                <div className="home-grid">
                  <div className="inset">
                    <h2>Face ID / fingerprint</h2>
                    <p className="face-status">
                      <IconFace size={18} />
                      {workspace.passkeyEnabled
                        ? "Face ID is on for this workspace."
                        : workspace.practiceMode
                          ? "Practice mode is on. Face ID is not available on this device."
                          : "Face ID is off."}
                    </p>
                  </div>
                  <div className="inset">
                    <h2>Emergency freeze</h2>
                    <p className="lede">
                      {state.status.frozen
                        ? "The account is frozen. Invoices and payouts stay paused until you recover it from this signed-in workspace."
                        : "The account is active. Freeze it if a phone or laptop goes missing."}
                    </p>
                    <div className="btn-row">
                      {!state.status.frozen && (
                        <button className="btn danger" disabled={!!busy} onClick={() => setFreezeOpen(true)}>
                          Freeze account
                        </button>
                      )}
                      {state.status.frozen && (
                        <button className="btn primary" disabled={!!busy} onClick={() => setRecoverOpen(true)}>
                          Recover / Unfreeze account
                        </button>
                      )}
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
                    <h1>Your recent activity</h1>
                    <p className="lede">Only actions from this workspace appear here.</p>
                  </div>
                </div>
                <div className="list">
                  {filteredActivity.length === 0 && <p className="lede">No activity yet.</p>}
                  {filteredActivity.map((item) => (
                    <article className="row-card" key={item.id}>
                      <div>
                        <strong>{item.title}</strong>
                        <span>{item.detail}</span>
                        {(item.url || item.hash) && (
                          <details className="tech nested">
                            <summary>Verification details</summary>
                            {item.hash && <p className="mono">{item.hash}</p>}
                            {item.url && (
                              <a href={item.url} target="_blank" rel="noreferrer">
                                View on Stellar Expert
                              </a>
                            )}
                          </details>
                        )}
                      </div>
                    </article>
                  ))}
                </div>
              </>
            )}

            {view === "settings" && (
              <>
                <div className="window-head">
                  <div>
                    <p className="eyebrow">Settings</p>
                    <h1>Workspace settings</h1>
                    <p className="lede">Update your business name, payout wallets, and how payments are shared.</p>
                  </div>
                </div>
                <form className="settings-form" onSubmit={saveSetup}>
                  <label>
                    Business name
                    <input value={setupName} onChange={(e) => setSetupName(e.target.value)} placeholder="Your business name" required />
                  </label>
                  <label>
                    Business wallet
                    <input value={setupMain} onChange={(e) => setSetupMain(e.target.value)} placeholder="G…" required />
                  </label>
                  <label>
                    Tax wallet
                    <input value={setupTax} onChange={(e) => setSetupTax(e.target.value)} placeholder="G…" required />
                  </label>
                  <label>
                    Partner wallet
                    <input value={setupPartner} onChange={(e) => setSetupPartner(e.target.value)} placeholder="G…" required />
                  </label>
                  <button className="btn ghost" type="button" onClick={fillPracticeWallets}>
                    Use practice wallets
                  </button>
                  <h2>How payments are shared</h2>
                  <div className="share-grid">
                    <label>
                      Business %
                      <input type="number" min="0" max="100" value={mainPct} onChange={(e) => setMainPct(e.target.value)} />
                    </label>
                    <label>
                      Tax %
                      <input type="number" min="0" max="100" value={taxPct} onChange={(e) => setTaxPct(e.target.value)} />
                    </label>
                    <label>
                      Partner %
                      <input type="number" min="0" max="100" value={partnerPct} onChange={(e) => setPartnerPct(e.target.value)} />
                    </label>
                  </div>
                  <p className="lede">
                    Current rule: {sharePct(mainRule.bps)}% business · {sharePct(taxRule.bps)}% tax · {sharePct(partnerRule.bps)}% partner
                  </p>
                  <button className="btn primary" type="submit" disabled={!!busy}>
                    Save
                  </button>
                </form>
              </>
            )}
          </main>

          <aside className="glass side">
            <h2>Activity</h2>
            <div className="side-list">
              {activity.slice(0, 5).map((item) => (
                <div className="side-item" key={item.id}>
                  <strong>{item.title}</strong>
                  <span>{item.detail}</span>
                </div>
              ))}
              {activity.length === 0 && <p className="lede">No activity yet.</p>}
            </div>
            <h2>Recent payments</h2>
            <div className="side-list">
              {state.invoices
                .filter((inv) => inv.paid)
                .slice(-4)
                .reverse()
                .map((inv) => (
                  <div className="side-item" key={inv.id}>
                    <strong>{inv.customer}</strong>
                    <span>{fmtXlm(inv.amount)} paid</span>
                  </div>
                ))}
            </div>
          </aside>
        </div>
      </div>

      <nav className="dock glass" aria-label="Workspace">
        {NAV.map((item) => (
          <button key={item.id} className={view === item.id ? "active" : ""} onClick={() => setView(item.id)} aria-label={item.label}>
            {item.icon}
            <span>{item.label}</span>
          </button>
        ))}
      </nav>

      {freezeOpen && (
        <div className="modal-backdrop">
          <div className="glass modal">
            <h2>Freeze this account?</h2>
            <p className="lede">Invoices and payouts will pause until you recover the account. Confirm with Face ID or fingerprint.</p>
            <div className="btn-row">
              <button className="btn ghost" type="button" onClick={() => setFreezeOpen(false)}>
                Cancel
              </button>
              <button className="btn danger" type="button" disabled={!!busy} onClick={handleFreeze}>
                Confirm with Face ID
              </button>
            </div>
          </div>
        </div>
      )}

      {recoverOpen && (
        <div className="modal-backdrop">
          <div className="glass modal">
            <h2>Recover this account?</h2>
            <p className="lede">
              Recovery is available from this signed-in workspace. Confirm with Face ID or fingerprint to unfreeze invoices and payouts.
            </p>
            <div className="btn-row">
              <button className="btn ghost" type="button" onClick={() => setRecoverOpen(false)}>
                Cancel
              </button>
              <button className="btn primary" type="button" disabled={!!busy} onClick={handleRecover}>
                Confirm with Face ID
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function InvoiceRow({
  inv,
  onCopy,
  onOpen,
}: {
  inv: Invoice;
  onCopy: (invoice: Invoice) => void;
  onOpen: (invoice: Invoice) => void;
}) {
  return (
    <article className="row-card">
      <div>
        <strong>
          {inv.customer} · {fmtXlm(inv.amount)}
        </strong>
        <span>
          #{inv.id} · {inv.memo_note || "Invoice"} · {inv.paid ? "Paid" : "Waiting for customer"}
        </span>
      </div>
      {inv.paid ? (
        <span className="chip ok">Paid</span>
      ) : (
        <div className="btn-row">
          <button className="btn ghost" type="button" onClick={() => onCopy(inv)}>
            Copy link
          </button>
          <button className="btn primary" type="button" onClick={() => onOpen(inv)}>
            Open checkout
          </button>
        </div>
      )}
    </article>
  );
}
