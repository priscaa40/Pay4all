import { useState } from "react";
import { readTestnetWallet } from "./wallet";
import { type Rule, type State, short, post, reason, fmt } from "./payments";
import { IconFace, IconWallet } from "./icons";
export const colors = [
  "#aac1ff",
  "#7fe1c8",
  "#dab0ff",
  "#ffe197",
  "#8ad9fd",
  "#ffb593",
  "#d9faaf",
  "#ffcfdd",
];
export function Distribution({ rules, amount }: { rules: Rule[]; amount?: string }) {
  const total = BigInt(amount || 0);
  const shares = rules.map((r) => (total * BigInt(r.bps)) / 10000n);
  if (shares.length) shares[0] += total - shares.reduce((sum, share) => sum + share, 0n);
  return (
    <div className="distribution">
      <div className="shares">
        {rules.map((r, i) => (
          <i key={i} style={{ width: r.bps / 100 + "%", background: colors[i] }} />
        ))}
      </div>
      {rules.map((r, i) => (
        <div className="line" key={i}>
          <span>
            <i className="dot" style={{ background: colors[i] }} />
            {r.label}
          </span>
          <span>
            {amount ? <small>{fmt(shares[i])}</small> : !r.save && <small>{short(r.recipient)}</small>}{" "}
            <b>{r.bps / 100}%</b>
          </span>
        </div>
      ))}
    </div>
  );
}
type Props = {
  recover?: (file: File) => void;
  data: State;
  save: (rules: Rule[], name: string) => void;
  busy: string;
  cancel?: () => void;
};
export function Splits({ data, save, busy, cancel, recover }: Props) {
  const [contract, setContract] = useState(data.contract || "");
  const [own, setOwn] = useState<boolean | null>(
    data.rules?.length ? data.rules[0].recipient !== data.contract : null,
  );
  const [name, setName] = useState(data.name);
  const [rows, setRows] = useState<Rule[]>(
    data.rules?.length ? data.rules : [{ recipient: "", label: "Business", save: false, bps: 10000 }],
  );
  const [examples, setExamples] = useState<string[]>(data.examplesInUse || []);
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");
  const [review, setReview] = useState(false);
  const [external, setExternal] = useState(own ? rows[0].recipient : "");
  const main = Math.max(0, 10000 - rows.slice(1).reduce((n, r) => n + r.bps, 0));
  const rules = rows.map((r, i) =>
    i
      ? { ...r, recipient: r.save ? contract : r.recipient.trim() }
      : { ...r, recipient: own ? external.trim() : contract, bps: main },
  );
  function patch(i: number, change: Partial<Rule>) {
    setRows((old) => old.map((r, j) => (j === i ? { ...r, ...change } : r)));
  }
  async function connect() {
    try {
      setError("");
      setPending("Checking wallet…");
      const ext = await import("@stellar/varial-sdk");
      setExternal((await readTestnetWallet(ext)).address);
    } catch (e) {
      setError(reason(e));
    } finally {
      setPending("");
    }
  }
  async function next() {
    try {
      setError("");
      if (!main) throw Error("Leave a share for Business. The total cannot exceed 100%.");
      if (!name.trim()) throw Error("Enter your business name.");
      const addresses = new Set<string>();
      for (const [i, r] of rules.entries()) {
        if (!r.label.trim() || !(r.bps > 0)) throw Error("Add a name and a percentage for each destination.");
        if (!r.save && (i > 0 || own)) {
          if (!/^G[A-Z2-7]{55}$/.test(r.recipient))
            throw Error("Enter a Stellar receiving address for " + r.label + ".");
          if (addresses.has(r.recipient)) throw Error("Use a different address for each destination.");
          addresses.add(r.recipient);
        }
      }
      if (!contract) {
        setPending("Creating your secure workspace on Stellar…");
        setContract((await post("setup")).contract);
      }
      setReview(true);
    } catch (e) {
      setError(reason(e));
    } finally {
      setPending("");
    }
  }
  const locked = !!pending || !!busy;
  function add(save: boolean) {
    setRows([
      ...rows,
      { label: save ? "Reserve" : "", save, recipient: "", bps: Math.min(1000, Math.floor(main / 2)) },
    ]);
  }
  return (
    <section className="glass sheet setup-sheet">
      <div className="eyebrow">{cancel ? "Wallets & splits" : name + " · Setup"}</div>
      <h1>{review ? "Review your split" : own === null ? "Receiving address" : "Payment split"}</h1>
      {review ? (
        <>
          <Distribution rules={rules} />
          {rules
            .filter((r) => !r.save)
            .map((r, i) => (
              <div key={i}>
                <small>{r.label}</small>
                <code>{r.recipient}</code>
              </div>
            ))}
          <p>Changes apply to new invoices. Existing invoices keep their original split.</p>
          <div className="btn-row">
            <button disabled={locked} className="btn ghost" onClick={() => setReview(false)}>
              Edit
            </button>
            <button disabled={locked} className="btn primary" onClick={() => save(rules, name)}>
              {cancel ? "Save changes" : "Finish setup"}
            </button>
          </div>
        </>
      ) : (
        <>
          {own === null ? (
            <>
              <p>Choose how you’ll receive payments on Stellar Testnet.</p>
              <button className="choice" onClick={() => setOwn(false)}>
                <IconFace />
                <span>
                  <b>Create a Pay4All wallet</b>
                  <small>Use your passkey to approve transfers. No extension needed.</small>
                </span>
                →
              </button>
              <button
                className="choice"
                onClick={() => {
                  setRows((rows) =>
                    rows.map((r, i) => (i && examples.includes(r.recipient) ? { ...r, recipient: "" } : r)),
                  );
                  setOwn(true);
                }}
              >
                <IconWallet />
                <span>
                  <b>Use my own wallet</b>
                  <small>Enter your receiving address. Approve transfers in your wallet.</small>
                </span>
                →
              </button>
              {recover && !contract && (
                <details>
                  <summary>Recover an existing workspace</summary>
                  <p>
                    Use the recovery file you saved on this site. This passkey will replace your previous one.
                  </p>
                  <label>
                    Recovery file
                    <input
                      type="file"
                      accept=".json"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) recover(f);
                      }}
                    />
                  </label>
                </details>
              )}
            </>
          ) : (
            <>
              {cancel && (
                <label>
                  Business name
                  <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
                </label>
              )}
              <div className="line">
                <b>Business · {main / 100}%</b>
                <button
                  className="plain"
                  disabled={locked}
                  onClick={() => {
                    setOwn(null);
                    setError("");
                  }}
                >
                  Change wallet
                </button>
              </div>
              {own ? (
                <>
                  <label>
                    Receiving address
                    <input
                      placeholder="G…"
                      autoCapitalize="off"
                      value={external}
                      onChange={(e) => setExternal(e.target.value)}
                    />
                  </label>
                  <button disabled={locked} className="plain" onClick={connect}>
                    Import from wallet
                  </button>
                </>
              ) : (
                <p>Pay4All wallet · Approved with your passkey</p>
              )}
              {rows.slice(1).map((r, j) => {
                const i = j + 1;
                return (
                  <div className="rule" key={i}>
                    <div className="line">
                      {r.save ? (
                        <b>Reserve</b>
                      ) : (
                        <input
                          aria-label="Recipient name"
                          placeholder="Name, e.g. Tax"
                          maxLength={32}
                          value={r.label}
                          onChange={(e) => patch(i, { label: e.target.value })}
                        />
                      )}
                      <label className="percent">
                        <input
                          type="number"
                          aria-label={(r.label || "Recipient") + " percentage"}
                          min="0.01"
                          step="0.01"
                          max="100"
                          value={r.bps / 100 || ""}
                          onChange={(e) => patch(i, { bps: Math.round(Number(e.target.value) * 100) })}
                        />
                        %
                      </label>
                      <button
                        className="plain"
                        aria-label={"Remove " + r.label}
                        onClick={() => setRows(rows.filter((_, n) => n !== i))}
                      >
                        ×
                      </button>
                    </div>
                    {r.save ? (
                      <small>Choose how much of each payment to set aside.</small>
                    ) : (
                      <>
                        <input
                          aria-label="Recipient address"
                          placeholder="Receiving address · G…"
                          value={r.recipient}
                          onChange={(e) => patch(i, { recipient: e.target.value })}
                        />
                        {examples.includes(r.recipient) && (
                          <small>Testnet recipient · You don’t control this address.</small>
                        )}
                        {!own && i <= 4 && (
                          <button
                            className="plain"
                            disabled={locked}
                            onClick={async () => {
                              try {
                                setPending("Checking Testnet…");
                                const result = await post("example", { index: i });
                                setExamples((old) => [...old, result.address]);
                                patch(i, { recipient: result.address, label: r.label || "Recipient " + i });
                              } catch (e) {
                                setError(reason(e));
                              } finally {
                                setPending("");
                              }
                            }}
                          >
                            Use a Testnet recipient
                          </button>
                        )}
                      </>
                    )}
                  </div>
                );
              })}
              {rows.length < 8 && (
                <div className="btn-row">
                  <button className="btn" onClick={() => add(false)}>
                    + Add recipient
                  </button>
                  {!rows.some((r) => r.save) && (
                    <button className="btn" onClick={() => add(true)}>
                      + Add to Reserve
                    </button>
                  )}
                </div>
              )}
              <button className="btn primary" disabled={locked} onClick={next}>
                Review split
              </button>
            </>
          )}
        </>
      )}
      {pending && <p role="status">{pending}</p>}
      {error && <p role="alert">{error}</p>}
      {cancel && (
        <button className="plain" disabled={locked} onClick={cancel}>
          Cancel
        </button>
      )}
    </section>
  );
}
