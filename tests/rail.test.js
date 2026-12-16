import { expect, test } from "bun:test";
import { bareName, byline, orchNames, roleName } from "../web/src/orch.js";
import { countNeeds, currentRow, isLive, leadsOf, needsOf, orchOnly, pickSpace, placeOf, readOrchMode, readSide, rowLabel, spaceOpen, spacesOf, writeOrchMode, writeSide } from "../web/src/rail.js";

const T = [
  { address: "t237", agent: "antigravity" },
  { address: "t2", agent: "claude-code" },
  { address: "t9", name: "claude-web-ui", agent: "claude-code", parent: "t237", thread: "WEB-UI" },
  { address: "t8", name: "vite-dev", agent: "node", parent: "t9" },
  { address: "t6", agent: "claude-code", parent: "t237", thread: "WEB-PERM" },
  { address: "t5", agent: "zsh" },
  { address: "t4", name: "t4", agent: "claude-code" },
];

const R = T.map((t) => ({ repo: "alpha", ...t }));
const ids = (rows) => rows.map((r) => [r.t.address, r.depth]);

test("leadsOf: Lead only when guarded or running a live worker; a lone or busy plain session never is; Leads lead the list", () => {
  const marks = (list, terms) => leadsOf(list, terms).map((o) => [o.terminal, o.orch]);
  expect(marks([{ terminal: "solo", repo: "x", agent: "claude-code", guarded: false }], [{ address: "solo", agent: "claude-code" }])).toEqual([["solo", false]]);
  expect(marks([{ terminal: "g", guarded: true }], [])).toEqual([["g", true]]);
  expect(marks([{ terminal: "a", guarded: false, status: "working" }, { terminal: "b", guarded: false }], [{ address: "a" }, { address: "b" }, { address: "w", agent: "claude-code", parent: "b" }]))
    .toEqual([["b", true], ["a", false]]);
  expect(marks([{ terminal: "a" }], [{ address: "s", agent: "zsh", parent: "a" }])).toEqual([["a", false]]); // a shell is no worker
  expect(marks([{ terminal: "a" }], [{ address: "s", agent: "zsh", parent: "a", thread: "X" }])).toEqual([["a", true]]);
  expect(marks([{ terminal: "a" }], [{ address: "a", agent: "codex", parent: "a" }])).toEqual([["a", false]]);
  expect(marks([{ terminal: "a" }], undefined)).toEqual([["a", false]]);
  expect(leadsOf()).toEqual([]);
});

test("spacesOf: guarded:false without a worker is a plain session, even alone in its workspace; guarded:true or with a worker is a Lead", () => {
  const terms = [
    { address: "t2rb", agent: "antigravity", repo: "roubao" }, { address: "t2qk", agent: "antigravity", repo: "roubao" },
    { address: "t2vy", name: "nightly-1211", agent: "claude-code", repo: "roubao-nightly-1211" },
    { address: "t237", agent: "antigravity", repo: "nawaban" }, { address: "t2w3", agent: "claude-code", parent: "t237", repo: "nawaban", thread: "X" },
  ];
  const s = spacesOf(terms, [{ terminal: "t2rb", repo: "roubao", guarded: true }, { terminal: "t237", repo: "nawaban", guarded: false },
    { terminal: "t2qk", repo: "roubao", guarded: false }, { terminal: "t2vy", repo: "roubao-nightly-1211", guarded: false }]);
  const at = (r) => [s.get(r).orchs.map((o) => o.id), s.get(r).sessions.map((x) => x.t.address)];
  expect(at("roubao")).toEqual([["t2rb"], ["t2qk"]]);
  expect(at("roubao-nightly-1211")).toEqual([[], ["t2vy"]]);
  expect(at("nawaban")).toEqual([["t237"], []]);
  const orchs = new Set([...s.values()].flatMap((x) => x.orchs.map((o) => o.id)));
  expect(rowLabel(terms[1], { orchs })).toMatchObject({ label: "Session", meta: "agy", role: "Session" });
  expect(rowLabel(terms[2], { orchs })).toMatchObject({ label: "nightly-1211", role: "Session" });
});

test("spacesOf: each workspace holds its Leads (the list's order) with their subtrees; every other root is a session", () => {
  const s = spacesOf([...R, { address: "t50", agent: "claude-code", repo: "beta", thread: "DOCS" }], [{ terminal: "t2", repo: "alpha", guarded: true }, { terminal: "t237", repo: "alpha" }]);
  const a = s.get("alpha");
  expect(a.orchs.map((o) => o.id)).toEqual(["t2", "t237"]);
  expect(ids(a.orchs[0].workers)).toEqual([]);
  expect(ids(a.orchs[1].workers)).toEqual([["t9", 1], ["t8", 2], ["t6", 1]]);
  expect(ids(a.sessions)).toEqual([["t5", 0], ["t4", 0]]);
  expect(s.get("beta")).toMatchObject({ orchs: [], away: [] });
  expect(ids(s.get("beta").sessions)).toEqual([["t50", 0]]);
});

test("spacesOf: Leads of one workspace on the same engine carry their Chat capsule's #1/#2, whoever the list puts first; a lone one carries none", () => {
  const list = [{ terminal: "t9z", repo: "alpha", agent: "antigravity", guarded: true }, { terminal: "t2", repo: "alpha", agent: "claude-code", guarded: true },
    { terminal: "t237", repo: "alpha", agent: "antigravity", guarded: true }, { terminal: "b", repo: "beta", agent: "antigravity", guarded: true }];
  const terms = list.map((o) => ({ address: o.terminal, agent: o.agent, repo: o.repo }));
  const tags = (l) => Object.fromEntries([...spacesOf(terms, l).values()].flatMap((s) => s.orchs.map((o) => [o.id, o.tag])));
  expect(tags(list)).toEqual({ t237: "#1", t9z: "#2", t2: undefined, b: undefined });
  expect(tags([...list].reverse())).toEqual(tags(list));
  const names = orchNames(leadsOf(list.filter((o) => o.repo === "alpha"), terms));
  for (const id of ["t237", "t9z"]) expect(names[id]).toBe("Lead · agy " + tags(list)[id]);
  expect(tags(list.slice(1))).toEqual({ t2: undefined, t237: undefined, b: undefined });
});

test("named Leads: the name is the label in the rail and the capsules, and only two that read the same are numbered", () => {
  const o = (terminal, agent, custom_name) => ({ terminal, repo: "alpha", agent, guarded: true, ...(custom_name ? { custom_name } : {}) });
  const read = (list) => {
    const rail = spacesOf(list.map((x) => ({ address: x.terminal, agent: x.agent, repo: "alpha" })), list).get("alpha").orchs, caps = orchNames(leadsOf(list));
    return Object.fromEntries(rail.map((x) => [x.id, [x.name ?? null, x.tag ?? null, caps[x.id]]]));
  };
  // a name sets one of two same-engine Leads apart: no numbers left
  expect(read([o("a", "antigravity", "Atlas"), o("b", "antigravity")])).toEqual({ a: ["Atlas", null, "Lead Atlas"], b: [null, null, "Lead · agy"] });
  // one name on two engines reads the same; so does a name that is another one's engine
  expect(read([o("a", "antigravity", "Atlas"), o("b", "claude-code", "Atlas"), o("c", "claude-code")])).toEqual({ a: ["Atlas", "#1", "Lead Atlas #1"], b: ["Atlas", "#2", "Lead Atlas #2"], c: [null, null, "Lead · claude"] });
  expect(read([o("a", "antigravity"), o("b", "claude-code", "agy")])).toEqual({ a: [null, "#1", "Lead · agy #1"], b: ["agy", "#2", "Lead agy #2"] });
  // the engine and the address stay in the tip
  const t = { address: "t1", agent: "antigravity", cwd: "/w" }, orchs = new Set(["t1"]);
  expect(rowLabel(t, { orchs, name: "Atlas" }).tip).toBe("Lead Atlas · agy · t1 · /w");
  expect(rowLabel(t, { orchs }).tip).toBe("Lead · t1 · /w");
  // a plain session reads its custom name too
  const s = [{ terminal: "t2", repo: "alpha", agent: "codex", custom_name: "Scratch" }];
  expect(orchNames(leadsOf(s))).toEqual({ t2: "Scratch" });
  expect(spacesOf([{ address: "t2", agent: "codex", repo: "alpha" }], s).get("alpha").sessions[0].t.name).toBe("Scratch");
});

test("spacesOf: a worker on another repo's thread stays under its Lead; its own repo only points there", () => {
  const s = spacesOf([{ address: "o", agent: "antigravity", repo: "hq" }, { address: "w", agent: "claude-code", parent: "o", repo: "lib", thread: "X" }], [{ terminal: "o", repo: "hq" }]);
  expect(ids(s.get("hq").orchs[0].workers)).toEqual([["w", 1]]);
  expect(s.get("lib")).toMatchObject({ orchs: [], sessions: [] });
  expect(s.get("lib").away.map((x) => [x.t.address, x.repo])).toEqual([["w", "hq"]]);
});

test("spacesOf: no terminal is ever lost or shown twice, whatever the parents (exited, self, a cycle)", () => {
  const odd = [...R, { address: "a", parent: "b", repo: "alpha" }, { address: "b", parent: "a", repo: "alpha" }, { address: "c", parent: "c", repo: "alpha" }, { address: "d", parent: "gone", repo: "alpha" }];
  const s = spacesOf(odd, [{ terminal: "t237", repo: "alpha" }, { terminal: "late", repo: "alpha", agent: "codex", guarded: true }]).get("alpha");
  const seen = [...s.orchs.flatMap((o) => [o.id, ...o.workers.map((r) => r.t.address)]), ...s.sessions.map((r) => r.t.address)];
  expect(seen.sort()).toEqual([...odd.map((t) => t.address), "late"].sort());
});

test("placeOf: the workspace a terminal sits in, and its Lead's fold when it is a worker; a session hides under none", () => {
  const s = spacesOf(R, [{ terminal: "t237", repo: "alpha" }]);
  expect(placeOf(s, "t237")).toEqual({ repo: "alpha", group: null });
  expect(placeOf(s, "t8")).toEqual({ repo: "alpha", group: "orch:t237" });
  expect(placeOf(s, "t4")).toEqual({ repo: "alpha", group: null });
  expect(placeOf(s, "t999")).toBeNull();
});

test("currentRow: one grey row — the focused agent, else All while it is the scope, else the Chat's Lead", () => {
  const at = (o) => currentRow({ focus: null, repo: "", orchPicked: false, orchRow: "t237", ...o });
  expect(at({})).toBe("*");
  expect(at({ orchPicked: true })).toBe("t237");
  expect(at({ repo: "alpha" })).toBe("t237");
  expect(at({ focus: "t9" })).toBe("t9");
  expect(at({ repo: "alpha", focus: "t9" })).toBe("t9");
});

test("readSide / writeSide: the left column's fold survives a reload; unset or junk leaves it to the width", () => {
  const m = new Map(), store = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) };
  expect(readSide(store)).toBeNull();
  writeSide(store, false); expect(readSide(store)).toBe(false);
  writeSide(store, true); expect(readSide(store)).toBe(true);
  store.setItem("loomr.side", "junk"); expect(readSide(store)).toBeNull();
});

test("orchOnly: only workspaces with a live Lead, only the Leads and their workers; the full directory is left as it was", () => {
  const terms = [...R, // alpha: Lead t237 with t9 > t8 and t6, sessions t2 and t4, shell t5
    { address: "b1", agent: "claude-code", repo: "beta", thread: "BETA", status: "blocked" }, // a blocked worker, but no Lead
    { address: "w", agent: "claude-code", parent: "t237", repo: "lib", thread: "X" }]; // lib only points at alpha's Lead
  const full = spacesOf(terms, [{ terminal: "t237", repo: "alpha" }, { terminal: "t2", repo: "alpha" }, { terminal: "g", repo: "gamma", agent: "codex", guarded: true }]);
  const before = structuredClone(full), only = orchOnly(full);
  expect([...full.keys()].sort()).toEqual(["alpha", "beta", "gamma", "lib"]);
  expect([...only.keys()].sort()).toEqual(["alpha", "gamma"]);
  expect(only.get("alpha").orchs.map((o) => o.id)).toEqual(["t237"]);
  expect(ids(only.get("alpha").orchs[0].workers)).toEqual([["t9", 1], ["t8", 2], ["t6", 1], ["w", 1]]);
  expect(only.get("gamma").orchs.map((o) => [o.id, o.workers.length])).toEqual([["g", 0]]); // a Lead without workers still shows
  for (const s of only.values()) expect([s.sessions, s.away]).toEqual([[], []]);
  for (const id of ["t2", "t4", "t5", "b1"]) expect(placeOf(only, id)).toBeNull();
  expect(full).toEqual(before);
  expect(orchOnly(spacesOf(terms, [])).size).toBe(0); // no Lead at all: the empty state
});

test("spaceOpen: a workspace with a live Lead, worker or session starts open, an empty one folded; the reader's choice wins and the default is not stored", () => {
  const s = spacesOf([{ address: "a1", agent: "codex", repo: "lone" }, { address: "z1", agent: "zsh", repo: "shell" }, { address: "o", agent: "codex", repo: "led" },
    { address: "w", agent: "codex", parent: "o", thread: "X", repo: "away" }], [{ terminal: "o", repo: "led" }]);
  expect(["lone", "shell", "led", "away", "threads-only"].map((r) => spaceOpen(new Map(), r, s.get(r)))).toEqual([true, false, true, false, false]);
  expect(isLive(undefined)).toBe(false);
  const folded = pickSpace(new Map(), "led", false, s.get("led"));
  expect([...folded]).toEqual([["led", false]]);
  expect([spaceOpen(folded, "led", s.get("led")), spaceOpen(folded, "lone", s.get("lone"))]).toEqual([false, true]);
  expect([...pickSpace(folded, "led", true, s.get("led"))]).toEqual([]);
  const opened = pickSpace(folded, "threads-only", true, undefined);
  expect([...opened]).toEqual([["led", false], ["threads-only", true]]);
  expect(spaceOpen(opened, "threads-only", undefined)).toBe(true);
  expect([...folded]).toEqual([["led", false]]); // the old choice is left as it was
});

test("needsOf / countNeeds: blocked threads and blocked agents by workspace, one waiting twice counts once; Lead mode's hidden ones", () => {
  const terms = [{ address: "o", agent: "codex", repo: "a" }, { address: "w1", agent: "codex", parent: "o", thread: "A1", repo: "a", status: "blocked" }, { address: "w2", agent: "codex", parent: "o", thread: "B1", repo: "b", status: "working" },
    { address: "s1", agent: "codex", repo: "a", status: "blocked" }, { address: "s2", agent: "codex", repo: "c", status: "blocked" }, { address: "s3", agent: "codex", repo: "c", status: "working" }];
  const threads = [{ thread: "A1", repo: "a", status: "BLOCKED:needs_input" }, { thread: "A2", repo: "a", status: "OPEN" }, { thread: "B1", repo: "b", status: "BLOCKED:awaiting_approval" }, { thread: "B2", repo: "b", status: "BLOCKED:needs_input" }];
  const all = spacesOf(terms, [{ terminal: "o", repo: "a" }]), needs = needsOf(all, new Map(threads.map((t) => [t.thread, t])));
  expect(Object.fromEntries([...needs].map(([r, k]) => [r, [...k].sort()]))).toEqual({ a: ["A1", "B1", "s1"], b: ["B1", "B2"], c: ["s2"] });
  expect(countNeeds(needs)).toBe(5);
  expect(countNeeds(needs, orchOnly(all).keys())).toBe(2); // B2 and s2; B1's worker is on screen under its Lead
  expect(countNeeds(needs, ["a", "b", "c"])).toBe(0);
  expect(countNeeds(needsOf(new Map(), new Map()))).toBe(0);
});

test("readOrchMode / writeOrchMode: off by default and on junk; the choice survives a reload", () => {
  const m = new Map(), store = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) };
  expect(readOrchMode(store)).toBe(false);
  writeOrchMode(store, true); expect(readOrchMode(store)).toBe(true);
  writeOrchMode(store, false); expect(readOrchMode(store)).toBe(false);
  store.setItem("loomr.leadMode", "junk"); expect(readOrchMode(store)).toBe(false);
});

test("readOrchMode: the key from before the rename counts until the switch is used once, then never again", () => {
  const m = new Map([["loomr.orchMode", "on"]]), store = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) };
  expect(readOrchMode(store)).toBe(true);
  writeOrchMode(store, false);
  expect([readOrchMode(store), Object.fromEntries(m)]).toEqual([false, { "loomr.orchMode": "on", "loomr.leadMode": "off" }]);
});

test("a decision's byline and a capsule's short face say Lead, not the stored role", () => {
  expect(roleName("orchestrator")).toBe("Lead");
  expect(roleName("worker")).not.toBe("Lead");
  expect(byline({ role: "orchestrator", author: "me", terminal: "t1" })).toMatch(/^Lead\b/);
  expect([bareName("Lead Atlas", "Lead"), bareName("Lead · agy #1", "Lead"), bareName("Session · agy", "Session"), bareName("nightly", null)]).toEqual(["Atlas", "agy #1", "agy", "nightly"]);
});

test("rowLabel: human labels + engine; the raw address only in the tooltip", () => {
  const threads = new Map([["WEB-UI", { thread: "WEB-UI", title: "重做工作台" }]]), orchs = new Set(["t237", "t2"]);
  const at = (a) => rowLabel(T.find((t) => t.address === a), { threads, orchs });
  expect(at("t237")).toMatchObject({ label: "Lead", meta: "agy" });
  expect(at("t2")).toMatchObject({ label: "Lead", meta: "claude" });
  expect(at("t9")).toMatchObject({ label: "重做工作台", meta: "Worker · claude · WEB-UI" });
  expect(at("t6")).toMatchObject({ label: "WEB-PERM", meta: "Worker · claude" }); // no title known: the thread name, not repeated
  expect(at("t8")).toMatchObject({ label: "vite-dev", meta: "Session · node" });
  expect(at("t5")).toMatchObject({ label: "Shell", meta: "zsh" });
  expect(at("t4")).toMatchObject({ label: "Session", meta: "claude" }); // a name that is just the address is no name
  for (const t of T) {
    const r = rowLabel(t, { threads, orchs });
    expect(r.label + " " + r.meta).not.toMatch(new RegExp("(^|[^A-Za-z0-9])" + t.address + "([^A-Za-z0-9]|$)"));
    expect(r.tip).toContain(t.address);
  }
});

test("a workspace row is two targets: the chevron only folds, the name only scopes; the scope alone is bold", async () => {
  const read = (p) => Bun.file(new URL("../web/src/" + p, import.meta.url)).text(), [tree, herd, css] = await Promise.all(["tree.js", "herd.jsx", "index.css"].map(read));
  expect(tree.match(/toggleSpace: (.*),\r?\n/)[1]).not.toMatch(/scope|setRepo/);
  expect(tree).toContain("scope: (r) => { if (r) expand(r); scope(r); }");
  const row = herd.slice(herd.indexOf("data-space-row={p.r}"), herd.indexOf("<Folder r={p.r}"));
  expect(row).toMatch(/data-space-fold=\{p\.r\}[^\n]*aria-expanded[^\n]*tree\.toggleSpace\(p\.r\)/);
  expect(row).toMatch(/data-space=\{p\.r\}[^\n]*tree\.scope\(p\.r\)/);
  expect(row).toContain('scoped() && "scoped font-[640] text-ink"');
  expect(row).not.toContain('open() && "font');
  expect(css).toContain(".srow-space.scoped::before");
});

test("one fold style: every fold button is the same left chevron class, the worker count is no button, and no Sessions header is left", async () => {
  const [herd, css] = await Promise.all(["herd.jsx", "index.css"].map((p) => Bun.file(new URL("../web/src/" + p, import.meta.url)).text()));
  const folds = [...herd.matchAll(/<button type="button"[^\n]*data-(?:space-)?fold=[^\n]*/g)].map((m) => m[0]);
  expect(folds).toHaveLength(2);
  for (const f of folds) expect(f).toContain('class="srow-chev"');
  expect(herd.match(/<ChevronRight /g)).toHaveLength(2);
  expect(herd).toMatch(/<span class="srow-count"/);
  expect(herd + css).not.toMatch(/data-sessions|Sessions \(|srow-fold|[▸▾]/);
});
