import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { spawnExec } from "./runtime.js";
import { CONTRACT_PATH, contractCommand, parseContract } from "../core/contract.js";
import { quoted } from "../core/herd.js";

export async function loadContract(repoDir, { ref = "main", exec = spawnExec } = {}) {
  const no = (error, missing = false) => ({ ok: false, missing, error }), absent = () => no("missing " + CONTRACT_PATH + " \u2014 run loomr init", true);
  const git = (...args) => exec(["git", "-C", repoDir, ...args]);
  const find = async (rev) => { const r = await git("rev-parse", "--verify", "--quiet", "--end-of-options", rev); return r.code === 0 ? String(r.stdout).trim() : null; };
  try {
    const commit = (await find("refs/heads/" + ref + "^{commit}")) ?? (await find(ref + "^{commit}"));
    if (commit) {
      const blob = await find(commit + ":" + CONTRACT_PATH);
      if (!blob) return absent();
      const r = await git("cat-file", "blob", blob);
      return r.code === 0 ? parseContract(String(r.stdout)) : no("cannot read " + CONTRACT_PATH + " on " + ref);
    }
    const any = await git("rev-list", "--all", "-n", "1");
    if (any.code !== 0) return no("not a git repo: " + repoDir);
    if (String(any.stdout).trim()) return no("no branch " + ref + " in " + repoDir + " to read " + CONTRACT_PATH + " from");
    const path = join(repoDir, CONTRACT_PATH);
    return existsSync(path) ? parseContract(readFileSync(path, "utf8")) : absent();
  } catch (e) { return no("cannot read " + CONTRACT_PATH + ": " + String(e?.message ?? e)); }
}

const WIN = process.platform === "win32", PLAIN = /^(?!~)[A-Za-z0-9_\/.,:@%+=~-]+$/, PROGRAM = /^[A-Za-z0-9_][A-Za-z0-9_.+-]*$/, ONE_LINE = /^[\t\x20-\x7e]*$/, SHELLS = /^(?:ba|da|z)?sh(?:\.exe)?$/i;
export const SH_NOTE = "ran in sh, which on Windows reads a program's exit 256, 512 and so on as 0";
export function findSh() {
  if (!WIN) return "sh";
  const git = Bun.spawnSync(["git", "--exec-path"]).stdout.toString().trim();
  return Bun.which("sh") ?? [join(git, "../../../bin/sh.exe"), join(git, "../../../usr/bin/sh.exe")].find((p) => git && existsSync(p)) ?? null;
}
const SHELL_WORDS = new Set("alias bg break builtin case cd command continue coproc declare dirs disown do done echo elif else enable esac eval exec exit export false fc fg fi for function getopts hash help history if in jobs kill let local logout mapfile popd printf pushd pwd read readarray readonly return select set shift shopt source suspend test then time times trap true type typeset ulimit umask unalias unset until wait while".split(" "));
const runsAlone = (prog) => PROGRAM.test(prog) && !/\.sh$/i.test(prog) && !SHELL_WORDS.has(prog) && !SHELLS.test(prog) && Bun.which(prog);
export function contractSteps(check) {
  const steps = check.trim().split(/[ \t]+&&[ \t]+/).map((s) => s.split(/[ \t]+/));
  if (WIN && ONE_LINE.test(check.trim()) && steps.every((words) => words.every((w) => PLAIN.test(w)) && runsAlone(words[0]))) return { steps, note: null };
  return { steps: [[findSh(), "-c", check]], note: WIN ? SH_NOTE : null };
}
export async function verifyPlan({ dir, argv, exec, vars = {} }) {
  const read = await loadContract(dir, { exec });
  if (!read.ok) {
    const there = !read.missing && (await exec(["git", "-C", dir, "cat-file", "-e", "refs/heads/main:" + CONTRACT_PATH]).catch(() => null))?.code === 0;
    return there ? { error: read.error } : { basis: "own", steps: argv.length ? [argv] : [], check: null, note: null, vars: {} };
  }
  const check = read.contract.check.trim(), typed = argv.map(quoted).join(" "), same = !argv.length || typed === check || argv.join(" ") === check || (argv.length === 3 && SHELLS.test(argv[0]) && argv[1] === "-c" && argv[2].trim() === check);
  if (!same) return { basis: "reference", steps: [argv], check, note: null, vars: {} };
  const { steps, note } = contractSteps(check);
  return steps[0][0] === null ? { error: "its check needs sh, which Git for Windows brings, and there is none here" } : { basis: "contract", steps, check, note, vars };
}

export async function runContract(dir, command, vars, exec = spawnExec) {
  const r = await Promise.resolve().then(() => exec(contractCommand(dir, command, vars))).catch((e) => ({ code: 127, stdout: "", stderr: String(e?.message ?? e) }));
  if (r.code === 0) return { ok: true, note: null };
  const said = (String(r.stderr ?? "").trim() || String(r.stdout ?? "").trim()).replace(/\s+/g, " ");
  return { ok: false, note: said.length > 400 ? said.slice(0, 200) + " \u2026 " + said.slice(-200) : said || "exited " + r.code };
}

const MERGE = `git() { command git -c core.hooksPath=/dev/null -c core.fsmonitor=false "$@"; }; [ "$(git symbolic-ref --short HEAD)" = main ] || { echo 'main is not checked out' >&2; exit 1; }; git merge --no-edit "$LOOMR_HEAD" || { git merge --abort; exit 1; }`;
const NO_CHECK = "echo 'set the check command in " + CONTRACT_PATH + "' >&2; exit 1";
const GATES = ["scripts/harness.sh", "install.sh", "Makefile", "package.json", "bunfig.toml", "pyproject.toml", "pytest.ini", "setup.cfg", "tox.ini", "Cargo.toml", "go.mod", ".gitlab-ci.yml", ".github/workflows/", ".circleci/"];

function jsChecks(has, read) {
  let scripts = {};
  try { scripts = JSON.parse(read("package.json")).scripts ?? {}; } catch {}
  const [pm, install] = has("bun.lock") || has("bun.lockb") ? ["bun", "bun install --frozen-lockfile"] : has("pnpm-lock.yaml") ? ["pnpm", "pnpm install --frozen-lockfile"]
    : has("yarn.lock") ? ["yarn", "yarn install --frozen-lockfile"] : ["npm", has("package-lock.json") ? "npm ci" : null];
  const steps = ["check", "typecheck", "lint", "test"].filter((n) => scripts[n] && !/no test specified/.test(scripts[n])).map((n) => pm + " run " + n);
  if (!steps.length && pm === "bun") steps.push("bun test");
  return steps.length ? [install, ...steps].filter(Boolean) : [];
}

export function detectContract(repoDir) {
  const has = (p) => existsSync(join(repoDir, p)), read = (p) => { try { return readFileSync(join(repoDir, p), "utf8"); } catch { return ""; } };
  const critical = [...GATES.filter(has), CONTRACT_PATH], harness = read("scripts/harness.sh"), checks = [];
  const entry = harness && (statSync(join(repoDir, "scripts/harness.sh")).mode & 0o111 ? "./" : "bash ") + "scripts/harness.sh";
  if (/\bcheck\b/.test(harness)) checks.push(entry + " check");
  else {
    if (has("package.json")) checks.push(...jsChecks(has, read));
    if (["pyproject.toml", "pytest.ini", "setup.py", "setup.cfg", "tox.ini"].some(has)) checks.push(has("uv.lock") ? "uv run pytest" : has("poetry.lock") ? "poetry run pytest" : "python3 -m pytest");
    if (has("Cargo.toml")) checks.push("cargo test");
    if (has("go.mod")) checks.push("go vet ./...", "go test ./...");
    const target = /^(check|test)\s*:/m.exec(read("Makefile"))?.[1];
    if (!checks.length && target) checks.push("make " + target);
  }
  const ships = /\bship\b/.test(harness) && /--merge\b/.test(harness);
  return { version: 1, critical, check: checks.join(" && ") || NO_CHECK, deliver: ships ? entry + ' ship --merge "$LOOMR_BRANCH"' + (/--retire\b/.test(harness) ? " --retire" : "") : MERGE, probe: null };
}

export function initContract(repoDir, { force = false } = {}) {
  const path = join(resolve(repoDir), CONTRACT_PATH);
  if (existsSync(path) && !force) return { ok: false, error: path + " exists; --force overwrites it" };
  const contract = detectContract(repoDir);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(contract, null, 2) + "\n");
  return { ok: true, path, contract, unchecked: contract.check === NO_CHECK };
}
