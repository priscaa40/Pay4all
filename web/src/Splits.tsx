import { Address, Busy, Steps } from "./Controls";
import { useState } from "react";
import { readTestnetWallet } from "./wallet";
import {
  newReserve,
  splitValues,
  type Reserve,
  type Rule,
  type State,
  short,
  post,
  reason,
  fmt,
} from "./payments";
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
export function Distribution({
  rules,
  amount,
  addresses = false,
  reserves = [],
  allocations,
}: {
  rules: Rule[];
  amount?: string;
  addresses?: boolean;
  reserves?: Reserve[];
  allocations?: string[];
}) {
  const shares = allocations ? allocations.map(BigInt) : splitValues(amount || "0", rules, reserves);
  const actualTotal = shares.reduce((a, b) => a + b, 0n);
  const percentages = rules.map((r, i) =>
    allocations && actualTotal > 0n ? Number((shares[i] * 10000n) / actualTotal) / 100 : r.bps / 100,
  );
  return (
    <div className="distribution">
      <div className="shares">
        {rules.map((_, i) => (
          <i key={i} style={{ width: percentages[i] + "%", background: colors[i] }} />
        ))}
      </div>
      {rules.map((r, i) => (
        <div className="line" key={i}>
          <span>
            <i className="dot" style={{ background: colors[i] }} />
            {i === 0 ? "Receiving address" : r.label}
            {addresses && !r.save && <Address value={r.recipient} />}
          </span>
          <span>
            {amount ? (
              <small>{fmt(shares[i])}</small>
            ) : (
              !addresses && !r.save && <small>{short(r.recipient)}</small>
            )}{" "}
            {!allocations && <b>{r.bps / 100}%</b>}
          </span>
        </div>
      ))}
    </div>
  );
}
type Props = {
  recover?: (file: File) => void;
  data: State;
  save: (rules: Rule[], name: string, reserves: Reserve[]) => void;
  busy: string;
  cancel?: () => void;
};
export function Splits({ data, save, busy, cancel, recover }: Props) {
  const [contract, setContract] = useState(data.contract || "");
  const [own, setOwn] = useState<boolean | null>(
    data.rules?.length ? data.rules[0].recipient !== data.contract : null,
  );
  const name = data.name;
  const [rows, setRows] = useState<Rule[]>(
    data.rules?.length
      ? data.rules
      : [{ recipient: "", label: "Receiving address", save: false, bps: 10000 }],
  );
  const saved = data.reserves ?? [];
  const [hiddenRecipients, hideRecipients] = useState<Rule[]>([]);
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
      if (!main) throw Error("Leave a share for your receiving address. The total cannot exceed 100%.");
      if (!name.trim()) throw Error("Enter your business name.");
      if (new Set(funds.map((f) => f.name.toLowerCase())).size !== funds.length)
        throw Error("Choose a unique name for each reserve.");
      const addresses = new Set<string>();
      for (const [i, r] of rules.entries()) {
        if (!r.label.trim() || !(r.bps > 0)) throw Error("Add a name and a percentage for each destination.");
        if (!r.save && (i > 0 || own)) {
          if (!(i ? /^[GC][A-Z2-7]{55}$/ : /^G[A-Z2-7]{55}$/).test(r.recipient))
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
  const funds = [
    ...saved,
    ...rows
      .filter((r) => r.save && !saved.some((f) => f.id === r.reserveId))
      .map((r) => ({
        id: r.reserveId!,
        name: r.label.trim(),
        balance: "0",
        stopped: false,
        target: "0",
        date: "",
        mode: "continue" as const,
      })),
  ];
  const hasReserve = rows.some((r) => r.save);
  const hasRecipients = rows.some((r, i) => i > 0 && !r.save);
  async function chooseManaged() {
    setError("");
    try {
      if (!contract) {
        setPending("Creating your Payllar wallet…");
        setContract((await post("setup")).contract);
      }
      setOwn(false);
    } catch (e) {
      setError(reason(e));
    } finally {
      setPending("");
    }
  }
  const locked = !!pending || !!busy;
  function toggleRecipients() {
    if (hasRecipients) {
      hideRecipients(rows.filter((r, i) => i > 0 && !r.save));
      setRows(rows.filter((r, i) => i === 0 || r.save));
    } else if (hiddenRecipients.length) {
      if (rows.length + hiddenRecipients.length > 8)
        return setError("A split can have up to eight destinations.");
      setRows([...rows, ...hiddenRecipients]);
      hideRecipients([]);
    } else add(false);
  }
  function add(save: boolean) {
    const fund = save
      ? (saved.find((f) => !rows.some((r) => r.reserveId === f.id)) ??
        newReserve(saved.length ? "" : "Reserve"))
      : undefined;
    setRows([
      ...rows,
      {
        label: fund?.name || "",
        reserveId: fund?.id,
        save,
        recipient: "",
        bps: Math.min(1000, Math.floor(main / 2)),
      },
    ]);
  }
  return (
    <section className="glass sheet setup-sheet">
      <Busy message={pending} />
      <div className="eyebrow">{cancel ? "Wallet" : name + " · Setup"}</div>
      <Steps step={review ? 2 : own === null ? 0 : 1} labels={["Wallet", "Split", "Review"]} />
      <h1>
        {review ? "Review your split" : own === null ? "Receiving address" : "How should payments be split?"}
      </h1>
      {review ? (
        <>
          <p>Each customer payment will be divided this way.</p>
          <Distribution rules={rules} addresses />
          {cancel && <p>Changes apply to new invoices and payment links.</p>}
          <div className="btn-row">
            <button disabled={locked} className="btn ghost" onClick={() => setReview(false)}>
              Edit
            </button>
            <button disabled={locked} className="btn primary" onClick={() => save(rules, name, funds)}>
              Authorize with passkey
            </button>
          </div>
        </>
      ) : (
        <>
          {own === null ? (
            <>
              <p>This is where your share of each payment will go.</p>
              <button className="choice" disabled={locked} onClick={chooseManaged}>
                <IconFace />
                <span>
                  <b>Create a Payllar wallet</b>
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
                  hideRecipients([]);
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
              <p>Your share goes to your receiving address.</p>
              <div className="line">
                <b>Receiving address · {main / 100}%</b>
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
                <div className="line">
                  <small>Payllar wallet</small>
                  <Address value={contract} />
                </div>
              )}
              <div className="split-choice">
                <span>
                  <b>Save a share of each payment</b>
                  <small>Choose a reserve and the percentage to set aside.</small>
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-label="Save a share of each payment"
                  className="switch"
                  aria-checked={hasReserve}
                  disabled={locked || (!hasReserve && rows.length >= 8)}
                  onClick={() => (hasReserve ? setRows(rows.filter((r) => !r.save)) : add(true))}
                />
              </div>
              {rows.map(
                (r, i) =>
                  r.save && (
                    <div className="line reserve-split" key={r.reserveId}>
                      {saved.some((f) => f.id === r.reserveId) ? (
                        <b>{r.label}</b>
                      ) : (
                        <label>
                          Reserve name
                          <input
                            value={r.label}
                            maxLength={32}
                            onChange={(e) => patch(i, { label: e.target.value })}
                          />
                        </label>
                      )}
                      <label className="percent">
                        <input
                          aria-label={r.label + " percentage"}
                          type="number"
                          min="0.01"
                          max="99.99"
                          step="0.01"
                          value={r.bps / 100 || ""}
                          onChange={(e) => patch(i, { bps: Math.round(Number(e.target.value) * 100) })}
                        />
                        %
                      </label>
                      <button
                        className="plain"
                        aria-label={"Remove " + r.label + " share"}
                        onClick={() => setRows(rows.filter((_, n) => n !== i))}
                      >
                        ×
                      </button>
                    </div>
                  ),
              )}
              {hasReserve && rows.length < 8 && (
                <div className="btn-row">
                  {saved
                    .filter((f) => !rows.some((r) => r.reserveId === f.id))
                    .map((f) => (
                      <button
                        key={f.id}
                        className="plain"
                        onClick={() =>
                          setRows([
                            ...rows,
                            {
                              save: true,
                              label: f.name,
                              reserveId: f.id,
                              bps: Math.min(1000, Math.floor(main / 2)),
                              recipient: contract,
                            },
                          ])
                        }
                      >
                        + {f.name}
                      </button>
                    ))}
                  <button
                    className="plain"
                    onClick={() =>
                      setRows([
                        ...rows,
                        {
                          save: true,
                          label: "",
                          reserveId: newReserve().id,
                          bps: Math.min(1000, Math.floor(main / 2)),
                          recipient: contract,
                        },
                      ])
                    }
                  >
                    + New reserve
                  </button>
                </div>
              )}
              <div className="split-choice">
                <span>
                  <b>Pay another recipient</b>
                  <small>Send a share directly to another wallet.</small>
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-label="Pay another recipient"
                  className="switch"
                  aria-checked={hasRecipients}
                  disabled={locked || (!hasRecipients && rows.length >= 8)}
                  onClick={toggleRecipients}
                />
              </div>
              {rows.map((r, i) => {
                if (!i || r.save) return null;
                return (
                  <div className="rule" key={i}>
                    <div className="line">
                      <input
                        aria-label="Recipient name"
                        placeholder="Name, e.g. Tax"
                        maxLength={32}
                        value={r.label}
                        onChange={(e) => patch(i, { label: e.target.value })}
                      />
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
                    <input
                      aria-label="Recipient address"
                      placeholder="Receiving address"
                      value={r.recipient}
                      onChange={(e) => patch(i, { recipient: e.target.value })}
                    />
                    {examples.includes(r.recipient) && (
                      <small>Testnet recipient · You don’t control this address.</small>
                    )}
                    {!own && rows.slice(1, i + 1).filter((row) => !row.save).length <= 4 && (
                      <button
                        className="plain"
                        disabled={locked}
                        onClick={async () => {
                          try {
                            setPending("Checking Testnet…");
                            const result = await post("example", {
                              index: rows.slice(1, i + 1).filter((row) => !row.save).length,
                            });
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
                  </div>
                );
              })}
              {hasRecipients && rows.length < 8 && (
                <button className="plain" disabled={locked} onClick={() => add(false)}>
                  + Add recipient
                </button>
              )}
              <button className="btn primary" disabled={locked} onClick={next}>
                Proceed
              </button>
            </>
          )}
        </>
      )}

      {error && <p role="alert">{error}</p>}
      {cancel && (
        <button className="plain" disabled={locked} onClick={cancel}>
          Cancel
        </button>
      )}
    </section>
  );
}
