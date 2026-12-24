import { basename } from "node:path";
import { statSync } from "node:fs";
import { droidModelProblem, onPath, resolveAgent } from "./config.js";
import { modelOwner } from "../core/models.js";
import { otherOrchs } from "./orch.js";
import { setRole } from "./guard.js";

export async function leadCheck({ flags, cwd, env, file, isLive, guardCheck = null }) {
  const { agent, model } = resolveAgent("lead", { flags, env }), problems = [], add = (code, more = {}) => problems.push({ code, ...more });
  if (!statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) add("folder", { folder: cwd });
  const installed = onPath(env).includes(agent), owner = modelOwner(agent, model);
  if (!installed) add("engine", { agent });
  if (owner) add("model", { agent, model, owner });
  if (installed && agent === "droid" && await droidModelProblem(model, { env })) add("unlisted", { agent, model });
  const repo = basename(cwd), others = otherOrchs(file, { repo, env }), up = others.length ? new Set(await isLive(others)) : new Set();
  const live = others.filter((o) => up.has(o.terminal)).map((o) => o.terminal);
  if (live.length) add("live", { terminals: live });
  if (installed && guardCheck && !problems.some((p) => p.code === "folder")) {
    const key = "check-" + process.pid;
    setRole(file, key, true, { ts: new Date().toISOString(), terminal: key, cwd, agent, repo, pid: process.pid });
    try {
      const why = await guardCheck({ agent, guard: { session: key, terminal: key, own: false }, cwd, env });
      if (why) add("guard", { why });
    } finally { setRole(file, key, false); }
  }
  return { ok: !problems.some((p) => p.code !== "live"), agent, model, repo, problems };
}
