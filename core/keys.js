export const LOOK_MS = 2000, CALM_MS = 10_000, BEAT_MS = 500;
export const AGAIN_MS = [100, 700, 1500, 3500, 7000];

export function keyKeeper({ look, now, watch = null, place = () => null }) {
  const sets = [], clocks = new WeakSet();
  let due = [], sign = null, looked = 0, beat = 0, watching = 0, at = place();
  const put = (cx, keys) => { try { const list = typeof keys === "function" ? keys() : keys; if (list.length) cx.bind_keys(list); } catch { } };
  const again = () => { const t = now(); due = AGAIN_MS.map((ms) => t + ms); };
  const tick = async (cx) => {
    const t = now();
    if (t - beat < BEAT_MS / 2) return;
    beat = t;
    if (due.length && t >= due[0]) { due = due.filter((x) => x > t); for (const keys of sets) put(cx, keys); }
    const here = place();
    if (here !== at) { at = here; looked = 0; }
    if (t - looked < (watching ? CALM_MS : LOOK_MS)) return;
    looked = t;
    const s = await look();
    if (s === null || s === undefined || s === sign) return;
    if (sign !== null) again();
    sign = s;
  };
  return {
    tick,
    watch(cx) {
      if (!watch) return;
      cx?.spawn?.(async () => {
        for (;;) {
          let paths = null;
          watching++;
          try { paths = await watch(); } catch { } finally { watching--; }
          if (!paths?.length) return;
          if (paths.some((p) => /[\\/]keys\.json$/i.test(String(p)))) { looked = 0; again(); }
        }
      });
    },
    bind(cx, keys) {
      if (typeof cx?.bind_keys !== "function") return;
      if (!sets.includes(keys)) { sets.push(keys); put(cx, keys); again(); }
      if (clocks.has(cx)) return;
      clocks.add(cx);
      cx.timer?.every?.(BEAT_MS, (cx) => tick(cx));
    },
  };
}

export function chordsOf(text, layout, command) {
  try {
    const doc = JSON.parse(text);
    return ["global", `layout:${layout}`].flatMap((s) => Object.entries(doc?.[s] ?? {}).filter(([, c]) => c === command).map(([k]) => k));
  } catch { return []; }
}
