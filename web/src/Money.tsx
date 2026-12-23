import { useState } from "react";
import { Address, Steps } from "./Controls";
import { fmt, raw, type Schedule, type State } from "./payments";
const local = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
export function Money({
  data,
  edit,
  panel,
  busy,
  confirm,
  cancel,
}: {
  data: State;
  edit?: Schedule;
  panel: string;
  busy: string;
  confirm: (input: {
    kind: string;
    amount: string;
    target?: string;
    label?: string;
    id?: string;
    cadence?: string;
    due?: number;
  }) => void;
  cancel: () => void;
}) {
  const main = data.rules[0].recipient;
  const [fromReserve, setDirection] = useState(true);
  const scheduled = panel === "schedule",
    internal = panel === "move";
  const fromWallet = internal ? !fromReserve : panel === "transfer";
  const [amount, setAmount] = useState(edit ? raw(edit.amount) : "");
  const [target, setTarget] = useState(edit?.recipient || "");
  const [name, setName] = useState(edit?.label || "");
  const [cadence, setCadence] = useState(edit?.cadence || "monthly");
  const [due, setDue] = useState(local(edit ? new Date(edit.due * 1000) : new Date()));
  const [review, show] = useState(false);
  const [error, fail] = useState("");
  const kind = scheduled
    ? "Schedule"
    : internal
      ? fromReserve
        ? "Withdraw"
        : main === data.contract
          ? "Save"
          : "Deposit"
      : fromWallet
        ? "Transfer"
        : "Send";
  const source = fromWallet ? "Business wallet" : "Reserve";
  const available = fromWallet ? data.business : data.reserve;
  const recipient = target.trim();
  const self = recipient === data.contract || recipient === main;
  const title = scheduled
    ? edit
      ? "Edit schedule"
      : "Schedule payment"
    : internal
      ? "Transfer between balances"
      : "Send from " + source;
  function next() {
    if (!internal && self)
      return fail(
        scheduled
          ? "Choose another recipient. You can’t schedule a payment to your own wallet."
          : "Choose a different recipient. To move money between your own balances, use Transfer.",
      );
    if (!internal && !/^[GC][A-Z2-7]{55}$/.test(recipient))
      return fail("Enter a Stellar account (G…) or a Pay4All wallet (C…).");
    if (!scheduled && Number(amount) > Number(raw(available)))
      return fail("There isn’t enough available in " + source + ".");
    fail("");
    show(true);
  }
  return (
    <section className="sheet glass compact focused">
      <div className="panel-heading">
        <h2>{title}</h2>
        <button className="plain" onClick={cancel}>
          Cancel
        </button>
      </div>
      <Steps step={review ? (busy ? 2 : 1) : 0} />
      {review ? (
        <>
          <strong className="big">{amount} XLM</strong>
          <div className="line">
            <small>From</small>
            <b>{source}</b>
          </div>
          <div className="line">
            <small>To</small>
            {internal ? <b>{fromReserve ? "Business wallet" : "Reserve"}</b> : <Address value={recipient} />}
          </div>
          {!internal && <code>{recipient}</code>}
          {scheduled ? (
            <>
              <p>
                {name} · {cadence} from {new Date(due).toLocaleString()}
              </p>
              <p>Each payment needs your approval when it’s due.</p>
            </>
          ) : (
            <p>
              Remaining in {source} · {fmt(BigInt(available) - BigInt(Math.round(Number(amount) * 1e7)))}
            </p>
          )}
          <div className="btn-row">
            <button className="btn" onClick={() => show(false)}>
              Edit
            </button>
            <button
              className="btn primary"
              onClick={() =>
                confirm({
                  kind,
                  amount,
                  target: internal ? undefined : recipient,
                  ...(scheduled
                    ? { label: name, id: edit?.id, cadence, due: Math.floor(new Date(due).getTime() / 1000) }
                    : {}),
                })
              }
            >
              {kind === "Deposit" ? "Authorize in wallet" : "Authorize with passkey"}
            </button>
          </div>
        </>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            next();
          }}
        >
          {internal && (
            <label>
              Direction
              <select
                value={fromReserve ? "out" : "in"}
                onChange={(e) => {
                  setDirection(e.target.value === "out");
                  fail("");
                }}
              >
                <option value="out">Reserve → Business wallet</option>
                <option value="in">Business wallet → Reserve</option>
              </select>
            </label>
          )}
          <p>
            {source} · {fmt(available)} available
          </p>
          {scheduled && (
            <label>
              Name
              <input value={name} required maxLength={60} onChange={(e) => setName(e.target.value)} />
            </label>
          )}
          {!internal && (
            <label>
              Receiving address
              <input
                required
                placeholder="G… or C…"
                autoCapitalize="off"
                value={target}
                onChange={(e) => {
                  setTarget(e.target.value);
                  fail("");
                }}
              />
            </label>
          )}
          <label>
            Amount (XLM)
            <input
              type="number"
              step="0.0000001"
              min="0.0000001"
              required
              value={amount}
              onChange={(e) => {
                setAmount(e.target.value);
                fail("");
              }}
            />
          </label>
          {scheduled && (
            <div className="input-pair">
              <label>
                First payment · local time
                <input type="datetime-local" required value={due} onChange={(e) => setDue(e.target.value)} />
              </label>
              <label>
                Repeat
                <select value={cadence} onChange={(e) => setCadence(e.target.value)}>
                  {["daily", "weekly", "monthly"].map((c) => (
                    <option key={c} value={c}>
                      {c.charAt(0).toUpperCase() + c.slice(1)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}
          {error && <p role="alert">{error}</p>}
          <button className="btn primary">Proceed</button>
        </form>
      )}
    </section>
  );
}
