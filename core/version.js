export const UPGRADE_COMMAND = "git pull && ./install.sh", WINDOWS_UPGRADE_COMMAND = "git pull; .\\install.ps1";

const SEMVER = /^v?(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
export function parseSemver(v) {
  const m = typeof v === "string" ? SEMVER.exec(v.trim()) : null;
  return m ? { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) } : null;
}
export const normalVersion = (v) => { const s = parseSemver(v); return s ? s.major + "." + s.minor + "." + s.patch : null; };

export function isNewerVersion(latest, current) {
  const a = parseSemver(latest), b = parseSemver(current);
  if (!a || !b) return false;
  return a.major !== b.major ? a.major > b.major : a.minor !== b.minor ? a.minor > b.minor : a.patch > b.patch;
}

export const updateNotice = ({ current, latest, url } = {}) => (isNewerVersion(latest, current) ? { current, latest, url } : null);
