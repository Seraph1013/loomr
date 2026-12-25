import { canvasOf } from "./core/design.js";
import * as kit from "gpui-kit";
import { PathBuilder } from "gpui-kit";
import { settings } from "herdr";
import * as base from "gpui-base";
import { dressed } from "./custom.js";
import { ROUNDS } from "./core/custom.js";

export const div = () => dressed(kit.div());
export const h_flex = () => dressed(base.h_flex());
export const v_flex = () => dressed(base.v_flex());
export const fixed = {
  div: () => dressed(kit.div(), ROUNDS),
  h_flex: () => dressed(base.h_flex(), ROUNDS),
  v_flex: () => dressed(base.v_flex(), ROUNDS),
};
export const host = canvasOf({ div: kit.div, path: PathBuilder, win: globalThis.window, zoom: () => Number(settings?.()?.zoom) || 1 });
