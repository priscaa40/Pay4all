import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { explorer, short } from "./payments";

export function Busy({ message }: { message: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const box = dialog.current;
    if (!box || !message) return;
    box.showModal();
    return () => box.close();
  }, [!!message]);
  return message
    ? createPortal(
        <dialog
          className="pay-status"
          ref={dialog}
          onCancel={(e) => e.preventDefault()}
          aria-label="Progress"
        >
          <div className="progress-ring" aria-hidden="true" />
          <strong role="status">{message}</strong>
          <small>
            {/passkey|wallet prompt/i.test(message)
              ? "Follow the prompt on your device."
              : /confirm|Stellar/i.test(message)
                ? "Keep this window open while Stellar confirms the transaction."
                : "This may take a few seconds."}
          </small>
        </dialog>,
        document.body,
      )
    : null;
}
export function Copy({
  value,
  label = "Copy",
  className = "plain",
}: {
  value: string;
  label?: string;
  className?: string;
}) {
  const [msg, show] = useState("");
  useEffect(() => {
    if (msg) {
      const id = setTimeout(() => show(""), 2600);
      return () => clearTimeout(id);
    }
  }, [msg]);
  return (
    <button
      className={className}
      type="button"
      aria-live="polite"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          show("Copied ✓");
        } catch {
          show("Copy blocked. Select the text to copy.");
        }
      }}
    >
      {msg || label}
    </button>
  );
}
export function Address({ value }: { value: string }) {
  const [full, reveal] = useState(false);
  return (
    <span className="friendly-address">
      <button
        type="button"
        className="mono-action"
        aria-expanded={full}
        aria-label={full ? "Collapse address" : "Show full address"}
        onClick={() => reveal(!full)}
      >
        {full ? value : short(value)} <span aria-hidden="true">{full ? "⌃" : "⌄"}</span>
      </button>
      <Copy value={value} />
    </span>
  );
}
export function Steps({
  step,
  labels = ["Details", "Review", "Authorize"],
}: {
  step: number;
  labels?: string[];
}) {
  return (
    <ol className="flow-steps">
      {labels.map((name, i) => (
        <li key={name} className={i < step ? "complete" : ""} aria-current={i === step ? "step" : undefined}>
          <span>{i < step ? "✓" : i + 1}</span>
          {name}
        </li>
      ))}
    </ol>
  );
}
export function Hash({ value, label = "View on Stellar" }: { value: string; label?: string }) {
  return (
    <div className="transaction">
      <a href={explorer(value)} target="_blank" rel="noreferrer">
        {label} ↗
      </a>
      <span>{short(value)}</span>
      <Copy value={value} label="Copy hash" />
    </div>
  );
}
