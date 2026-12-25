import * as D from "./core/design.js";
import { RADIUS, SPACE } from "./core/design.js";
import { div, v_flex, h_flex, look } from "./ui.js";
import { tr } from "./core/i18n.js";

const LINES = 10, CHARS = 300;
const shasOf = (events) => [...new Set(events.map((e) => e.words?.sha256).filter(Boolean))];
const shown = (line) => line.replace(/\t/g, "    ");
export function saidHint(events) {
  const sent = events.some((e) => e.kind === "dispatch"), first = events.find((e) => e.kind === "intent");
  if (!sent || shasOf(events).length || first?.role === "human") return null;
  return events.some((e) => e.words?.none) ? "None of your words are attached: the Lead noted this task is its own idea." : "None of your words went with this task. What the worker got is the Lead's telling.";
}
function headOf(lines) {
  let n = 0, chars = 0;
  while (n < lines.length && n < LINES && (n === 0 || chars + lines[n].length <= CHARS)) chars += lines[n++].length;
  return n;
}

export class SaidBlock {
  constructor(panel) { this.panel = panel; this.kept = new Map(); }
  sync(cx) {
    const p = this.panel;
    for (const id of this.kept.keys()) if (!p.expanded.has(id)) this.kept.delete(id);
    for (const id of p.expanded) {
      const key = shasOf(p.events.get(id)?.events ?? []).join(), was = this.kept.get(id);
      if (!key || (was?.key === key && (was.list || was.busy))) continue;
      const mine = { key, list: null, busy: true, failed: false };
      this.kept.set(id, mine);
      cx.spawn(async (cx) => {
        try { const r = await p.feed(["words", id, "--json"]); if (r.code === 0) mine.list = JSON.parse(r.stdout); } catch {}
        mine.busy = false; mine.failed = !mine.list; cx.notify();
      });
    }
  }
  block(id, i, text) {
    const p = this.panel, c = look(), key = `w:${id}:${i}`, open = p.fullBodies.has(key), lines = text.replace(/\r?\n$/, "").split(/\r\n|\n/), n = headOf(lines), long = n < lines.length || lines[0].length > CHARS;
    const part = open || !long ? lines : lines.slice(0, n).map((l) => (l.length > CHARS ? l.slice(0, CHARS) + "…" : l));
    return v_flex().w_full().gap(SPACE.s1)
      .child(v_flex().id(`said-${id}-${i}`).w_full().px(SPACE.s3).py(SPACE.s2).rounded(RADIUS.m).bg(c.raised)
        .children(part.map((l) => (l ? D.words(div().w_full(), c).text_color(c.foreground).child(shown(l)) : D.words(div().h(SPACE.s4), c).child("")))))
      .when(long, (el) => el.child(h_flex().child(p.quiet(`said-more-${id}-${i}`, open ? tr("Show less") : tr("Show all of it"), (cx) => p.toggleSet(p.fullBodies, key, cx)))));
  }
  render(t, events) {
    const c = look(), hint = saidHint(events), it = this.kept.get(t.thread), small = (text) => D.small(div().w_full().whitespace_normal().px(SPACE.s2), c).child(text), box = v_flex().id("said-" + t.thread).w_full().gap(SPACE.s1);
    if (hint) return box.child(small(tr(hint)));
    if (!shasOf(events).length) return null;
    if (!it?.list) return box.child(small(it?.failed ? tr("Your words could not be read. They are still in the ledger.") : tr("Loading…")));
    const sent = events.findLastIndex((e) => e.kind === "dispatch"), went = (w) => events.findIndex((e) => e.id === w.event) <= sent;
    const part = (label, on) => { const some = it.list.map((w, i) => [w, i]).filter(([w]) => went(w) === on); return some.length ? [small(tr(label)), ...some.map(([w, i]) => this.block(t.thread, i, w.text))] : []; };
    return box.children([...part("Your words, handed to the worker exactly as you wrote them", true), ...part("Your words, not handed to a worker yet", false)]);
  }
}
