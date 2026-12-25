import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fake, log, reset } from "./stub/herdr.mjs";
import { byId, textOf } from "./stub/ui.mjs";
import { setLang } from "../../core/i18n.js";
import { ACTIONS } from "../../core/custom.js";
import { Service, NAME, HOST, PORT } from "../../mods/loomr/service.js";
import { WorkerEngine, KEY_BEFORE } from "../../mods/loomr/engine.js";
import { SettingsView } from "../../mods/loomr/settings.js";

const said = (x, code = 0) => ({ code, stdout: typeof x === "string" ? x : JSON.stringify(x), stderr: "" });
const cx = { notify() {}, timer: { after: (_ms, fn) => queueMicrotask(fn) }, spawn: (fn) => fn(cx) };
let port, terminals, asked, onRun, config, applied;
beforeEach(() => {
  reset(); setLang("en"); port = "none"; terminals = []; asked = []; applied = [];
  onRun = () => { terminals.push({ address: "t9", name: NAME, state: "live" }); port = "loomr"; };
  config = { agent: "codex", model: "gpt-6", effort: "high", agentFrom: "config.json", modelFrom: "config.json", effortFrom: "config.json" };
  const hc = (args) => {
    asked.push(args);
    if (args[0] === "ls") return said({ terminals });
    if (args[0] === "run") { onRun(); return said({ address: "t9" }); }
    if (args[0] === "get") return said(terminals.find((t) => t.address === args[1]) ?? { state: "finished" });
    if (args[0] === "read") return said({ text: "one\nfeed: no such file\n" });
    if (args[0] === "kill") { terminals = terminals.filter((t) => t.address !== args[1]); port = "none"; return said("{}"); }
    return said("{}");
  };
  fake.hc = hc;
  fake.exec = (cmd, args) => {
    if (cmd === "curl") return port === "none" ? said("", 7) : said(port === "loomr" ? { ok: true, version: "1" } : "<html>");
    if (args[0] === "config" && args[1] === "--json") return said({ worker: config });
    if (args[0] === "config") { applied.push(JSON.parse(fake.wrote)); config = { ...config, ...applied.at(-1).worker }; return said("{}"); }
    return hc(args);
  };
  fake.readText = () => null; fake.writeText = (_p, text) => { fake.wrote = text; return null; };
});
const did = (verb) => asked.filter((a) => a[0] === verb);

test("start: on this computer only, in a terminal of its own, and it says Started only once the service answers", async () => {
  const s = new Service();
  await s.look(cx); assert.equal(s.state, "off");
  const at = []; const seen = { ...cx, notify: () => at.push([s.state, port]) };
  await s.start(seen);
  assert.deepEqual([s.state, s.address], ["on", "t9"]);
  assert.ok(at.every(([state, p]) => state !== "on" || p === "loomr"));
  const line = did("run")[0];
  assert.deepEqual(line.slice(line.indexOf("serve")), ["serve", "--host", "127.0.0.1", "--port", String(PORT)]);
  assert.equal(HOST, "127.0.0.1"); assert.ok(line.includes("--no-parent"));
  await s.start(cx); await new Service().start(cx);
  assert.equal(did("run").length, 1, "already running: never a second one");
});

test("the port in use, and a service that ends at once, are said with the reason", async () => {
  port = "other"; const s = new Service(); await s.start(cx);
  assert.equal(s.state, "taken"); assert.equal(did("run").length, 0); assert.match(s.says(), new RegExp(`Port ${PORT} is used by another program`));
  port = "none"; onRun = () => {}; await s.start(cx);
  assert.equal(s.state, "failed"); assert.match(s.says(), /It did not start\. one feed: no such file/);
  assert.equal(s.can(), true, "it can be tried again");
});

test("stop asks once more, and only ends the one it started", async () => {
  const s = new Service(); await s.start(cx); await s.stop(cx);
  assert.deepEqual([s.sure, did("kill").length], [true, 0]);
  s.keep(cx); assert.equal(s.sure, false);
  await s.stop(cx); await s.stop(cx);
  assert.deepEqual([s.state, did("kill")], ["off", [["kill", "t9"]]]);
  port = "loomr"; const other = new Service(); await other.look(cx); await other.stop(cx); await other.stop(cx);
  assert.equal(did("kill").length, 1); assert.match(other.says(), /started somewhere else/);
});

test("a start that Herdr cut off does not hold the button for ever", () => {
  const s = new Service(); s.state = "starting"; s.busy = Date.now();
  assert.equal(s.can(), false); s.busy = Date.now() - 60_000; assert.equal(s.can(), true);
});

test("workers on Claude: one apply with the engine and the model together, the way back is kept, and nothing else is sent", async () => {
  const e = new WorkerEngine(); await e.toClaude(cx);
  assert.deepEqual(applied, [{ worker: { agent: "claude", model: "opus", effort: null } }]);
  assert.deepEqual(fake.shared[KEY_BEFORE], { agent: "codex", model: "gpt-6", effort: "high" });
  assert.ok(e.isClaude());
  const again = new WorkerEngine(); await again.look(cx); assert.equal(again.beforeSaid(), "Codex · gpt-6");
  await again.back(cx);
  assert.deepEqual(applied.at(-1), { worker: { agent: "codex", model: "gpt-6", effort: "high" } });
  assert.equal(fake.shared[KEY_BEFORE], null);
});

test("settings that cannot be read are said, and offer no change", async () => {
  const was = fake.exec; fake.exec = (c, a) => (a[0] === "config" ? { code: 2, stdout: "", stderr: "feed: config: workers must be an array\n" } : was(c, a));
  const v = new SettingsView(cx); await new Promise((r) => setTimeout(r, 5));
  const el = v.render(cx);
  assert.match(textOf(byId(el, "set-worker")), /could not be read\. feed: config: workers must be an array/); assert.equal(byId(el, "worker-claude"), null);
});

test("opening the settings starts nothing, both buttons say what they do first, and only a click reaches them", async () => {
  const v = new SettingsView(cx); await new Promise((r) => setTimeout(r, 5));
  const el = v.render(cx);
  assert.deepEqual([did("run").length, did("kill").length, applied.length], [0, 0, 0]);
  assert.match(textOf(byId(el, "set-service")), /may start workers and merge code/); assert.match(textOf(byId(el, "set-worker")), /uses your Claude quota/);
  assert.ok(byId(el, "service-start") && byId(el, "worker-claude"));
  const dir = new URL("../../mods/loomr/", import.meta.url), users = readdirSync(dir).filter((f) => f.endsWith(".js")).filter((f) => /\bnew (?:Service|WorkerEngine)\(/.test(readFileSync(new URL(f, dir), "utf8")));
  assert.deepEqual(users.sort(), ["newlead.js", "settings.js"], "no command, key, menu or link holds one");
  for (const f of users) for (const l of readFileSync(new URL(f, dir), "utf8").split("\n")) if (/\b(?:toClaude|s\.start|s\.stop|e\.back)\b/.test(l)) assert.match(l, /D\.button\(|act\("/, `${f}: ${l.trim().slice(0, 80)}`);
  assert.equal(Object.values(ACTIONS).some((a) => /service|worker/.test(JSON.stringify(a))), false, "not a button a file can place");
});
