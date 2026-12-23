const LOOMR_SAID = /^\s*(?:<loomr>\s*|(?=You are the (?:Loomr lead|worker for thread)\b))/;
const fromLoomr = (l) => (l.k === "user" && l.from == null && LOOMR_SAID.test(l.text ?? "") ? { ...l, from: "Loomr", text: l.text.replace(LOOMR_SAID, "") } : l);

export function emptyFeed(address) {
  return { address, rows: [], tail: [], older: [], start: null, olderStart: null, first: false,
    cursor: null, path: null, size: null, agent: null, model: null, error: null, loaded: false, win: null, gen: 0 };
}

function join(state) { state.rows = state.win ? state.win.rows : state.older.concat(state.tail); }
export function liveRows(state) { return state.win ? state.older.concat(state.tail) : state.rows; }
function dropOlder(state) { state.older = []; state.olderStart = null; state.first = false; }
const cursorV = (c) => (typeof c === "string" && c.includes(".") ? c.split(".")[0] : null);

const stale = (state, gen) => gen !== undefined && gen !== state.gen;

export function olderFrom(state) {
  if (state.win) return state.win.first || !state.path ? null : state.win.start;
  if (state.first || !state.path || state.start === null || state.start === 0) return null;
  return state.olderStart ?? state.start;
}

export function applyOlder(state, answer, before, gen) {
  if (answer.error || stale(state, gen)) return 0;
  const head = answer.lines.find((l) => l.type === "older");
  if (!head || head.path !== state.path || before !== olderFrom(state)) return 0;
  const have = new Set(state.rows.map((r) => r.id));
  const add = answer.lines.filter((l) => l.type === "row" && !have.has(l.id)).map(fromLoomr);
  if (state.win) {
    state.win.rows = add.concat(state.win.rows);
    state.win.start = head.start; state.win.first = head.start === 0;
  } else {
    state.older = add.concat(state.older);
    state.olderStart = head.start; state.first = head.start === 0;
  }
  join(state);
  return add.length;
}

export function openWindow(state, answer, upto, gen) {
  if (answer.error || stale(state, gen) || !state.path || state.start === null) return false;
  const head = answer.lines.find((l) => l.type === "older");
  const rows = answer.lines.filter((l) => l.type === "row").map(fromLoomr);
  if (!head || head.path !== state.path || !rows.length) return false;
  state.win = { rows, start: head.start, first: head.start === 0, end: upto };
  if (upto >= state.start) joinTail(state);
  join(state);
  return true;
}

export function newerFrom(state) {
  if (!state.win || !state.path || state.start === null) return null;
  return { after: state.win.end, until: state.start };
}

export function applyNewer(state, answer, after, gen) {
  if (!state.win || answer.error || stale(state, gen)) return 0;
  const head = answer.lines.find((l) => l.type === "newer");
  if (!head || head.path !== state.path || after !== state.win.end) return 0;
  const have = new Set(state.win.rows.map((r) => r.id));
  const add = answer.lines.filter((l) => l.type === "row" && !have.has(l.id)).map(fromLoomr);
  state.win.rows = state.win.rows.concat(add);
  state.win.end = Math.max(state.win.end, head.end);
  if (state.start !== null && state.win.end >= state.start) joinTail(state);
  join(state);
  return add.length;
}

function joinTail(state) {
  const w = state.win;
  const inTail = new Set(state.tail.map((r) => r.id));
  state.older = w.rows.filter((r) => !inTail.has(r.id));
  state.olderStart = w.start; state.first = w.first;
  state.win = null;
}

export function closeWindow(state) {
  if (!state.win) return false;
  state.win = null;
  join(state);
  return true;
}

export function applyFeed(state, answer) {
  if (answer.error) {
    const changed = !state.error || state.error.code !== answer.error.code;
    state.error = answer.error; state.loaded = true;
    if (answer.error.code === "protocol" || answer.error.code === "no-sidecar") { state.gen++; state.tail = []; dropOlder(state); state.win = null; join(state); state.cursor = null; }
    return changed ? 0 : -1;
  }
  const hadError = Boolean(state.error);
  state.error = null; state.loaded = true;
  let changedAt = -1, splice = null;
  const rows = [];
  for (const l of answer.lines) {
    if (l.type === "log") {
      const was = cursorV(state.cursor), now = cursorV(l.cursor);
      const renamed = was !== null && now !== null && was !== now;
      const rewritten = l.path === state.path && Number.isInteger(l.size) && Number.isInteger(state.size) && l.size < state.size;
            if (l.path !== state.path || renamed || rewritten) state.gen++;
      if (rewritten && state.win) { state.win = null; changedAt = 0; }
      if (l.path !== state.path || (l.start ?? null) !== state.start || renamed || rewritten) {
        if ((l.path !== state.path || renamed) && state.win) { state.win = null; changedAt = 0; }
        if (l.path !== state.path) { state.tail = []; changedAt = 0; }
        if (state.older.length && !state.win) changedAt = 0;
        dropOlder(state);
      }
      state.start = l.start ?? null;
      state.path = l.path ?? null; state.size = Number.isInteger(l.size) ? l.size : null; state.agent = l.agent ?? state.agent; state.cursor = l.cursor ?? null;
      if (l.model) state.model = l.model;
    } else if (l.type === "splice") splice = l;
    else if (l.type === "row") rows.push(fromLoomr(l));
  }
  if (splice) {
    const at = Math.max(0, Math.min(splice.at, state.tail.length));
    state.tail = state.tail.slice(0, at).concat(rows);
    const shown = state.older.length + at;
    if (!state.win) changedAt = changedAt === -1 ? shown : Math.min(changedAt, shown);
  }
  join(state);
  return hadError && changedAt === -1 ? 0 : changedAt;
}
