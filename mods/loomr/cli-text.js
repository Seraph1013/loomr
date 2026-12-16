// Human-readable Chinese for text the sidecar, CLI or helper sends to the mod. Protocol fields, error codes and
// machine-readable results stay as they are: only strings the mod puts in front of the user pass through here.
// Runtime stderr or log details that match no known message are returned unchanged (they are logs, not UI copy).

const EXACT = new Map([
  ["The agent's terminal is gone.", "Agent 的终端已关闭。"],
  ["Not sent.", "消息未发送。"],
  ["no answer in time; the key may still arrive", "没有及时收到响应；按键可能仍会送达。"],
  ["Another agent is in this pane now. Some keys may already be in: check the terminal.", "另一个 Agent 现在占用此窗格。部分按键可能已经输入，请检查终端。"],
  ["Some keys may already be in: check the terminal.", "部分按键可能已经输入，请检查终端。"],
  ["Another agent or conversation is in this pane now. Nothing was sent.", "另一个 Agent 或对话现在占用此窗格。未发送任何内容。"],
  ["Another agent is in this pane now. Nothing was sent.", "另一个 Agent 现在占用此窗格。未发送任何内容。"],
  ["The agent started a new conversation; the chat now shows it. Nothing was sent.", "Agent 已开始新对话，对话视图现在显示该对话。未发送任何内容。"],
  ["Flockbook cannot tell this agent from another program in this terminal, so it sends nothing. Use the terminal.", "Flockbook 无法区分此终端里的这个 Agent 和其他程序，因此没有发送。请在终端中操作。"],
  ["Another press was being handled at the same moment, so this one sent nothing. Press again.", "同一时间正在处理另一次按键，本次未发送。请再按一次。"],
  ["Press again.", "请再按一次。"],
  ["Review screen did not match; finish in the terminal.", "终端确认界面与预期不符，请在终端中完成。"],
  ["The terminal's review screen could not show which options were picked (an option with a comma or a ● or → mark, or two options alike). Answer in the terminal.", "终端确认界面无法显示所选的选项（选项含有逗号、● 或 → 标记，或有两个选项相同）。请在终端中回答。"],
  ["Your own answer has a comma, a ● or → mark, or is the same as an option, so the terminal's review screen could not show it. Change it, or answer in the terminal.", "你的自定义回答含有逗号、● 或 → 标记，或与某个选项相同，终端确认界面无法显示。请修改回答，或在终端中回答。"],
  ["This selection looks the same as another choice on the review screen. Change a selection, or answer in the terminal.", "当前选择与确认界面上的另一个选项看起来相同。请修改选择，或在终端中回答。"],
  ["The agent's box has text in it. Clear it in the terminal first. Nothing was sent.", "终端里 Agent 的输入框已有文字。请先在终端中清空。未发送任何内容。"],
  ["the approval on screen is not the one shown", "屏幕上的审批已变化。"],
  ["this approval was already answered; waiting for the agent to move on", "这个审批已经回答过，正在等待 Agent 继续。"],
  ["the approval could not be recorded", "无法记录这个审批。"],
  ["the question on screen is not the one shown", "屏幕上的问题已变化。"],
  ["the question is not pending", "这个问题已不再等待回答。"],
  ["herdr-core did not answer in time", "herdr-core 没有及时响应。"],
  ["herdr-core did not take the keys", "herdr-core 没有接收到按键。"],
  ["herdr-core did not take the text", "herdr-core 没有接收到文字。"],
  ["Another approval is in progress for this terminal. Try again.", "此终端有另一个审批正在处理，请重试。"],
  ["The file is not the one you said yes to.", "文件与确认时的不一致，已停止安装。"],
  ["herdr-core is not running", "herdr-core 未运行。"],
  ["herdr-core did not answer", "herdr-core 没有响应。"],
  ["the agent now writes another log", "Agent 现在会写入另一个日志。"],
  ["The picture is no longer in the log.", "图片已不在日志中。"],
  ["The picture is too large to show.", "图片过大，无法显示。"],
  ["The picture could not be read.", "无法读取图片。"],
  ["The picture could not be decoded.", "无法解码图片。"],
  ["The picture folder cannot be written.", "无法写入图片目录。"],
  ["The picture cannot be saved.", "无法保存图片。"],
  ["File not found.", "找不到文件。"],
  ["Not a full path.", "不是完整路径。"],
  ["Not a file.", "不是文件。"],
  ["Flockbook does not open this file.", "Flockbook 无法打开此文件。"],
  ["Flockbook does not open this kind of file.", "Flockbook 无法打开此类文件。"],
  ["Flockbook cannot install or remove its helper on another machine from this Windows build.", "Windows 版的 Flockbook 无法在其他机器上安装或移除辅助程序。"],
  ["Flockbook cannot run its helper on another machine from this Windows build.", "Windows 版的 Flockbook 无法在其他机器上运行辅助程序。"],
  ["Flockbook does not run its helper on other machines. To change it: Flockbook settings, Helper on other machines: Ask.", "Loomr 不会在其他机器上运行辅助程序。要更改此设置，请打开 Loomr 设置 → 其他机器上的辅助程序：询问。"],
]);

const RULES = [
  // Blocked answers and validation messages from the helper.
  [/^Option "(.+)" contains a comma that the terminal's question screen cannot show\.$/, "选项“$1”含有逗号，终端的问题界面无法显示。"],
  [/^Option "(.+)" contains a mark that the terminal's question screen cannot show\.$/, "选项“$1”含有标记 ●，终端的问题界面无法显示。"],
  [/^Option "(.+)" contains an arrow that the terminal's question screen cannot show\.$/, "选项“$1”含有箭头 →，终端的问题界面无法显示。"],
  [/^Two options are both named "(.+)"; the terminal's question screen cannot tell them apart\.$/, "有两个选项都叫“$1”，终端的问题界面无法区分。"],
  [/^Your own answer to question (\d+) contains a comma that the terminal's question screen cannot show\.$/, "第 $1 题的自定义回答含有逗号，终端的问题界面无法显示。"],
  [/^Your own answer to question (\d+) contains a mark that the terminal's question screen cannot show\.$/, "第 $1 题的自定义回答含有标记 ●，终端的问题界面无法显示。"],
  [/^Your own answer to question (\d+) contains an arrow that the terminal's question screen cannot show\.$/, "第 $1 题的自定义回答含有箭头 →，终端的问题界面无法显示。"],
  [/^Your own answer to question (\d+) has a line break that the terminal's question screen cannot show\.$/, "第 $1 题的自定义回答含有换行，终端的问题界面无法显示。"],
  [/^Your own answer to question (\d+) has a control character that the terminal's question screen cannot show\.$/, "第 $1 题的自定义回答含有控制字符，终端的问题界面无法显示。"],
  [/^question (\d+): option out of range$/, "第 $1 题：选项超出范围。"],
  [/^question (\d+): no answer$/, "第 $1 题：没有回答。"],
  [/^question (\d+): one choice only$/, "第 $1 题：只能选择一项。"],
  [/^question (\d+): line break in the text$/, "第 $1 题：文本里不能有换行。"],
  [/^(\d+) answers for (\d+) questions$/, "$1 个回答对应 $2 个问题。"],
  [/^The text does not name the file: (.+)$/, "消息里没有包含这个文件名：$1"],
  // Terminal and log errors from the sidecar / helper.
  [/^terminal (\S+) runs no agent\.?$/, "终端 $1 没有运行 Agent。"],
  [/^(\S+) runs no agent\.?$/, "终端 $1 没有运行 Agent。"],
  [/^no terminal (\S+) in herdr-core\.?$/, "herdr-core 中没有终端 $1。"],
  [/^not a terminal address: (.+)$/, "不是有效的终端地址：$1"],
  [/^cannot read the log: (.*)$/, "无法读取日志：$1"],
  [/^no such terminal:? ?(\S*)$/, "没有这个终端：$1"],
  // Usage errors that can reach the UI after a bad paste or stale menu item.
  [/^unknown command: (.+)$/, "未知命令：$1"],
  [/^missing command$/, "缺少命令。"],
  [/^([a-z][a-z-]+) needs (.+)$/, "$1 需要 $2"],
  // Error wrapping a failed CLI/helper step inside the web/panel feed.
  [/^feed: send to hc (\S+) failed: no such terminal\.?$/, "无法向终端 $1 发送：没有这个终端。"],
  [/^feed: send to hc (\S+) failed: (.+)$/, "无法向终端 $1 发送：$2"],
  // CLI message with leading program prefix and a known core message.
  [/^feed: (.+)$/, "$1"],
];

export function uiCliText(text) {
  if (typeof text !== "string" || !text.trim()) return text;
  const s = text.trim();
  if (EXACT.has(s)) return EXACT.get(s);
  for (const [re, to] of RULES) if (re.test(s)) return s.replace(re, to);
  return text;
}

// A sidecar error as text for the UI: stable Chinese copy for known codes, translated known messages, otherwise
// the helper's own message (a runtime log detail).
export function sidecarText(err) {
  if (!err) return "";
  const msg = String(err.message ?? err.error ?? err ?? "").trim();
  const code = typeof err === "object" ? String(err.code ?? "") : "";
  switch (code) {
    case "remote-off":
      return uiCliText(msg) && /[\u4e00-\u9fff]/.test(msg) ? msg : "Loomr 不会在其他机器上运行辅助程序。要更改此设置，请打开 Loomr 设置 → 其他机器上的辅助程序：询问。";
    case "remote_helper_unsupported": {
      const m = /^terminal (\S+) on other machines/.exec(msg);
      return uiCliText(msg) || (m ? `终端 ${m[1]} 所在的机器无法运行辅助程序。` : "Windows 版的 Flockbook 无法在其他机器上运行辅助程序。");
    }
    case "remote_helper_missing":
      return /[\u4e00-\u9fff]/.test(msg) ? msg : "那台机器上还没有 Flockbook 辅助程序。";
    case "remote_helper_outdated":
      return /[\u4e00-\u9fff]/.test(msg) ? msg : "那台机器上的辅助程序版本较旧。";
    case "checksum":
      return "文件与确认时的不一致，已停止安装。";
    case "remote_failed":
      return /[\u4e00-\u9fff]/.test(msg) ? msg : "另一台机器没有响应。";
    case "bad_terminal":
      return /^not a terminal address: (.+)$/.test(msg) ? uiCliText(msg) : (uiCliText(msg) && /[\u4e00-\u9fff]/.test(msg) ? msg : "无法识别这个终端地址。");
    case "not-agent": {
      const m = /^(?:terminal )?(\S+) runs no agent\.?$/.exec(msg);
      return m ? `终端 ${m[1]} 没有运行 Agent。` : "此终端没有运行 Agent。";
    }
    case "no-terminal":
      return /^no terminal /.test(msg) ? uiCliText(msg) : "此 Agent 的终端已关闭。";
    case "no-core":
      return /not running/i.test(msg) ? "herdr-core 未运行。" : "herdr-core 没有响应。";
    case "core":
      return /did not answer|no response/i.test(msg) ? "herdr-core 没有响应。" : "herdr-core 出错。";
    case "moved":
      return "Agent 现在会写入另一个日志。";
    case "read":
      return /^cannot read the log:/.test(msg) ? uiCliText(msg) : (uiCliText(msg) && /[\u4e00-\u9fff]/.test(msg) ? msg : "无法读取对话日志。");
    case "usage":
      return /[\u4e00-\u9fff]/.test(msg) ? msg : (uiCliText(msg) !== msg ? uiCliText(msg) : "请求参数无效。");
    default:
      return /[\u4e00-\u9fff]/.test(msg) ? msg : (uiCliText(msg) || "操作失败。");
  }
}
