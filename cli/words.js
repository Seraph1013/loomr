import { readFileSync } from "node:fs";
import { look, storeBlob, storedWords, usage } from "./ledger.js";
import { processTable } from "./win32.js";
import { WORDS_CHARS, WORDS_MISSING, charsOf, saysNoWords } from "../core/words.js";

const FILE_WAY = "Write the words to a file and pass --words-file <path>", CUT = "loomr would hand on something the user did not say, so nothing was written. ";
const parentName = () => (process.platform === "win32" ? processTable().get(process.ppid)?.name ?? "" : "");
function decoded(path) {
  let bytes;
  try { bytes = readFileSync(path); } catch (e) { usage("cannot read --words-file " + path + ": " + e.message); }
  const wide = bytes[0] === 0xff && bytes[1] === 0xfe;
  try { return new TextDecoder(wide ? "utf-16le" : "utf-8", { fatal: true }).decode(bytes); }
  catch { return usage("--words-file " + path + " is not UTF-8 text. " + CUT + "Save it as UTF-8"); }
}
function sound(text, from) {
  if (!text.trim()) usage(from + " holds no words");
  if (text.includes("\0")) usage(from + " holds a NUL character, which no command line carries. " + CUT);
  if (!text.isWellFormed() || (from !== "--words-file" && text.includes("\ufffd"))) usage(from + " did not arrive as UTF-8. " + CUT + FILE_WAY);
  return text;
}
export async function takeWords(v, { stdin, env, parent = parentName }) {
  const given = ["words", "words-file", "no-words"].filter((k) => v[k] !== undefined);
  if (!given.length) return null;
  if (given.length > 1) usage("pass one of --words, --words-file and --no-words");
  if (v["no-words"]) return { none: true };
  if (v["words-file"] !== undefined) return { text: sound(decoded(v["words-file"]), "--words-file") };
  if (v.words === "-" && [v.body, v.accept].includes("-")) usage("only one text can come from stdin. " + FILE_WAY);
  if (/^powershell(?:\.exe)?$/i.test(parent())) usage("--words from Windows PowerShell 5.1 is refused: it drops double quotes and turns piped Chinese into question marks. " + CUT + FILE_WAY + " (Set-Content -Encoding utf8)");
  if (v.words === "-") return { text: sound(await stdin(), "--words -") };
  if (process.platform === "win32" && env.MSYSTEM && !env.MSYS_NO_PATHCONV && v.words.includes("/")) usage("--words with a / in it is refused from Git Bash, which may rewrite it as a Windows path. " + CUT + "Pass --words - with a quoted heredoc (<<'EOF'), or --words-file <path>");
  return { text: sound(v.words, "--words") };
}
export const wordsField = (feed, words) => (words?.text ? storeBlob(feed, words.text) : words?.none ? { none: true } : null);

export function wordsFor(file, thread, words = null) {
  const events = look(file, (feed) => feed.timeline(thread)), held = storedWords(file, events);
  const all = words?.text && !held.some((w) => w.text === words.text) ? [...held, { text: words.text, sha: new Bun.CryptoHasher("sha256").update(words.text).digest("hex") }] : held;
  fitWords(all.map((w) => w.text));
  return { all, missing: !all.length && !words?.none && !saysNoWords(events) };
}
export function fitWords(texts) {
  const n = texts.reduce((sum, t) => sum + charsOf(t), 0);
  if (n > WORDS_CHARS) usage("the user's words on this thread come to " + n + " characters and " + WORDS_CHARS + " is the most: they go whole into the worker's first prompt, and Windows caps a command line. Pass the words that say what is wanted, and put long material (logs, documents) in a file the thread's body names");
}
export const wordsLine = ({ all, missing }) => (missing ? WORDS_MISSING + "\n" : all.length ? "words: " + all.reduce((n, w) => n + charsOf(w.text), 0) + " characters of the user go to the worker as they are (sha256 " + all.map((w) => w.sha.slice(0, 12)).join(", ") + ")\n" : "");
