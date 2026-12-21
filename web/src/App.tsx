import React, { useEffect, useMemo, useRef, useState } from "react";
import { shareTotal, sharesAreValid, stellarAddressError } from "./address";
import { api, createDevicePasskey, downloadCsv, PasskeyError, platformPasskeyAvailable, verifyPasskey } from "./api";
import { IconFace, IconHome, IconInvoice, IconRepeat, IconSearch, IconSettings, IconShield } from "./icons";
import { fmtLocal, fmtXlm, invoiceMoney, price14ToUsd, xlmNumber } from "./money";
import { QrCode } from "./QrCode";
import { currentPath, navigate, parsePath, payPath, viewPath } from "./routes";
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
const PAGE_TITLES: Record<ViewId, string> = {
  home: "Home",
  invoices: "Invoices",
  payouts: "Payouts",
  safety: "Safety",
  settings: "Settings",
};

const short = (s?: string) => (s && s.length > 14 ? `${s.slice(0, 6)}…${s.slice(-6)}` : s || "");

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
  return token ? `${window.location.origin}${payPath(token)}` : "";
}

function BrandMark({ compact = false }: { compact?: boolean }) {
  return (
    <>
      <img className="brand-icon" src="/pay4all-icon.png" alt="" width={compact ? 28 : 32} height={compact ? 28 : 32} />
      <strong>Pay4All</strong>
    </>
  );
}

function ShareTotal({ main, tax, partner }: { main: string; tax: string; partner: string }) {
  const total = shareTotal(main, tax, partner);
  if (total == null) return <p className="share-total warn">Total: — must equal 100%</p>;
  if (total === 100) return <p className="share-total ok">Total: 100%</p>;
  return <p className="share-total warn">Total: {total}% — must equal 100%</p>;
}

type ToastState = {
  kind: "ok" | "err" | "warn";
  text: string;
  copyKey?: string;
  safetyLink?: boolean;
};

export default function App() {
  const [path, setPath] = useState(() => currentPath());

  useEffect(() => {
    const onPop = () => setPath(currentPath());
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const route = parsePath(path);
  if (route.name === "pay") return <CustomerCheckout token={route.token} />;
  return <MerchantApp path={path} />;
}

function CustomerCheckout({ token }: { token: string }) {
  const [data, setData] = useState<CheckoutView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [connected, setConnected] = useState(false);
  const [toppingUp, setToppingUp] = useState(false);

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

  const topUp = async () => {
    setToppingUp(true);
    setError(null);
    try {
      const result = await api(`/api/checkout/${token}/topup`, { method: "POST" });
      setData(result.checkout);
    } catch (err: any) {
      setError(err.message || "Could not top up the test wallet.");
    } finally {
      setToppingUp(false);
    }
  };

  const money = data ? invoiceMoney(data.invoice, data.xlmUsd || price14ToUsd()) : null;
  const blocked = Boolean(data?.voided || data?.refunded || data?.protectionPaused || data?.paid);
  const url = `${window.location.origin}${payPath(token)}`;
  const needsWallet = Boolean(data?.practiceMode && !connected && !blocked);
  const shortBalance =
    Boolean(data?.practiceMode && data.customerBalance && data.amount) &&
    xlmNumber(data?.customerBalance) < xlmNumber(data?.amount);
  const payDisabled = busy || blocked || needsWallet;

  return (
    <div className="stage public checkout-stage">
      <div className="ambient" />
      <header className="landing-bar glass">
        <div className="brand-button">
          <BrandMark />
        </div>
        <span className="chip">Customer checkout</span>
      </header>
      <main className="checkout-wrap">
        <section className="glass checkout-card print-area">
          {!data && !error && <p className="lede">Opening this payment request…</p>}
          {error && (
            <div className="error-banner">
              <p>{error}</p>
              {shortBalance && (
                <button className="btn primary" type="button" disabled={toppingUp} onClick={topUp}>
                  {toppingUp ? "Topping up…" : "Top up test wallet"}
                </button>
              )}
            </div>
          )}
          {data && !data.receipt && (
            <>
              <p className="eyebrow">Pay {data.businessName}</p>
              <h1>
                {money?.localLabel} · {money?.xlmLabel}
              </h1>
              <p className="lede">
                Invoice #{data.invoice.id}
                {data.invoice.memo_note && data.invoice.memo_note !== "Invoice" ? ` · ${data.invoice.memo_note}` : ""}. You
                pay the exact total in XLM on Stellar. Network fee is covered.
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
              {shortBalance && connected && (
                <div className="error-banner">
                  <p>
                    Test Customer Wallet has {fmtXlm(data.customerBalance)}, but this invoice needs {fmtXlm(data.amount)}.
                  </p>
                  <button className="btn primary" type="button" disabled={toppingUp} onClick={topUp}>
                    {toppingUp ? "Topping up…" : "Top up test wallet"}
                  </button>
                </div>
              )}
              {data.practiceMode && !connected && !blocked && (
                <button className="btn primary" type="button" onClick={() => setConnected(true)}>
                  Connect Wallet
                </button>
              )}
              {connected && data.practiceMode && (
                <p className="lede">Test Customer Wallet connected · {fmtXlm(data.customerBalance)} available.</p>
              )}
              <button className="btn primary" type="button" disabled={payDisabled} onClick={pay}>
                {busy ? "Paying…" : "Approve & Pay"}
              </button>
              {needsWallet && <p className="hint">Connect a wallet to pay</p>}
            </>
          )}
          {data?.receipt && (
            <>
              <p className="eyebrow">Receipt</p>
              <h1>You paid {data.businessName}</h1>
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

function MerchantApp({ path }: { path: string }) {
  const route = parsePath(path);
  const [workspace, setWorkspace] = useState<WorkspaceSession | null>(() => loadWorkspace());
  const [authMode, setAuthMode] = useState<"signup" | "signin">("signup");
  const [showAuth, setShowAuth] = useState(false);
  const [pendingPath, setPendingPath] = useState<string | null>(null);
  const [displayName, setDisplayName] = useState("");
  const [authError, setAuthError] = useState<string | null>(null);
  const [passkeyFailed, setPasskeyFailed] = useState(false);
  const [canUsePasskey, setCanUsePasskey] = useState<boolean | null>(null);
  const [state, setState] = useState<AppState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [accountOpen, setAccountOpen] = useState(false);
  const accountRef = useRef<HTMLDivElement | null>(null);
  const splitsHydrated = useRef(false);

  const [invoiceTab, setInvoiceTab] = useState<"invoices" | "links">("invoices");
  const [invoiceFilter, setInvoiceFilter] = useState<"all" | "pending" | "paid" | "overdue" | "cancelled">("all");
  const [creatingInvoice, setCreatingInvoice] = useState(false);
  const [customer, setCustomer] = useState("");
  const [localAmount, setLocalAmount] = useState("");
  const [currency, setCurrency] = useState<Currency>("USD");
  const [memoNote, setMemoNote] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [customSplit, setCustomSplit] = useState(false);
  const [invMain, setInvMain] = useState("70");
  const [invTax, setInvTax] = useState("20");
  const [invPartner, setInvPartner] = useState("10");
  const [invoiceErrors, setInvoiceErrors] = useState<Record<string, string>>({});
  const [createdInvoice, setCreatedInvoice] = useState<Invoice | null>(null);
  const [createdPayout, setCreatedPayout] = useState<RecurringPayout | null>(null);
  const [selectedInvoice, setSelectedInvoice] = useState<Invoice | null>(null);
  const [createdLink, setCreatedLink] = useState<PaymentLink | null>(null);
  const [linkTitle, setLinkTitle] = useState("");
  const [linkAmount, setLinkAmount] = useState("");
  const [linkCurrency, setLinkCurrency] = useState<Currency>("USD");
  const [linkErrors, setLinkErrors] = useState<Record<string, string>>({});
  const [showQr, setShowQr] = useState<string | null>(null);

  const [setupName, setSetupName] = useState("");
  const [setupMain, setSetupMain] = useState("");
  const [setupTax, setSetupTax] = useState("");
  const [setupPartner, setSetupPartner] = useState("");
  const [mainPct, setMainPct] = useState("70");
  const [taxPct, setTaxPct] = useState("20");
  const [partnerPct, setPartnerPct] = useState("10");
  const [setupErrors, setSetupErrors] = useState<Record<string, string>>({});
  const [shownRecoveryKey, setShownRecoveryKey] = useState("");
  const [revealRecovery, setRevealRecovery] = useState(false);

  const [payoutFilter, setPayoutFilter] = useState<"all" | "active" | "paused" | "cancelled">("all");
  const [creatingPayout, setCreatingPayout] = useState(false);
  const [recLabel, setRecLabel] = useState("");
  const [recAmount, setRecAmount] = useState("");
  const [recCadence, setRecCadence] = useState<"daily" | "weekly" | "monthly">("monthly");
  const [recRecipient, setRecRecipient] = useState("");
  const [payoutErrors, setPayoutErrors] = useState<Record<string, string>>({});
  const [editingPayout, setEditingPayout] = useState<string | null>(null);
  const [vaultAmount, setVaultAmount] = useState("");
  const [limitAmount, setLimitAmount] = useState("500");

  const [freezeOpen, setFreezeOpen] = useState(false);
  const [recoverOpen, setRecoverOpen] = useState(false);
  const [recoveryInput, setRecoveryInput] = useState("");
  const [confirmPayout, setConfirmPayout] = useState<RecurringPayout | null>(null);

  const saved = loadSavedWorkspace();
  const activity = state?.activity || [];
  const view: ViewId = route.name === "app" ? route.view : "home";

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
      if (!splitsHydrated.current && data.splitRules?.length === 3) {
        setMainPct(String((data.splitRules.find((r: { label: string }) => r.label === "MAIN")?.bps || 7000) / 100));
        setTaxPct(String((data.splitRules.find((r: { label: string }) => r.label === "TAX")?.bps || 2000) / 100));
        setPartnerPct(String((data.splitRules.find((r: { label: string }) => r.label === "PARTNER")?.bps || 1000) / 100));
        splitsHydrated.current = true;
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
    platformPasskeyAvailable().then(setCanUsePasskey);
  }, []);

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
  }, [path, createdInvoice?.id, createdPayout?.id, selectedInvoice?.id, workspace?.setupComplete]);

  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast(null), toast.copyKey ? 12000 : 4200);
    return () => window.clearTimeout(id);
  }, [toast]);

  useEffect(() => {
    if (!workspace) return;
    setSetupName(workspace.businessName);
    setSetupMain(workspace.wallets.main);
    setSetupTax(workspace.wallets.tax);
    setSetupPartner(workspace.wallets.partner);
    if (!splitsHydrated.current) {
      setMainPct(String(workspace.shares.main));
      setTaxPct(String(workspace.shares.tax));
      setPartnerPct(String(workspace.shares.partner));
    }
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

  useEffect(() => {
    if (route.name === "unknown") navigate("/", true);
  }, [route.name]);

  useEffect(() => {
    if (pendingPath && workspace) {
      navigate(pendingPath);
      setPendingPath(null);
    }
  }, [pendingPath, workspace?.id]);

  useEffect(() => {
    if (pendingPath) return;
    if (!workspace) {
      if (route.name === "app" || route.name === "setup") navigate("/", true);
      return;
    }
    const setupDone = workspace.setupComplete || Boolean(state?.setupComplete);
    if (!setupDone && route.name !== "setup" && route.name !== "landing") {
      navigate("/setup", true);
      return;
    }
    if (setupDone && route.name === "setup") {
      navigate("/home", true);
    }
  }, [workspace?.id, workspace?.setupComplete, state?.setupComplete, route.name, pendingPath]);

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
      splitsHydrated.current = false;
      setWorkspace(session);
      setPendingPath("/setup");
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
    splitsHydrated.current = false;
    setWorkspace(session);
    setPendingPath("/setup");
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
      splitsHydrated.current = false;
      setWorkspace({ ...existing, passkeyEnabled: true });
      setPendingPath(existing.setupComplete ? "/home" : "/setup");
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
    splitsHydrated.current = false;
    setWorkspace(existing);
    setPendingPath(existing.setupComplete ? "/home" : "/setup");
  };

  const handleSignOut = () => {
    clearWorkspace();
    setWorkspace(null);
    setAccountOpen(false);
    setState(null);
    setAuthError(null);
    setCreatedInvoice(null);
    setShowAuth(false);
    splitsHydrated.current = false;
    navigate("/");
  };

  const fillPracticeWallets = () => {
    const wallets = state?.practiceWallets;
    if (!wallets) return;
    setSetupMain(wallets.mainWallet || "");
    setSetupTax(wallets.taxWallet || "");
    setSetupPartner(wallets.partnerWallet || "");
    setSetupErrors({});
  };

  const applyPreset = (preset: (typeof PRESETS)[number]) => {
    setMainPct(String(preset.main));
    setTaxPct(String(preset.tax));
    setPartnerPct(String(preset.partner));
  };

  const selectedPreset = PRESETS.find(
    (preset) => preset.main === Number(mainPct) && preset.tax === Number(taxPct) && preset.partner === Number(partnerPct)
  );

  const validateSetup = () => {
    const next: Record<string, string> = {};
    if (!setupName.trim()) next.name = "Enter a business name.";
    const mainErr = stellarAddressError(setupMain, "Business wallet");
    const taxErr = stellarAddressError(setupTax, "Tax wallet");
    const partnerErr = stellarAddressError(setupPartner, "Partner wallet");
    if (mainErr) next.main = mainErr;
    if (taxErr) next.tax = taxErr;
    if (partnerErr) next.partner = partnerErr;
    if (
      setupMain.trim() &&
      setupTax.trim() &&
      setupPartner.trim() &&
      new Set([setupMain.trim(), setupTax.trim(), setupPartner.trim()]).size !== 3
    ) {
      next.main = next.main || "Business, tax, and partner wallets must be different addresses.";
    }
    if (!sharesAreValid(mainPct, taxPct, partnerPct)) {
      next.shares = "Each share must be a whole number above 0, and the three shares must add up to 100%.";
    }
    setSetupErrors(next);
    return Object.keys(next).length === 0;
  };

  const saveSetup = (e: React.FormEvent) => {
    e.preventDefault();
    if (!workspace) return;
    if (!validateSetup()) return;
    const main = Number(mainPct);
    const tax = Number(taxPct);
    const partner = Number(partnerPct);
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
      if (workspace.setupComplete) {
        setToast({ kind: "ok", text: "Workspace settings saved." });
        navigate("/settings");
      } else {
        setToast({
          kind: "ok",
          text: "Workspace saved. Copy your recovery key",
          copyKey: data.recoveryKey || "",
          safetyLink: true,
        });
        navigate("/home");
      }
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
    const next: Record<string, string> = {};
    if (!customer.trim()) next.customer = "Enter a customer name.";
    if (!localAmount || Number(localAmount) < 0.01) next.amount = "Enter an amount of at least 0.01.";
    if (customSplit && !sharesAreValid(invMain, invTax, invPartner)) {
      next.split = "Custom shares must be whole numbers that add up to 100%.";
    }
    setInvoiceErrors(next);
    if (Object.keys(next).length) return;
    runAction("Creating invoice…", async () => {
      const data = await api("/api/invoices", {
        method: "POST",
        body: JSON.stringify({
          customer,
          localAmount: Number(localAmount),
          currency,
          memoNote,
          dueAt: dueDate || undefined,
          splitOverride: customSplit ? { main: Number(invMain), tax: Number(invTax), partner: Number(invPartner) } : undefined,
        }),
      });
      setCreatedInvoice(data.invoice);
      setSelectedInvoice(null);
      setCreatingInvoice(false);
      setCustomer("");
      setLocalAmount("");
      setMemoNote("");
      setDueDate("");
      setCustomSplit(false);
      setInvoiceErrors({});
      setToast({ kind: "ok", text: `Invoice #${data.invoice.id} is ready.` });
      navigate("/invoices");
    });
  };

  const copyCheckout = async (token?: string) => {
    if (!token) return;
    await navigator.clipboard.writeText(checkoutUrl(token));
    setToast({ kind: "ok", text: "Checkout link copied." });
  };

  const copyText = async (value: string, ok: string) => {
    await navigator.clipboard.writeText(value);
    setToast({ kind: "ok", text: ok });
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
    window.open(payPath(token), "_blank", "noopener,noreferrer");
  };

  const handleCreateLink = (e: React.FormEvent) => {
    e.preventDefault();
    const next: Record<string, string> = {};
    if (!linkTitle.trim()) next.title = "Enter a name for this payment link.";
    if (!linkAmount || Number(linkAmount) < 0.01) next.amount = "Enter an amount of at least 0.01.";
    setLinkErrors(next);
    if (Object.keys(next).length) return;
    runAction("Creating payment link…", async () => {
      const data = await api("/api/links", {
        method: "POST",
        body: JSON.stringify({ title: linkTitle, localAmount: Number(linkAmount), currency: linkCurrency }),
      });
      setCreatedLink(data.link);
      setLinkTitle("");
      setLinkAmount("");
      setLinkErrors({});
      setToast({ kind: "ok", text: "Payment link is ready to share." });
    });
  };

  const handleCreatePayout = (e: React.FormEvent) => {
    e.preventDefault();
    const next: Record<string, string> = {};
    if (!recLabel.trim()) next.label = "Enter a payout name.";
    const amount = Number(recAmount);
    if (!Number.isFinite(amount) || amount < 0.1 || amount > 10000) next.amount = "Enter an amount between 0.1 and 10,000 XLM.";
    const recipientErr = stellarAddressError(recRecipient, "Recipient wallet");
    if (recipientErr) next.recipient = recipientErr;
    setPayoutErrors(next);
    if (Object.keys(next).length) return;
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
      setCreatingPayout(false);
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
      setPayoutErrors({});
      navigate("/payouts");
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

  const goView = (next: ViewId) => {
    setCreatedInvoice(null);
    setCreatedPayout(null);
    setSelectedInvoice(null);
    if (next !== "invoices") setCreatingInvoice(false);
    if (next !== "payouts") setCreatingPayout(false);
    navigate(viewPath(next));
  };

  const openNewInvoice = () => {
    setCreatedInvoice(null);
    setSelectedInvoice(null);
    setInvoiceTab("invoices");
    setCreatingInvoice(true);
    navigate("/invoices");
  };

  const openAuth = (mode: "signup" | "signin") => {
    setAuthMode(mode);
    setAuthError(null);
    setPasskeyFailed(false);
    setShowAuth(true);
    navigate("/");
  };

  const filteredInvoices = useMemo(() => {
    if (!state) return [];
    const q = query.trim().toLowerCase();
    return state.invoices.filter((inv) => {
      const matchesQuery =
        !q || [inv.id, inv.customer, inv.memo_note, inv.muxedAddress].some((v) => String(v).toLowerCase().includes(q));
      if (!matchesQuery) return false;
      if (invoiceFilter === "pending") return !inv.paid && inv.status !== "voided" && inv.status !== "refunded";
      if (invoiceFilter === "paid") return inv.paid && inv.status !== "refunded";
      if (invoiceFilter === "overdue") return dueLabel(inv) === "Overdue";
      if (invoiceFilter === "cancelled") return inv.status === "voided" || inv.status === "refunded";
      return true;
    });
  }, [state, query, invoiceFilter]);

  const filteredPayouts = useMemo(() => {
    if (!state) return [];
    const q = query.trim().toLowerCase();
    return state.recurring.filter((row) => {
      const matchesQuery = !q || [row.id, row.label, row.recipient].some((v) => String(v).toLowerCase().includes(q));
      if (!matchesQuery) return false;
      if (payoutFilter === "active") return row.active && !row.paused;
      if (payoutFilter === "paused") return Boolean(row.paused);
      if (payoutFilter === "cancelled") return !row.active;
      return true;
    });
  }, [state, query, payoutFilter]);

  const landing = (
    <div className="stage public">
      <div className="ambient" />
      <header className="landing-bar glass">
        <button className="brand-button" type="button" onClick={() => { setShowAuth(false); navigate("/"); }}>
          <BrandMark />
        </button>
        <nav className="landing-links" aria-label="Landing sections">
          <a href="#how">How it works</a>
          <a href="#features">Features</a>
          <a href="#benefits">Benefits</a>
        </nav>
        {workspace ? (
          <button className="btn primary" type="button" onClick={() => navigate(workspace.setupComplete ? "/home" : "/setup")}>
            Back to Dashboard
          </button>
        ) : showAuth ? (
          <button className="btn ghost" type="button" onClick={() => setShowAuth(false)}>
            Back
          </button>
        ) : (
          <div className="btn-row">
            <button className="btn ghost" type="button" onClick={() => openAuth("signin")}>
              Sign In
            </button>
            <button className="btn primary" type="button" onClick={() => openAuth("signup")}>
              Get Started
            </button>
          </div>
        )}
      </header>

      {!showAuth || workspace ? (
        <main className="landing">
          <section className="hero">
            <div className="hero-copy">
              <h1>Get paid in XLM. Split every payment automatically.</h1>
              <p className="lede">
                Customers pay and settle in XLM on Stellar. You send an invoice, they pay, and the money is shared across
                your business, tax, and partner wallets.
              </p>
              <div className="hero-actions">
                {workspace ? (
                  <button className="btn primary" type="button" onClick={() => navigate(workspace.setupComplete ? "/home" : "/setup")}>
                    Back to Dashboard
                  </button>
                ) : (
                  <>
                    <button className="btn primary" type="button" onClick={() => openAuth("signup")}>
                      Get Started
                    </button>
                    <button className="btn ghost" type="button" onClick={() => openAuth("signin")}>
                      Sign In
                    </button>
                  </>
                )}
              </div>
            </div>
            <aside className="hero-preview glass" aria-label="Example invoice and automatic split">
              <p className="eyebrow">Example invoice</p>
              <h2>Invoice #1042 · Ada</h2>
              <p className="preview-amount">120.00 USD · 659.34 XLM</p>
              <p className="lede">Customer pays in XLM on Stellar. Pay4All then splits the payment.</p>
              <div className="split-bar" aria-label="Example split">
                <i className="biz" style={{ width: "70%" }} />
                <i className="tax" style={{ width: "20%" }} />
                <i className="partner" style={{ width: "10%" }} />
              </div>
              <ul className="preview-split">
                <li><span>Business 70%</span><b>461.54 XLM</b></li>
                <li><span>Tax 20%</span><b>131.87 XLM</b></li>
                <li><span>Partner 10%</span><b>65.93 XLM</b></li>
              </ul>
            </aside>
          </section>

          <section className="how-strip" id="how" aria-label="How Pay4All works">
            <h2 className="section-title">How it works</h2>
            <div className="flow-steps">
              {[
                ["1", "Create invoice", "Add a customer, amount, and optional due date."],
                ["2", "Customer pays in XLM", "They open a private checkout page and pay in XLM on Stellar."],
                ["3", "Money splits automatically", "The payment is shared into your business, tax, and partner wallets."],
              ].map(([step, title, copy], index) => (
                <article className="glass feature-card flow-card" key={step}>
                  <span className="badge blue">{step}</span>
                  <h3>{title}</h3>
                  <p>{copy}</p>
                  {index < 2 && <span className="flow-arrow" aria-hidden="true">→</span>}
                </article>
              ))}
            </div>
          </section>

          <section className="feature-showcase" id="features">
            <h2 className="section-title">What you get</h2>
            <div className="feature-layout">
              <article className="glass feature-card featured">
                <p className="eyebrow">Featured</p>
                <h3>Automatic revenue splits</h3>
                <p>
                  Every paid invoice is shared at once. You choose the business, tax, and partner percentages, and Pay4All
                  sends each share to the matching wallet.
                </p>
              </article>
              <div className="feature-stack">
                <article className="glass feature-card">
                  <h3>3-source price protection</h3>
                  <p>Pay4All checks three live XLM prices before money moves. If a price looks wrong, checkout pauses.</p>
                </article>
                <article className="glass feature-card">
                  <h3>Face ID passkeys</h3>
                  <p>Open your workspace with Face ID or a fingerprint. No password to remember.</p>
                </article>
                <article className="glass feature-card">
                  <h3>Emergency freeze</h3>
                  <p>Freeze payouts and settings if a device goes missing. Customers can still pay open invoices.</p>
                </article>
              </div>
            </div>
          </section>

          <section className="benefit-grid" id="benefits">
            <h2 className="section-title">Built for both sides of the payment</h2>
            <article className="glass feature-card">
              <p className="eyebrow">Merchants</p>
              <h3>Keep business money organized</h3>
              <ul className="plain-list">
                <li>Send invoices with a private checkout link and QR code.</li>
                <li>Split each payment without moving money by hand.</li>
                <li>Schedule daily, weekly, or monthly payouts from a vault.</li>
                <li>Pause payments if a price source looks wrong.</li>
              </ul>
            </article>
            <article className="glass feature-card">
              <p className="eyebrow">Customers</p>
              <h3>Pay a clear XLM total</h3>
              <ul className="plain-list">
                <li>See the local amount and the exact XLM due.</li>
                <li>Pay and settle in XLM on Stellar.</li>
                <li>Use a private checkout page with a QR code.</li>
                <li>Save or print a receipt after payment.</li>
              </ul>
            </article>
          </section>

          <section className="cta-strip glass">
            <div>
              <h2>Ready to send your first invoice?</h2>
              <p className="lede">Create a workspace, add your wallets, and share a checkout link.</p>
            </div>
            {workspace ? (
              <button className="btn primary" type="button" onClick={() => navigate(workspace.setupComplete ? "/home" : "/setup")}>
                Back to Dashboard
              </button>
            ) : (
              <button className="btn primary" type="button" onClick={() => openAuth("signup")}>
                Get Started
              </button>
            )}
          </section>
        </main>
      ) : (
        <div className="auth-wrap">
          <form
            className="glass auth-card"
            noValidate
            onSubmit={
              authMode === "signup"
                ? handleSignUp
                : (e) => {
                    e.preventDefault();
                    handleSignIn();
                  }
            }
          >
            <p className="promise">
              {canUsePasskey === false ? "No passwords. Practice mode is available on this device." : "No passwords. Just Face ID or fingerprint."}
            </p>
            <h1>{authMode === "signup" ? "Create your workspace" : "Welcome back"}</h1>
            <p className="lede">
              {canUsePasskey === false
                ? authMode === "signup"
                  ? "Enter your business name, then continue in practice mode on this device."
                  : "Open the workspace saved on this device in practice mode."
                : authMode === "signup"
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
                />
              </label>
            )}
            {authError && <div className="inline-error">{authError}</div>}
            {busy && <p className="hint">{busy}</p>}
            {canUsePasskey === null && <p className="hint">Checking whether this device can use Face ID or fingerprint…</p>}
            {canUsePasskey && !passkeyFailed ? (
              <button className="btn primary" type="submit" disabled={!!busy}>
                {authMode === "signup" ? "Continue with Face ID / fingerprint" : "Sign in with Face ID / fingerprint"}
              </button>
            ) : canUsePasskey === false || passkeyFailed ? (
              <>
                {canUsePasskey === false && (
                  <p className="hint">
                    Face ID or fingerprint is not available on this device or browser. You can continue in practice mode
                    instead.
                  </p>
                )}
                {passkeyFailed && canUsePasskey && (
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
                <p className="hint">
                  Practice mode saves this workspace on this device and uses test money. No real funds move.
                </p>
              </>
            ) : null}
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

  if (!workspace || route.name === "landing") return landing;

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
  const frozen = state.status.frozen;
  const practice = workspace.practiceMode || state.mode === "sandbox";
  const recoveryKey = shownRecoveryKey || workspace.recoveryKey || "";
  const setupSharesValid = sharesAreValid(mainPct, taxPct, partnerPct);

  if (needsSetup || route.name === "setup") {
    return (
      <div className="stage public">
        <div className="ambient" />
        <header className="landing-bar glass">
          <button className="brand-button" type="button" onClick={() => navigate("/")}>
            <BrandMark />
          </button>
          <span className="chip warn">{practice ? PRACTICE_BADGE : "Setup"}</span>
        </header>
        <div className="auth-wrap">
          <form className="glass auth-card setup-card" noValidate onSubmit={saveSetup}>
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
              <input value={setupName} maxLength={80} onChange={(e) => setSetupName(e.target.value)} />
              {setupErrors.name && <span className="inline-error">{setupErrors.name}</span>}
            </label>
            <label>
              Business wallet
              <input
                value={setupMain}
                maxLength={56}
                onChange={(e) => setSetupMain(e.target.value)}
                placeholder="Stellar address starting with G"
              />
              {setupErrors.main && <span className="inline-error">{setupErrors.main}</span>}
            </label>
            <label>
              Tax wallet
              <input
                value={setupTax}
                maxLength={56}
                onChange={(e) => setSetupTax(e.target.value)}
                placeholder="Stellar address starting with G"
              />
              {setupErrors.tax && <span className="inline-error">{setupErrors.tax}</span>}
            </label>
            <label>
              Partner wallet
              <input
                value={setupPartner}
                maxLength={56}
                onChange={(e) => setSetupPartner(e.target.value)}
                placeholder="Stellar address starting with G"
              />
              {setupErrors.partner && <span className="inline-error">{setupErrors.partner}</span>}
            </label>
            <button className="btn ghost" type="button" onClick={fillPracticeWallets}>
              Use practice wallets
            </button>
            <div className="btn-row">
              {PRESETS.map((preset) => (
                <button
                  className={`btn ${selectedPreset?.id === preset.id ? "primary" : "ghost"}`}
                  type="button"
                  key={preset.id}
                  onClick={() => applyPreset(preset)}
                >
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
            <ShareTotal main={mainPct} tax={taxPct} partner={partnerPct} />
            {setupErrors.shares && <span className="inline-error">{setupErrors.shares}</span>}
            <p className="lede">
              On a $100 payment: ${mainPct || 0} Business · ${taxPct || 0} Tax · ${partnerPct || 0} Partner
            </p>
            {toast && <div className={`inline-error ${toast.kind === "ok" ? "ok" : ""}`}>{toast.text}</div>}
            {busy && <p className="hint">{busy}</p>}
            <button className="btn primary" type="submit" disabled={!!busy || !setupSharesValid}>
              Save and open workspace
            </button>
          </form>
        </div>
      </div>
    );
  }

  const moneyIn = xlmNumber(state.status.total_settled_volume);
  const moneyOut = state.recurring.reduce((sum, row) => sum + xlmNumber(row.amount) * row.executions, 0);
  const pendingCount = state.invoices.filter((inv) => !inv.paid && inv.status !== "voided" && inv.status !== "refunded").length;
  const scheduledCount = state.recurring.filter((row) => row.active).length;
  const previewAmount = Number(localAmount) || 0;
  const previewMain = customSplit ? Number(invMain) || 0 : Number(mainPct) || 0;
  const previewTax = customSplit ? Number(invTax) || 0 : Number(taxPct) || 0;
  const previewPartner = customSplit ? Number(invPartner) || 0 : Number(partnerPct) || 0;

  return (
    <div className="stage">
      <div className="ambient" />
      <aside className="sidebar glass" aria-label="Workspace">
        <button className="brand-button" type="button" onClick={() => navigate("/")} aria-label="Pay4All landing page">
          <BrandMark />
        </button>
        <nav className="sidebar-nav">
          {NAV.map((item) => (
            <button
              key={item.id}
              className={`side-btn ${view === item.id ? "active" : ""}`}
              onClick={() => goView(item.id)}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
        </nav>
        <div className="sidebar-foot">
          <span className={`chip ${practice ? "warn" : "ok"}`}>{practice ? PRACTICE_BADGE : "Live workspace"}</span>
          <button className="text-link" type="button" onClick={() => navigate("/")}>
            Landing Page
          </button>
        </div>
      </aside>

      <div className="shell">
        <header className="topbar glass">
          <button className="brand-button mobile-brand" type="button" onClick={() => navigate("/")}>
            <BrandMark compact />
          </button>
          <div className="page-title">
            <strong>{PAGE_TITLES[view]}</strong>
            <span>{workspace.businessName}</span>
          </div>
          <label className="search">
            <IconSearch size={16} />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search invoices, payouts, or wallets…"
              maxLength={80}
            />
          </label>
          <button className="btn primary new-invoice-btn" type="button" onClick={openNewInvoice}>
            + New Invoice
          </button>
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
                <button type="button" onClick={() => { goView("settings"); setAccountOpen(false); }}>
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
                <div className="kpi-strip">
                  <article className="inset kpi-card">
                    <span>Received</span>
                    <strong>{fmtXlm(state.status.total_settled_volume)}</strong>
                  </article>
                  <article className="inset kpi-card">
                    <span>Pending Invoices</span>
                    <strong>{pendingCount}</strong>
                  </article>
                  <article className="inset kpi-card">
                    <span>Split Vaults</span>
                    <strong>3</strong>
                  </article>
                  <article className="inset kpi-card">
                    <span>Scheduled Payouts</span>
                    <strong>{scheduledCount}</strong>
                  </article>
                </div>
                <section className="home-layout">
                  <div className="home-main">
                    <section className="inset">
                      <h2>Split allocation</h2>
                      {moneyIn === 0 && moneyOut === 0 ? (
                        <p className="lede">No money has moved yet. Create an invoice to start receiving XLM.</p>
                      ) : (
                        <>
                          <div className="split-bar" aria-label="Business Tax Partner split">
                            <i className="biz" style={{ width: `${sharePct(state.splitRules[0]?.bps, 7000)}%` }} />
                            <i className="tax" style={{ width: `${sharePct(state.splitRules[1]?.bps, 2000)}%` }} />
                            <i className="partner" style={{ width: `${sharePct(state.splitRules[2]?.bps, 1000)}%` }} />
                          </div>
                          <p className="lede">
                            Business {fmtXlm(state.balances.main)} · Tax {fmtXlm(state.balances.tax)} · Partner {fmtXlm(state.balances.partner)}
                          </p>
                          <p className="lede">
                            Money in {fmtXlm(state.status.total_settled_volume)} · Money out {moneyOut.toLocaleString(undefined, { maximumFractionDigits: 2 })} XLM
                          </p>
                        </>
                      )}
                    </section>
                    <section className="inset">
                      <h2>Recent activity</h2>
                      {activity.length === 0 && <p className="lede">No activity yet.</p>}
                      {activity.slice(0, 6).map((item) => (
                        <div className="activity-row" key={item.id}>
                          <strong>{item.title}</strong>
                          <span>{item.detail}</span>
                        </div>
                      ))}
                    </section>
                  </div>
                  <div className="home-side">
                    <section className="inset">
                      <h2>Wallet balances</h2>
                      {[
                        ["Business", state.accounts.mainWallet, state.balances.main],
                        ["Tax", state.accounts.taxWallet, state.balances.tax],
                        ["Partner", state.accounts.partnerWallet, state.balances.partner],
                        ["Payout Vault", "", state.balances.vault || state.balances.routerReserve],
                      ].map(([title, address, value]) => (
                        <div className="wallet-row" key={title}>
                          <div>
                            <strong>{title}</strong>
                            <span>{fmtXlm(value)}</span>
                            {address ? <em className="mono">{short(address)}</em> : null}
                          </div>
                          {address ? (
                            <button className="btn ghost" type="button" onClick={() => copyText(address, `${title} wallet copied.`)}>
                              Copy
                            </button>
                          ) : null}
                        </div>
                      ))}
                    </section>
                    <section className="inset">
                      <h2>Quick actions</h2>
                      <div className="stack-actions">
                        <button className="btn primary" type="button" onClick={openNewInvoice}>
                          + New Invoice
                        </button>
                        <button className="btn ghost" type="button" onClick={() => { setCreatingPayout(true); goView("payouts"); }}>
                          Schedule payout
                        </button>
                        <button className="btn ghost" type="button" onClick={() => goView("safety")}>
                          Open Safety
                        </button>
                      </div>
                    </section>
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
                  <button className="btn ghost" type="button" onClick={() => { setCreatedInvoice(null); setCreatingInvoice(true); }}>Create another invoice</button>
                  <button className="btn ghost" type="button" onClick={() => setCreatedInvoice(null)}>Back to invoices</button>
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
                {showQr === selectedInvoice.checkoutToken && selectedInvoice.checkoutToken && (
                  <QrCode value={checkoutUrl(selectedInvoice.checkoutToken)} />
                )}
                <div className="btn-row">
                  {!selectedInvoice.paid && selectedInvoice.status !== "voided" && (
                    <>
                      <button className="btn ghost" type="button" onClick={() => copyCheckout(selectedInvoice.checkoutToken)}>Copy Link</button>
                      <button className="btn ghost" type="button" onClick={() => setShowQr((current) => current === selectedInvoice.checkoutToken ? null : selectedInvoice.checkoutToken || null)}>QR</button>
                      <button className="btn ghost" type="button" onClick={() => copyReminder(selectedInvoice)}>Copy reminder</button>
                      <button className="btn danger" type="button" onClick={() => runAction("Cancelling invoice…", async () => {
                        await api(`/api/invoices/${selectedInvoice.id}/void`, { method: "POST" });
                        setSelectedInvoice(null);
                        setToast({ kind: "ok", text: "Invoice cancelled." });
                      })}>Cancel / Void</button>
                    </>
                  )}
                  {selectedInvoice.paid && selectedInvoice.status !== "refunded" && (
                    <>
                      <button className="btn ghost" type="button" onClick={() => window.print()}>Receipt</button>
                      <button className="btn danger" type="button" onClick={() => runAction("Refunding invoice…", async () => {
                        await api(`/api/invoices/${selectedInvoice.id}/refund`, { method: "POST" });
                        setSelectedInvoice(null);
                        setToast({ kind: "ok", text: "Invoice refunded." });
                      })}>Refund</button>
                    </>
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
                    {invoiceTab === "invoices" && creatingInvoice && (
                      <button className="btn ghost" type="button" onClick={() => setCreatingInvoice(false)}>
                        Close form
                      </button>
                    )}
                  </div>
                </div>
                {invoiceTab === "invoices" ? (
                  <>
                    {creatingInvoice && (
                      <div className="create-layout">
                        <form className="settings-form inset" noValidate onSubmit={handleCreateInvoice}>
                          <h2>New invoice</h2>
                          <label>
                            Customer
                            <input value={customer} maxLength={80} onChange={(e) => setCustomer(e.target.value)} placeholder="Customer name" list="saved-customers" />
                            <datalist id="saved-customers">
                              {(state.customers || []).map((row) => (
                                <option key={row.name} value={row.name}>{row.name} · paid {fmtXlm(row.totalPaid)}</option>
                              ))}
                            </datalist>
                            {invoiceErrors.customer && <span className="inline-error">{invoiceErrors.customer}</span>}
                          </label>
                          <label>
                            Amount
                            <input type="number" min="0.01" step="0.01" value={localAmount} onChange={(e) => setLocalAmount(e.target.value)} placeholder="0.00" />
                            {invoiceErrors.amount && <span className="inline-error">{invoiceErrors.amount}</span>}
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
                          <label className="toggle-row">
                            <input type="checkbox" checked={customSplit} onChange={(e) => setCustomSplit(e.target.checked)} />
                            Customize split for this invoice
                          </label>
                          {customSplit && (
                            <>
                              <div className="share-grid">
                                <label>Business %<input type="number" min="1" max="98" value={invMain} onChange={(e) => setInvMain(e.target.value)} /></label>
                                <label>Tax %<input type="number" min="1" max="98" value={invTax} onChange={(e) => setInvTax(e.target.value)} /></label>
                                <label>Partner %<input type="number" min="1" max="98" value={invPartner} onChange={(e) => setInvPartner(e.target.value)} /></label>
                              </div>
                              <ShareTotal main={invMain} tax={invTax} partner={invPartner} />
                              {invoiceErrors.split && <span className="inline-error">{invoiceErrors.split}</span>}
                            </>
                          )}
                          <button className="btn primary" type="submit" disabled={!!busy || (customSplit && !sharesAreValid(invMain, invTax, invPartner))}>
                            Create invoice
                          </button>
                        </form>
                        <aside className="inset preview-card">
                          <p className="eyebrow">Live preview</p>
                          <h2>{customer.trim() || "Customer name"}</h2>
                          <p className="preview-amount">{previewAmount ? fmtLocal(previewAmount, currency) : fmtLocal(0, currency)}</p>
                          <p className="lede">{memoNote.trim() || "Optional note"}{dueDate ? ` · due ${dueDate}` : ""}</p>
                          <div className="split-bar">
                            <i className="biz" style={{ width: `${previewMain}%` }} />
                            <i className="tax" style={{ width: `${previewTax}%` }} />
                            <i className="partner" style={{ width: `${previewPartner}%` }} />
                          </div>
                          <p className="lede">Business {previewMain}% · Tax {previewTax}% · Partner {previewPartner}%</p>
                        </aside>
                      </div>
                    )}
                    <div className="filter-tabs" role="tablist" aria-label="Invoice filters">
                      {(["all", "pending", "paid", "overdue", "cancelled"] as const).map((id) => (
                        <button key={id} className={`btn ${invoiceFilter === id ? "primary" : "ghost"}`} type="button" onClick={() => setInvoiceFilter(id)}>
                          {id[0].toUpperCase() + id.slice(1)}
                        </button>
                      ))}
                    </div>
                    <div className="list">
                      {filteredInvoices.length === 0 && <p className="lede">No invoices match this view.</p>}
                      {filteredInvoices.slice().reverse().map((inv) => (
                        <InvoiceRow
                          key={inv.id}
                          inv={inv}
                          xlmUsd={xlmUsd}
                          onSelect={() => setSelectedInvoice(inv)}
                          onCopy={() => copyCheckout(inv.checkoutToken)}
                          onQr={() => { setSelectedInvoice(inv); setShowQr(inv.checkoutToken || null); }}
                          onReceipt={() => { setSelectedInvoice(inv); window.print(); }}
                          onOpen={() => openCheckout(inv.checkoutToken)}
                        />
                      ))}
                    </div>
                  </>
                ) : (
                  <>
                    <form className="settings-form inset" noValidate onSubmit={handleCreateLink}>
                      <label>
                        Name
                        <input value={linkTitle} maxLength={80} onChange={(e) => setLinkTitle(e.target.value)} placeholder="1-Hour Consultation" />
                        {linkErrors.title && <span className="inline-error">{linkErrors.title}</span>}
                      </label>
                      <label>
                        Amount
                        <input type="number" min="0.01" step="0.01" value={linkAmount} onChange={(e) => setLinkAmount(e.target.value)} placeholder="0.00" />
                        {linkErrors.amount && <span className="inline-error">{linkErrors.amount}</span>}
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
                      <strong>Recipient wallet</strong>
                      <span className="mono">{short(createdPayout.recipient)}</span>
                    </div>
                    <button className="btn ghost" type="button" onClick={() => copyText(createdPayout.recipient, "Recipient wallet copied.")}>Copy</button>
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
                      <span>{createdPayout.paused ? "Paused" : createdPayout.active ? "Ready when due" : "Cancelled"}</span>
                    </div>
                    <span className={`chip ${createdPayout.active && !createdPayout.paused ? "ok" : "warn"}`}>
                      {createdPayout.paused ? "Paused" : createdPayout.active ? "Scheduled" : "Cancelled"}
                    </span>
                  </article>
                </div>
                <div className="btn-row">
                  <button className="btn primary" type="button" onClick={() => { setCreatedPayout(null); setCreatingPayout(true); }}>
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
                    <p className="lede">Payouts use the vault only. If the vault is short, top it up first.</p>
                  </div>
                  <button className="btn primary" type="button" onClick={() => setCreatingPayout((v) => !v)}>
                    {creatingPayout ? "Close form" : "Schedule payout"}
                  </button>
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
                  <form className="form-grid" noValidate onSubmit={(e) => {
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
                {creatingPayout && (
                  <div className="create-layout">
                    <form className="settings-form inset" noValidate onSubmit={handleCreatePayout}>
                      <h2>{editingPayout ? "Edit payout" : "New payout"}</h2>
                      <label>
                        Name
                        <input value={recLabel} maxLength={40} onChange={(e) => setRecLabel(e.target.value)} placeholder="Family support" list="payout-contacts" />
                        <datalist id="payout-contacts">
                          {(state.payoutContacts || []).map((row) => (
                            <option key={row.wallet} value={row.name}>{row.wallet}</option>
                          ))}
                        </datalist>
                        {payoutErrors.label && <span className="inline-error">{payoutErrors.label}</span>}
                      </label>
                      <label>
                        Amount (XLM)
                        <input type="number" min="0.1" max="10000" step="0.1" value={recAmount} onChange={(e) => setRecAmount(e.target.value)} placeholder="0.00" />
                        <span className="hint">Limit: 0.1–10,000 XLM</span>
                        {payoutErrors.amount && <span className="inline-error">{payoutErrors.amount}</span>}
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
                        <input value={recRecipient} maxLength={56} onChange={(e) => setRecRecipient(e.target.value)} placeholder="Stellar address starting with G" />
                        {payoutErrors.recipient && <span className="inline-error">{payoutErrors.recipient}</span>}
                      </label>
                      <button className="btn primary" type="submit" disabled={!!busy || frozen}>Save schedule</button>
                    </form>
                    <aside className="inset preview-card">
                      <p className="eyebrow">Live preview</p>
                      <h2>{recLabel.trim() || "Payout name"}</h2>
                      <p className="preview-amount">{recAmount ? `${Number(recAmount).toFixed(2)} XLM` : "0.00 XLM"}</p>
                      <p className="lede">{recCadence} · {recRecipient ? short(recRecipient) : "Recipient wallet"}</p>
                    </aside>
                  </div>
                )}
                <div className="btn-row payout-helpers">
                  {practice && state.practiceWallets?.contractorWallet && (
                    <button className="btn ghost" type="button" onClick={() => setRecRecipient(state.practiceWallets?.contractorWallet || "")}>
                      Fill test wallet
                    </button>
                  )}
                  {(state.payoutContacts || []).map((row) => (
                    <button className="btn ghost" type="button" key={row.wallet} onClick={() => { setRecLabel(row.name); setRecRecipient(row.wallet); setCreatingPayout(true); }}>
                      {row.name}
                    </button>
                  ))}
                </div>
                <div className="filter-tabs" role="tablist" aria-label="Payout filters">
                  {(["all", "active", "paused", "cancelled"] as const).map((id) => (
                    <button key={id} className={`btn ${payoutFilter === id ? "primary" : "ghost"}`} type="button" onClick={() => setPayoutFilter(id)}>
                      {id[0].toUpperCase() + id.slice(1)}
                    </button>
                  ))}
                </div>
                <div className="list">
                  {filteredPayouts.length === 0 && <p className="lede">No payouts match this view.</p>}
                  {filteredPayouts.map((row) => {
                    const due = Number(row.next_due_at) * 1000;
                    const dueText = due ? new Date(due).toLocaleString() : "No due date";
                    return (
                      <article className="row-card compact-row" key={row.id}>
                        <div>
                          <strong>{row.label}</strong>
                          <span>
                            {fmtXlm(row.amount)} · {cadenceLabel(row)} · {short(row.recipient)} · next due {dueText}
                          </span>
                        </div>
                        <div className="btn-row">
                          <span className={`chip ${row.active && !row.paused ? "ok" : "warn"}`}>
                            {row.paused ? "Paused" : row.active ? "Scheduled" : "Cancelled"}
                          </span>
                          <button className="btn ghost" type="button" onClick={() => copyText(row.recipient, "Recipient wallet copied.")}>Copy</button>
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
                              setCreatingPayout(true);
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
                    setCreatingPayout(false);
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
                <section className="settings-group">
                  <h2>Price protection</h2>
                  <div className="settings-row">
                    <div>
                      <strong>{protectionOk ? "Price safety check is active" : "Price safety check is paused"}</strong>
                      <span>Current middle price: ${xlmUsd.toFixed(3)} per XLM</span>
                    </div>
                    <span className={`chip ${protectionOk ? "ok" : "warn"}`}>{protectionOk ? "Active" : "Paused"}</span>
                  </div>
                  {state.oracleHealth.readings.map((reading, index) => (
                    <div className="settings-row" key={reading.feed || index}>
                      <div>
                        <strong>Price source {index + 1}</strong>
                        <span>Checked just now</span>
                      </div>
                      <b>${price14ToUsd(reading.price).toFixed(3)}</b>
                    </div>
                  ))}
                  <div className="settings-row">
                    <div>
                      <strong>Test a bad price</strong>
                      <span>Pause checkout with a practice price mismatch.</span>
                    </div>
                    <button className="btn ghost" type="button" disabled={!!busy} onClick={() => runAction("Testing a bad price…", async () => {
                      await api("/api/oracles/simulate-bad", { method: "POST" });
                      setToast({ kind: "warn", text: "Price safety check paused. Customer payments are on hold until you resume." });
                    })}>Test a bad price</button>
                  </div>
                  <div className="settings-row">
                    <div>
                      <strong>Resume payments</strong>
                      <span>Available after a price pause.</span>
                    </div>
                    <button className="btn primary" type="button" disabled={!!busy || protectionOk} onClick={() => runAction("Resuming price checks…", async () => {
                      await api("/api/oracles/restore", { method: "POST" });
                      setToast({ kind: "ok", text: "Price safety check is active again." });
                    })}>Resume</button>
                  </div>
                </section>
                <section className="settings-group">
                  <h2>Sign-in</h2>
                  <div className="settings-row">
                    <div>
                      <strong>Face ID / fingerprint</strong>
                      {workspace.practiceMode || !workspace.passkeyEnabled ? (
                        <span>Practice mode is on. Face ID is not required, and this workspace stays saved on this device with test money.</span>
                      ) : (
                        <span className="face-status"><IconFace size={18} /> Face ID is on for this workspace.</span>
                      )}
                    </div>
                    <span className={`chip ${workspace.passkeyEnabled ? "ok" : "warn"}`}>
                      {workspace.passkeyEnabled ? "On" : "Practice"}
                    </span>
                  </div>
                </section>
                <section className="settings-group">
                  <h2>Recovery key</h2>
                  <div className="settings-row">
                    <div>
                      <strong>Offline recovery key</strong>
                      <span>Save this offline. You will need it if this device is lost.</span>
                      <p className="mono">{revealRecovery ? recoveryKey || "Save workspace setup to create a recovery key." : "••••-••••-••••-••••"}</p>
                    </div>
                    <div className="btn-row">
                      <button className="btn ghost" type="button" onClick={() => setRevealRecovery((v) => !v)}>
                        {revealRecovery ? "Hide" : "Reveal"}
                      </button>
                      <button className="btn ghost" type="button" onClick={async () => {
                        if (!recoveryKey) return;
                        await navigator.clipboard.writeText(recoveryKey);
                        setToast({ kind: "ok", text: "Recovery key copied. Save it offline." });
                      }}>Copy</button>
                    </div>
                  </div>
                </section>
                <form className="settings-group" noValidate onSubmit={(e) => {
                  e.preventDefault();
                  runAction("Saving payout limit…", async () => {
                    await api("/api/safety/limit", { method: "POST", body: JSON.stringify({ amountXlm: Number(limitAmount) }) });
                    setToast({ kind: "ok", text: "Payout limit saved." });
                  });
                }}>
                  <h2>Payout limit</h2>
                  <div className="settings-row">
                    <label>
                      Max single payout in XLM
                      <input type="number" min="0.1" max="10000" step="0.1" value={limitAmount} onChange={(e) => setLimitAmount(e.target.value)} disabled={frozen} />
                    </label>
                    <button className="btn primary" type="submit" disabled={!!busy || frozen}>Save payout limit</button>
                  </div>
                </form>
                <section className="settings-group danger-zone">
                  <h2>Danger Zone</h2>
                  <div className="settings-row">
                    <div>
                      <strong>Emergency freeze</strong>
                      <span>
                        {frozen
                          ? "The account is frozen. Payouts and settings stay paused. Customers can still pay invoices."
                          : "Freeze the account if a phone or laptop goes missing. Customers can still pay invoices."}
                      </span>
                    </div>
                    {!frozen && <button className="btn danger" disabled={!!busy} onClick={() => setFreezeOpen(true)}>Freeze account</button>}
                    {frozen && <button className="btn primary" disabled={!!busy} onClick={() => setRecoverOpen(true)}>Recover account</button>}
                  </div>
                </section>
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
                <form className="settings-group" noValidate onSubmit={saveSetup}>
                  <h2>Business</h2>
                  <label>Business name<input value={setupName} maxLength={80} onChange={(e) => setSetupName(e.target.value)} disabled={frozen} /></label>
                  {setupErrors.name && <span className="inline-error">{setupErrors.name}</span>}
                  <label>Business wallet<input value={setupMain} maxLength={56} onChange={(e) => setSetupMain(e.target.value)} placeholder="Stellar address starting with G" disabled={frozen} /></label>
                  {setupErrors.main && <span className="inline-error">{setupErrors.main}</span>}
                  <label>Tax wallet<input value={setupTax} maxLength={56} onChange={(e) => setSetupTax(e.target.value)} placeholder="Stellar address starting with G" disabled={frozen} /></label>
                  {setupErrors.tax && <span className="inline-error">{setupErrors.tax}</span>}
                  <label>Partner wallet<input value={setupPartner} maxLength={56} onChange={(e) => setSetupPartner(e.target.value)} placeholder="Stellar address starting with G" disabled={frozen} /></label>
                  {setupErrors.partner && <span className="inline-error">{setupErrors.partner}</span>}
                  <button className="btn ghost" type="button" onClick={fillPracticeWallets} disabled={frozen}>Use practice wallets</button>
                  <div className="btn-row">
                    {PRESETS.map((preset) => (
                      <button className={`btn ${selectedPreset?.id === preset.id ? "primary" : "ghost"}`} type="button" key={preset.id} onClick={() => applyPreset(preset)} disabled={frozen}>{preset.label}</button>
                    ))}
                  </div>
                  <h2>How payments are shared</h2>
                  <div className="share-grid">
                    <label>Business %<input type="number" min="1" max="98" step="1" value={mainPct} onChange={(e) => setMainPct(e.target.value)} disabled={frozen} /></label>
                    <label>Tax %<input type="number" min="1" max="98" step="1" value={taxPct} onChange={(e) => setTaxPct(e.target.value)} disabled={frozen} /></label>
                    <label>Partner %<input type="number" min="1" max="98" step="1" value={partnerPct} onChange={(e) => setPartnerPct(e.target.value)} disabled={frozen} /></label>
                  </div>
                  <ShareTotal main={mainPct} tax={taxPct} partner={partnerPct} />
                  {setupErrors.shares && <span className="inline-error">{setupErrors.shares}</span>}
                  <p className="lede">On a $100 payment: ${mainPct || 0} Business · ${taxPct || 0} Tax · ${partnerPct || 0} Partner</p>
                  <button className="btn primary" type="submit" disabled={!!busy || frozen || !setupSharesValid}>Save</button>
                </form>
                <section className="settings-group">
                  <h2>Recovery key</h2>
                  <div className="settings-row">
                    <div>
                      <strong>Offline recovery key</strong>
                      <p className="mono">{revealRecovery ? recoveryKey : "••••-••••-••••-••••"}</p>
                    </div>
                    <div className="btn-row">
                      <button className="btn ghost" type="button" onClick={() => setRevealRecovery((v) => !v)}>{revealRecovery ? "Hide" : "Reveal"}</button>
                      <button className="btn ghost" type="button" onClick={async () => {
                        if (!recoveryKey) return;
                        await navigator.clipboard.writeText(recoveryKey);
                        setToast({ kind: "ok", text: "Recovery key copied. Save it offline." });
                      }}>Copy</button>
                    </div>
                  </div>
                </section>
                <section className="settings-group">
                  <h2>Reports</h2>
                  <div className="settings-row">
                    <div>
                      <strong>Tax and payment report</strong>
                      <span>Download invoices, payouts, and wallet activity as a CSV file.</span>
                    </div>
                    <button className="btn ghost" type="button" onClick={() => downloadCsv().catch((err) => setToast({ kind: "err", text: err.message }))}>
                      Export CSV
                    </button>
                  </div>
                </section>
              </>
            )}
          </main>
        </div>
      </div>

      <nav className="dock glass" aria-label="Workspace">
        {NAV.map((item) => (
          <button key={item.id} className={view === item.id ? "active" : ""} onClick={() => goView(item.id)} aria-label={item.label}>
            {item.icon}
            <span>{item.label}</span>
          </button>
        ))}
      </nav>

      {(busy || toast) && (
        <div className={`toast glass floating-toast ${toast?.kind || ""}`}>
          <span>{toast?.text || busy}</span>
          <div className="btn-row">
            {toast?.copyKey && (
              <button className="btn ghost" type="button" onClick={() => copyText(toast.copyKey || "", "Recovery key copied. Save it offline.")}>
                Copy
              </button>
            )}
            {toast?.safetyLink && (
              <button className="btn ghost" type="button" onClick={() => goView("safety")}>
                Open Safety
              </button>
            )}
            {toast && (
              <button className="btn ghost" type="button" onClick={() => setToast(null)}>
                Dismiss
              </button>
            )}
          </div>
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

function InvoiceRow({
  inv,
  xlmUsd,
  onSelect,
  onCopy,
  onQr,
  onReceipt,
  onOpen,
}: {
  inv: Invoice;
  xlmUsd: number;
  onSelect: () => void;
  onCopy: () => void;
  onQr: () => void;
  onReceipt: () => void;
  onOpen: () => void;
}) {
  const money = invoiceMoney(inv, xlmUsd);
  const status = dueLabel(inv);
  return (
    <article className="row-card compact-row">
      <button className="row-select" type="button" onClick={onSelect}>
        <strong>
          {inv.customer} · {money.localLabel}
        </strong>
        <span>
          #{inv.id} · {money.xlmLabel} · {inv.memo_note || "Invoice"}
        </span>
      </button>
      <div className="btn-row">
        <span className={`chip ${inv.paid ? "ok" : "warn"}`}>{status}</span>
        {!inv.paid && inv.status !== "voided" && inv.status !== "refunded" ? (
          <>
            <button className="btn ghost" type="button" onClick={onCopy}>Copy Link</button>
            <button className="btn ghost" type="button" onClick={onQr}>QR</button>
            <button className="btn primary" type="button" onClick={onOpen}>Open checkout</button>
          </>
        ) : inv.paid ? (
          <button className="btn ghost" type="button" onClick={onReceipt}>Receipt</button>
        ) : null}
      </div>
    </article>
  );
}
