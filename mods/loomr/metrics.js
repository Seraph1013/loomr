import { SPACE } from "./core/design.js";

export const ROW_PAD_Y = SPACE.s2;

export const BUBBLE_W = 0.78;
export const BUBBLE_PAD_X = 14;
export const BUBBLE_PAD_Y = 10;
export const bubbleWidth = (width) => Math.floor(width * BUBBLE_W);
export const bubbleTextWidth = (width) => bubbleWidth(width) - 2 * BUBBLE_PAD_X;
export const BUBBLE_GAP = SPACE.s1;
export const IMAGES_FS = 11.5;
export const IMAGES_LINE_H = Math.ceil(IMAGES_FS * 1.618);

export const PIC_H = 120;
export const PIC_W = 480;
export const PIC_FOLDED_H = 48;
export const PIC_GAP = 6;
export const PIC_MAX = 8;
export const MORE_W = 56;
export const MORE_MIN_H = 24;

export const CHIP_H = 28;
export const CHIP_PAD_Y = 6;
export const CHIP_ROW = CHIP_H + 2 * CHIP_PAD_Y;
export const CHIP_GAP = SPACE.s1;
export const OPEN_INDENT = SPACE.s3;
export const CALL_H = 26;
export const CALLS_PAD = SPACE.s2;

export const SEP_H = 40;
export const FOOTER_H = 30;
export const STATUS_H = 34;
export const CARD_ROW_H = 44;
export const OTHER_H = 30;
