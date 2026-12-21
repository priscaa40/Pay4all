import React, { useEffect, useMemo, useRef, useState } from "react";
import { api, createDevicePasskey, downloadCsv, PasskeyError, verifyPasskey, webAuthnAvailable } from "./api";
import { IconFace, IconHome, IconInvoice, IconRepeat, IconSearch, IconSettings, IconShield } from "./icons";
import { deltaLabel, fmtLocal, fmtXlm, invoiceMoney, price14ToUsd, xlmNumber } from "./money";
import { QrCode } from "./QrCode";
import {
  clearWorkspace,
  createWorkspace,
  loadSavedWorkspace,
  loadWorkspace,
  saveWorkspace,
  startFreshApiSession,
} from "./session";
import type {
  AppState,
  CheckoutView,
  Currency,
  Invoice,
  PaymentLink,
  RecurringPayout,
  ViewId,
  WorkspaceSession,
} from "./types";

const NAV: { id: ViewId; label: string; icon: React.ReactNode }[] = [
  { id: "home", label: "Home", icon: <IconHome /> },
  { id: "invoices", label: "Invoices", icon: <IconInvoice /> },
  { id: "payouts", label: "Payouts", icon: <IconRepeat /> },
  { id: "safety", label: "Safety", icon: <IconShield /> },
  { id: "settings", label: "Settings", icon: <IconSettings /> },
];

const PRESETS = [
  { id: "solo", label: "Solo Freelancer", main: 75, tax: 20, partner: 5, partnerLabel: "Savings" },
  { id: "agency", label: "Agency + Partner", main: 70, tax: 20, partner: 10, partnerLabel: "Partner" },
  { id: "creator", label: "Creator + Reserve", main: 80, tax: 15, partner: 5, partnerLabel: "Reserve" },
];

const PRACTICE_BADGE = "Practice mode — test money";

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

function dueLabel(invoice: Invoice) {
  if (invoice.status === "voided") return "Cancelled";
  if (invoice.status === "refunded") return "Refunded";
  if (invoice.paid) return "Paid";
  if (!invoice.dueAt) return "Waiting for customer";
  const due = new Date(invoice.dueAt).getTime();
  const now = Date.now();
  if (due < now) return "Overdue";
  if (due - now <= 48 * 60 * 60 * 1000) return "Due soon";
  return `Due ${new Date(invoice.dueAt).toLocaleDateString()}`;
}

function checkoutUrl(token?: string) {
  return token ? `${window.location.origin}/checkout/${token}` : "";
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
  const [connected, setConnected] = useState(false);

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

  const money = data ? invoiceMoney(data.invoice, data.xlmUsd || price14ToUsd()) : null;
  const blocked = Boolean(data?.voided || data?.refunded || data?.protectionPaused || data?.paid);
  const url = `${window.location.origin}/checkout/${token}`;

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
        <section className="glass checkout-card print-area">
          {!data && !error && <p className="lede">Opening this payment request…</p>}
          {error && <div className="inline-error">{error}</div>}
          {data && !data.receipt && (
            <>
              <p className="eyebrow">Pay {data.businessName}</p>
              <h1>
                {money?.localLabel} · {money?.xlmLabel}
              </h1>
              <p className="lede">
                Invoice #{data.invoice.id}
                {data.invoice.memo_note && data.invoice.memo_note !== "Invoice" ? ` · ${data.invoice.memo_note}` : ""}. You pay the exact total. Network fee is covered.
              </p>
              <QrCode value={url} label="Invoice QR code" />
              <div className="inset pay-summary">
                <span>Amount due</span>
                <strong>{money?.localLabel}</strong>
                <em>
                  {money?.xlmLabel}
                  {data.xlmUsd ? ` · live rate about $${data.xlmUsd.toFixed(3)} per XLM` : ""}
                </em>
              </div>
              {data.message && <div className="inline-error">{data.message}</div>}
              {data.practiceMode && !connected && !blocked && (
                <button className="btn primary" type="button" onClick={() => setConnected(true)}>
                  Connect Wallet
                </button>
              )}
              {connected && data.practiceMode && (
                <p className="lede">Test Customer Wallet connected · {fmtXlm(data.customerBalance)} available.</p>
              )}
              <button
                className="btn primary"
                type="button"
                disabled={busy || blocked || (data.practiceMode && !connected)}
                onClick={pay}
              >
                {busy ? "Paying…" : data.practiceMode ? "Approve & Pay" : "Approve & Pay"}
              </button>
            </>
          )}
          {data?.receipt && (
            <>
              <p className="eyebrow">Receipt</p>
              <h1>
                You paid {data.businessName} · Paid
              </h1>
              <p className="lede">
                {money?.localLabel} · {money?.xlmLabel}
                {data.receipt.paidAt ? ` · ${new Date(data.receipt.paidAt).toLocaleString()}` : ""}
              </p>
              <p className="lede">Invoice #{data.receipt.invoiceId}</p>
              <button className="btn primary no-print" type="button" onClick={() => window.print()}>
                Print / Save Receipt
              </button>
            </>
          )}
        </section>
      </main>
    </div>
  );
}

function MerchantApp() {
  const [workspace, setWorkspace] = useState<WorkspaceSession | null>(() => loadWorkspace());
  const [gate, setGate] = useState<"landing" | "auth">("landing");
  const [authMode, setAuthMode] = useState<"signup" | "signin">("signup");
  const [displayName, setDisplayName] = useState("");
  const [authError, setAuthError] = useState<string | null>(null);
  const [passkeyFailed, setPasskeyFailed] = useState(false);
  const [canUsePasskey] = useState(() => webAuthnAvailable());
  const [showLandingWhileSignedIn, setShowLandingWhileSignedIn] = useState(false);

  const [state, setState] = useState<AppState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [view, setView] = useState<ViewId>("home");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [toast, setToast] = useState<{ kind: "ok" | "err" | "warn"; text: string } | null>(null);
  const [accountOpen, setAccountOpen] = useState(false);
  const accountRef = useRef<HTMLDivElement | null>(null);

  const [invoiceTab, setInvoiceTab] = useState<"invoices" | "links">("invoices");
  const [customer, setCustomer] = useState("");
  const [localAmount, setLocalAmount] = useState("");
  const [currency, setCurrency] = useState<Currency>("USD");
  const [memoNote, setMemoNote] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [customSplit, setCustomSplit] = useState(false);
  const [invMain, setInvMain] = useState("70");
  const [invTax, setInvTax] = useState("20");
  const [invPartner, setInvPartner] = useState("10");
  const [createdInvoice, setCreatedInvoice] = useState<Invoice | null>(null);
  const [createdPayout, setCreatedPayout] = useState<RecurringPayout | null>(null);
  const [selectedInvoice, setSelectedInvoice] = useState<Invoice | null>(null);
  const [createdLink, setCreatedLink] = useState<PaymentLink | null>(null);
  const [linkTitle, setLinkTitle] = useState("");
  const [linkAmount, setLinkAmount] = useState("");
  const [linkCurrency, setLinkCurrency] = useState<Currency>("USD");

  const [setupName, setSetupName] = useState("");
  const [setupMain, setSetupMain] = useState("");
  const [setupTax, setSetupTax] = useState("");
  const [setupPartner, setSetupPartner] = useState("");
  const [mainPct, setMainPct] = useState("70");
  const [taxPct, setTaxPct] = useState("20");
  const [partnerPct, setPartnerPct] = useState("10");
  const [shownRecoveryKey, setShownRecoveryKey] = useState("");

  const [recLabel, setRecLabel] = useState("");
  const [recAmount, setRecAmount] = useState("");
  const [recCadence, setRecCadence] = useState<"daily" | "weekly" | "monthly">("monthly");
  const [recRecipient, setRecRecipient] = useState("");
  const [editingPayout, setEditingPayout] = useState<string | null>(null);
  const [vaultAmount, setVaultAmount] = useState("");
  const [limitAmount, setLimitAmount] = useState("500");

  const [freezeOpen, setFreezeOpen] = useState(false);
  const [recoverOpen, setRecoverOpen] = useState(false);
  const [recoveryInput, setRecoveryInput] = useState("");
  const [confirmPayout, setConfirmPayout] = useState<RecurringPayout | null>(null);

  const saved = loadSavedWorkspace();
  const activity = state?.activity || [];

  const loadState = async () => {
    try {
      const session = await api("/api/session");
      if (workspace?.setupComplete && session.expired) {
        setSessionExpired(true);
      } else {
        setSessionExpired(false);
      }
      const data = await api("/api/state");
      setState(data);
      setLoadError(null);
      if (data.recoveryKey) setShownRecoveryKey(data.recoveryKey);
      if (data.spendingLimit) setLimitAmount(String(xlmNumber(data.spendingLimit)));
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
          recoveryKey: data.recoveryKey || workspace.recoveryKey,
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
    const id = window.setInterval(() => loadState(), 4000);
    return () => window.clearInterval(id);
  }, [workspace?.id]);

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [view, createdInvoice?.id, createdPayout?.id, selectedInvoice?.id, workspace?.setupComplete, showLandingWhileSignedIn]);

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

  useEffect(() => {
    if (!accountOpen) return;
    const onPointer = (event: MouseEvent | TouchEvent) => {
      if (!accountRef.current?.contains(event.target as Node)) setAccountOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setAccountOpen(false);
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("touchstart", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("touchstart", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [accountOpen]);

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
    setPasskeyFailed(false);
    setBusy("Waiting for Face ID or fingerprint…");
    try {
      await startFreshApiSession();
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
      setPasskeyFailed(true);
    } finally {
      setBusy(null);
    }
  };

  const handlePracticeSignUp = async () => {
    if (!displayName.trim()) {
      setAuthError("Enter a business name.");
      return;
    }
    await startFreshApiSession();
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
    setPasskeyFailed(false);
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
      setPasskeyFailed(true);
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
    setWorkspace(null);
    setAccountOpen(false);
    setState(null);
    setView("home");
    setGate("landing");
    setAuthError(null);
    setCreatedInvoice(null);
    setShowLandingWhileSignedIn(false);
  };

  const fillPracticeWallets = () => {
    const wallets = state?.practiceWallets;
    if (!wallets) return;
    setSetupMain(wallets.mainWallet || "");
    setSetupTax(wallets.taxWallet || "");
    setSetupPartner(wallets.partnerWallet || "");
  };

  const applyPreset = (preset: (typeof PRESETS)[number]) => {
    setMainPct(String(preset.main));
    setTaxPct(String(preset.tax));
    setPartnerPct(String(preset.partner));
  };

  const saveSetup = (e: React.FormEvent) => {
    e.preventDefault();
    if (!workspace) return;
    const main = Number(mainPct);
    const tax = Number(taxPct);
    const partner = Number(partnerPct);
    if (![main, tax, partner].every((n) => Number.isInteger(n) && n > 0) || main + tax + partner !== 100) {
      setToast({ kind: "err", text: "Each share must be a whole number above 0, and the three shares must add up to 100%." });
      return;
    }
    runAction("Saving workspace…", async () => {
      const data = await api("/api/workspace", {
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
        recoveryKey: data.recoveryKey,
        wallets: { main: setupMain.trim(), tax: setupTax.trim(), partner: setupPartner.trim() },
        shares: { main, tax, partner },
      };
      saveWorkspace(next);
      setWorkspace(next);
      setShownRecoveryKey(data.recoveryKey || "");
      setToast({ kind: "ok", text: "Workspace saved. Copy your recovery key and keep it offline." });
      setView("home");
    });
  };

  const restoreSetup = () => {
    if (!workspace) return;
    runAction("Restoring setup…", async () => {
      const data = await api("/api/workspace", {
        method: "POST",
        body: JSON.stringify({
          businessName: workspace.businessName,
          wallets: workspace.wallets,
          shares: workspace.shares,
        }),
      });
      setSessionExpired(false);
      setShownRecoveryKey(data.recoveryKey || workspace.recoveryKey || "");
      setToast({ kind: "ok", text: "Workspace setup restored." });
    });
  };

  const handleCreateInvoice = (e: React.FormEvent) => {
    e.preventDefault();
    runAction("Creating invoice…", async () => {
      const data = await api("/api/invoices", {
        method: "POST",
        body: JSON.stringify({
          customer,
          localAmount: Number(localAmount),
          currency,
          memoNote,
          dueAt: dueDate || undefined,
          splitOverride: customSplit
            ? { main: Number(invMain), tax: Number(invTax), partner: Number(invPartner) }
            : undefined,
        }),
      });
      setCreatedInvoice(data.invoice);
      setSelectedInvoice(null);
      setCustomer("");
      setLocalAmount("");
      setMemoNote("");
      setDueDate("");
      setCustomSplit(false);
      setToast({ kind: "ok", text: `Invoice #${data.invoice.id} is ready.` });
      setView("invoices");
    });
  };

  const copyCheckout = async (token?: string) => {
    if (!token) return;
    await navigator.clipboard.writeText(checkoutUrl(token));
    setToast({ kind: "ok", text: "Checkout link copied." });
  };

  const copyReminder = async (invoice: Invoice) => {
    const url = checkoutUrl(invoice.checkoutToken);
    const money = invoiceMoney(invoice, state?.quotes?.xlmUsd || 0.182);
    const text = `Hi ${invoice.customer}, this is a friendly reminder that ${money.localLabel} is due for invoice #${invoice.id}. You can pay here: ${url}`;
    await navigator.clipboard.writeText(text);
    setToast({ kind: "ok", text: "Reminder copied. You can paste it into a message." });
  };

  const openCheckout = (token?: string) => {
    if (!token) return;
    window.open(`/checkout/${token}`, "_blank", "noopener,noreferrer");
  };

  const handleCreateLink = (e: React.FormEvent) => {
    e.preventDefault();
    runAction("Creating payment link…", async () => {
      const data = await api("/api/links", {
        method: "POST",
        body: JSON.stringify({ title: linkTitle, localAmount: Number(linkAmount), currency: linkCurrency }),
      });
      setCreatedLink(data.link);
      setLinkTitle("");
      setLinkAmount("");
      setToast({ kind: "ok", text: "Payment link is ready to share." });
    });
  };

  const handleCreatePayout = (e: React.FormEvent) => {
    e.preventDefault();
    runAction("Saving payout schedule…", async () => {
      const data = await api("/api/recurring", {
        method: "POST",
        body: JSON.stringify({
          label: recLabel,
          amountXlm: Number(recAmount),
          cadence: recCadence,
          recipient: recRecipient,
        }),
      });
      const vault = xlmNumber(state?.balances.vault || state?.balances.routerReserve);
      const schedule = (data.schedule || {}) as Partial<RecurringPayout>;
      setCreatedPayout({
        id: String(schedule.id || ""),
        label: schedule.label || recLabel,
        recipient: schedule.recipient || recRecipient,
        amount: schedule.amount || String(Math.round(Number(recAmount) * 10_000_000)),
        interval_secs: schedule.interval_secs || "",
        cadence: schedule.cadence || recCadence,
        next_due_at: schedule.next_due_at || "",
        executions: Number(schedule.executions || 0),
        active: schedule.active !== false,
        paused: Boolean(schedule.paused),
      });
      setToast({
        kind: Number(recAmount) > vault ? "warn" : "ok",
        text:
          Number(recAmount) > vault
            ? `Payout schedule saved. Payout Vault has ${vault.toFixed(2)} XLM, but this payout needs ${Number(recAmount).toFixed(2)} XLM. Top up your vault before it is due.`
            : "Payout schedule saved. It will be due after the chosen repeat period.",
      });
      setRecLabel("");
      setRecAmount("");
      setRecRecipient("");
      setView("payouts");
    });
  };

  const sendPayout = (row: RecurringPayout, confirmOverLimit = false) =>
    runAction(`Sending payout #${row.id}…`, async () => {
      try {
        await api(`/api/recurring/${row.id}/execute`, {
          method: "POST",
          body: JSON.stringify({ confirmOverLimit }),
        });
        setToast({ kind: "ok", text: `Payout #${row.id} was sent.` });
      } finally {
        setConfirmPayout(null);
      }
    });

  const handleSendPayout = (row: RecurringPayout) => {
    if (Number(row.next_due_at) * 1000 > Date.now()) {
      setToast({
        kind: "err",
        text: "This payout is not due yet. In practice mode you can simulate the due date first.",
      });
      return;
    }
    const vault = xlmNumber(state?.balances.vault || state?.balances.routerReserve);
    if (xlmNumber(row.amount) > vault) {
      setToast({
        kind: "err",
        text: `Payout Vault has ${vault.toFixed(2)} XLM, but this payout needs ${xlmNumber(row.amount).toFixed(2)} XLM. Top up your vault first.`,
      });
      return;
    }
    const limit = xlmNumber(state?.spendingLimit);
    if (limit && xlmNumber(row.amount) > limit) {
      setConfirmPayout(row);
      return;
    }
    sendPayout(row);
  };

  const filteredInvoices = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!state) return [];
    if (!q) return state.invoices;
    return state.invoices.filter((inv) =>
      [inv.id, inv.customer, inv.memo_note, inv.muxedAddress].some((v) => String(v).toLowerCase().includes(q))
    );
  }, [state, query]);

  const openAuth = (mode: "signup" | "signin") => {
    setAuthMode(mode);
    setAuthError(null);
    setPasskeyFailed(false);
    setGate("auth");
    setShowLandingWhileSignedIn(false);
  };

  const landing = (
    <div className="stage public">
      <div className="ambient" />
      <header className="landing-bar glass">
        <button className="brand-button" type="button" onClick={() => setGate("landing")}>
          <span className="mark small">P4</span>
          <strong>Pay4All</strong>
        </button>
        {workspace ? (
          <button className="btn primary" type="button" onClick={() => setShowLandingWhileSignedIn(false)}>
            Back to Dashboard
          </button>
        ) : gate === "landing" ? (
          <button className="btn primary" type="button" onClick={() => openAuth("signup")}>
            Get started
          </button>
        ) : (
          <button className="btn ghost" type="button" onClick={() => setGate("landing")}>
            Back
          </button>
        )}
      </header>

      {gate === "landing" || workspace ? (
        <main className="landing">
          <section className="hero">
            <div className="hero-copy">
              <h1>Get paid. Stay protected.</h1>
              <p className="lede">Fee-free invoices, automatic sharing to your wallets, and Face ID sign-in.</p>
              <div className="hero-actions">
                {workspace ? (
                  <button className="btn primary" type="button" onClick={() => setShowLandingWhileSignedIn(false)}>
                    Back to Dashboard
                  </button>
                ) : (
                  <>
                    <button className="btn primary" type="button" onClick={() => openAuth("signup")}>
                      Get started
                    </button>
                    <button className="text-link" type="button" onClick={() => openAuth("signin")}>
                      Sign in
                    </button>
                  </>
                )}
              </div>
            </div>
          </section>
          <section className="how-strip" aria-label="How Pay4All works">
            <h2 className="how-title">How Pay4All works</h2>
            {[
              ["1", "Create invoice", "Add a customer, amount, and optional due date."],
              ["2", "Customer pays", "They open a private checkout page and approve the payment."],
              ["3", "Money auto-splits", "The payment is shared into your business, tax, and partner wallets."],
              ["4", "Send payouts", "Pay people from your Payout Vault on a daily, weekly, or monthly plan."],
            ].map(([step, title, copy]) => (
              <article className="glass feature-card" key={step}>
                <span className="badge blue">{step}</span>
                <h2>{title}</h2>
                <p>{copy}</p>
              </article>
            ))}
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
                <input
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Your business name"
                  maxLength={80}
                  required
                />
              </label>
            )}
            {authError && <div className="inline-error">{authError}</div>}
            {busy && <p className="hint">{busy}</p>}
            {canUsePasskey && !passkeyFailed ? (
              <button className="btn primary" type="submit" disabled={!!busy}>
                {authMode === "signup" ? "Continue with Face ID / fingerprint" : "Sign in with Face ID / fingerprint"}
              </button>
            ) : (
              <>
                {!canUsePasskey && <div className="inline-error">This browser or device cannot use Face ID or fingerprint.</div>}
                {passkeyFailed && (
                  <button className="btn primary" type="submit" disabled={!!busy}>
                    Try again
                  </button>
                )}
                <button
                  className="btn ghost"
                  type="button"
                  disabled={!!busy}
                  onClick={authMode === "signup" ? handlePracticeSignUp : handlePracticeSignIn}
                >
                  Continue in practice mode
                </button>
              </>
            )}
            {canUsePasskey && saved?.practiceMode && authMode === "signin" && !passkeyFailed && (
              <button className="btn ghost" type="button" onClick={handlePracticeSignIn}>
                Sign in with practice mode
              </button>
            )}
            <button className="text-link" type="button" onClick={() => openAuth(authMode === "signup" ? "signin" : "signup")}>
              {authMode === "signup" ? "Already have a workspace? Sign in" : "Need a workspace? Create one"}
            </button>
            {saved && authMode === "signin" && <p className="hint">Saved workspace: {saved.businessName}</p>}
          </form>
        </div>
      )}
    </div>
  );

  if (!workspace || showLandingWhileSignedIn) return landing;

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
  const xlmUsd = state.quotes?.xlmUsd || price14ToUsd(state.oracleHealth.median_price);
  const protectionOk = state.oracleHealth.healthy && !state.status.circuit_broken;
  const showSearch = view === "invoices";
  const frozen = state.status.frozen;
  const practice = workspace.practiceMode || state.mode === "sandbox";

  if (needsSetup) {
    return (
      <div className="stage public">
        <div className="ambient" />
        <header className="landing-bar glass">
          <button className="brand-button" type="button" onClick={() => setShowLandingWhileSignedIn(true)}>
            <span className="mark small">P4</span>
            <strong>Pay4All</strong>
          </button>
          <span className="chip warn">{PRACTICE_BADGE}</span>
        </header>
        <div className="auth-wrap">
          <form className="glass auth-card setup-card" onSubmit={saveSetup}>
            <p className="eyebrow">First-time setup</p>
            <h1>Set up {workspace.businessName}</h1>
            <p className="lede">Add the wallets that should receive each payment, then choose how the money is shared.</p>
            {sessionExpired && (
              <button className="btn ghost" type="button" onClick={restoreSetup}>
                Restore setup
              </button>
            )}
            <label>
              Business name
              <input value={setupName} maxLength={80} onChange={(e) => setSetupName(e.target.value)} required />
            </label>
            <label>
              Business wallet
              <input value={setupMain} maxLength={56} onChange={(e) => setSetupMain(e.target.value)} placeholder="G…" required />
            </label>
            <label>
              Tax wallet
              <input value={setupTax} maxLength={56} onChange={(e) => setSetupTax(e.target.value)} placeholder="G…" required />
            </label>
            <label>
              Partner wallet
              <input value={setupPartner} maxLength={56} onChange={(e) => setSetupPartner(e.target.value)} placeholder="G…" required />
            </label>
            <button className="btn ghost" type="button" onClick={fillPracticeWallets}>
              Use practice wallets
            </button>
            <div className="btn-row">
              {PRESETS.map((preset) => (
                <button className="btn ghost" type="button" key={preset.id} onClick={() => applyPreset(preset)}>
                  {preset.label}
                </button>
              ))}
            </div>
            <div className="share-grid">
              <label>
                Business %
                <input type="number" min="1" max="98" step="1" value={mainPct} onChange={(e) => setMainPct(e.target.value)} />
              </label>
              <label>
                Tax %
                <input type="number" min="1" max="98" step="1" value={taxPct} onChange={(e) => setTaxPct(e.target.value)} />
              </label>
              <label>
                Partner %
                <input type="number" min="1" max="98" step="1" value={partnerPct} onChange={(e) => setPartnerPct(e.target.value)} />
              </label>
            </div>
            <p className="lede">
              On a $100 payment: ${mainPct || 0} Business · ${taxPct || 0} Tax · ${partnerPct || 0} Partner
            </p>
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

  const moneyIn = xlmNumber(state.status.total_settled_volume);
  const moneyOut = state.recurring.reduce((sum, row) => sum + xlmNumber(row.amount) * row.executions, 0);
  const maxFlow = Math.max(moneyIn, moneyOut, 1);

  return (
    <div className="stage">
      <div className="ambient" />
      <aside className="rail glass" aria-label="Workspace">
        <button className="brand-button" type="button" onClick={() => setShowLandingWhileSignedIn(true)} aria-label="Pay4All landing page">
          <span className="mark small">P4</span>
        </button>
        {NAV.map((item) => (
          <button
            key={item.id}
            className={`rail-btn ${view === item.id ? "active" : ""}`}
            onClick={() => {
              setView(item.id);
              setCreatedInvoice(null);
              setCreatedPayout(null);
              setSelectedInvoice(null);
            }}
            title={item.label}
          >
            {item.icon}
            <span>{item.label}</span>
          </button>
        ))}
      </aside>

      <div className="shell">
        <header className="topbar glass">
          <button className="brand-button" type="button" onClick={() => setShowLandingWhileSignedIn(true)}>
            <strong>Pay4All</strong>
          </button>
          <div className="workspace-pill">
            <strong>{workspace.businessName}</strong>
          </div>
          {showSearch && (
            <label className="search">
              <IconSearch size={16} />
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search" maxLength={80} />
            </label>
          )}
          <div className="status-pills">
            {practice && <span className="chip warn">{PRACTICE_BADGE}</span>}
            {frozen && <span className="chip bad">Frozen</span>}
            {!protectionOk && <span className="chip warn">Payments paused</span>}
          </div>
          <div className="account" ref={accountRef}>
            <button className="account-pill" onClick={() => setAccountOpen((v) => !v)} aria-label="Account">
              <span className="avatar">{workspace.businessName.slice(0, 1).toUpperCase()}</span>
              <span className="account-meta">
                <em>{workspace.passkeyEnabled ? "Face ID on" : "Account"}</em>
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

        {sessionExpired && (
          <div className="toast glass warn floating-toast">
            <span>This workspace session expired. Restore setup to keep using your saved wallets.</span>
            <button className="btn ghost" type="button" onClick={restoreSetup}>Restore setup</button>
          </div>
        )}

        <div className="canvas">
          <main className="glass window">
            {view === "home" && (
              <>
                <div className="window-head">
                  <div>
                    <p className="eyebrow">Home</p>
                    <h1>Wallets and cash flow</h1>
                  </div>
                  <button className="btn ghost" type="button" onClick={() => downloadCsv().catch((err) => setToast({ kind: "err", text: err.message }))}>
                    Export Tax & Payment Report (CSV)
                  </button>
                </div>
                <div className="wallet-grid">
                  <WalletCard title="Business" value={state.balances.main} delta={state.lastBalanceDelta?.main} />
                  <WalletCard title="Tax" value={state.balances.tax} delta={state.lastBalanceDelta?.tax} tone="sky" />
                  <WalletCard title="Partner" value={state.balances.partner} delta={state.lastBalanceDelta?.partner} />
                  <WalletCard title="Payout Vault" value={state.balances.vault || state.balances.routerReserve} delta={state.lastBalanceDelta?.vault} tone="sky" />
                </div>
                <section className="inset flow-card">
                  <h2>Money in vs money out</h2>
                  <div className="flow-row">
                    <span>Money in</span>
                    <div className="bar"><i style={{ width: `${(moneyIn / maxFlow) * 100}%` }} /></div>
                    <b>{fmtXlm(state.status.total_settled_volume)}</b>
                  </div>
                  <div className="flow-row">
                    <span>Money out</span>
                    <div className="bar out"><i style={{ width: `${(moneyOut / maxFlow) * 100}%` }} /></div>
                    <b>{moneyOut.toLocaleString(undefined, { maximumFractionDigits: 2 })} XLM</b>
                  </div>
                  <div className="split-bar" aria-label="Business Tax Partner split">
                    <i className="biz" style={{ width: `${sharePct(state.splitRules[0]?.bps, 7000)}%` }} />
                    <i className="tax" style={{ width: `${sharePct(state.splitRules[1]?.bps, 2000)}%` }} />
                    <i className="partner" style={{ width: `${sharePct(state.splitRules[2]?.bps, 1000)}%` }} />
                  </div>
                  <p className="lede">
                    Business {fmtXlm(state.balances.main)} · Tax {fmtXlm(state.balances.tax)} · Partner {fmtXlm(state.balances.partner)}
                  </p>
                </section>
                <button className="btn primary create-btn" type="button" onClick={() => setView("invoices")}>
                  + Create invoice
                </button>
                <section className="home-grid">
                  <div className="inset">
                    <h2>Open invoices</h2>
                    {state.invoices.filter((inv) => !inv.paid && inv.status !== "voided").length === 0 ? (
                      <p className="lede">No open invoices yet. Create one and share the checkout link.</p>
                    ) : (
                      <div className="list">
                        {state.invoices
                          .filter((inv) => !inv.paid && inv.status !== "voided")
                          .slice(-3)
                          .reverse()
                          .map((inv) => (
                            <InvoiceRow
                              key={inv.id}
                              inv={inv}
                              xlmUsd={xlmUsd}
                              onSelect={() => { setSelectedInvoice(inv); setView("invoices"); }}
                              onCopy={() => copyCheckout(inv.checkoutToken)}
                              onOpen={() => openCheckout(inv.checkoutToken)}
                            />
                          ))}
                      </div>
                    )}
                  </div>
                  <div className="inset">
                    <h2>Recent activity</h2>
                    {activity.length === 0 && <p className="lede">No activity yet.</p>}
                    {activity.slice(0, 6).map((item) => (
                      <div className="side-item" key={item.id}>
                        <strong>{item.title}</strong>
                        <span>{item.detail}</span>
                      </div>
                    ))}
                  </div>
                </section>
              </>
            )}

            {view === "invoices" && createdInvoice && (
              <>
                <div className="window-head">
                  <div>
                    <p className="eyebrow">Invoice created</p>
                    <h1>Invoice #{createdInvoice.id} is ready</h1>
                    <p className="lede">
                      {createdInvoice.customer} · {invoiceMoney(createdInvoice, xlmUsd).localLabel} · {fmtXlm(createdInvoice.amount)}
                    </p>
                  </div>
                </div>
                <QrCode value={checkoutUrl(createdInvoice.checkoutToken)} />
                <p className="mono">{checkoutUrl(createdInvoice.checkoutToken)}</p>
                <div className="btn-row">
                  <button className="btn primary" type="button" onClick={() => copyCheckout(createdInvoice.checkoutToken)}>Copy checkout link</button>
                  <button className="btn ghost" type="button" onClick={() => openCheckout(createdInvoice.checkoutToken)}>Open checkout</button>
                  <button className="btn ghost" type="button" onClick={() => setCreatedInvoice(null)}>Create another invoice</button>
                  <button className="btn ghost" type="button" onClick={() => { setCreatedInvoice(null); setView("invoices"); }}>Back to invoices</button>
                </div>
              </>
            )}

            {view === "invoices" && !createdInvoice && selectedInvoice && (
              <>
                <div className="window-head">
                  <div>
                    <p className="eyebrow">Invoice #{selectedInvoice.id}</p>
                    <h1>{selectedInvoice.customer}</h1>
                    <p className="lede">
                      {invoiceMoney(selectedInvoice, xlmUsd).localLabel} · {fmtXlm(selectedInvoice.amount)} · {dueLabel(selectedInvoice)}
                    </p>
                  </div>
                </div>
                {selectedInvoice.paid && selectedInvoice.allocations && (
                  <div className="list">
                    <h2>Split breakdown</h2>
                    <article className="row-card"><div><strong>Business</strong></div><b>{fmtXlm(selectedInvoice.allocations.main)}</b></article>
                    <article className="row-card"><div><strong>Tax</strong></div><b>{fmtXlm(selectedInvoice.allocations.tax)}</b></article>
                    <article className="row-card"><div><strong>Partner</strong></div><b>{fmtXlm(selectedInvoice.allocations.partner)}</b></article>
                    <button className="btn primary" type="button" onClick={() => window.print()}>Print / Save Receipt</button>
                  </div>
                )}
                <div className="btn-row">
                  {!selectedInvoice.paid && selectedInvoice.status !== "voided" && (
                    <>
                      <button className="btn ghost" type="button" onClick={() => copyCheckout(selectedInvoice.checkoutToken)}>Copy link</button>
                      <button className="btn ghost" type="button" onClick={() => copyReminder(selectedInvoice)}>Copy reminder</button>
                      <button className="btn danger" type="button" onClick={() => runAction("Cancelling invoice…", async () => {
                        await api(`/api/invoices/${selectedInvoice.id}/void`, { method: "POST" });
                        setSelectedInvoice(null);
                        setToast({ kind: "ok", text: "Invoice cancelled." });
                      })}>Cancel / Void</button>
                    </>
                  )}
                  {selectedInvoice.paid && selectedInvoice.status !== "refunded" && (
                    <button className="btn danger" type="button" onClick={() => runAction("Refunding invoice…", async () => {
                      await api(`/api/invoices/${selectedInvoice.id}/refund`, { method: "POST" });
                      setSelectedInvoice(null);
                      setToast({ kind: "ok", text: "Invoice refunded." });
                    })}>Refund</button>
                  )}
                  <button className="btn ghost" type="button" onClick={() => setSelectedInvoice(null)}>Back to invoices</button>
                </div>
              </>
            )}

            {view === "invoices" && !createdInvoice && !selectedInvoice && (
              <>
                <div className="window-head">
                  <div>
                    <p className="eyebrow">Invoices</p>
                    <h1>{invoiceTab === "links" ? "Payment links" : "Invoices"}</h1>
                  </div>
                  <div className="btn-row">
                    <button className={`btn ${invoiceTab === "invoices" ? "primary" : "ghost"}`} type="button" onClick={() => setInvoiceTab("invoices")}>Invoices</button>
                    <button className={`btn ${invoiceTab === "links" ? "primary" : "ghost"}`} type="button" onClick={() => setInvoiceTab("links")}>Payment Links</button>
                    <button className="btn ghost" type="button" onClick={() => downloadCsv().catch((err) => setToast({ kind: "err", text: err.message }))}>Export Tax & Payment Report (CSV)</button>
                  </div>
                </div>
                {invoiceTab === "invoices" ? (
                  <>
                    <form className="form-grid invoice-form" onSubmit={handleCreateInvoice}>
                      <label>
                        Customer
                        <input value={customer} maxLength={80} onChange={(e) => setCustomer(e.target.value)} placeholder="Customer name" required list="saved-customers" />
                        <datalist id="saved-customers">
                          {(state.customers || []).map((row) => (
                            <option key={row.name} value={row.name}>{row.name} · paid {fmtXlm(row.totalPaid)}</option>
                          ))}
                        </datalist>
                      </label>
                      <label>
                        Amount
                        <input type="number" min="0.01" step="0.01" value={localAmount} onChange={(e) => setLocalAmount(e.target.value)} placeholder="Amount" required />
                      </label>
                      <label>
                        Currency
                        <select value={currency} onChange={(e) => setCurrency(e.target.value as Currency)}>
                          <option>USD</option><option>GBP</option><option>EUR</option><option>NGN</option>
                        </select>
                      </label>
                      <label>
                        Note
                        <input value={memoNote} maxLength={120} onChange={(e) => setMemoNote(e.target.value)} placeholder="Optional note" />
                      </label>
                      <label>
                        Due date
                        <input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
                      </label>
                      <button className="btn primary" type="submit" disabled={!!busy}>Create invoice</button>
                    </form>
                    <label className="toggle-row">
                      <input type="checkbox" checked={customSplit} onChange={(e) => setCustomSplit(e.target.checked)} />
                      Customize split for this invoice
                    </label>
                    {customSplit && (
                      <div className="share-grid">
                        <label>Business %<input type="number" min="1" max="98" value={invMain} onChange={(e) => setInvMain(e.target.value)} /></label>
                        <label>Tax %<input type="number" min="1" max="98" value={invTax} onChange={(e) => setInvTax(e.target.value)} /></label>
                        <label>Partner %<input type="number" min="1" max="98" value={invPartner} onChange={(e) => setInvPartner(e.target.value)} /></label>
                      </div>
                    )}
                    {(state.customers || []).length > 0 && (
                      <p className="lede">Saved customers: {(state.customers || []).map((row) => `${row.name} (${fmtXlm(row.totalPaid)})`).join(" · ")}</p>
                    )}
                    <div className="list">
                      {filteredInvoices.length === 0 && <p className="lede">No invoices yet.</p>}
                      {filteredInvoices.slice().reverse().map((inv) => (
                        <InvoiceRow
                          key={inv.id}
                          inv={inv}
                          xlmUsd={xlmUsd}
                          onSelect={() => setSelectedInvoice(inv)}
                          onCopy={() => copyCheckout(inv.checkoutToken)}
                          onOpen={() => openCheckout(inv.checkoutToken)}
                          onReminder={() => copyReminder(inv)}
                        />
                      ))}
                    </div>
                  </>
                ) : (
                  <>
                    <form className="form-grid" onSubmit={handleCreateLink}>
                      <label>
                        Name
                        <input value={linkTitle} maxLength={80} onChange={(e) => setLinkTitle(e.target.value)} placeholder="1-Hour Consultation" required />
                      </label>
                      <label>
                        Amount
                        <input type="number" min="0.01" step="0.01" value={linkAmount} onChange={(e) => setLinkAmount(e.target.value)} required />
                      </label>
                      <label>
                        Currency
                        <select value={linkCurrency} onChange={(e) => setLinkCurrency(e.target.value as Currency)}>
                          <option>USD</option><option>GBP</option><option>EUR</option><option>NGN</option>
                        </select>
                      </label>
                      <button className="btn primary" type="submit" disabled={!!busy}>Create payment link</button>
                    </form>
                    {createdLink && (
                      <div className="inset">
                        <h2>{createdLink.title}</h2>
                        <QrCode value={checkoutUrl(createdLink.checkoutToken)} />
                        <div className="btn-row">
                          <button className="btn primary" type="button" onClick={() => copyCheckout(createdLink.checkoutToken)}>Copy link</button>
                          <button className="btn ghost" type="button" onClick={() => openCheckout(createdLink.checkoutToken)}>Open checkout</button>
                        </div>
                      </div>
                    )}
                    <div className="list">
                      {(state.paymentLinks || []).length === 0 && <p className="lede">No reusable payment links yet.</p>}
                      {(state.paymentLinks || []).map((link) => (
                        <article className="row-card" key={link.id}>
                          <div>
                            <strong>{link.title}</strong>
                            <span>{fmtLocal(Number(link.localAmount), link.currency)} · {fmtXlm(link.amount)} · paid {link.payments} time{link.payments === 1 ? "" : "s"}</span>
                          </div>
                          <div className="btn-row">
                            <button className="btn ghost" type="button" onClick={() => copyCheckout(link.checkoutToken)}>Copy link</button>
                            <button className="btn primary" type="button" onClick={() => openCheckout(link.checkoutToken)}>Open checkout</button>
                          </div>
                        </article>
                      ))}
                    </div>
                  </>
                )}
              </>
            )}

            {view === "payouts" && createdPayout && (
              <>
                <div className="window-head">
                  <div>
                    <p className="eyebrow">Payout scheduled</p>
                    <h1>{createdPayout.label} is scheduled</h1>
                    <p className="lede">This payout will come from your Payout Vault when it is due.</p>
                  </div>
                </div>
                <div className="list">
                  <article className="row-card">
                    <div>
                      <strong>Recipient</strong>
                      <span>{createdPayout.label}</span>
                    </div>
                    <b className="mono">{createdPayout.recipient}</b>
                  </article>
                  <article className="row-card">
                    <div>
                      <strong>Amount</strong>
                      <span>Paid from the Payout Vault</span>
                    </div>
                    <b>{fmtXlm(createdPayout.amount)}</b>
                  </article>
                  <article className="row-card">
                    <div>
                      <strong>Frequency</strong>
                      <span>Repeats on this schedule</span>
                    </div>
                    <b>{cadenceLabel(createdPayout)}</b>
                  </article>
                  <article className="row-card">
                    <div>
                      <strong>Next due date</strong>
                      <span>Send now waits until this date unless you simulate it in practice mode</span>
                    </div>
                    <b>{createdPayout.next_due_at ? new Date(Number(createdPayout.next_due_at) * 1000).toLocaleString() : "Not set"}</b>
                  </article>
                  <article className="row-card">
                    <div>
                      <strong>Status</strong>
                      <span>{createdPayout.paused ? "Paused" : createdPayout.active ? "Scheduled" : "Cancelled"}</span>
                    </div>
                    <span className={`chip ${createdPayout.active && !createdPayout.paused ? "ok" : "warn"}`}>
                      {createdPayout.paused ? "Paused" : createdPayout.active ? "Scheduled" : "Cancelled"}
                    </span>
                  </article>
                </div>
                <div className="btn-row">
                  <button className="btn primary" type="button" onClick={() => setCreatedPayout(null)}>
                    Schedule another payout
                  </button>
                  <button className="btn ghost" type="button" onClick={() => setCreatedPayout(null)}>
                    Back to payouts
                  </button>
                </div>
              </>
            )}

            {view === "payouts" && !createdPayout && (
              <>
                <div className="window-head">
                  <div>
                    <p className="eyebrow">Payouts</p>
                    <h1>Send money from your Payout Vault</h1>
                    <p className="lede">Payouts use the vault only. If the vault is short, top it up first. Send now waits until the due date unless you simulate it in practice mode.</p>
                  </div>
                </div>
                <div className="inset">
                  <h2>Payout Vault · {fmtXlm(state.balances.vault || state.balances.routerReserve)}</h2>
                  <div className="btn-row">
                    {practice && (
                      <button className="btn ghost" type="button" onClick={() => runAction("Filling vault…", async () => {
                        await api("/api/vault/fill", { method: "POST" });
                        setToast({ kind: "ok", text: "Added 500 test XLM to the Payout Vault." });
                      })}>Fill test vault (+500 XLM)</button>
                    )}
                  </div>
                  <form className="form-grid" onSubmit={(e) => {
                    e.preventDefault();
                    runAction("Transferring to vault…", async () => {
                      await api("/api/vault/transfer", { method: "POST", body: JSON.stringify({ amountXlm: Number(vaultAmount) }) });
                      setVaultAmount("");
                      setToast({ kind: "ok", text: "Moved money from Business to the Payout Vault." });
                    });
                  }}>
                    <label>
                      Transfer from Business Wallet
                      <input type="number" min="0.1" step="0.1" value={vaultAmount} onChange={(e) => setVaultAmount(e.target.value)} placeholder="Amount in XLM" />
                    </label>
                    <button className="btn primary" type="submit" disabled={!!busy || frozen}>Transfer to Payout Vault</button>
                  </form>
                </div>
                <form className="form-grid payout-form" onSubmit={handleCreatePayout}>
                  <label>
                    Name
                    <input value={recLabel} maxLength={40} onChange={(e) => setRecLabel(e.target.value)} placeholder="Family support" required list="payout-contacts" />
                    <datalist id="payout-contacts">
                      {(state.payoutContacts || []).map((row) => (
                        <option key={row.wallet} value={row.name}>{row.wallet}</option>
                      ))}
                    </datalist>
                  </label>
                  <label>
                    Amount (XLM)
                    <input type="number" min="0.1" max="10000" step="0.1" value={recAmount} onChange={(e) => setRecAmount(e.target.value)} required />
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
                    <input value={recRecipient} maxLength={56} onChange={(e) => setRecRecipient(e.target.value)} placeholder="G…" required />
                  </label>
                  <button className="btn primary" type="submit" disabled={!!busy || frozen}>Save schedule</button>
                </form>
                <div className="btn-row">
                  {practice && state.practiceWallets?.contractorWallet && (
                    <button className="btn ghost" type="button" onClick={() => setRecRecipient(state.practiceWallets?.contractorWallet || "")}>
                      Fill test wallet
                    </button>
                  )}
                  {(state.payoutContacts || []).length > 0 && <span className="lede">Saved payout contacts</span>}
                  {(state.payoutContacts || []).map((row) => (
                    <button className="btn ghost" type="button" key={row.wallet} onClick={() => { setRecLabel(row.name); setRecRecipient(row.wallet); }}>
                      {row.name}
                    </button>
                  ))}
                </div>
                <div className="list">
                  {state.recurring.length === 0 && <p className="lede">No payouts scheduled yet.</p>}
                  {state.recurring.map((row) => {
                    const due = Number(row.next_due_at) * 1000;
                    const dueText = due ? new Date(due).toLocaleString() : "No due date";
                    return (
                      <article className="row-card" key={row.id}>
                        <div>
                          <strong>{row.label}</strong>
                          <span>
                            {fmtXlm(row.amount)} · {cadenceLabel(row)} · {short(row.recipient)} · next due {dueText}
                            {row.paused ? " · paused" : ""}
                            {!row.active ? " · cancelled" : ""}
                          </span>
                        </div>
                        <div className="btn-row">
                          {practice && row.active && (
                            <button className="btn ghost" type="button" onClick={() => runAction("Simulating due date…", async () => {
                              await api(`/api/recurring/${row.id}/simulate-due`, { method: "POST" });
                              setToast({ kind: "ok", text: "Due date simulated. This is a practice helper, not a real calendar change." });
                            })}>Simulate due date</button>
                          )}
                          <button className="btn primary" disabled={!!busy || !row.active || row.paused || frozen} onClick={() => handleSendPayout(row)}>
                            Send now
                          </button>
                          {row.active && (
                            <button className="btn ghost" type="button" onClick={() => runAction(row.paused ? "Resuming…" : "Pausing…", async () => {
                              await api(`/api/recurring/${row.id}/${row.paused ? "resume" : "pause"}`, { method: "POST" });
                            })}>{row.paused ? "Resume" : "Pause"}</button>
                          )}
                          {row.active && (
                            <button className="btn ghost" type="button" onClick={() => {
                              setEditingPayout(row.id);
                              setRecLabel(row.label);
                              setRecAmount(String(xlmNumber(row.amount)));
                              setRecRecipient(row.recipient);
                              setRecCadence(row.cadence || "monthly");
                            }}>Edit</button>
                          )}
                          {row.active && (
                            <button className="btn danger" type="button" onClick={() => runAction("Cancelling payout…", async () => {
                              await api(`/api/recurring/${row.id}/cancel`, { method: "POST" });
                            })}>Cancel</button>
                          )}
                        </div>
                      </article>
                    );
                  })}
                </div>
                {editingPayout && (
                  <button className="btn primary" type="button" onClick={() => runAction("Updating payout…", async () => {
                    await api(`/api/recurring/${editingPayout}/edit`, {
                      method: "POST",
                      body: JSON.stringify({ label: recLabel, amountXlm: Number(recAmount), recipient: recRecipient, cadence: recCadence }),
                    });
                    setEditingPayout(null);
                    setToast({ kind: "ok", text: "Payout updated." });
                  })}>Save payout edits</button>
                )}
              </>
            )}

            {view === "safety" && (
              <>
                <div className="window-head">
                  <div>
                    <p className="eyebrow">Safety</p>
                    <h1>Price checks, freeze, and payout limits</h1>
                    <p className="lede">Pay4All checks three live price sources before money moves. If a price looks wrong, checkout pauses.</p>
                  </div>
                </div>
                <div className="inset">
                  <p className="status-line">
                    {protectionOk ? "Price safety check: Active" : "Price safety check: Paused"}
                  </p>
                  <p className="lede">Current middle price: ${xlmUsd.toFixed(3)} per XLM</p>
                  <div className="list">
                    {state.oracleHealth.readings.map((reading, index) => (
                      <article className="row-card" key={reading.feed || index}>
                        <div>
                          <strong>Price source {index + 1}</strong>
                          <span>Checked just now</span>
                        </div>
                        <b>${price14ToUsd(reading.price).toFixed(3)}</b>
                      </article>
                    ))}
                  </div>
                  <div className="btn-row">
                    <button className="btn ghost" type="button" disabled={!!busy} onClick={() => runAction("Testing a bad price…", async () => {
                      await api("/api/oracles/simulate-bad", { method: "POST" });
                      setToast({ kind: "warn", text: "Price safety check paused. Customer payments are on hold until you resume." });
                    })}>Test a bad price</button>
                    <button className="btn primary" type="button" disabled={!!busy} onClick={() => runAction("Resuming price checks…", async () => {
                      await api("/api/oracles/restore", { method: "POST" });
                      setToast({ kind: "ok", text: "Price safety check is active again." });
                    })}>Resume</button>
                  </div>
                </div>
                <div className="home-grid">
                  <div className="inset">
                    <h2>Face ID / fingerprint</h2>
                    <p className="face-status">
                      <IconFace size={18} />
                      {workspace.passkeyEnabled ? "Face ID is on for this workspace." : `${PRACTICE_BADGE}. Face ID is not required.`}
                    </p>
                  </div>
                  <div className="inset">
                    <h2>Emergency freeze</h2>
                    <p className="lede">
                      {frozen
                        ? "The account is frozen. Payouts and settings stay paused. Customers can still pay invoices. Recover with your saved recovery key."
                        : "Freeze the account if a phone or laptop goes missing. Customers can still pay invoices."}
                    </p>
                    <div className="btn-row">
                      {!frozen && <button className="btn danger" disabled={!!busy} onClick={() => setFreezeOpen(true)}>Freeze account</button>}
                      {frozen && <button className="btn primary" disabled={!!busy} onClick={() => setRecoverOpen(true)}>Recover account</button>}
                    </div>
                  </div>
                </div>
                <div className="inset">
                  <h2>Recovery key</h2>
                  <p className="lede">Save this offline. You will need it to recover the account if this device is lost.</p>
                  <p className="mono">{shownRecoveryKey || workspace.recoveryKey || "Save workspace setup to create a recovery key."}</p>
                  <button className="btn ghost" type="button" onClick={async () => {
                    const key = shownRecoveryKey || workspace.recoveryKey;
                    if (!key) return;
                    await navigator.clipboard.writeText(key);
                    setToast({ kind: "ok", text: "Recovery key copied. Save it offline." });
                  }}>Copy recovery key</button>
                </div>
                <form className="settings-form inset" onSubmit={(e) => {
                  e.preventDefault();
                  runAction("Saving payout limit…", async () => {
                    await api("/api/safety/limit", { method: "POST", body: JSON.stringify({ amountXlm: Number(limitAmount) }) });
                    setToast({ kind: "ok", text: "Payout limit saved." });
                  });
                }}>
                  <h2>Max single payout limit</h2>
                  <label>
                    Limit in XLM
                    <input type="number" min="0.1" max="10000" step="0.1" value={limitAmount} onChange={(e) => setLimitAmount(e.target.value)} disabled={frozen} />
                  </label>
                  <button className="btn primary" type="submit" disabled={!!busy || frozen}>Save payout limit</button>
                </form>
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
                <div className="wallet-grid">
                  <WalletCard title="Business" value={state.balances.main} delta={state.lastBalanceDelta?.main} />
                  <WalletCard title="Tax" value={state.balances.tax} delta={state.lastBalanceDelta?.tax} tone="sky" />
                  <WalletCard title="Partner" value={state.balances.partner} delta={state.lastBalanceDelta?.partner} />
                  <WalletCard title="Payout Vault" value={state.balances.vault || state.balances.routerReserve} delta={state.lastBalanceDelta?.vault} tone="sky" />
                </div>
                <form className="settings-form" onSubmit={saveSetup}>
                  <label>Business name<input value={setupName} maxLength={80} onChange={(e) => setSetupName(e.target.value)} required disabled={frozen} /></label>
                  <label>Business wallet<input value={setupMain} maxLength={56} onChange={(e) => setSetupMain(e.target.value)} required disabled={frozen} /></label>
                  <label>Tax wallet<input value={setupTax} maxLength={56} onChange={(e) => setSetupTax(e.target.value)} required disabled={frozen} /></label>
                  <label>Partner wallet<input value={setupPartner} maxLength={56} onChange={(e) => setSetupPartner(e.target.value)} required disabled={frozen} /></label>
                  <button className="btn ghost" type="button" onClick={fillPracticeWallets} disabled={frozen}>Use practice wallets</button>
                  <div className="btn-row">
                    {PRESETS.map((preset) => (
                      <button className="btn ghost" type="button" key={preset.id} onClick={() => applyPreset(preset)} disabled={frozen}>{preset.label}</button>
                    ))}
                  </div>
                  <h2>How payments are shared</h2>
                  <div className="share-grid">
                    <label>Business %<input type="number" min="1" max="98" step="1" value={mainPct} onChange={(e) => setMainPct(e.target.value)} disabled={frozen} /></label>
                    <label>Tax %<input type="number" min="1" max="98" step="1" value={taxPct} onChange={(e) => setTaxPct(e.target.value)} disabled={frozen} /></label>
                    <label>Partner %<input type="number" min="1" max="98" step="1" value={partnerPct} onChange={(e) => setPartnerPct(e.target.value)} disabled={frozen} /></label>
                  </div>
                  <p className="lede">On a $100 payment: ${mainPct || 0} Business · ${taxPct || 0} Tax · ${partnerPct || 0} Partner</p>
                  <button className="btn primary" type="submit" disabled={!!busy || frozen}>Save</button>
                </form>
                <div className="inset">
                  <h2>Recovery key</h2>
                  <p className="lede">Save this offline.</p>
                  <p className="mono">{shownRecoveryKey || workspace.recoveryKey}</p>
                </div>
                <button className="btn ghost" type="button" onClick={() => downloadCsv().catch((err) => setToast({ kind: "err", text: err.message }))}>
                  Export Tax & Payment Report (CSV)
                </button>
              </>
            )}
          </main>
        </div>
      </div>

      <nav className="dock glass" aria-label="Workspace">
        {NAV.map((item) => (
          <button key={item.id} className={view === item.id ? "active" : ""} onClick={() => { setView(item.id); setCreatedInvoice(null); setCreatedPayout(null); setSelectedInvoice(null); }} aria-label={item.label}>
            {item.icon}
            <span>{item.label}</span>
          </button>
        ))}
      </nav>

      {(busy || toast) && (
        <div className={`toast glass floating-toast ${toast?.kind || ""}`}>
          <span>{toast?.text || busy}</span>
        </div>
      )}

      {freezeOpen && (
        <div className="modal-backdrop">
          <div className="glass modal">
            <h2>Freeze this account?</h2>
            <p className="lede">Payouts and settings will pause. Customers can still pay invoices. Confirm to continue.</p>
            <div className="btn-row">
              <button className="btn ghost" type="button" onClick={() => setFreezeOpen(false)}>Cancel</button>
              <button className="btn danger" type="button" disabled={!!busy} onClick={() => runAction("Turning on emergency freeze…", async () => {
                await confirmPasskey();
                await api("/api/guardian/freeze", { method: "POST", body: JSON.stringify({ reason: "LOSTKEY" }) });
                setFreezeOpen(false);
                setToast({ kind: "warn", text: "Emergency freeze is on. Payouts and settings are paused." });
              })}>Confirm freeze</button>
            </div>
          </div>
        </div>
      )}

      {recoverOpen && (
        <div className="modal-backdrop">
          <div className="glass modal">
            <h2>Recover this account</h2>
            <p className="lede">Enter the recovery key you saved offline. This is how you recover if the original phone is gone.</p>
            <label>
              Recovery key
              <input value={recoveryInput} onChange={(e) => setRecoveryInput(e.target.value)} placeholder="P4A-XXXX-XXXX-XXXX" maxLength={32} />
            </label>
            <div className="btn-row">
              <button className="btn ghost" type="button" onClick={() => setRecoverOpen(false)}>Cancel</button>
              <button className="btn primary" type="button" disabled={!!busy} onClick={() => runAction("Recovering account…", async () => {
                await api("/api/guardian/recover", { method: "POST", body: JSON.stringify({ recoveryKey: recoveryInput }) });
                if (canUsePasskey && !workspace.practiceMode) {
                  try {
                    const passkey = await createDevicePasskey(workspace.businessName);
                    await verifyPasskey(passkey.credentialIdHex);
                  } catch {
                    /* optional new passkey */
                  }
                }
                setRecoverOpen(false);
                setRecoveryInput("");
                setToast({ kind: "ok", text: "Account recovered. Payouts and settings are open again." });
              })}>Recover with key</button>
            </div>
          </div>
        </div>
      )}

      {confirmPayout && (
        <div className="modal-backdrop">
          <div className="glass modal">
            <h2>Confirm this larger payout?</h2>
            <p className="lede">
              {fmtXlm(confirmPayout.amount)} is above your {xlmNumber(state.spendingLimit)} XLM single-payout limit.
            </p>
            <div className="btn-row">
              <button className="btn ghost" type="button" onClick={() => setConfirmPayout(null)}>Cancel</button>
              <button className="btn primary" type="button" onClick={() => sendPayout(confirmPayout, true)}>Confirm and send</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function WalletCard({ title, value, delta, tone = "mint" }: { title: string; value?: string; delta?: string; tone?: "mint" | "sky" }) {
  const badge = deltaLabel(delta);
  return (
    <article className="inset wallet-card">
      <span>
        <i className={`status-dot ${tone === "sky" ? "sky" : ""}`} />
        {title}
      </span>
      <strong>{fmtXlm(value)}</strong>
      {badge && <em className={Number(delta) >= 0 ? "delta up" : "delta down"}>{badge}</em>}
    </article>
  );
}

function InvoiceRow({
  inv,
  xlmUsd,
  onSelect,
  onCopy,
  onOpen,
  onReminder,
}: {
  inv: Invoice;
  xlmUsd: number;
  onSelect: () => void;
  onCopy: () => void;
  onOpen: () => void;
  onReminder?: () => void;
}) {
  const money = invoiceMoney(inv, xlmUsd);
  const status = dueLabel(inv);
  return (
    <article className="row-card">
      <button className="row-select" type="button" onClick={onSelect}>
        <strong>
          {inv.customer} · {money.localLabel}
        </strong>
        <span>
          #{inv.id} · {money.xlmLabel} · {inv.memo_note || "Invoice"} · {status}
        </span>
      </button>
      {inv.paid || inv.status === "voided" || inv.status === "refunded" ? (
        <span className={`chip ${inv.paid ? "ok" : "warn"}`}>{status}</span>
      ) : (
        <div className="btn-row">
          <button className="btn ghost" type="button" onClick={onCopy}>Copy link</button>
          {onReminder && <button className="btn ghost" type="button" onClick={onReminder}>Copy reminder</button>}
          <button className="btn primary" type="button" onClick={onOpen}>Open checkout</button>
        </div>
      )}
    </article>
  );
}
