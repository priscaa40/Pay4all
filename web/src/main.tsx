import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./styles.css";

// Both Firebase addresses serve the same build. Keep passkeys on one origin.
if (window.location.hostname === "pay4all-stellar.firebaseapp.com") {
  const canonical = new URL(window.location.href);
  canonical.hostname = "pay4all-stellar.web.app";
  window.location.replace(canonical);
} else {
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  );
}
