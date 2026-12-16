import { test, expect } from "bun:test";
import { uiText } from "../web/src/errtext.js";

test("web uiText: known server/helper errors show Chinese, unknown runtime detail stays", () => {
  expect(uiText("failed")).toBe("failed");
  expect(uiText("Another agent is in this pane now. Nothing was sent.")).toBe("另一个 Agent 现在占用此窗格。未发送任何内容。");
  expect(uiText("unknown or retired thread: B1")).toBe("未知或已退役的线程：B1");
  expect(uiText("no such terminal: t9")).toBe("没有这个终端：t9");
  expect(uiText("feed: send to hc t9 failed: no such terminal")).toBe("无法向终端 t9 发送：没有这个终端。");
  expect(uiText("claude exited 1 · stderr detail")).toBe("claude 已退出（退出码 1） · stderr detail");
  expect(uiText("flockbook-modfeed timed out after 15000ms")).toBe("Flockbook 辅助程序超时（15000 毫秒）。");
  expect(uiText("Executable not found in $PATH: claude")).toBe("在 PATH 中找不到可执行文件：claude");
  expect(uiText("Not a full path.")).toBe("不是完整路径。");
  expect(uiText("weird backend fault 42")).toBe("weird backend fault 42");
});
