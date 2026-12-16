// Chinese display text for errors coming from the local server, the feed CLI or the chat/sidecar helpers.
// Protocol fields and response bodies stay untouched on the server; this only runs where the page puts text
// on screen. Unknown technical details (stderr tails, runtime logs) are left as they arrived.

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
  ["POST only", "只支持 POST 请求。"],
  ["content-type must be application/json", "请求格式必须是 JSON。"],
  ["cross-origin request refused", "已拒绝跨站请求。"],
  ["host not allowed", "不允许访问此地址。"],
  ["content-type must be image/png, image/jpeg, image/webp or image/gif", "图片仅支持 PNG、JPEG、WebP 或 GIF。"],
  ["not an uploaded picture", "不是已上传的图片。"],
  ["unknown picture", "未知图片。"],
  ["pic needs ?path= or ?t=", "图片请求缺少参数。"],
  ["body needs ?id=<event_id>", "请求缺少事件 id。"],
  ["not found", "接口不存在。"],
  ["agent must be a string", "Agent 参数无效。"],
  ["Failed to fetch", "网络请求失败。"],
  ["Load failed", "网络请求失败。"],
  ["NetworkError when attempting to fetch resource.", "网络请求失败。"],
  ["The operation was aborted.", "操作已取消。"],
  ["AbortError: The operation was aborted.", "操作已取消。"],
]);

const RULES = [
  // Feed CLI / reply errors.
  [/^feed: send to hc (\S+) failed: no such terminal\.?$/, "无法向终端 $1 发送：没有这个终端。"],
  [/^feed: send to hc (\S+) failed: (.+)$/, "无法向终端 $1 发送：$2"],
  [/^feed: (.+)$/, "$1"],
  [/^no such terminal:? ?(\S*)$/, "没有这个终端：$1"],
  [/^no terminal (\S+) in herdr-core\.?$/, "herdr-core 中没有终端 $1。"],
  [/^terminal (\S+) runs no agent\.?$/, "终端 $1 没有运行 Agent。"],
  [/^not a terminal address: (.+)$/, "不是有效的终端地址：$1"],
  [/^cannot read the log: (.*)$/, "无法读取日志：$1"],
  // Server API errors.
  [/^unknown repo: (.+)$/, "未知仓库：$1"],
  [/^unknown event: (.+)$/, "未知事件：$1"],
  [/^unknown or retired thread: (.+)$/, "未知或已退役的线程：$1"],
  [/^repo must match .*$/, "项目名无效。"],
  [/^chat needs JSON \{repo\} matching .*$/, "项目名无效。"],
  [/^reply needs JSON \{thread, text\} with non-empty strings$/, "回复需要线程和内容。"],
  [/^(send|ipc|reset) needs JSON \{repo, text\} with non-empty strings$/, "请输入消息内容。"],
  [/^picture over (\d+(?:\.\d+)?) MB$/, "图片超过 $1 MB。"],
  [/^terminal id must match .*$/, "终端 id 无效。"],
  [/^terminal must match .*$/, "终端参数无效。"],
  [/^send needs JSON \{id, text\} with a non-empty text$/, "请输入要发送到终端的内容。"],
  // Chat runtime failures shown in the note / SSE stream.
  [/^([a-z0-9_-]+) exited (\d+)(?:\s*·\s*(.*))?$/i, (m, who, code, detail) => `${who} 已退出（退出码 ${code}）${detail ? " · " + detail : ""}`],
  [/^([a-z0-9_-]+): not found$/i, "找不到可执行文件 $1。"],
  [/^Executable not found in \$PATH: (.+)$/, "在 PATH 中找不到可执行文件：$1"],
  [/^flockbook-modfeed timed out after (\d+)ms$/, "Flockbook 辅助程序超时（$1 毫秒）。"],
  // Helper messages shown by rich errors.
  [/^unknown command: (.+)$/, "未知命令：$1"],
  [/^([a-z][a-z-]+) needs (.+)$/, "$1 需要 $2"],
];

export function uiText(text) {
  if (typeof text !== "string" || !text.trim()) return text;
  const s = text.trim();
  if (EXACT.has(s)) return EXACT.get(s);
  for (const [re, to] of RULES) {
    if (!re.test(s)) continue;
    return typeof to === "function" ? s.replace(re, to) : s.replace(re, to);
  }
  return text;
}
