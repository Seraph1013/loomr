import { realpathSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";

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
  const out = [], escape = { ps: "\u0060", sh: "\\", cmd: "^" }[dialect];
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
        if (s[j] === escape && j + 1 < s.length && (dialect !== "sh" || '"\\$\u0060\n'.includes(s[j + 1]))) add(s[++j] === "$" ? LITERAL : s[j]);
        else if (s[j] === '"') { if (dialect === "ps" && s[j + 1] === '"') { add('"'); j++; } else break; }
        else if (s[j] === "$" && s[j + 1] === "(") { const k = inner(j + 2); out.push(...commandsIn(s.slice(j + 2, k - 1), dialect)); add("$()"); j = k - 1; }
        else add(s[j]);
      }
      i = j;
    } else if (c === escape) { if (i + 1 < s.length) add(s[++i] === "$" ? LITERAL : s[i]); }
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

export function windowsWrite(command, { dialect, cwd, home, env, isCode, inRepo, inTree }) {
  const vars = new Map();
  let hit = null;
  const lookup = (key, dir) => {
    const k = key.toLowerCase(), v = vars.get(k) ?? vars.get(k.replace(/^env:/, "")), own = k.replace(/^env:/, "");
    if (v !== undefined) return v;
    if (own === "home" || own === "userprofile") return home;
    if (own === "pwd") return dir;
    if (["tmpdir", "temp", "tmp"].includes(own)) return tmpdir();
    const e = Object.keys(env).find((n) => n.toLowerCase() === own);
    return e === undefined || env[e] === "" ? null : env[e];
  };
  const fill = (w, dir) => w.replace(/\$\{([\w:]+)\}|\$((?:env:)?\w+)(?![\w(])|%(\w+)%/gi, (all, a, b, c) => lookup(a ?? b ?? c, dir) ?? all);

  function run(text, kind, dir, depth) {
    if (depth > 6) return;
    const found = (what) => { hit ??= what; };
    const opaque = (what, at = dir) => { if (inRepo(at)) found({ opaque: what }); };
    const list = commandsIn(text, kind);
    const file = (raw, what) => {
      const w = fill(raw, dir);
      if (!w || /^(?:\$null|nul|\/dev\/.*|&\d|-)$/i.test(w)) return;
      if (!/\$/.test(w)) { const p = absolute(plain(w), dir, home); if (isCode(p)) found({ path: p }); return; }
      const left = w.replace(/\$(?:\{[^}]*\}|\(\)|[\w:]+(?:\.\w+)*)?/g, ""), ext = extname(left);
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
      if (CODE_RUNS.test(code)) for (const q of quoted) if (/\s/.test(q)) run(q, "sh", dir, depth + 1);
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
      for (const w of words.slice(0, at)) { const a = /^(\w+)=(.*)$/s.exec(w); if (a) vars.set(a[1].toLowerCase(), fill(a[2], dir)); }
      const prog = name(fill(words[at] ?? "", dir)), args = words.slice(at + 1), unix = kind === "sh" && !prog.includes("-");
      const what = prog, p = split(args, unix ? "sh" : kind === "cmd" ? "cmd" : "ps"), flags = args.filter((a) => a.startsWith("-"));
      if (/^(?:cd|chdir|set-location|sl|push-location|pushd)$/.test(prog)) { const to = fill(p.pos[0] ?? p.path[0] ?? "", dir); if (to && !/\$/.test(to)) dir = absolute(plain(to), dir, home); return; }
      if (prog === "git") return git(args);
      if (prog === "patch") { if (!flags.includes("--dry-run")) opaque("patch"); return; }
      if (prog === "tee" && unix) { for (const a of p.pos) file(a, what); return; }
      if (prog === "dd") { for (const a of args) if (a.startsWith("of=")) file(a.slice(3), what); return; }
      if (prog === "new-object") { if (/(?:streamwriter|filestream)$/i.test(args[0] ?? "")) for (const a of args.slice(1)) file(a, what); return; }
      if (prog === "xargs") { const i = args.findIndex((a) => !/^(?:-|\d+$|\{\}$)/.test(a)); if (i >= 0) command1([...args.slice(i), "$_"], c, fed); return; }
      if (prog === "find" && unix) {
        const x = args.findIndex((a) => /^-(?:exec|execdir|ok)$/.test(a));
        if (args.includes("-delete")) for (const a of args.slice(0, args.findIndex((b) => b.startsWith("-")))) tree(a, "find -delete");
        if (x >= 0) command1(args.slice(x + 1).filter((a) => a !== "+").map((a) => a.replaceAll("{}", "$_")), c, fed);
        return;
      }
      if (/^(?:start-process|saps|start)$/.test(prog)) return run(args.filter((a) => !a.startsWith("-")).map(plain).join(" "), kind, dir, depth + 1);
      if (prog === "wsl") return run(args.filter((a, i) => i || !/^(?:-e|--)$/.test(a)).map(plain).join(" "), "sh", dir, depth + 1);
      if (prog === "cmd") { const i = args.findIndex((a) => /^\/{1,2}[ck]$/i.test(a)); if (i >= 0) run(args.slice(i + 1).map(plain).join(" "), "cmd", dir, depth + 1); return; }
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
        const said = args.filter((a) => !/^-c/i.test(a)).map((a) => fill(a, dir)).join(" ");
        if (!said || /^\$/.test(said)) { if (type === "iex") opaque(prog + " of text the guard cannot see"); } else run(plain(said), kind, dir, depth + 1);
      } else if (type === "shell") {
        const i = args.findIndex((a) => /^-[a-z]*c$/.test(a));
        if (i >= 0) run(plain(fill(args[i + 1] ?? "", dir)), "sh", dir, depth + 1);
        else if (fed.length) for (const d of fed) run(d, "sh", dir, depth + 1);
        else if (c.piped && !p.pos.length) opaque("a script piped into " + prog);
      } else if (type === "ps") {
        const i = args.findIndex((a) => /^-(?:c|command|e|ec|enc\w*)$/i.test(a)), more = i < 0 ? [] : args.slice(i + 1);
        if (i >= 0 && /^-e/i.test(args[i])) {
          const code = fill(more[0] ?? "", dir), text = Buffer.from(code, "base64").toString("utf16le");
          if (/^[A-Za-z0-9+/=]+$/.test(code) && /^[\t\n\r -~\u00a0-\uffff]*$/.test(text)) run(text, "ps", dir, depth + 1); else opaque("an encoded command the guard cannot read");
        } else if (i >= 0 && more[0] !== "-") run(more.map(plain).join(" "), "ps", dir, depth + 1);
        else if (i < 0 && p.pos.length && !args.some((a) => /^-f(?:ile)?$/i.test(a)) && !/\.ps1$/i.test(p.pos[0])) run(p.pos.map(plain).join(" "), "ps", dir, depth + 1);
        else if (fed.length) for (const d of fed) run(d, "ps", dir, depth + 1);
        else if (c.piped && !p.pos.length) opaque("a script piped into " + prog);
      } else if (type === "code" && !/sed$/.test(prog)) {
        const i = args.findIndex((a) => /^(?:-[a-zA-Z]*[ceEpr]|--eval|--print)$/.test(a)), own = args.filter((a) => a !== "-");
        if (i >= 0) script(plain(args[i + 1] ?? ""), args.slice(i + 2).map(plain));
        else if (fed.length && !own.some((a) => !a.startsWith("-"))) for (const d of fed) script(d, []);
      }
    }

    list.forEach((c, i) => {
      for (const w of c.writes) file(w, "a redirect");
      const set = kind === "ps" ? /^\$(?:(?:script|global|local|private):)?((?:env:)?\w+)(\s*=\s*)?(.*)$/is.exec(c.words[0]?.includes("=") ? c.words[0] : c.words[1] === "=" ? c.words[0] + "=" + (c.words[2] ?? "") : "") : null;
      if (set?.[2]) {
        const at = c.words[0].includes("=") ? 1 : 3, value = fill(set[3], dir);
        if (c.words.length <= at && set[3] && !/\$/.test(value)) vars.set(set[1].toLowerCase(), value); else vars.delete(set[1].toLowerCase());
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
