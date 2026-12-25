import { realpathSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import { approvesNow } from "../core/approval.js";

const LITERAL = "\u0001", DOC = /^\u0002(\d+)$/;
const plain = (w) => w.replaceAll(LITERAL, "$");

const fromShell = (p) => p.replace(/^[\\/]{2}[?.][\\/](UNC[\\/])?/i, (_, unc) => (unc ? "\\\\" : "")).replace(/^\/(?:cygdrive\/|mnt\/)?([a-z])(?=\/|$)/i, "$1:").replace(/^([a-z]:)$/i, "$1\\");
export const absolute = (p, cwd, home) => resolve(fromShell(cwd), /^~(?=[\\/]|$)/.test(p) ? home + p.slice(1) : fromShell(p));

export function spellings(path) {
  const parts = resolve(fromShell(path)).split("\\"), last = parts.length - 1;
  const abs = parts.map((s, i) => (i ? (i === last ? s.replace(/:.*$/, "") : s).replace(/[. ]+$/, "") || s : s)).join("\\"), tail = [];
  let real = abs;
  for (let dir = abs; ; tail.unshift(basename(dir)), dir = dirname(dir)) {
    try { real = join(realpathSync.native(dir), ...tail); break; } catch { if (dirname(dir) === dir) break; }
  }
  return [...new Set([abs.toLowerCase(), real.toLowerCase()])];
}
export const under = (path, dir) => path.startsWith(dir.endsWith("\\") ? dir : dir + "\\");

const HERE = /@(['"])[ \t]*\r?\n([\s\S]*?)\r?\n\1@/g, HEREDOC = /(?<!<)<<(?!<)-?[ \t]*(['"]?)(\w+)\1([^\n]*)\n([\s\S]*?)(?:\n[ \t]*\2(?=\n|$)|$)/g;

export function commandsIn(command, dialect) {
  const docs = [], hold = (body) => { docs.push(body); return " \u0002" + (docs.length - 1) + " "; };
  const s = command.replace(/\r\n/g, "\n").replace(HERE, (_, _q, body) => hold(body)).replace(HEREDOC, (_, _q, _w, rest, body) => hold(body) + rest).replace(dialect === "ps" ? /\u0060\n/g : /\\\n/g, " ");
  const out = [], escaper = { ps: "\u0060", sh: "\\", cmd: "^" }[dialect];
  let now = null, w = null, want = null, piped = false;
  const cur = () => (now ??= { words: [], writes: [], reads: [], docs: [], piped });
  const add = (t) => { w = (w ?? "") + t; };
  const end = () => {
    if (w === null) return;
    const doc = DOC.exec(w);
    if (doc) cur().docs.push(docs[doc[1]]);
    else if (want) cur()[want].push(w); else cur().words.push(w);
    w = null; want = null;
  };
  const split = (pipe = false) => { end(); want = null; if (now) out.push(now); now = null; piped = pipe; };
  const inner = (from) => { let depth = 1, j = from; for (; j < s.length && depth; j++) depth += s[j] === "(" ? 1 : s[j] === ")" ? -1 : 0; return j; };
  const ticks = (from) => { const to = s.indexOf("\u0060", from + 1), end = to < 0 ? s.length : to; out.push(...commandsIn(s.slice(from + 1, end), dialect)); add("$()"); return end; };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "'" && dialect !== "cmd") {
      let j = i + 1, t = "";
      for (; j < s.length; j++) { if (s[j] !== "'") t += s[j]; else if (dialect === "ps" && s[j + 1] === "'") { t += "'"; j++; } else break; }
      add(t.replaceAll("$", LITERAL)); i = j;
    } else if (c === '"') {
      add("");
      let j = i + 1;
      for (; j < s.length; j++) {
        if (s[j] === escaper && j + 1 < s.length && (dialect !== "sh" || '"\\$\u0060\n'.includes(s[j + 1]))) add(s[++j] === "$" ? LITERAL : s[j]);
        else if (s[j] === '"') { if (dialect === "ps" && s[j + 1] === '"') { add('"'); j++; } else break; }
        else if (s[j] === "\u0060" && dialect === "sh") j = ticks(j);
        else if (s[j] === "$" && s[j + 1] === "(") { const k = inner(j + 2); out.push(...commandsIn(s.slice(j + 2, k - 1), dialect)); add("$()"); j = k - 1; }
        else add(s[j]);
      }
      i = j;
    } else if (c === "\u0060" && dialect === "sh") i = ticks(i);
    else if (c === escaper) { if (i + 1 < s.length) add(s[++i] === "$" ? LITERAL : s[i]); }
    else if (c === "#" && w === null && dialect !== "cmd") { const j = s.indexOf("\n", i); i = (j < 0 ? s.length : j) - 1; }
    else if (c === "$" && s[i + 1] === "(") { const k = inner(i + 2); out.push(...commandsIn(s.slice(i + 2, k - 1), dialect)); add("$()"); i = k - 1; }
    else if (c === "$" && s[i + 1] === "{") { const j = s.indexOf("}", i); add(s.slice(i, j < 0 ? s.length : j + 1)); i = j < 0 ? s.length : j; }
    else if (/\s/.test(c)) { if (c === "\n") split(); else end(); }
    else if (c === ">" || (c === "&" && s[i + 1] === ">")) {
      if (w !== null && /^(?:\d|\*)$/.test(w)) w = null; else end();
      while (/[>|]/.test(s[i + 1] ?? "")) i++;
      if (s[i + 1] === "&") { i++; while (/[\d-]/.test(s[i + 1] ?? "")) i++; } else { cur(); want = "writes"; }
    } else if (c === "<") { end(); while (s[i + 1] === "<") i++; if (s[i + 1] !== "(") { cur(); want = "reads"; } }
    else if (c === "|") { const or = s[i + 1] === "|"; if (or) i++; split(!or); }
    else if (";&()".includes(c) || (dialect === "ps" && "{}".includes(c))) split(piped && !now && w === null);
    else add(c);
  }
  split();
  return out;
}

const PREFIX = /^(?:sudo|env|command|exec|nohup|time|if|then|do|else|elif|while|until|try|finally|!|\{|\}|\[?\w+=.*)$/;
const name = (w) => basename(plain(w ?? "").replaceAll("\\", "/")).toLowerCase().replace(/\.(?:exe|cmd|bat|com)$/, "");
export const LOOMR_NAMES = new Set(["loomr", "loom", "feed"]);
const start = (words, from = 0) => {
  let at = from;
  while (at < words.length && PREFIX.test(words[at])) at++;
  const cut = LOOMR_NAMES.has(name(words[at])) && words[at + 1] === "verify" ? words.indexOf("--", at) : -1;
  return cut < 0 ? at : start(words, cut + 1);
};
export const leadingWords = (command, dialect) => commandsIn(command, dialect).map(({ words }) => {
  const at = start(words), prog = name(words[at]);
  return words.slice(at).map((w, i) => (i === 0 && (LOOMR_NAMES.has(prog) || prog === "hc") ? prog : w.startsWith("$") ? null : plain(w)));
}).filter((w) => w.length);

const KIND = Object.fromEntries(Object.entries({
  write: "set-content sc add-content ac out-file clear-content clc new-item ni tee-object export-csv epcsv",
  remove: "remove-item ri rm del erase rd rmdir unlink shred truncate", move: "move-item mi mv move rename-item rni ren rename",
  copy: "copy-item cpi cp copy xcopy robocopy install ln rsync", shell: "sh bash zsh dash ksh", ps: "powershell pwsh",
  code: "sed gsed python python3 py pypy pypy3 node bun deno ruby perl php", iex: "iex invoke-expression", eval: "eval",
}).flatMap(([k, v]) => v.split(" ").map((n) => [n, k])));
const PARAMS = { path: "path", literalpath: "path", lp: "path", pspath: "path", filepath: "path", destinationpath: "dest", outfile: "out", destination: "dest", newname: "dest", name: "name", force: null, recurse: null, value: "skip", itemtype: "skip", type: "skip", encoding: "skip", filter: "skip", include: "skip", exclude: "skip", stream: "skip", width: "skip", inputobject: "skip", erroraction: "skip", ea: "skip", delimiter: "skip", variable: "skip" };
function split(args, dialect) {
  const r = { pos: [], path: [], dest: [], name: [], skip: [], out: [] };
  for (let i = 0; i < args.length; i++) {
    const a = args[i], p = dialect === "ps" ? /^-([a-z]+)(?::(.*))?$/i.exec(a) : null;
    if (p) {
      const key = Object.keys(PARAMS).find((k) => k.startsWith(p[1].toLowerCase()) && (p[1].length > 1 || k === "force")), to = key && PARAMS[key];
      if (to) r[to].push(...(p[2] || args[++i] || "").split(","));
    } else if (dialect === "sh" && /^(?:-t|--target-directory)$/.test(a)) r.dest.push(args[++i] ?? "");
    else if (dialect === "sh" ? !a.startsWith("-") : !/^(?:-|\/[a-z?]{1,4}(?::.*)?$)/i.test(a)) r.pos.push(...(dialect === "ps" ? a.split(",").filter(Boolean) : [a]));
  }
  return r;
}

const CODE_WRITES = /\b(?:write|append|copy|unlink|rename|truncate|rm|rmdir|cp|symlink)\w*Sync\b|\b(?:writeFile|appendFile|copyFile|createWriteStream|write_text|write_bytes|copyfile|copytree|rmtree|file_put_contents)\b|\bBun\.write\b|\bshutil\.(?:copy|move)|\bos\.(?:remove|rename|replace|unlink|truncate)\b|\bopen\s*\([^)]*,\s*(?:mode\s*=\s*)?["'][^"']*[wax+]|\bFile\.(?:write|open|delete|rename)\b|\.unlink\(/;
const CODE_RUNS = /\b(?:system|popen|subprocess|execSync|spawnSync|exec|spawn|Popen|check_call)\b/;
const IO_CALL = /^\[(?:system\.)?io\.(?:file|directory|fileinfo|filestream|streamwriter)\]::(\w+)$/i, IO_WRITES = /^(?:write|append|create|delete|move|copy|replace|openwrite|open$|new$)/i;
const GENERATED = /[\\/](?:node_modules|dist|build|out|coverage|target|tmp|temp|logs|\.cache|\.venv|__pycache__|\.pytest_cache|\.next)(?:[\\/]|$)/i;
const isDir = (p) => statSync(p, { throwIfNoEntry: false })?.isDirectory() ?? false;

const SET_UNSEEN = {
  ps: [/\$(?:(?:script|global|local|private):)?((?:env:)?\w+)\s*(?:[-+*\/%]|\?\?)=/gi, /\$(\w+)\s+in\b/gi, /\]\s*\$(\w+)\s*=/gi, /((?:\$\w+\s*,\s*)+\$\w+)\s*=/g, /(?:\bfunction\s+[\w:-]+|\bfilter\s+[\w:-]+|\bparam)\s*\(([^)]*)\)/gi,
    /\s-(?:ov|outv\w*|pv|pipelinev\w*|ev|errorv\w*|wv|warningv\w*|iv|informationv\w*|variable|sessionv\w*)[\s:]+(['"]?\+?\w+)/gi, /\b(?:set-variable|new-variable|sv|nv|set)\s([^;|\n]*)/gi],
  sh: [/\b(?:for|select)\s+(\w+)/g, /\b(?:read|mapfile|readarray|getopts|let|unset)\b([^;|&\n]*)/g, /\bprintf\s+-v\s+(\w+)/g, /\b(\w+)(?:\+=|=\()/g, /\$\{(\w+):?=/g, /\(\(([^)]*)\)\)/g],
  cmd: [],
};
const unseen = (text, kind) => new Set(SET_UNSEEN[kind].flatMap((re) => [...text.matchAll(re)]).flatMap((m) => m[1].match(/(?:env:)?\w+/gi) ?? []).map((n) => (kind === "ps" ? n.toLowerCase() : n)));
const OWN = { sh: /^(?:_|\d+|REPLY|MAPFILE|OLDPWD|RANDOM|SRANDOM|SECONDS|LINENO|PPID|BASHPID|BASH\w*|UID|EUID|OPTARG|OPTIND|PIPESTATUS|FUNCNAME|DIRSTACK|HISTCMD)$/ };
const VAR = { ps: /\$\{([\w:]+)\}|\$((?:env:)?\w+)(?![\w(])/gi, sh: /\$\{(\w+)\}|\$(\w+)(?![\w(])/g, cmd: /%(\w+)%/g };
const scopeOf = () => ({ local: new Map(), env: new Map(), lost: new Set() });

export function windowsWrite(command, { dialect, cwd, home, env, isCode, inRepo, inTree }) {
  let hit = null;
  const set = (scope, kind, key, value) => {
    const inEnv = kind === "ps" && /^env:/i.test(key), k = key.replace(/^env:/i, "");
    if (!inEnv) scope.local.set(kind === "ps" ? k.toLowerCase() : k, value);
    if (inEnv || kind === "sh") scope.env.set(k, value);
  };
  const fromEnv = (scope, own, exact, dir) => {
    const same = exact ? (n) => n === own || (own === own.toUpperCase() && n.toUpperCase() === own) : (n) => n.toLowerCase() === own.toLowerCase(), k = exact ? own : own.toUpperCase();
    const over = [...scope.env.keys()].findLast(same);
    if (over !== undefined) return scope.env.get(over);
    if (k === "HOME" || k === "USERPROFILE") return home;
    if (k === "PWD" && exact) return dir;
    if (["TMPDIR", "TEMP", "TMP"].includes(k)) return tmpdir();
    return env[Object.keys(env).find((n) => same(n) && env[n])] ?? null;
  };
  const lookup = (key, dir, kind, scope) => {
    if (kind === "cmd") return key.toLowerCase() === "cd" ? dir : fromEnv(scope, key, false, dir);
    if (scope.lost.has(kind === "ps" ? key.toLowerCase() : key)) return null;
    if (kind === "sh") return OWN.sh.test(key) ? null : scope.local.get(key) ?? fromEnv(scope, key, true, dir);
    if (/^env:/i.test(key)) return fromEnv(scope, key.slice(4), false, dir);
    return scope.local.get(key.toLowerCase()) ?? { home, pwd: dir }[key.toLowerCase()] ?? null;
  };
  function run(text, kind, dir, depth, scope = scopeOf()) {
    if (depth > 6) return;
    for (const n of unseen(text, kind)) scope.lost.add(n);
    const fill = (w, at) => { const t = w.replace(VAR[kind], (all, a, b) => lookup(a ?? b, at, kind, scope) ?? all); return kind === "cmd" ? t.replace(/%%?~?\w+|!\w+!/g, "$_") : t; };
    const inner = (to) => ({ local: new Map(kind === "sh" && to === "sh" ? scope.local : []), env: new Map(scope.env), lost: new Set(kind === "sh" && to === "sh" ? scope.lost : []) });
    const nest = (code, to) => run(code, to, dir, depth + 1, inner(to)), said = (words) => words.map((w) => plain(fill(w, dir))).join(" ");
    const found = (what) => { hit ??= what; };
    const opaque = (what, at = dir) => { if (inRepo(at)) found({ opaque: what }); };
    const list = commandsIn(text, kind);
    const file = (raw, what) => {
      const w = fill(raw, dir);
      if (!w || /^(?:\$null|nul|\/dev\/.*|&\d|-)$/i.test(w)) return;
      if (!/\$/.test(w)) { const p = absolute(plain(w), dir, home); if (isCode(p)) found({ path: p }); return; }
      const left = w.replace(kind === "ps" ? /\$(?:\{[^}]*\}|\(\)|[\w:]+(?:\.\w+)*)?/g : /\$(?:\{[^}]*\}|\(\)|\w+)?/g, ""), ext = extname(left);
      if (!ext || isCode(absolute("x" + ext, dir, home))) opaque(what);
    };
    const tree = (raw, what) => {
      file(raw, what);
      const w = plain(fill(raw, dir));
      if (/\$/.test(w)) return;
      const p = absolute(w.replace(/[\\/]?\*+$/, "") || ".", dir, home);
      if (isDir(p) && inTree(p, GENERATED)) found({ path: p });
    };
    const into = (dest, sources, what) => {
      const p = absolute(plain(fill(dest, dir)), dir, home);
      if (/\$/.test(fill(dest, dir)) || !(isDir(p) || /[\\/]$/.test(dest))) return file(dest, what);
      for (const s of sources) {
        const from = plain(fill(s, dir)), full = absolute(from, dir, home);
        if (isDir(full) && inTree(p, GENERATED)) found({ path: p });
        else file(join(p, basename(from.replaceAll("\\", "/"))).replaceAll("$", LITERAL), what);
      }
    };

    function git(args) {
      let at = dir, i = 0;
      for (; i < args.length && args[i].startsWith("-"); i++) if (/^(?:-C|-c|--git-dir|--work-tree)$/.test(args[i])) { if (args[i] === "-C") at = absolute(plain(fill(args[i + 1] ?? ".", dir)), at, home); i++; }
      const sub = args[i], rest = args.slice(i + 1), cut = rest.indexOf("--"), has = (re) => rest.some((a) => re.test(a));
      const named = cut < 0 ? rest.filter((a) => !a.startsWith("-")) : rest.slice(cut + 1), here = dir;
      const each = (paths) => { dir = at; for (const p of paths) tree(p, "git " + sub); dir = here; };
      if (sub === "apply" && !(has(/^--(?:check|stat|numstat|summary)$/) && !has(/^--apply$/))) opaque("git apply", at);
      else if (sub === "am" && !has(/^--(?:abort|quit|show-current-patch)/)) opaque("git am", at);
      else if (sub === "checkout" && !(cut < 0 && has(/^(?:-b|-B|--orphan)$/))) each(named);
      else if (sub === "restore" && (!has(/^(?:-S|--staged)$/) || has(/^(?:-W|--worktree)$/))) each(named);
      else if ((sub === "rm" || sub === "mv") && !has(/^(?:-n|--dry-run)$/)) each(named);
    }

    function script(code, args) {
      const quoted = [...code.matchAll(/(["'\u0060])((?:\\.|(?!\1)[^\\])*)\1/g)].map((m) => m[2].replace(/\\(.)/g, (_, c) => (c === "n" ? "\n" : c)));
      if (CODE_RUNS.test(code)) for (const q of quoted) if (/\s/.test(q)) nest(q, "sh");
      if (!CODE_WRITES.test(code)) return;
      const literals = [...quoted, ...args].map((q) => q.replaceAll("$", LITERAL));
      for (const q of literals) if (!/[\n;(]/.test(q)) file(q, "an inline script");
      if (!literals.some((q) => /\.\w{1,6}$/.test(q))) opaque("an inline script that writes a file it does not name");
    }

    const leaf = (url) => basename(plain(fill(url, dir)).replace(/[?#].*$/, "").replace(/\/+$/, ""));
    function download(prog, args, p) {
      if (prog === "start-bitstransfer" && !p.dest.length) p.dest.push(...p.pos.slice(1, 2));
      if (p.out.length || p.dest.length) { for (const f of p.out) file(f, prog); if (p.dest.length) into(p.dest[0], [leaf(p.pos[0] ?? "")], prog); return; }
      if (!/^(?:curl|wget)$/.test(prog)) return;
      const wget = prog === "wget", urls = args.filter((a) => /^[a-z]+:\/\//i.test(a));
      let to = null, at = ".", own = wget && !args.some((a) => /^(?:--spider|-V|--version|-h|--help)$/.test(a));
      args.forEach((a, i) => {
        const long = /^--(output|output-document|output-dir|directory-prefix)(?:=(.*))?$/.exec(a), short = (wget ? /^-[a-zA-Z]*?([OP])(.*)$/ : /^-[a-zA-Z#]*?(o)(.*)$/).exec(a);
        const key = long?.[1] ?? { o: "output", O: "output-document", P: "directory-prefix" }[short?.[1]], value = long ? long[2] ?? args[i + 1] : short?.[2] || args[i + 1];
        if (key && a[0] === "-") { if (/^output(?:-document)?$/.test(key)) to = value ?? ""; else at = value ?? "."; }
        else if (!wget && /^(?:-[a-zA-Z#]*O[a-zA-Z]*|--remote-name(?:-all)?)$/.test(a)) own = true;
      });
      const beside = plain(fill(at, dir));
      if (to !== null) file(at === "." ? to : join(beside, plain(fill(to, dir))).replaceAll("$", LITERAL), prog);
      else if (own) for (const u of urls) file(join(beside, leaf(u)).replaceAll("$", LITERAL), prog);
    }
    function unpack(prog, args, p) {
      let to = null;
      if (prog === "expand-archive") to = p.dest[0] ?? p.pos[p.path.length ? 0 : 1] ?? ".";
      else if (prog === "unzip") { if (!args.some((a) => /^-[a-zA-Z]*[lptvzZ]/.test(a))) to = args[args.indexOf("-d") + 1 || args.length] ?? "."; }
      else if (/tar$/.test(prog)) {
        const pull = args.some((a, i) => /^--(?:extract|get)$/.test(a) || (/^-?[a-zA-Z]*x[a-zA-Z]*$/.test(a) && (i === 0 || a[0] === "-"))), at = args.findIndex((a) => /^(?:-C|--directory)$/.test(a));
        if (pull && !args.some((a) => /^(?:-[a-zA-Z]*O[a-zA-Z]*|--to-stdout)$/.test(a))) to = args.find((a) => a.startsWith("--directory="))?.slice(12) ?? (at < 0 ? "." : args[at + 1] ?? ".");
      } else if (/^[ex]$/.test(args[0] ?? "") && !args.includes("-so")) to = args.find((a) => /^-o./.test(a))?.slice(2) ?? ".";
      if (to === null) return;
      const w = fill(to, dir), full = absolute(plain(w), dir, home);
      if (/\$/.test(w)) opaque(prog + " into a folder it does not name");
      else if (inTree(full, GENERATED)) found({ opaque: prog + " into " + full });
    }

    function command1(words, c, fed) {
      const at = start(words);
      for (const w of words.slice(0, at)) { const a = /^(\w+)=(.*)$/s.exec(w); if (a) set(scope, "sh", a[1], fill(a[2], dir)); }
      const prog = name(fill(words[at] ?? "", dir)), args = words.slice(at + 1), unix = kind === "sh" && !prog.includes("-");
      const what = prog, p = split(args, unix ? "sh" : kind === "cmd" ? "cmd" : "ps"), flags = args.filter((a) => a.startsWith("-"));
      if (/^(?:cd|chdir|set-location|sl|push-location|pushd)$/.test(prog)) { const to = fill(p.pos[0] ?? p.path[0] ?? "", dir); if (to && !/\$/.test(to)) dir = absolute(plain(to), dir, home); return; }
      if (unix && /^(?:export|declare|typeset|local|readonly)$/.test(prog)) { for (const w of args) { const a = /^(\w+)=(.*)$/s.exec(w); if (a) set(scope, "sh", a[1], fill(a[2], dir)); } return; }
      if (prog === "git") return git(args);
      if (prog === "patch") { if (!flags.includes("--dry-run")) opaque("patch"); return; }
      if (prog === "tee" && unix) { for (const a of p.pos) file(a, what); return; }
      if (prog === "dd") { for (const a of args) if (a.startsWith("of=")) file(a.slice(3), what); return; }
      if (prog === "new-object") { if (/(?:streamwriter|filestream)$/i.test(args[0] ?? "")) for (const a of args.slice(1)) file(a, what); return; }
      if (prog === "xargs") { const i = args.findIndex((a, at) => !/^(?:-|\d+$|\{\}$)/.test(a) && !/^-[adEILnPs]$/.test(args[at - 1] ?? "")); if (i >= 0) command1([...args.slice(i), "$_"], c, fed); return; }
      if (prog === "find" && unix) {
        const x = args.findIndex((a) => /^-(?:exec|execdir|ok)$/.test(a));
        if (args.includes("-delete")) for (const a of args.slice(0, args.findIndex((b) => b.startsWith("-")))) tree(a, "find -delete");
        if (x >= 0) command1(args.slice(x + 1).filter((a) => a !== "+").map((a) => a.replaceAll("{}", "$_")), c, fed);
        return;
      }
      if (/^(?:start-process|saps|start)$/.test(prog)) return nest(said(args.filter((a) => !a.startsWith("-"))), kind);
      if (prog === "wsl") return nest(said(args.filter((a, i) => i || !/^(?:-e|--)$/.test(a))), "sh");
      if (prog === "cmd") { const i = args.findIndex((a) => /^\/{1,2}[ck]$/i.test(a)); if (i >= 0) nest(said(args.slice(i + 1)), "cmd"); return; }
      if (/^(?:curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod|start-bitstransfer)$/.test(prog)) return download(prog, args, p);
      if (/^(?:tar|bsdtar|unzip|7z|7za|7zz|expand-archive)$/.test(prog)) return unpack(prog, args, p);
      if (/^(?:ed|ex|vi|vim|nvim)$/.test(prog)) { if (!flags.includes("-R")) for (const f of p.pos) file(f, what); return; }
      if (prog === "sponge" || prog === "sort") { args.forEach((a, i) => { const o = prog === "sponge" ? !a.startsWith("-") && a : /^--output=(.+)|^-o(.+)/.exec(a)?.slice(1).find(Boolean) ?? (/^(?:-o|--output)$/.test(a) && args[i + 1]); if (o) file(o, what); }); return; }
      const type = KIND[prog === "tee" ? "tee-object" : prog];
      if (type === "write" || prog === "tee") {
        const to = p.path.length ? p.path : p.pos.slice(0, 1);
        if (p.name.length) for (const n of p.name) file(join(plain(fill(to[0] ?? ".", dir)), plain(n)), what);
        else for (const t of to) file(t, what);
        if (!to.length && !p.name.length && /^(?:out-file|set-content|add-content|clear-content)$/.test(prog)) opaque(prog);
      } else if (type === "remove") {
        const gone = [...p.path, ...p.pos];
        for (const g of prog === "truncate" ? gone.slice(-1) : gone) tree(g, what);
        if (!gone.length && c.piped) opaque(prog);
      } else if (type === "move" || type === "copy") {
        if (prog === "robocopy") return p.pos[1] && tree(p.pos[1], what);
        const all = [...p.path, ...p.pos], to = p.dest.length ? p.dest[0] : all.length > 1 ? all.pop() : null;
        if (type === "move") for (const s of all) tree(s, what);
        if (to !== null) into(to, all, what);
      } else if (/^(?:sed|gsed|perl|ruby)$/.test(prog) && args.some((a) => /^-[a-zA-Z]*i/.test(a))) for (const a of p.pos.slice(args.some((x) => /^-\w*e$/.test(x)) ? 0 : 1)) file(a, what);
      else if (type === "iex" || type === "eval") {
        const code = args.filter((a) => !/^-c/i.test(a)).map((a) => fill(a, dir)).join(" ");
        if (!code || /^\$/.test(code)) { if (type === "iex") opaque(prog + " of text the guard cannot see"); } else run(plain(code), kind, dir, depth + 1, scope);
      } else if (type === "shell") {
        const i = args.findIndex((a) => /^-[a-z]*c$/.test(a));
        if (i >= 0) nest(said([args[i + 1] ?? ""]), "sh");
        else if (fed.length) for (const d of fed) nest(d, "sh");
        else if (c.piped && !p.pos.length) opaque("a script piped into " + prog);
      } else if (type === "ps") {
        const i = args.findIndex((a) => /^-(?:c|command|e|ec|enc\w*)$/i.test(a)), more = i < 0 ? [] : args.slice(i + 1);
        if (i >= 0 && /^-e/i.test(args[i])) {
          const code = fill(more[0] ?? "", dir), text = Buffer.from(code, "base64").toString("utf16le");
          if (/^[A-Za-z0-9+/=]+$/.test(code) && /^[\t\n\r -~\u00a0-\uffff]*$/.test(text)) nest(text, "ps"); else opaque("an encoded command the guard cannot read");
        } else if (i >= 0 && more[0] !== "-") nest(said(more), "ps");
        else if (i < 0 && p.pos.length && !args.some((a) => /^-f(?:ile)?$/i.test(a)) && !/\.ps1$/i.test(p.pos[0])) nest(said(p.pos), "ps");
        else if (fed.length) for (const d of fed) nest(d, "ps");
        else if (c.piped && !p.pos.length) opaque("a script piped into " + prog);
      } else if (type === "code" && !/sed$/.test(prog)) {
        const i = args.findIndex((a) => /^(?:-[a-zA-Z]*[ceEpr]|--eval|--print)$/.test(a)), own = args.filter((a) => a !== "-");
        if (i >= 0) script(plain(args[i + 1] ?? ""), args.slice(i + 2).map(plain));
        else if (fed.length && !own.some((a) => !a.startsWith("-"))) for (const d of fed) script(d, []);
      }
    }

    list.forEach((c, i) => {
      for (const w of c.writes) file(w, "a redirect");
      const to = kind === "ps" ? /^\$(?:(?:script|global|local|private):)?((?:env:)?\w+)(\s*=\s*)?(.*)$/is.exec(c.words[0]?.includes("=") ? c.words[0] : c.words[1] === "=" ? c.words[0] + "=" + (c.words[2] ?? "") : "") : null;
      if (to?.[2]) {
        const at = c.words[0].includes("=") ? 1 : 3, value = fill(to[3], dir);
        set(scope, "ps", to[1], c.words.length <= at && to[3] && !/\$/.test(value) ? value : null);
        if (c.words.length > at || (at === 3 && c.words.length === 3)) command1(c.words.slice(at === 3 ? 2 : 1), c, c.docs);
        return;
      }
      const io = IO_CALL.exec(c.words.at(-1) ?? "");
      if (io && IO_WRITES.test(io[1])) {
        const given = (list[i + 1]?.words ?? []).join(" ").split(/\s*,\s*/);
        for (const g of given.slice(0, /^(?:move|copy|replace)/i.test(io[1]) ? 2 : 1)) if (!/^copy/i.test(io[1]) || g !== given[0]) file(g, "[IO]::" + io[1]);
      }
      if (c.words.length) command1(c.words, c, [...c.docs, ...(c.piped ? list[i - 1]?.docs ?? [] : [])]);
    });
  }
  run(command, dialect, cwd, 0);
  return hit;
}

const OURS = /(?:^|[\\/])(?:(?:loomr|loom|feed)(?:\.exe)?|main\.js|feed\.js)$/i, RUNS = /(?:^|[\\/])(?:(?:ba|z|da)?sh|pwsh|powershell|cmd|wsl|python[\d.]*|py|node|bun|perl|ruby|eval|iex|invoke-expression|start-process|saps|start|hc|xargs)(?:\.exe)?$/i;
const TAKES = new Set(["--kind", "--role", "--for-event", "--for-head", "--idempotency-key", "--rethink", "--blocked-kind", "--head", "--option", "--recommend", "--cmd", "--exit", "--summary", "--dead-end", "--url"]);
const NAMES = /\$(?:\{(?:env:)?(\w+)\}|(?:env:|script:|global:)?(\w+))/gi;
const answersYes = (args) => {
  let role = null, approve = false;
  const said = [];
  for (let i = 0, rest = false; i < args.length; i++) {
    const a = args[i], cut = a.indexOf("=");
    if (rest || !a.startsWith("--")) said.push(a);
    else if (a === "--") rest = true;
    else if (/^--approve$/i.test(a)) approve = true;
    else if (/^--role=/.test(a)) role = a.slice(cut + 1);
    else if (TAKES.has(a)) { i++; if (a === "--role") role = args[i] ?? null; }
  }
  const unknown = (v) => v !== null && v.includes("$");
  return (role?.toLowerCase() === "human" || unknown(role)) && (approve || args.some((a) => /^\$|^@/.test(a) && a !== role) && /approve|\u6279\u51c6/i.test(args.join(" ")) || approvesNow({ body: said.slice(1).join(" ") }));
};
const setsLimit = (args) => { const said = args.filter((a, i) => !a.startsWith("--") && !/^--(?:dir|until|repo|drop)$/.test(args[i - 1] ?? "")); return /^(?:add|drop)$/i.test(said[0] ?? "") || /^[$@]/.test(said[0] ?? ""); };
export const approvesForUser = (command, dialect = "sh") => actsForUser(command, dialect, "reply", answersYes);
export const limitsForUser = (command, dialect = "sh") => actsForUser(command, dialect, "limit", setsLimit);
function resolved(command, dialect) {
  const vars = new Map(), put = (w) => plain(w.replace(NAMES, (all, a, b) => vars.get((a ?? b).toLowerCase()) ?? all)), out = [];
  for (const c of commandsIn(command, dialect)) {
    const w = c.words.map(put), set = /^\$?(?:env:)?(\w+)=(.*)$/is.exec(w.join(" ").replace(/^(\$(?:env:)?\w+)\s*=\s*/, "$1=").replace(/'?\s*\+\s*'?/g, ""));
    if (set && (c.words[0].startsWith("$") || c.words.length === 1)) vars.set(set[1].toLowerCase(), set[2]);
    else out.push({ ...c, w });
  }
  return { cmds: out, put };
}
const nestedDialect = (w, dialect) => (/(?:^|[\\/])(?:pwsh|powershell)(?:\.exe)?$|^(?:iex|invoke-expression)$/i.test(w.find((y) => RUNS.test(y))) ? "ps" : dialect);
const HERDR = /(?:^|[\\/])herdr-app(?:\.exe)?$/i, MOST_NESTED = 4;
const jsonOr = (text) => { for (const t of [text, text.replaceAll('\\"', '"')]) try { return JSON.parse(t); } catch {} return undefined; };
const wordsIn = (text) => text.replace(/^[\s[]+|[\s\]]+$/g, "").split(",").map((x) => x.trim().replace(/^[\\"']+|[\\"']+$/g, "")).filter(Boolean);
const typed = (argv) => "& " + argv.map((a) => "'" + String(a).replaceAll("'", "''") + "'").join(" ");
function handedOver(value) {
  if (Array.isArray(value)) return value.length && value.every((x) => typeof x === "string") ? [typed(value)] : value.flatMap(handedOver);
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([k, v]) => (typeof v !== "string" ? handedOver(v) : k === "task" ? [v] : k === "argv" ? [typed(wordsIn(v))] : /^\s*[[{]/.test(v) ? handedOver(jsonOr(v)) : []));
}
export function herdrRuns(command, dialect = "sh", depth = 0) {
  if (depth > MOST_NESTED || !/herdr-app/i.test(command)) return [];
  const { cmds, put } = resolved(command, dialect), all = cmds.flatMap((c) => [...c.w, ...c.docs.map(put)]);
  return cmds.flatMap(({ w, docs, piped }) => {
    const nested = w.some((x) => RUNS.test(x)) ? [...w, ...docs].filter((x) => /herdr-app/i.test(x) && /\s/.test(x)).flatMap((x) => herdrRuns(x, nestedDialect(w, dialect), depth + 1)) : [];
    const flat = w.flatMap((x) => (/^do\b.*[\s,]/.test(x) ? x.split(/[\s,]+/) : [x])), at = flat.findIndex((x) => HERDR.test(x)), go = at < 0 ? -1 : flat.findIndex((x, i) => i > at && /^do,?$/.test(x));
    if (go < 0) return nested;
    const args = w.slice(Math.max(0, w.findIndex((x) => HERDR.test(x)) + 1)), out = [];
    args.forEach((x, i) => {
      if (/^do[\s,]/.test(x) && /[[{]/.test(x)) { const j = x.slice(x.search(/[[{]/)); out.push(...handedOver(jsonOr(j) ?? { argv: j })); return; }
      const [, key, own] = /^-{0,2}(argv|task)(?:=([^]*))?$/i.exec(x) ?? [], given = own ?? (key ? args[i + 1] : null);
      if (key && given != null) { const v = /argv/i.test(key) ? jsonOr(given) ?? given : null; out.push(...(v === null ? [given] : handedOver({ argv: v }))); }
      else if (/^\s*[[{]/.test(x)) out.push(...handedOver(jsonOr(x) ?? { argv: x }));
    });
    for (const d of piped ? all : docs) if (/^\s*[[{]/.test(d)) out.push(...handedOver(jsonOr(d) ?? { argv: d }));
    return [...nested, ...out];
  });
}
function actsForUser(command, dialect, verb, acts, depth = 0) {
  if (depth > MOST_NESTED) return false;
  const { cmds, put } = resolved(command, dialect);
  for (const { words, docs, piped, w } of cmds) {
    const starts = w.some((x) => /^(?:start-process|saps|start)$/i.test(x)), flat = starts ? w.filter((x) => !/^-[a-z]+$/i.test(x)).flatMap((x) => x.split(/[\s,]+/)) : w.flatMap((x, i) => (/^\$/.test(words[i]) && /\s/.test(x) ? x.split(/\s+/) : [x]));
    for (let i = 0; i < flat.length - 1; i++) if (flat[i + 1].toLowerCase() === verb && (OURS.test(flat[i]) || flat[i].startsWith("$")) && acts(flat.slice(i + 2))) return true;
    if (verb === "reply" && /\/api\/reply\b/.test(w.join(" ") + docs.join(" ")) && /\bapprove\b/i.test(w.join(" ") + docs.join(" "))) return true;
    const runs = w.some((x) => RUNS.test(x));
    if (runs && [...w.filter((x) => /\s/.test(x)), ...docs].some((x) => actsForUser(x, nestedDialect(w, dialect), verb, acts, depth + 1))) return true;
    if (runs && piped && cmds.some((c) => [...c.words, ...c.docs].map(put).some((x) => /\s/.test(x) && actsForUser(x, dialect, verb, acts, depth + 1)))) return true;
  }
  return false;
}
