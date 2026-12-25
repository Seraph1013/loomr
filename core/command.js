const SPACES = 12, INDENT = 40, EMPTY_LINES = 3;
const wide = (c) => /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{1f300}-\u{1faff}\u{20000}-\u{3fffd}]/u.test(c);

export function plainly(text, tr) {
  const lines = String(text ?? "").replace(/\r\n/g, "\n").split("\n").map((l) => (/^\s*$/.test(l) ? "" : l.replace(/[^\S\n]+/g, (run, at) => {
    const most = at === 0 ? INDENT : SPACES;
    return run.length > most ? tr("[{0} spaces]", run.length) : run.replace(/\t/g, "\u21e5   ");
  })));
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    let n = 0;
    while (i + n < lines.length && lines[i + n] === "") n++;
    if (n > EMPTY_LINES) { out.push(tr("[{0} empty lines]", n)); i += n - 1; } else out.push(lines[i]);
  }
  return out;
}
export function commandPages(text, { cols, rows }, tr) {
  const drawn = plainly(text, tr).flatMap((line) => {
    const parts = [];
    let part = "", w = 0;
    for (const c of line) { const n = wide(c) ? 2 : 1; if (w + n > cols) { parts.push(part); part = ""; w = 0; } part += c; w += n; }
    return [...parts, part];
  });
  const pages = [];
  for (let i = 0; i < drawn.length; i += rows) pages.push(drawn.slice(i, i + rows).join("\n"));
  return pages;
}
export const LINE_H = 20, CARD_TAKES = 328, CHOICE_TAKES = 288, CHOICE_H = 20;
export const roomFor = ({ w, h }, taken) => ({ cols: Math.max(20, Math.floor((Math.min(800, w - 32) - 52) / 7.8)), rows: Math.min(24, Math.max(3, Math.floor((h - taken) / LINE_H))) });

const CHOICE_MOST = 120;
export const choiceText = (label, command) => { const s = String(label ?? ""); const said = /`([^]*)`/.exec(s)?.[1], tight = (x) => String(x).replace(/\s+/g, ""); return said && command && s.length > CHOICE_MOST && tight(command).replace(/^\$/, "").startsWith(tight(said)) ? s.slice(0, CHOICE_MOST - 20) + "\u2026" + s.slice(-12) : s; };

export const PARAM_ROWS = 3, ROWS_WANTED = 6, PAGER_H = 32;
export const rowsOf = (lines, cols) => lines.reduce((n, l) => n + Math.max(1, Math.ceil([...l].reduce((w, c) => w + (wide(c) ? 2 : 1), 0) / cols)), 0);

const LABELS = {
  site: "Site it really opens (the address is written in an unusual way)",
  replace_all: "Replaces every match in the file", places: "Places it changes", run_in_background: "Runs in the background", dangerouslyDisableSandbox: "Runs outside the sandbox", timeout: "Time limit (ms)",
  offset: "From line", limit: "Lines", pages: "Pages", allow_large: "Reads a very large file", workdir: "Runs in the folder", sandbox_permissions: "Sandbox", prefix_rule: "Lasting rule the agent suggests", shell: "Shell it uses", login: "Login shell", tty: "Runs in a terminal of its own", justification: "Reason",
};
export const paramLines = (params, tr) => (params ?? []).map(([key, value]) => (value === "true" && LABELS[key] ? tr(LABELS[key]) : tr("{0}: {1}", LABELS[key] ? tr(LABELS[key]) : tr("Other setting {0}", key), key === "sandbox_permissions" && value === "require_escalated" ? tr("Runs outside the sandbox") : value)));
