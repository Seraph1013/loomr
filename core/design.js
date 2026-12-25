export const CLEAR = "#00000000";
export const LIGHT = Object.freeze({
  background: "#ffffff", canvas: "#ffffff", chrome: "#fafafa", raised: "#f5f5f5", hover: "#f0f0f0", selected: "#ebebeb", border: "#e6e6e6", float: "#ffffff",
  foreground: "#1a1a1a", muted: "#525252", dim: "#6b6b6b", accent: "#1a1a1a", on_accent: "#ffffff", working: "#525252",
  done: "#137a51", blocked: "#cc2e44", on_blocked: "#ffffff", unverified: "#a06000", scrim: "#00000052",
});
export const DARK = Object.freeze({
  background: "#202020", canvas: "#202020", chrome: "#1a1a1a", raised: "#282828", hover: "#2e2e2e", selected: "#383838", border: "#363636", float: "#2a2a2a",
  foreground: "#ececec", muted: "#b8b8b8", dim: "#9a9a9a", accent: "#ececec", on_accent: "#1a1a1a", working: "#b8b8b8",
  done: "#3fb37f", blocked: "#ec5e70", on_blocked: "#1a1a1a", unverified: "#d99a3a", scrim: "#0000008f",
});
export const SHADOW = Object.freeze({ light: Object.freeze({ ring: "#0000000f", drop: "#0000001a", y: 8, blur: 24 }), dark: Object.freeze({ ring: "#ffffff14", drop: "#00000066", y: 8, blur: 24 }) });

export const GRID = 4;
export const SPACE = Object.freeze({ s1: 4, s2: 8, s3: 12, s4: 16, s6: 24, s8: 32 });
export const RADIUS = Object.freeze({ s: 4, m: 8, l: 12, xl: 16 });
export const CONTROL = Object.freeze({ s: 24, m: 32 });
export const ICON_SIZE = 16;

const step = (size, line) => Object.freeze({ size, line: `${line}px` });
export const TYPE = Object.freeze({ meta: step(12, 16), ui: step(13, 20), title: step(14, 20), chat: step(16, 28), page: step(20, 28), code: step(13, 20) });
export const FONT = Object.freeze({ ui: "Geist", cjk: "Microsoft YaHei UI", mono: "JetBrains Mono" });

export const MOTION = Object.freeze({
  enter: Object.freeze({ duration: 180, easing: "ease-out" }), leave: Object.freeze({ duration: 120, easing: "ease-in" }), fold: Object.freeze({ duration: 200, easing: "ease-in-out" }),
  spring: Object.freeze({ response: 320, damping: 0.82 }), rise: 4, spin: 900,
});

export const onGrid = (n, k) => (k === 1 || !Number.isFinite(n) || Math.abs(n) < GRID ? n : Math.sign(n) * Math.max(GRID, Math.round((Math.abs(n) * k) / GRID) * GRID));
export const innerRadius = (outer, inset, k = 1) => {
  const r = outer * k;
  if (k === 0) return 0;
  return inset >= r ? RADIUS.m : Math.max(RADIUS.s, r - inset);
};
