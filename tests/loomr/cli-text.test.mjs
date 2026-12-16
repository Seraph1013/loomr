import { test } from "node:test";
import assert from "node:assert/strict";
import { uiCliText, sidecarText } from "../../mods/loomr/cli-text.js";
import { feedErrorText } from "../../mods/spec01-panel/panel.js";

test("uiCliText: known CLI/helper messages become Chinese; unknown details pass through", () => {
  assert.equal(uiCliText("The agent's terminal is gone."), "Agent 的终端已关闭。");
  assert.equal(uiCliText("no answer in time; the key may still arrive"), "没有及时收到响应；按键可能仍会送达。");
  assert.equal(uiCliText("terminal t7 runs no agent"), "终端 t7 没有运行 Agent。");
  assert.equal(uiCliText("The picture is no longer in the log."), "图片已不在日志中。");
  assert.equal(uiCliText("Not a full path."), "不是完整路径。");
  assert.equal(uiCliText("t1: open-check refused"), "t1: open-check refused", "runtime log detail is kept");
});

test("sidecarText: maps stable error codes to Chinese display copy and keeps Chinese messages", () => {
  assert.equal(sidecarText({ code: "not-agent", message: "t1 runs no agent" }), "终端 t1 没有运行 Agent。");
  assert.equal(sidecarText({ code: "no-terminal", message: "no terminal t9 in herdr-core" }), "herdr-core 中没有终端 t9。");
  assert.equal(sidecarText({ code: "no-core", message: "herdr-core is not running" }), "herdr-core 未运行。");
  assert.equal(sidecarText({ code: "remote-off", message: "Remote helpers are off in Loomr settings." }), "Loomr 不会在其他机器上运行辅助程序。要更改此设置，请打开 Loomr 设置 → 其他机器上的辅助程序：询问。");
  assert.equal(sidecarText({ code: "remote_failed", message: "远端已返回中文原因" }), "远端已返回中文原因");
  assert.equal(sidecarText({ code: "checksum", message: "The file is not the one you said yes to." }), "文件与确认时的不一致，已停止安装。");
  assert.equal(sidecarText({ code: "mystery", message: "something unexpected happened" }), "something unexpected happened");
});

test("feedErrorText: translates the refused send line and leaves other feed details alone", () => {
  assert.equal(feedErrorText("feed: send to hc t9 failed: no such terminal"), "无法向终端 t9 发送：没有这个终端。");
  assert.equal(feedErrorText("feed: read failed: permission denied"), "feed: read failed: permission denied");
  assert.equal(feedErrorText("exit 1"), "exit 1");
});
