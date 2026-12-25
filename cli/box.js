import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync, writeSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, parse, relative, resolve } from "node:path";
import { Exit, DEFAULT_FILE } from "./ledger.js";
import { isPrivateClone, readOutboxMeta, scrubbedEnv } from "./confine.js";
import { capOf, claimWorker, ownDir, ownedBy, selfConfined, selfTest, startProcess } from "./winbox.js";
import { oneLine } from "../core/view.js";

const refuse = (path, why) => { throw new Error("refusing to change the ACL of " + path + ": " + why); };
const below = (dir, root) => { const r = relative(root, dir); return r !== "" && !isAbsolute(r) && r.split(/[\\/]/)[0] !== ".."; };
const same = (a, b) => relative(a, b) === "";
const real = (p) => { try { return realpathSync.native(p); } catch { return null; } };

export function grantable(path, env = process.env) {
  const abs = resolve(path), root = parse(abs).root;
  for (let p = abs; p !== root; p = dirname(p)) {
    const st = lstatSync(p, { throwIfNoEntry: false });
    if (!st) refuse(path, p + " does not exist");
    if (st.isSymbolicLink()) refuse(path, p + " is a link");
    if (!st.isDirectory()) refuse(path, p + " is not a directory");
  }
  if (abs.split(/[\\/]/).some((n) => n.toLowerCase() === "loomr-user")) refuse(path, "loomr-user holds the user's own Herdr settings and button commands");
  const dir = real(abs) ?? refuse(path, "its real path cannot be read"), ledger = real(dirname(resolve(env.FEED_FILE || DEFAULT_FILE))), temp = real(tmpdir());
  for (const [what, keep] of [["a drive root", parse(dir).root], ["the home folder", real(homedir())], ["the home folder", env.USERPROFILE && real(env.USERPROFILE)], ["the home folder", env.HOME && real(env.HOME)], ["the temp folder", temp], ["the ledger folder", ledger], ...[env.HOME, env.USERPROFILE, homedir()].filter(Boolean).map((h) => ["the Herdr config folder", real(join(h, ".config", "herdr-app"))]), ["the Herdr config folder", env.HERDR_APP_HOME ? real(env.HERDR_APP_HOME) : null], ["the Herdr config folder", env.APPDATA ? real(join(env.APPDATA, "herdr-app")) : null], ["the Windows folder", real(env.SystemRoot || "C:\\Windows")]])
    if (keep && (same(dir, keep) || below(keep, dir))) refuse(path, "it is " + what + ", or holds it");
  if (temp && below(dir, temp) && relative(temp, dir).startsWith("loomr-")) return dir;
  if (ledger && dirname(dirname(dir)) && same(dirname(dirname(dir)), ledger) && basename(dirname(dir)) === "outbox" && readOutboxMeta(dir)) return dir;
  if (ledger && below(dir, join(ledger, "workers"))) return dir;
  if (isPrivateClone(dir)) {
    const get = (key) => { const r = Bun.spawnSync(["git", "config", "--file", join(dir, ".git", "config"), "--get", key]); return r.exitCode === 0 ? String(r.stdout).trim() : ""; };
    const origin = get("remote.origin.url"), main = isAbsolute(origin) ? real(origin) : null;
    if (get("loomr.clone") === "true" && main && !same(main, dir) && same(dirname(main), dirname(dir)) && basename(dir).startsWith(basename(main) + "-")) return dir;
  }
  return refuse(path, "it is not a clone, temp folder, outbox or worker folder that loomr made");
}
function noHardLinks(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) noHardLinks(p);
    else if (e.isFile() && lstatSync(p).nlink > 1) refuse(p, "it is a hard link to a file that may live elsewhere");
  }
}
export function ownDirs(dirs, cap, env = process.env) {
  for (const path of dirs) {
    const dir = grantable(path, env);
    if (ownedBy(dir, cap)) continue;
    noHardLinks(dir);
    ownDir(dir, cap);
  }
}

const SESSION_ENV = /^(ORCA_|HC_|HERDR_|REX_|FEED_|LOOMR_OUTBOX$|CLAUDECODE$|CLAUDE_PID$|CLAUDE_EFFORT$|CLAUDE_AGENT_SDK_VERSION$|CLAUDE_CODE_(?!OAUTH_TOKEN$|USE_|MAX_|DISABLE_|SUBAGENT_MODEL$)|SSH_AUTH_SOCK$|WT_SESSION$)/i;
export function boxEnv(env, { engine = null } = {}) {
  const secrets = new Set(scrubbedEnv(engine));
  return Object.fromEntries(Object.entries(env).filter(([k]) => !SESSION_ENV.test(k) && !secrets.has(k.toUpperCase())));
}

function openssl(env) {
  const n = Number(env.GIT_CONFIG_COUNT) || 0;
  return { GIT_CONFIG_COUNT: String(n + 1), ["GIT_CONFIG_KEY_" + n]: "http.sslBackend", ["GIT_CONFIG_VALUE_" + n]: "openssl" };
}
const CLAUDE_KEYS = ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"], UNSUPPORTED = {
  codex: "it must write its own state folder, and its login lives in a file there", pi: "it must write its own state folder, which holds its login", droid: "it must write its own state folder, which holds its login" };
export function engineRefusal(engine) {
  return engine in UNSUPPORTED ? engine + " cannot run confined on Windows yet: " + UNSUPPORTED[engine] + ". Use agy or claude. Only the person at this computer may run it with no write protection: --no-sandbox, in a terminal of their own" : null;
}
export function engineBox(engine, argv, { env, home, cwd }) {
  const why = engineRefusal(engine);
  if (why) throw new Error(why);
  const [program, ...args] = argv, shell = { CLAUDE_CODE_USE_POWERSHELL_TOOL: "1" }, noBash = "--disallowedTools=Bash", own = { HOME: home, USERPROFILE: home }, user = env.USERPROFILE || homedir(), config = join(user, ".gitconfig");
  if (!env.GIT_CONFIG_GLOBAL && existsSync(config)) own.GIT_CONFIG_GLOBAL = config;
  if (engine === "agy") return { argv: [program, "--no-server", ...args], home, vars: own, notes: [],
    seed: { ".gemini/antigravity-cli/cache/onboarding.json": { consumerOnboardingComplete: true, enterpriseOnboardingComplete: false, onboardingComplete: true }, ".gemini/antigravity-cli/settings.json": { colorScheme: "dark" } } };
  if (engine !== "claude") return { argv, home: null, vars: {}, seed: {}, notes: [] };
  if (CLAUDE_KEYS.some((k) => env[k])) return { argv: [program, noBash, ...args], home, vars: { ...own, ...shell, CLAUDE_CONFIG_DIR: join(home, ".claude") }, notes: [],
    seed: { ".claude/.claude.json": { hasCompletedOnboarding: true, theme: "dark", projects: Object.fromEntries([cwd, cwd.replaceAll("\\", "/")].map((p) => [p, { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true }])) } } };
  return { argv: [program, "-p", "--dangerously-skip-permissions", "--strict-mcp-config", noBash, ...args], home: null, vars: shell, seed: {},
    notes: ["claude runs one -p turn on your own login, read only: it keeps no session and cannot store a refreshed login. Set CLAUDE_CODE_OAUTH_TOKEN (claude setup-token) to give each worker its own state."] };
}
export const stateDirOf = (engine, { env, home, cwd }) => (engine && home ? engineBox(engine, [engine], { env, home, cwd }).home : null);
function seedHome(home, seed) {
  for (const [rel, value] of Object.entries(seed)) { const path = join(home, rel); if (existsSync(path)) continue; mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, JSON.stringify(value, null, 2) + "\n"); }
}

export function programOf(argv, env) {
  const path = Object.entries(env).find(([k]) => k.toUpperCase() === "PATH")?.[1] ?? "", [name, ...args] = argv;
  const found = isAbsolute(name) ? (existsSync(name) ? name : null) : path.split(delimiter).filter((d) => isAbsolute(d)).flatMap((d) => [".exe", ".cmd", ".bat"].map((x) => join(d, /\.(exe|cmd|bat|com)$/i.test(name) ? name : name + x))).find(existsSync);
  if (!found) throw new Error(name + " is not found on PATH");
  if (!/\.(cmd|bat)$/i.test(found)) return [found, ...args];
  const script = /"%(?:~dp0|dp0%)\\?([^"%]+)"\s+%\*/.exec(readFileSync(found, "utf8"))?.[1], target = script && join(dirname(found), script), local = join(dirname(found), "node.exe");
  if (target && existsSync(target)) return [existsSync(local) ? local : programOf(["node.exe"], env)[0], target, ...args];
  if (args.some((a) => /[\r\n"%&|<>^]/.test(a))) throw new Error(found + " is a batch file, which cannot take an argument with a line break or a shell character");
  return [join(env.SystemRoot || "C:\\Windows", "System32", "cmd.exe"), "/d", "/s", "/c", ['"' + found + '"', ...args.map((a) => '"' + a + '"')].join(" ")];
}

const ONE = { "--ws": "ws", "--tmp": "tmp", "--outbox": "outbox", "--home": "home", "--engine": "engine", "--cwd": "cwd", "--ready": "ready" };
export function runConfined(args, { env = process.env } = {}) {
  const o = { off: false, set: {}, unset: [] }, usage = (m) => { throw new Exit(2, "confine: " + m); };
  if (process.platform !== "win32") usage("this is the Windows launcher; macOS and Linux use sandbox-exec and bwrap");
  let i = 0;
  for (; i < args.length && args[i] !== "--"; i++) {
    const a = args[i], v = args[i + 1];
    if (a === "--off") { o.off = true; continue; }
    if (v === undefined) usage(a + " needs a value");
    if (ONE[a]) o[ONE[a]] = v;
    else if (a === "--unset") o.unset.push(v);
    else if (a === "--set" && v.indexOf("=") > 0) o.set[v.slice(0, v.indexOf("="))] = v.slice(v.indexOf("=") + 1);
    else usage("unknown option " + a);
    i++;
  }
  const argv = args.slice(i + 1), cwd = resolve(o.cwd ?? o.ws ?? "."), feed = { ...env, ...o.set };
  if (!argv.length) usage("no command after --");
  for (const k of o.unset) for (const have of Object.keys(feed)) if (have.toUpperCase() === k.toUpperCase()) delete feed[have];
  const ownFirst = (vars) => { if (/loomr[^\\/]*\.exe$/i.test(process.execPath)) { const at = Object.keys(vars).find((k) => k.toUpperCase() === "PATH") ?? "PATH"; vars[at] = dirname(process.execPath) + delimiter + (vars[at] ?? ""); } return vars; };
  const tell = (said) => { if (o.ready) try { writeFileSync(o.ready + ".tmp", JSON.stringify(said)); renameSync(o.ready + ".tmp", o.ready); } catch {} }, onStart = () => tell({ ok: true });
  try {
    if (o.off) {
      writeSync(1, "\x1b[1;37;41m loomr: NOT CONFINED \x1b[0m this worker can change or delete any file you can, your main checkout and the ledger included (--no-sandbox).\n");
      const plain = ownFirst(Object.fromEntries(Object.entries(feed).filter(([k]) => !/^(ORCA_|CLAUDE_CODE_MESSAGING_)/i.test(k))));
      return startProcess({ argv: programOf(argv, plain), cwd, env: plain, mark: true, onStart });
    }
    if (selfConfined()) return startProcess({ argv: programOf(argv, feed), cwd, env: feed, onStart });
    if (!o.ws || !o.tmp) usage("--ws and --tmp are required");
    const cap = capOf(realpathSync.native(o.ws)), box = engineBox(o.engine ?? null, argv, { env: feed, home: o.home, cwd });
    if (o.outbox && !claimWorker(cap)) throw new Error("this worker is already running in " + realpathSync.native(o.ws) + ". Go to its terminal, or end it before you start it again");
    if (box.home) { mkdirSync(box.home, { recursive: true }); grantable(box.home, feed); seedHome(box.home, box.seed); }
    ownDirs([o.ws, o.tmp, o.outbox, box.home].filter(Boolean), cap, feed);
    selfTest(realpathSync.native(o.tmp), cap);
    for (const note of box.notes) console.error("loomr: " + note);
    const inner = { ...boxEnv(env, { engine: o.engine ?? null }), ...o.set, ...box.vars, ...openssl(feed), TEMP: o.tmp, TMP: o.tmp, TMPDIR: o.tmp, npm_config_cache: join(o.tmp, "npm-cache"), BUN_INSTALL_CACHE_DIR: join(o.tmp, "bun-cache"), PIP_CACHE_DIR: join(o.tmp, "pip-cache"), GOCACHE: join(o.tmp, "go-cache"), ...(o.outbox ? { LOOMR_OUTBOX: o.outbox } : {}) };
    for (const k of o.unset) delete inner[k];
    ownFirst(inner);
    return startProcess({ argv: programOf(box.argv, inner), cwd, env: inner, cap, onStart });
  } catch (e) { tell({ ok: false, why: oneLine(e.message) }); throw e instanceof Exit ? e : new Exit(126, "confine: nothing was started: " + oneLine(e.message)); }
}

export function checkBox({ dirs, engine = null, env = process.env }) {
  const why = engineRefusal(engine);
  if (why) throw new Error(why);
  ownDirs(dirs, capOf(realpathSync.native(dirs[0])), env);
}

export async function bundleMain(bundle, repoDir, exec, base = null) {
  const git = (...a) => exec(["git", "-C", repoDir, ...a]), known = Boolean(base) && (await git("merge-base", "--is-ancestor", base, "refs/heads/main")).code === 0;
  const parents = known ? (await git("rev-parse", base + "^@")).stdout.trim().split("\n").filter(Boolean).map((p) => "^" + p) : [];
  const r = await git("bundle", "create", "-q", bundle, "refs/heads/main", ...parents);
  if (r.code !== 0) throw new Error("cannot hand main to the worker: " + oneLine(r.stderr || r.stdout));
}
export const boxNote = ({ branch, bundle }) => "Commit your work on " + branch + ", in this clone; you run in a Windows write sandbox: only this clone, the temp folder and the outbox take writes. Git Bash cannot start here, so use PowerShell or cmd. git fetch, pull and push cannot reach the repo this was cloned from: loomr takes your commits over when you post evidence, and git pull --rebase \"" + bundle + "\" main brings its main in.";
