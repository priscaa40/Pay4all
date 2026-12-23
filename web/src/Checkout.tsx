import { useEffect, useState } from "react";
import { api } from "./api";
import { post, fmt, walletTx, explorer, reason } from "./payments";
import { Wordmark } from "./Welcome";
export function Checkout({ token }: { token: string }) {
  const path = "checkout/" + token + "/";
  const [data, set] = useState<{
    name: string;
    title: string;
    quote?: { currency: string; local: string; expires: number };
    note: string;
    due: string;
    status: string;
    confirming: boolean;
    amount: string;
    hash: string;
    paidAt: string;
    id: string;
  }>();
  const [busy, phase] = useState("");
  const [error, fail] = useState("");
  const [source, choose] = useState("");
  async function load() {
    const receipt = new URLSearchParams(location.search).get("receipt") || "";
    set(await api("/api/checkout/" + token + "?receipt=" + encodeURIComponent(receipt)));
  }
  useEffect(() => {
    void load().catch((e) => fail(reason(e)));
  }, [token]);
  async function checkStatus() {
    try {
      await post(path + "sync");
      await load();
      fail("");
    } catch (e) {
      fail(reason(e));
    }
  }
  async function pay() {
    if (busy) return;
    try {
      fail("");
      phase("Preparing payment…");
      let id;
      if (source === "external") ({ id } = await walletTx(path, phase));
      else {
        ({ id } = await post(path + "prepare", { source: "test" }));
        history.replaceState({}, "", "?receipt=" + id);
        phase("Waiting for Stellar confirmation…");
        await post(path + "submit", { id });
      }
      history.replaceState({}, "", "?receipt=" + id);
      await load();
    } catch (e) {
      if (location.search.includes("receipt=")) await load().catch(() => {});
      fail(reason(e));
    } finally {
      phase("");
    }
  }
  return (
    <div className="stage merchant live">
      <div className="ambient" />
      <div className="shell">
        <header className="workspace-header">
          <Wordmark />
          <span className="chip">Stellar Testnet</span>
        </header>
        <main className="glass sheet setup-sheet checkout">
          {data ? (
            <>
              <span className="eyebrow">{data.name}</span>
              <h1>{data.hash ? "Payment received" : data.title}</h1>
              <strong className="big">{fmt(data.amount)}</strong>
              {data.quote && (
                <span>
                  {data.quote.currency} {data.quote.local} ·{" "}
                  {data.hash ? "Paid" : "Pay by " + new Date(data.quote.expires * 1000).toLocaleString()}
                </span>
              )}
              <small>
                #{data.id}
                {data.due ? " · Due " + data.due : ""}
              </small>
              {data.note && <p>{data.note}</p>}
              {data.hash ? (
                <>
                  <p>{new Date(data.paidAt).toLocaleString()}</p>
                  <a href={explorer(data.hash)} target="_blank" rel="noreferrer">
                    View on Stellar ↗
                  </a>
                  <button className="btn" onClick={() => window.print()}>
                    Print receipt
                  </button>
                </>
              ) : data.confirming ? (
                <>
                  <p>Checking your payment on Stellar. Wait for confirmation before paying again.</p>
                  {!error && (
                    <button className="btn" onClick={checkStatus}>
                      Check payment status
                    </button>
                  )}
                </>
              ) : data.quote && data.quote.expires * 1000 <= Date.now() ? (
                <p>This quote expired. Ask for a new invoice.</p>
              ) : data.status !== "open" ? (
                <p>This invoice is closed.</p>
              ) : (
                <>
                  <p>Choose your payment method. Stellar transactions are public.</p>
                  <button
                    className="choice"
                    aria-pressed={source === "external"}
                    disabled={!!busy}
                    onClick={() => choose("external")}
                  >
                    <span>
                      <b>Pay with my wallet</b>
                      <small>Sign in your Testnet wallet. Your wallet will show the fee.</small>
                    </span>
                  </button>
                  <button
                    className="choice"
                    aria-pressed={source === "test"}
                    disabled={!!busy}
                    onClick={() => choose("test")}
                  >
                    <span>
                      <b>Use a funded test wallet</b>
                      <small>Pay4All supplies the Testnet XLM and covers the fee.</small>
                    </span>
                  </button>
                  <button disabled={!source || !!busy} className="btn primary" onClick={pay}>
                    {source === "external" ? "Connect and review" : "Approve & pay " + fmt(data.amount)}
                  </button>
                </>
              )}
            </>
          ) : (
            !error && <p>Loading invoice…</p>
          )}
          {busy && <p role="status">{busy}</p>}
          {error && (
            <>
              <p role="alert">{error}</p>
              <button className="btn" onClick={checkStatus}>
                Check payment status
              </button>
            </>
          )}
        </main>
      </div>
    </div>
  );
}
