import { test, expect } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isFullPath, pathKey, relativeIn, samePath } from "../core/path.js";
import { linkedKids } from "../core/herd.js";
import { choiceSays, choicesOf } from "../core/view.js";
import { setLang } from "../core/i18n.js";
import { ensureClone, ensureWorktree } from "../cli/launch.js";
import { workspaceRootOf } from "../cli/config.js";
import { imageSource } from "../mods/loomr/pictures.js";

test("one Windows path is one path however it is spelled; elsewhere case and backslashes count", () => {
  for (const [a, b] of [["C:\\a\\B", "c:/A/b"], ["C:/a/b/", "C:\\a\\b"], ["C:\\a\\\\b", "C:/a/b"], ["\\\\srv\\x", "//SRV/x"], ["/a/b/", "/a/b"]]) expect([a, b, samePath(a, b)]).toEqual([a, b, true]);
  for (const [a, b] of [["C:\\a", "D:\\a"], ["C:\\ab", "C:\\a"], ["/a/B", "/a/b"], ["/a\\b", "/a/b"], ["", ""], [null, null], ["\\\\srv\\x", "/srv/x"]]) expect([a, b, samePath(a, b)]).toEqual([a, b, false]);
  expect([isFullPath("C:/x"), isFullPath("/x"), isFullPath("C:x"), isFullPath("x")]).toEqual([true, true, false, false]);
  expect(pathKey("/")).toBe("/");
});

test("a picture's file is taken from the home folder with either slash, any case, and never from outside it", () => {
  const home = "C:\\Users\\Me\\app", in_ = (p, h = home) => imageSource(p, h);
  for (const p of ["C:\\Users\\Me\\app\\flockbook\\pictures\\a.png", "c:/users/me/APP/flockbook/pictures/a.png", "C:\\Users/Me\\app/flockbook\\pictures/a.png"]) expect([p, in_(p)]).toEqual([p, "flockbook/pictures/a.png"]);
  expect(in_("C:\\Users\\Me\\app\\a.png", "C:/Users/Me/app/")).toBe("a.png");
  for (const p of ["C:\\Users\\Me\\app\\..\\x.png", "C:\\Users\\Me\\app/pictures/..\\..\\x.png", "C:\\Users\\Me\\apple\\a.png", "D:\\Users\\Me\\app\\a.png", "C:\\Users\\Me\\app", "C:\\Users\\Me\\app\\", "C:\\Users\\Me\\app\\.\\a.png", "C:\\Users\\Me\\app\\a.png:x", "C:\\Users\\Me\\app\\..  \\a.png", "C:\\Users\\Me\\app\\.. \\a.png", "\\\\srv\\app\\a.png", "\\\\?\\C:\\Users\\Me\\app\\a.png", "/Users/Me/app/a.png", "flockbook/a.png", "", null]) expect([p, in_(p)]).toEqual([p, null]);
  expect([in_("/h/app/pictures/a.png", "/h/app"), in_("/h/app/../a.png", "/h/app"), in_("/h/APP/a.png", "/h/app"), in_("/h/app//a.png", "/h/app"), in_("/a.png", "/")]).toEqual(["pictures/a.png", null, null, null, null]);
  expect(relativeIn("C:\\a\\b", "C:\\")).toBe("a/b");
});

test("a helper beside its Lead's folder is the Lead's, with either slash", () => {
  const terms = [{ address: "t9", parent: "gone", cwd: "C:/w/app-fix" }];
  expect(linkedKids(["t1"], terms, [{ key: "t1", cwd: "c:\\W\\app" }], new Set(["t1", "t9"])).map((k) => [k.key, k.parent])).toEqual([["t9", "t1"]]);
});

test("the system's two choices are shown in the person's language; the words sent and what they mean stay", () => {
  const card = { blocked_kind: "awaiting_approval", blocked_options: [{ label: "Approve" }, { label: "Not now" }, { label: "Ship it" }] };
  try {
    setLang("zh");
    expect(choicesOf(card).map((c) => [c.label, choiceSays(c.label), Boolean(c.approves)])).toEqual([["Approve", "批准", true], ["Not now", "暂不", false], ["Ship it", "Ship it", false]]);
    setLang("en");
    expect(choicesOf(card).map((c) => choiceSays(c.label))).toEqual(["Approve", "Not now", "Ship it"]);
  } finally { setLang("en"); }
});

function repo() {
  const dir = join(realpathSync(mkdtempSync(join(tmpdir(), "tree-"))), "app"); mkdirSync(dir);
  const git = (...a) => { const r = Bun.spawnSync(["git", "-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...a]); return r.stdout.toString().trim(); };
  git("init", "-q", "-b", "main"); writeFileSync(join(dir, "a"), "1"); git("add", "."); git("commit", "-qm", "a");
  return { dir, git };
}
test("a worker that died is started again in its own worktree and branch, with what it had not committed", async () => {
  const { dir, git } = repo(), first = await ensureWorktree(dir, "T1");
  expect(first).toMatchObject({ created: true, branch: "wt/t1" });
  writeFileSync(join(first.worktree, "half"), "not committed");
  expect(await ensureWorktree(dir, "T1")).toEqual({ worktree: first.worktree, branch: "wt/t1", created: false });
  expect(readFileSync(join(first.worktree, "half"), "utf8")).toBe("not committed");
  rmSync(first.worktree, { recursive: true, force: true });
  expect(await ensureWorktree(dir, "T1")).toMatchObject({ worktree: first.worktree, branch: "wt/t1", created: true });
  expect(existsSync(join(first.worktree, "a"))).toBe(true);
  expect(git("branch", "--list", "wt/t1")).toContain("wt/t1");
  const clone = await ensureClone(dir, "T2"); writeFileSync(join(clone.dir, "half"), "x");
  expect(await ensureClone(dir, "T2")).toMatchObject({ dir: clone.dir, created: false });
  expect(readFileSync(join(clone.dir, "half"), "utf8")).toBe("x");
});

test("when a thread cannot be dispatched again, the answer says what to do and touches nothing", async () => {
  const { dir, git } = repo();
  mkdirSync(dir + "-t3"); writeFileSync(join(dir + "-t3", "mine"), "keep");
  const e = await ensureWorktree(dir, "T3").then(() => "", (x) => x.message);
  expect(e).toContain("is not a worktree of this repo"); expect(e).toContain("dispatch the same thread again");
  expect(readFileSync(join(dir + "-t3", "mine"), "utf8")).toBe("keep");
  git("worktree", "add", "-q", "-b", "wt/t4", dir + "-elsewhere");
  expect(await ensureWorktree(dir, "T4").then(() => "", (x) => x.message)).toMatch(/wt\/t4 is checked out in .*-elsewhere/);
});

test.skipIf(process.platform !== "win32")("workspace_root takes a Windows folder and still refuses a drive, a way up and a relative path", () => {
  const no = (m) => { throw new Error(m); }, env = { HOME: "C:\\h" };
  expect(workspaceRootOf({ workspace_root: "D:\\work\\" }, env, no)).toBe("D:\\work");
  expect(workspaceRootOf({ workspace_root: "D:/work" }, env, no)).toBe("D:/work");
  for (const bad of ["D:\\", "D:", "work", "D:\\a\\..\\b"]) expect([bad, (() => { try { workspaceRootOf({ workspace_root: bad }, env, no); return "taken"; } catch { return "refused"; } })()]).toEqual([bad, "refused"]);
});
