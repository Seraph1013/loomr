import "./lang.js";
import { tr } from "../../core/i18n.js";
import { render } from "@solidjs/web";
import "./index.css";
import App from "./App.jsx";
import { getBuildId } from "./data.js";

const reportClientError = (message, stack) => {
  const build = getBuildId();
  if (!build || !message) return;
  try {
    let body = JSON.stringify({ message: String(message).slice(0, 240), ...(stack ? { stack: String(stack).slice(0, 400) } : {}), build });
    if (body.length > 2048) body = JSON.stringify({ message: String(message).slice(0, 240), build });
    fetch("/api/client-error", { method: "POST", headers: { "content-type": "application/json" }, body, keepalive: true }).catch(() => {});
  } catch {}
};

window.addEventListener("error", (ev) => reportClientError(ev.error?.message || ev.message || tr("Script error"), ev.error?.stack));
window.addEventListener("unhandledrejection", (ev) => reportClientError(ev.reason?.message || String(ev.reason || tr("Unhandled rejection")), ev.reason?.stack));

render(() => <App />, document.getElementById("root"));
