export const HOLD_MS = 45_000;
export const held = (at, ms = HOLD_MS) => Boolean(at) && Date.now() - at < ms;
