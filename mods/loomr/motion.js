import { div } from "gpui-kit";
import { MOTION } from "./core/design.js";

export class Appear {
  constructor() { this.ready = new Map(); this.pending = new Set(); }

  wrap(child, id, key, cx, lift = 0) {
    const ready = this.ready.get(id) === key;
    if (!ready && !this.pending.has(id)) {
      this.pending.add(id);
      const done = (cx2) => { this.pending.delete(id); this.ready.set(id, key); cx2?.notify?.(); };
      if (cx?.timer?.after) cx.timer.after(16, done); else done(null);
    }
    const el = div().id(id).w_full().relative().child(child);
    if (!ready) return el.opacity(0).top(lift);
    return el.opacity(1).top(0).transition("opacity", MOTION.enter).spring("top", MOTION.spring);
  }
}
