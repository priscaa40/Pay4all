import { useEffect, useRef, useState } from "react";
import { IconWallet } from "./icons";
import { api } from "./api";
import { readTestnetWallet } from "./wallet";
import type { WorkspaceWallets } from "./types";

export function WalletButton({ linked, disabled, onSaved }: {
  linked?: string;
  disabled: boolean;
  onSaved: (wallets: WorkspaceWallets, linked?: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("Checking wallet…");
  const [attempt, setAttempt] = useState(0);
  const [checking, setChecking] = useState(false);
  const connected = linked && !status;

  useEffect(() => {
    if (!linked) return;
    let active = true;
    let running = false;
    async function verify() {
      if (!active || running || document.hidden) return;
      running = true;
      try {
        await readTestnetWallet(await import("@stellar/varial-sdk"), linked);
        if (active) setStatus("");
      } catch (e) {
        if (active) setStatus(e instanceof Error ? e.message : "Reconnect your wallet to continue.");
      } finally {
        running = false;
      }
    }
    void verify();
    const timer = window.setInterval(verify, 8000);
    window.addEventListener("focus", verify);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener("focus", verify);
    };
  }, [linked, attempt]);

  async function update(action: "connect" | "disconnect") {
    if (busy || disabled) return;
    setBusy(true);
    setError("");
    try {
      let info;
      if (action === "connect") {
        setChecking(true);
        info = await readTestnetWallet(await import("@stellar/varial-sdk"));
        setChecking(false);
      }
      const result = await api("/api/wallet", { method: "POST", body: JSON.stringify({ action, ...info }) });
      if (action === "disconnect") {
        // An absent, locked or older extension must never prevent restoration.
        void import("@stellar/varial-sdk").then(wallet => wallet.disconnect()).catch(() => {});
      }
      setStatus(action === "connect" ? "" : "Checking wallet…");
      setAttempt(value => value + 1);
      onSaved(result.wallets, result.linkedWallet);
      dialog.current?.close();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not update this wallet. Try again.");
    } finally {
      setBusy(false);
      setChecking(false);
    }
  }

  return <>
    <button type="button" className="btn ghost wallet-trigger" disabled={disabled}
      onClick={() => { setError(""); dialog.current?.showModal(); }}>
      <IconWallet size={17}/>{!linked ? "Connect wallet" : connected ? `Testnet · ${linked.slice(0, 5)}…${linked.slice(-4)}` : "Check wallet"}
    </button>
    <dialog ref={dialog} className="wallet-dialog" aria-labelledby="connect-heading"
      onCancel={e => { if (busy) e.preventDefault(); }}>
      <div className="wallet-content">
        <span className="wallet-network"><i/>Stellar Testnet</span>
        <h2 id="connect-heading">{linked ? "Business wallet" : "Connect your wallet"}</h2>
        {linked && <code className="mono">{linked}</code>}
        <p>{linked ? "New invoices use this address for your Business share. Disconnect to restore the previous address."
          : "Use your wallet for the Business share of new invoices. Your Tax and Partner wallets stay the same."}</p>
        <p>Payments are simulated in test mode. Your wallet balance stays unchanged.</p>
        {linked && status && !error && <p role="status">{status}</p>}
        {error && <p role="alert">{error}</p>}
        {(!linked || !connected) && <>
          <button className="btn primary" type="button" disabled={busy || disabled} onClick={() => update("connect")}>
            {checking ? "Check your wallet…" : linked ? "Reconnect wallet" : "Connect Varial (Freighter)"}
          </button>
          <a href="https://varialwallet.com/" target="_blank" rel="noreferrer">Get the wallet extension ↗</a>
        </>}
        {linked && <button className="btn ghost" type="button" disabled={busy || disabled} onClick={() => update("disconnect")}>Disconnect wallet</button>}
        <button className="text-link" type="button" disabled={busy} onClick={() => dialog.current?.close()}>
          {linked ? "Close" : "Keep my current wallets"}
        </button>
      </div>
    </dialog>
  </>;
}
