const WIDE = { "“": '"', "”": '"', "‘": '"', "’": '"', "，": ",", "：": ":", "｛": "{", "｝": "}", "【": "[", "】": "]", "［": "[", "］": "]" };

export class JsoncError extends Error {
  constructor(message, line, column) { super(message); this.line = line; this.column = column; }
}

export function parseJsonc(source) {
  const s = String(source ?? "");
  let i = s.charCodeAt(0) === 0xfeff ? 1 : 0;
  const fail = (why, at = i) => {
    const before = s.slice(0, at).split("\n");
    throw new JsoncError(why, before.length, before.at(-1).length + 1);
  };
  const wrong = (want) => {
    const c = s[i];
    if (c === undefined) fail(`文件在这里就结束了，还缺${want}`);
    if (WIDE[c]) fail(`这里用了中文标点 ${c}，要换成英文的 ${WIDE[c]}`);
    fail(`这里应该是${want}，现在是 ${c}`);
  };
  const skip = () => {
    for (;;) {
      while (i < s.length && /\s/.test(s[i])) i++;
      if (s.startsWith("//", i)) { const e = s.indexOf("\n", i); i = e < 0 ? s.length : e; }
      else if (s.startsWith("/*", i)) { const e = s.indexOf("*/", i + 2); if (e < 0) fail("这段 /* 注释没有用 */ 结束"); i = e + 2; }
      else return;
    }
  };
  const string = () => {
    const start = i++;
    while (i < s.length && s[i] !== '"') {
      if (s[i] === "\n") fail("这个文字没有用英文双引号 \" 结束", start);
      i += s[i] === "\\" ? 2 : 1;
    }
    if (i >= s.length) fail("这个文字没有用英文双引号 \" 结束", start);
    i++;
    try { return JSON.parse(s.slice(start, i)); }
    catch { fail("这段文字里的反斜杠写法不对，路径里的 \\ 要写成 \\\\ 或 /", start); }
  };
  const value = () => {
    skip();
    const start = i, c = s[i];
    if (c === '"') return { value: string(), start, end: i };
    if (c === "{") {
      i++;
      const members = [], out = Object.create(null);
      for (;;) {
        skip();
        if (s[i] === "}") { i++; return { value: out, members, start, end: i }; }
        if (s[i] !== '"') wrong("用英文双引号括起来的名字，或 }");
        const keyStart = i, key = string();
        if (key in out) fail(`「${key}」写了两遍，只留一个`, keyStart);
        skip();
        if (s[i] !== ":") wrong("英文冒号 :");
        i++;
        const node = value();
        out[key] = node.value; members.push({ key, keyStart, node });
        skip();
        if (s[i] === ",") i++;
        else if (s[i] !== "}") wrong("英文逗号 , 或 }");
      }
    }
    if (c === "[") {
      i++;
      const items = [];
      for (;;) {
        skip();
        if (s[i] === "]") { i++; return { value: items.map((x) => x.value), items, start, end: i }; }
        items.push(value());
        skip();
        if (s[i] === ",") i++;
        else if (s[i] !== "]") wrong("英文逗号 , 或 ]");
      }
    }
    const word = /^(?:true|false|null|-?\d+(?:\.\d+)?)(?![\w.#])/.exec(s.slice(i, i + 40))?.[0];
    if (word === undefined) wrong("一个值（文字要用英文双引号括起来，或写数字、true、false）");
    i += word.length;
    return { value: JSON.parse(word), start, end: i };
  };
  skip();
  if (i >= s.length) return { value: Object.create(null), members: [], start: 0, end: 0, blank: true };
  const root = value();
  skip();
  if (i < s.length) wrong("文件结尾");
  return root;
}

const show = (v, pad) => JSON.stringify(v, null, 2).replace(/\n/g, "\n" + pad);
const padAt = (s, at) => /^[ \t]*/.exec(s.slice(s.lastIndexOf("\n", at - 1) + 1))[0];

export function setIn(source, path, value) {
  const s = String(source ?? "");
  let node = parseJsonc(s);
  if (node.blank) return value === undefined ? s : (s.trim() ? s.replace(/\s*$/, "\n") : "") + show(path.reduceRight((v, k) => ({ [k]: v }), value), "") + "\n";
  for (let d = 0; ; d++) {
    if (!node.members) throw new Error("not an object: " + path.slice(0, d).join("."));
    const hit = node.members.find((m) => m.key === path[d]);
    if (hit && d < path.length - 1) { node = hit.node; continue; }
    if (hit && value !== undefined) return s.slice(0, hit.node.start) + show(value, padAt(s, hit.keyStart)) + s.slice(hit.node.end);
    if (value === undefined) return hit ? without(s, node, hit) : s;
    const fresh = path.slice(d + 1).reduceRight((v, k) => ({ [k]: v }), value), last = node.members.at(-1);
    const outer = padAt(s, node.start);
    if (!last) return s.slice(0, node.end - 1).replace(/\s*$/, "") + `\n${outer}  ${JSON.stringify(path[d])}: ${show(fresh, outer + "  ")}\n${outer}` + s.slice(node.end - 1);
    const pad = padAt(s, last.keyStart), text = `${JSON.stringify(path[d])}: ${show(fresh, pad)}`;
    const gap = /^(?:[ \t]|\/\*[^\n]*?\*\/)*(,)?(?:[ \t]|\/\*[^\n]*?\*\/)*(?:\/\/[^\n]*)?(?=\r?\n)/.exec(s.slice(last.node.end));
    const rest = s.slice(last.node.end);
    if (!gap) return s.slice(0, last.node.end) + (/^\s*,/.test(rest) ? rest.match(/^\s*,/)[0] + " " + text + rest.slice(rest.match(/^\s*,/)[0].length) : ", " + text + rest);
    return s.slice(0, last.node.end) + (gap[1] ? "" : ",") + gap[0] + `\n${pad}${text}` + rest.slice(gap[0].length);
  }
}

function without(s, node, hit) {
  const i = node.members.indexOf(hit), next = node.members[i + 1], prev = node.members[i - 1];
  if (next) return s.slice(0, hit.keyStart) + s.slice(next.keyStart);
  let end = hit.node.end;
  const comma = /^\s*,/.exec(s.slice(end));
  if (comma) end += comma[0].length;
  const start = s.slice(0, hit.keyStart).replace(/[ \t]*$/, "").replace(/\r?\n$/, "").length;
  return prev || start > node.start ? s.slice(0, Math.max(start, node.start + 1)) + s.slice(end) : s.slice(0, hit.keyStart) + s.slice(end);
}
