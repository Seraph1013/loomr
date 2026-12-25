import { layout, props } from "herdr";
import { SKINS, inkOf } from "./skins.js";

export const INK = { ...SKINS.spec01 };
export let MONO = null;
export const wear = (mono) => { MONO = mono; };
export const skin = (ink, own = {}) => Object.assign(INK, { live: null, alert: null }, inkOf(layout(), props()?.skin, ink), Object.fromEntries(Object.entries(own).filter(([, v]) => v)));
export const softFill = () => (INK.surfaceSubtle === INK.chrome ? INK.surface : INK.surfaceSubtle);
