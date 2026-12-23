const windows = process.platform === "win32";
export const OPEN = windows ? { LOOMR_NO_SANDBOX: "1" } : {};
export function launchedArgv(cmd) {
  const argv = cmd.slice(cmd.indexOf("--") + 1), at = argv.indexOf("confine");
  if (!windows || at < 0) return argv;
  const cut = argv.indexOf("--", at), sets = argv.slice(at, cut).flatMap((a, i, all) => (all[i - 1] === "--set" ? [a] : []));
  return ["env", ...sets, ...argv.slice(cut + 1)];
}
