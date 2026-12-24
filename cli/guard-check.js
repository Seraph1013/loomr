import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { homeOf } from "./db.js";
import { AGENT_HOOKS, HOOK_MATCHER, agentHookFiles, homeBin, hookCommand, isOurs, loomrExe, piExtension } from "./guard.js";

const AGAIN = ". Run loomr guard install, then start the lead again", PROBE = "loomr observe ok GUARD-CHECK", LIMIT_MS = 15_000;
const json = (path) => { try { return JSON.parse(readFileSync(path, "utf8")); } catch { return null; } };
const covers = (matcher, wanted) => matcher === undefined || matcher === "" || matcher === "*" || wanted.split("|").every((t) => matcher.split("|").includes(t));

function registered(hooks, wanted, path) {
  const list = Array.isArray(hooks?.PreToolUse) ? hooks.PreToolUse : [], at = list.findIndex((e) => e?.hooks?.some(isOurs));
  if (at < 0) return { why: "no loomr guard hook in " + path + AGAIN };
  if (!covers(list[at].matcher, wanted)) return { why: "the loomr guard hook in " + path + " does not cover every tool (" + wanted + ")" + AGAIN };
  const i = list[at].hooks.findIndex(isOurs);
  return { hook: list[at].hooks[i], at: at + ":" + i };
}

const FINDERS = {
  claude({ env, home, cwd }) {
    const own = join(env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "settings.json");
    for (const p of [own, join(cwd, ".claude/settings.json"), join(cwd, ".claude/settings.local.json")]) if (json(p)?.disableAllHooks === true) return { why: p + " sets disableAllHooks, so Claude Code runs no hook" };
    return registered(json(own)?.hooks, HOOK_MATCHER, own);
  },
  codex({ env, home }) {
    const dir = env.CODEX_HOME || join(home, ".codex"), path = join(dir, "hooks.json"), found = registered(json(path)?.hooks, AGENT_HOOKS.codex.matcher, path);
    if (found.why) return found;
    let config = {};
    try { config = Bun.TOML.parse(readFileSync(join(dir, "config.toml"), "utf8")); } catch {}
    const key = (p) => p.replaceAll("\\", "/").toLowerCase(), want = key(path + ":pre_tool_use:" + found.at);
    const trust = Object.entries(config.hooks?.state ?? {}).filter(([k]) => key(k) === want).map(([, v]) => v);
    if (!trust.some((v) => v?.trusted_hash && v.enabled !== false)) return { why: "Codex has not been told to trust the loomr guard hook in " + path + ": start codex once and accept it, or open /hooks" };
    return found;
  },
  agy({ env, home }) {
    const path = agentHookFiles(home, env).find((f) => f.agent === "agy")?.path ?? join(home, ".gemini/config/hooks.json"), set = json(path)?.[AGENT_HOOKS.agy.key];
    return set?.enabled === false ? { why: "the loomr guard hook in " + path + " is disabled" } : registered(set, AGENT_HOOKS.agy.matcher, path);
  },
  pi({ env, home }) {
    const path = agentHookFiles(home, env).find((f) => f.agent === "pi")?.path ?? join(home, ".pi/agent/extensions/loomr-guard.ts"), exe = loomrExe(home);
    let text = "";
    try { text = readFileSync(path, "utf8"); } catch {}
    if (text !== piExtension(homeBin(exe, home))) return { why: "no current loomr guard extension at " + path + AGAIN };
    return existsSync(exe) ? { argv: [exe, "guard", "--agent", "pi"], hook: { timeout: 5 } } : { why: exe + " is missing" };
  },
};
FINDERS.droid = ({ env, home }) => {
  const org = json(join(home, ".factory", "org-managed-settings.cache.json"))?.managedSettings, exe = loomrExe(home);
  if (org?.general?.allowManagedHooksOnly === true || org?.hooks?.hooksDisabled === true) return { why: "your Factory organization lets droid run its own hooks only, so the loomr guard would not run" };
  return existsSync(exe) ? { hook: { command: hookCommand(exe, "guard --agent droid") } } : { why: exe + " is missing" };
};
const input = (agent, session, cwd) => JSON.stringify(agent === "agy"
  ? { toolCall: { name: "run_command", args: { CommandLine: PROBE, Cwd: cwd } }, conversationId: session, rootConversationId: session, cwd }
  : { session_id: session, cwd, hook_event_name: "PreToolUse", tool_name: { claude: "PowerShell", codex: "Bash", pi: "bash", droid: "Execute" }[agent], tool_input: { command: PROBE } });
const denied = (agent, code, out) => { if (agent !== "agy") return code === 2; try { return JSON.parse(out).decision === "deny"; } catch { return false; } };

export async function leadGuardProblem({ agent, guard, cwd, env }) {
  if (!guard) return "nothing ties " + agent + " to this lead: start it inside an hc terminal, or resume it by its session id";
  const found = FINDERS[agent]({ env, home: homeOf(env), cwd });
  if (found.why) return found.why;
  const shell = agent === "claude" ? ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", found.hook.command + "; exit $LASTEXITCODE"] : ["cmd.exe", "/d", "/s", "/c", found.hook.command];
  const said = "the registered guard hook (" + (found.hook.command ?? found.argv.join(" ")) + ") ";
  let p, late = false;
  try { p = Bun.spawn(found.argv ?? shell, { cwd, env, stdin: new Blob([input(agent, guard.session, cwd)]), stdout: "pipe", stderr: "pipe", windowsHide: true, windowsVerbatimArguments: !found.argv && agent !== "claude" }); }
  catch (e) { return said + "does not start: " + e.message; }
  const timer = setTimeout(() => { late = true; p.kill(); }, LIMIT_MS), [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  clearTimeout(timer);
  if (late) return said + "did not answer in " + LIMIT_MS / 1000 + "s";
  return denied(agent, code, out) ? null : said + "let through a command a lead may never run (exit " + code + (err.trim() ? ": " + err.trim().split("\n")[0].slice(0, 200) : "") + ")" + AGAIN;
}
