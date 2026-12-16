// `loomr skills`: every local Skill (SKILL.md) from the project and user skill dirs, one JSON list.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { homeDir } from "./platform.js";

const PROJECT = [".agents/skills", ".claude/skills", ".gemini/skills"];
const USER = [".agents/skills", ".claude/skills", ".gemini/config/skills", ".gemini/antigravity-cli/skills", ".gemini/antigravity-cli/builtin/skills"];
const one = (s, n = 120) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1) + "…" : t; };
const unquote = (v) => /^(["']).*\1$/s.test(v) ? v.slice(1, -1).replace(/\\(["\\])/g, "$1") : v;

// name/description from the leading --- block. Handles quoted values, and > | block scalars with indented lines.
export function frontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text.replace(/^\uFEFF/, ""));
  const out = {};
  if (!m) return out;
  const lines = m[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = /^(name|description):\s*(.*)$/.exec(lines[i]);
    if (!kv) continue;
    let v = kv[2].trim();
    if (/^[>|][+-]?$/.test(v) || v === "") {
      const rest = [];
      while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1])) rest.push(lines[++i].trim());
      v = rest.join(" ");
    } else v = unquote(v);
    out[kv[1]] = v;
  }
  return out;
}

const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };   // statSync follows symlinks

// Project dirs first, then user dirs; the first name wins. Sorted by name.
export function scanSkills({ cwd = null, home, env = process.env } = {}) {
  const base = home || homeDir(env);
  const roots = [...(cwd ? PROJECT.map((d) => join(cwd, d)) : []), ...USER.map((d) => join(base, d))];
  const seen = new Map();
  for (const root of roots) {
    let names;
    try { names = readdirSync(root).sort(); } catch { continue; }
    for (const dir of names) {
      const base = join(root, dir);
      if (!isDir(base)) continue;
      let text;
      try { text = readFileSync(join(base, "SKILL.md"), "utf8"); } catch { continue; }
      const fm = frontmatter(text), name = one(fm.name) || dir;
      if (!seen.has(name)) seen.set(name, { name, description: one(fm.description), source: "skill" });
    }
  }
  return [...seen.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}
