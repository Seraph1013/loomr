import { homedir } from "node:os";

// Windows shells outside Git Bash set USERPROFILE, not HOME. Elsewhere this is env.HOME as it stands, unset included.
export const homeOf = (env) => (process.platform === "win32" ? env.HOME || env.USERPROFILE || homedir() : env.HOME);
