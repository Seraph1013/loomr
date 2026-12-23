import * as kit from "gpui-kit";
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
