import { Equivalent } from "./Currency";
import { useState } from "react";
import { Address, Steps } from "./Controls";
import { fmt, raw, unitsOf, sourceFor, type Schedule, type State } from "./payments";
const local = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
export function Money({
  data,
  edit,
  panel,
  initialReserve,
  busy,
  confirm,
  cancel,
}: {
  data: State;
  edit?: Schedule;
  panel: string;
  initialReserve?: string;
  busy: string;
  confirm: (input: {
    kind: string;
    reserveId?: string;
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
  const scheduled = panel === "schedule",
    internal = panel === "save" || panel === "withdraw",
    topup = panel === "topup";
  const [sourceId, setSource] = useState(edit?.reserveId ?? initialReserve ?? "");
  const [outside, useOutside] = useState(false);
  const reserveId = sourceId || undefined;
  const selected = sourceFor(data, reserveId);
  const [amount, setAmount] = useState(edit ? raw(edit.amount) : "");
  const [target, setTarget] = useState(edit?.recipient || "");
  const [name, setName] = useState(edit?.label || "");
  const [cadence, setCadence] = useState(edit?.cadence || "monthly");
  const [due, setDue] = useState(local(edit ? new Date(edit.due * 1000) : new Date(Date.now() + 60000)));
  const [review, show] = useState(false);
  const [error, fail] = useState("");
  const kind = topup
    ? "TopUp"
    : scheduled
      ? "Schedule"
      : panel === "save"
        ? outside
          ? "Deposit"
          : "Save"
        : panel === "withdraw"
          ? "Withdraw"
          : reserveId
            ? "Send"
            : "Transfer";
  const external = kind === "TopUp" || kind === "Deposit";
  const source = external ? "External wallet" : kind === "Save" ? "Available balance" : selected.name;
  const available = external ? data.external! : kind === "Save" ? data.business : selected.balance;
  const destination = topup
    ? "Available balance"
    : panel === "save"
      ? selected.name
      : main === data.contract
        ? "Available balance"
        : "Receiving address";
  const sending = !internal && !topup;
  const units = unitsOf(amount);
  const recurring =
    scheduled &&
    new Date(due).toLocaleString("en-GB", {
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
      timeZoneName: "short",
    });
  const recipient = target.trim();
  const self = recipient === data.contract || recipient === main;
  const title = topup
    ? "Add funds"
    : scheduled
      ? edit
        ? "Edit schedule"
        : "Schedule payment"
      : panel === "save"
        ? "Add to " + selected.name
        : panel === "withdraw"
          ? "Withdraw from " + selected.name
          : "Send XLM";
  function next() {
    if (!units) return fail("Enter an XLM amount with up to 7 decimal places.");
    if (
      reserveId &&
      !["Save", "Deposit"].includes(kind) &&
      BigInt(data.limit) > 0n &&
      units > BigInt(data.limit)
    )
      return fail("This exceeds your reserve transfer limit of " + fmt(data.limit) + ".");
    if (sending && self)
      return fail(
        scheduled
          ? "Choose another recipient. You can’t schedule a payment to your own wallet."
          : "Choose a different recipient. Use Reserves to move money between your balances.",
      );
    if (sending && !/^[GC][A-Z2-7]{55}$/.test(recipient))
      return fail("Enter a valid Stellar receiving address.");
    if (scheduled && new Date(due).getTime() < Date.now() - 240000)
      return fail("Choose a first payment time from now onwards.");
    if (!scheduled && units > BigInt(available))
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
          <div className="transfer-hero">
            <small>{scheduled ? name : "Amount"}</small>
            <strong>{fmt(units)}</strong>
            <Equivalent amount={units} />
          </div>
          <dl className="transfer-review">
            <div>
              <dt>From</dt>
              <dd>{source}</dd>
            </div>
            <div>
              <dt>To</dt>
              <dd>
                {sending ? (
                  <Address value={recipient} />
                ) : panel === "withdraw" && main !== data.contract ? (
                  <Address value={main} />
                ) : (
                  destination
                )}
              </dd>
            </div>
            {scheduled ? (
              <>
                <div>
                  <dt>Repeats</dt>
                  <dd>{cadence[0].toUpperCase() + cadence.slice(1)}</dd>
                </div>
                <div>
                  <dt>First payment</dt>
                  <dd>{recurring}</dd>
                </div>
              </>
            ) : (
              <div>
                <dt>Balance after transfer</dt>
                <dd>{fmt(BigInt(available) - units)}</dd>
              </div>
            )}
            <div>
              <dt>Network fee</dt>
              <dd>Covered by Payllar</dd>
            </div>
          </dl>
          {scheduled && (
            <p className="schedule-note">
              Approve once to send {fmt(units)} {cadence}. You can pause or cancel anytime. If funds are
              short, that payment will be skipped.
            </p>
          )}
          {scheduled && units > BigInt(available) && (
            <small className="funding-note">
              Add {fmt(units - BigInt(available))} to {source} before the first payment.
            </small>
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
                  reserveId,
                  amount,
                  target: sending ? recipient : undefined,
                  ...(scheduled
                    ? { label: name, id: edit?.id, cadence, due: Math.floor(new Date(due).getTime() / 1000) }
                    : {}),
                })
              }
            >
              {external ? "Authorize in wallet" : "Authorize with passkey"}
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
          {sending && data.reserves.length > 0 && (
            <label>
              Pay from
              <select
                value={sourceId}
                onChange={(e) => {
                  setSource(e.target.value);
                  fail("");
                }}
              >
                <option value="">Available balance</option>
                {data.reserves.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {panel === "save" && data.external !== undefined && (
            <label>
              From
              <select
                value={outside ? "external" : "available"}
                onChange={(e) => {
                  useOutside(e.target.value === "external");
                  fail("");
                }}
              >
                <option value="available">Available balance</option>
                <option value="external">External wallet</option>
              </select>
            </label>
          )}
          <p>
            {source} · {fmt(available)}
          </p>
          {internal && <small>To {destination}</small>}
          {scheduled && (
            <label>
              Name
              <input value={name} required maxLength={60} onChange={(e) => setName(e.target.value)} />
            </label>
          )}
          {sending && (
            <label>
              Receiving address
              <input
                required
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
              max="99999999.9999999"
              required
              value={amount}
              onChange={(e) => {
                setAmount(e.target.value);
                fail("");
              }}
            />
          </label>
          {units > 0n && <Equivalent amount={units} />}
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
