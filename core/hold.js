export const HOLD_MS = 45_000;
export const held = (at, now, ms = HOLD_MS) => Boolean(at) && now - at < ms;
