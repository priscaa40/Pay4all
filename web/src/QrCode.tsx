import { useEffect, useState } from "react";
import QRCode from "qrcode";

export function QrCode({ value, label }: { value: string; label?: string }) {
  const [svg, setSvg] = useState("");

  useEffect(() => {
    let cancelled = false;
    QRCode.toString(value, { type: "svg", margin: 1, width: 196, color: { dark: "#11151b", light: "#ffffff" } })
      .then((next) => {
        if (!cancelled) setSvg(next);
      })
      .catch(() => {
        if (!cancelled) setSvg("");
      });
    return () => {
      cancelled = true;
    };
  }, [value]);

  if (!svg) return <div className="qr-fallback">Preparing QR code…</div>;
  return (
    <div className="qr-wrap" aria-label={label || "QR code"}>
      <div className="qr-svg" dangerouslySetInnerHTML={{ __html: svg }} />
    </div>
  );
}
