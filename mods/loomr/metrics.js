import { CONTROL, SPACE, TYPE } from "./core/design.js";

export const ROW_PAD_Y = SPACE.s2;

export const BUBBLE_W = 0.78;
export const BUBBLE_PAD_X = SPACE.s4;
export const BUBBLE_PAD_Y = SPACE.s2;
export const bubbleWidth = (width) => Math.floor(width * BUBBLE_W);
export const bubbleTextWidth = (width) => bubbleWidth(width) - 2 * BUBBLE_PAD_X;
export const BUBBLE_GAP = SPACE.s1;
export const IMAGES_FS = TYPE.meta.size;
export const IMAGES_LINE_H = parseInt(TYPE.meta.line, 10);

export const PIC_H = 120;
export const PIC_W = 480;
export const PIC_FOLDED_H = 48;
export const PIC_GAP = SPACE.s2;
export const PIC_MAX = 8;
export const MORE_W = 56;
export const MORE_MIN_H = CONTROL.s;

export const CHIP_H = CONTROL.s;
export const CHIP_PAD_Y = SPACE.s2;
export const CHIP_ROW = CHIP_H + 2 * CHIP_PAD_Y;
export const CHIP_GAP = SPACE.s1;
export const OPEN_INDENT = SPACE.s3;
export const CALL_H = CONTROL.s;
export const CALLS_PAD = SPACE.s2;

export const SEP_H = CONTROL.m + SPACE.s2;
export const FOOTER_H = CONTROL.m;
export const STATUS_H = CONTROL.m;
export const CARD_ROW_H = CONTROL.m + SPACE.s3;
export const OTHER_H = CONTROL.m;

export const CODE_MARGIN = SPACE.s2;
export const CODE_PAD_X = SPACE.s4;
export const CODE_PAD_Y = SPACE.s3;
export const CODE_BOX = 2 * (CODE_MARGIN + CODE_PAD_Y);
export const TABLE_BOX = 2 * (CODE_MARGIN + 1);
export const CELL_PAD_X = SPACE.s3;
export const CELL_PAD_Y = SPACE.s2;
