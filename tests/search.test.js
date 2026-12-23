import { test, expect } from "bun:test";
import { chmodSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildFtsQuery, cjk2gram, closeDb, openDb, rebuild, writeTx } from "../cli/db.js";
import { run } from "../cli/feed.js";
import { readEvents } from "../cli/ledger.js";
import { change } from "./store-fixture.js";

const tempFile = () => join(mkdtempSync(join(tmpdir(), "feed-search-")), "loomr.db");
async function feed(file, args, { author = "orch", input = "" } = {}) {
  const env = { FEED_FILE: file, FEED_AUTHOR: author, FEED_TERMINAL: "t1", FEED_LIVE: "" };
  try {
    const { code, out } = await run(args, { env, exec: async () => ({ code: 0, stdout: "{}", stderr: "" }), stdin: () => input });
    return { code, out };
  } catch (err) {
    return { code: err.exit ?? 2, out: "", err: err.message };
  }
}
async function seedSearch(file) {
  await feed(file, ["post", "--repo", "nawaban", "--title", "左栏 感叹号 修复", "--thread", "T1"]);
  await feed(file, ["post", "--repo", "nawaban", "--title", "渐进式披露 设计", "--thread", "T2"]);
  await feed(file, ["reply", "T2", "--kind", "evidence", "--cmd", "bun test", "--exit", "0", "--head", "88a9a9a1234", "--summary", "ok", "done"], { author: "w2" });
  await feed(file, ["post", "--repo", "roubao", "--title", "左栏 感叹号 别的仓库", "--thread", "T3"]);
  await feed(file, ["post", "--repo", "nawaban", "--title", "左栏 感叹号 旧方案", "--thread", "T4"]);
  await feed(file, ["withdraw", "T4", "retired"]);
}

test("cjk2gram splits Han runs into overlapping 2-grams and keeps ASCII/code intact", () => {
  expect(cjk2gram("切库")).toBe("切库");
  expect(cjk2gram("渐进式披露 SQLite t256")).toBe("渐进 进式 式披 披露 sqlite t256");
  expect(cjk2gram("切库SQLite")).toBe("切库 sqlite");
  expect(cjk2gram("rate-limit foo:bar")).toBe("rate-limit foo:bar");
  expect(buildFtsQuery("rate-limit foo:bar \"AND\" 切库")).toBe('"rate-limit" "foo:bar" """and""" "切库"');
  expect(buildFtsQuery("   ")).toBe("");
});

test("I4_FTS_SAFE_PARITY: punctuation, FTS operators, 2-char CJK, mixed CJK+ASCII and long blobs never throw syntax error and return snippet + event_id", async () => {
  const file = tempFile();
  await feed(file, ["post", "--repo", "app", "--title", "rate-limit 切库SQLite 方案", "--thread", "T-SAFE", "--body", 'handles foo:bar and "quoted" AND OR NOT tokens']);
  await feed(file, ["post", "--repo", "app", "--title", "Other", "--thread", "T-OTHER", "--body", "unrelated"]);
  const big = "intro preview line\n" + "filler content row\n".repeat(80) + "deepblob_rate-limit 切库marker at end\n";
  await feed(file, ["reply", "T-OTHER", "--kind", "progress", "-"], { input: big });
  const blobEvent = readEvents(file).at(-1);
  expect(blobEvent.body_ref.bytes).toBeGreaterThan(1024);

  for (const q of ["rate-limit", "foo:bar", '"quoted"', "AND", "OR", "NOT", "AND OR NOT", "切库", "切库SQLite", "deepblob_rate-limit", "切库marker", "-", '"""', ":::"]) {
    const r = await feed(file, ["search", q]);
    expect([q, r.code]).toEqual([q, 0]);
  }
  expect((await feed(file, ["search", "--", "---"])).code).toBe(0);

  const rateHit = JSON.parse((await feed(file, ["search", "rate-limit", "--json"])).out);
  expect(rateHit[0].thread).toBe("T-SAFE");
  expect(rateHit[0].event_id).toMatch(/^e\w+/);
  expect(rateHit[0].snippet).toContain("[rate-limit]");

  const cjkHit = await feed(file, ["search", "切库"]);
  expect(cjkHit.code).toBe(0);
  expect(cjkHit.out).toContain("T-SAFE ");
  expect(cjkHit.out).toContain("[切库]");
  expect(cjkHit.out).toMatch(/\n {2}e\w+ · /);

  const mixedHit = JSON.parse((await feed(file, ["search", "切库SQLite", "--json"])).out);
  expect(mixedHit[0].thread).toBe("T-SAFE");

  const blobHit = JSON.parse((await feed(file, ["search", "deepblob_rate-limit", "--json"])).out);
  expect(blobHit[0].thread).toBe("T-OTHER");
  expect(blobHit[0].event_id).toBe(blobEvent.id);
  expect(blobHit[0].snippet).toContain("deepblob_rate");
});

test("feed search: top hit, --repo, --limit, --all, --json, exact id/hex priority, usage errors", async () => {
  const file = tempFile();
  await seedSearch(file);
  await feed(file, ["post", "--repo", "nawaban", "--title", "T2 T2 mentioned", "--thread", "T9", "--body", "mentions T2 and 88a9a9a"]);

  const top = (await feed(file, ["search", "左栏", "感叹号"])).out.split("\n");
  expect(top[0].startsWith("T1 ")).toBe(true);
  expect(top[1]).toMatch(/^ {2}e\w+ · /);
  expect(top.join("\n")).not.toContain("T4");
  expect((await feed(file, ["search", "左栏 感叹号", "--all"])).out).toContain("T4");

  const repoJson = JSON.parse((await feed(file, ["search", "左栏 感叹号", "--repo", "roubao", "--json"])).out);
  expect(repoJson).toHaveLength(1);
  expect(repoJson[0].thread).toBe("T3");

  const limJson = JSON.parse((await feed(file, ["search", "左栏 感叹号", "--limit", "1", "--json"])).out);
  expect(limJson).toHaveLength(1);

  const byId = JSON.parse((await feed(file, ["search", "T2", "--json"])).out);
  expect(byId[0].thread).toBe("T2");

  const byHex = JSON.parse((await feed(file, ["search", "88a9a9a", "--json"])).out);
  expect(byHex[0].thread).toBe("T2");
  expect(typeof byHex[0].score).toBe("number");
  expect(byHex[0].event_id).toMatch(/^e\w+/);

  expect((await feed(file, ["search", "zzzz无此词"])).out).toContain("no hits");
  expect((await feed(file, ["search"])).code).toBe(2);
  expect((await feed(file, ["search", "x", "--limit", "0"])).code).toBe(2);
});

test("feed search indexes >1KB blobs and falls back to preview on rebuild when a blob is missing", async () => {
  const file = tempFile();
  await feed(file, ["post", "--repo", "app", "--title", "Long log", "--thread", "LONG"]);
  await feed(file, ["post", "--repo", "app", "--title", "Other", "--thread", "OTHER", "--body", "nothing here"]);
  const big = "head preview words\n" + "filler line about nothing\n".repeat(80) + "zircontail marker at the end\n";
  expect((await feed(file, ["reply", "LONG", "--kind", "progress", "-"], { input: big })).code).toBe(0);
  const e = readEvents(file).at(-1);
  expect(e.body_ref.bytes).toBeGreaterThan(1024);
  expect(e.body).not.toContain("zircontail");
  expect((await feed(file, ["search", "zircontail"])).out.split("\n")[0].startsWith("LONG ")).toBe(true);

  await feed(file, ["post", "--repo", "app", "--title", "Lost blob", "--thread", "LOST"]);
  const lost = "lostpreview first line\n" + "padding row for size\n".repeat(80) + "quartzhidden word\n";
  await feed(file, ["reply", "LOST", "--kind", "progress", "-"], { input: lost });
  expect(change(file, "DELETE FROM blobs WHERE sha = ?", readEvents(file).at(-1).body_ref.sha256)).toBe(1);
  writeTx(openDb(file), () => rebuild(openDb(file)));
  expect((await feed(file, ["search", "quartzhidden"])).out).toContain("no hits");
  expect((await feed(file, ["search", "lostpreview"])).out.split("\n")[0].startsWith("LOST ")).toBe(true);
});

test("feed search ranks title > dead_ends > body via BM25 column weights", async () => {
  const file = tempFile();
  await feed(file, ["post", "--repo", "app", "--title", "Alpha", "--thread", "MENTION", "--body", "we looked at sqlite cache once"]);
  await feed(file, ["post", "--repo", "app", "--title", "Beta", "--thread", "TRIED"]);
  await feed(file, ["reply", "TRIED", "--kind", "progress", "--dead-end", "tried sqlite cache; failed because the human refuses a db file", "note"], { author: "w" });
  await feed(file, ["post", "--repo", "app", "--title", "sqlite cache design", "--thread", "TITLE"]);
  const ranked = JSON.parse((await feed(file, ["search", "sqlite cache", "--json"])).out);
  expect(ranked.map((t) => t.thread)).toEqual(["TITLE", "TRIED", "MENTION"]);
});

test("I3_CLEAN_CJK_SNIPPET: CJK search returns unbroken Chinese snippet with [...] highlight, zero 2-gram spacing, and <= 140 chars", async () => {
  const file = tempFile();
  await feed(file, ["post", "--repo", "app", "--title", "继续推进切库方案与索引压缩", "--thread", "T-CJK", "--body", "本次变更继续推进切库改造，把全文索引切为无正文存储并消除中文二元切分空格污染。"]);
  await feed(file, ["post", "--repo", "app", "--title", "长中文正文测试", "--thread", "T-LONG-CJK", "--body", "前置说明内容：".repeat(12) + "核心目标是在生产环境安全完成切库验证并且保证所有中文摘要不超过一百四十个字符。" + "后续补充记录：".repeat(12)]);

  const hit = JSON.parse((await feed(file, ["search", "切库", "--json"])).out);
  expect(hit[0].thread).toBe("T-CJK");
  expect(hit[0].snippet).toContain("[切库]");
  expect(hit[0].snippet).toContain("继续推进[切库]方案与索引压缩");
  expect(hit[0].snippet).not.toMatch(/继 续|续 推|推 进|方 案/);
  expect(hit[0].snippet.length).toBeLessThanOrEqual(140);

  const longHit = hit.find((h) => h.thread === "T-LONG-CJK");
  expect(longHit.snippet).toContain("[切库]");
  expect(longHit.snippet).toContain("安全完成[切库]验证");
  expect(longHit.snippet).not.toMatch(/安 全|全 完|完 成/);
  expect(longHit.snippet.length).toBeLessThanOrEqual(140);
});

test.skipIf(process.getuid?.() === 0)("readonly search fails closed with exit 2 when events_fts is missing or fold_version is stale", async () => {
  const file = tempFile(), dir = join(file, "..");
  await feed(file, ["post", "--repo", "app", "--title", "Alpha", "--thread", "T1"]);
  change(file, "UPDATE meta SET value = '1' WHERE key = 'fold_version'");
  closeDb(file);
  const files = readdirSync(dir).map((n) => join(dir, n));
  for (const f of files) chmodSync(f, 0o444);
  chmodSync(dir, 0o555);
  try {
    const r = await feed(file, ["search", "Alpha"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("search index is missing or stale");
  } finally {
    chmodSync(dir, 0o755);
    for (const f of files) chmodSync(f, 0o644);
  }
});
