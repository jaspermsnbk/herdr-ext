// A small line-by-line syntax highlighter for diffs. The app's Editor highlights
// properly but can't tint single lines, so the diff draws its own spans.

const words = (s) => new Set(s.split(" "));

const JS = "as async await break case catch class const continue debugger default delete do else enum export extends false finally for from function get if implements import in instanceof interface let new null of private protected public readonly return set static super switch this throw true try type typeof undefined var void while with yield";
const C = "auto bool break case catch char class const constexpr continue default delete do double else enum explicit extern false final float for friend goto if inline int long namespace new nullptr NULL private protected public return short signed sizeof static struct switch template this throw true try typedef typename union unsigned using virtual void volatile while abstract boolean byte extends implements import instanceof interface package super synchronized throws var override fun val when object data record internal sealed string";
const GO = "break case chan const continue default defer else fallthrough false for func go goto if import interface map nil package range return select struct switch true type var";
const RUST = "as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while";
const PY = "and as assert async await break class continue def del elif else except False finally for from global if import in is lambda match case None nonlocal not or pass raise return self True try while with yield";
const RUBY = "alias and begin break case class def defined do else elsif end ensure false for if in module next nil not or redo rescue retry return self super then true undef unless until when while yield require";
const SHELL = "case do done elif else esac exit export fi for function if in local readonly return set shift source then trap unset until while";
const SQL = "add alter and as asc begin between by case check column commit constraint create default delete desc distinct drop else end exists foreign from group having in index inner insert into is join key left like limit not null on or order outer primary references right rollback select set table then union unique update values view when where with";
const LUA = "and break do else elseif end false for function goto if in local nil not or repeat return then true until while";

// Pieces of regex source: what starts a comment or a string in each family.
const DQ = String.raw`"(?:\\.|[^"\\])*"?`;
const SQ = String.raw`'(?:\\.|[^'\\])*'?`;
// In Rust, C and Go a lone ' is not a string (lifetimes), so only whole literals count.
const CHAR = String.raw`'(?:\\[^']+|[^'\\])'`;
const BT = "`(?:\\\\.|[^`\\\\])*`?";

const slashes = { line: ["//"], blocks: [["/*", "*/", "comment"]] };
const hashes = { line: ["#"], blocks: [] };

const LANGUAGES = {
  js: { ...slashes, blocks: [["/*", "*/", "comment"], ["`", "`", "string"]], strings: [DQ, SQ, BT], keywords: words(JS) },
  c: { ...slashes, strings: [DQ, CHAR], keywords: words(C) },
  go: { ...slashes, blocks: [["/*", "*/", "comment"], ["`", "`", "string"]], strings: [DQ, CHAR], keywords: words(GO) },
  rust: { ...slashes, strings: [DQ, CHAR], keywords: words(RUST) },
  py: { ...hashes, blocks: [['"""', '"""', "string"], ["'''", "'''", "string"]], strings: [DQ, SQ], keywords: words(PY) },
  ruby: { ...hashes, strings: [DQ, SQ], keywords: words(RUBY) },
  shell: { ...hashes, strings: [DQ, SQ], keywords: words(SHELL) },
  config: { ...hashes, strings: [DQ, SQ], keywords: words("true false null yes no on off") },
  json: { line: ["//"], blocks: [["/*", "*/", "comment"]], strings: [DQ], keywords: words("true false null") },
  css: { line: [], blocks: [["/*", "*/", "comment"]], strings: [DQ, SQ], keywords: words("important") },
  markup: { line: [], blocks: [["<!--", "-->", "comment"]], strings: [DQ], keywords: words(""), tags: true },
  sql: { line: ["--"], blocks: [["/*", "*/", "comment"]], strings: [SQ, DQ], keywords: words(SQL), anyCase: true },
  lua: { line: ["--"], blocks: [["--[[", "]]", "comment"]], strings: [DQ, SQ], keywords: words(LUA) },
};

const EXTENSIONS = {
  js: "js", jsx: "js", mjs: "js", cjs: "js", ts: "js", tsx: "js", mts: "js", cts: "js",
  c: "c", h: "c", cc: "c", cpp: "c", cxx: "c", hpp: "c", cs: "c", java: "c", kt: "c", kts: "c", swift: "c", scala: "c", dart: "c", php: "c",
  go: "go", rs: "rust", py: "py", pyi: "py", rb: "ruby",
  sh: "shell", bash: "shell", zsh: "shell", fish: "shell",
  yaml: "config", yml: "config", toml: "config", ini: "config", conf: "config",
  json: "json", jsonc: "json", json5: "json",
  css: "css", scss: "css", less: "css",
  html: "markup", htm: "markup", xml: "markup", svg: "markup", vue: "markup", svelte: "markup",
  sql: "sql", lua: "lua",
};

const FILENAMES = { dockerfile: "shell", makefile: "shell", ".bashrc": "shell", ".zshrc": "shell", ".gitignore": "config", ".env": "config" };

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Names a fenced code block may use that aren't file extensions.
const FENCES = { javascript: "js", typescript: "ts", python: "py", ruby: "rb", rust: "rs", shell: "sh", console: "sh", golang: "go", "c++": "cpp", csharp: "cs", kotlin: "kt" };

const MARKDOWN = new Set(["md", "markdown", "mdx"]);

// Inline Markdown: code, comments, links, bold, italic and bare URLs.
const INLINE = /(`+)[^`]*?\1|<!--.*?-->|!?\[[^\]]*\]\([^)]*\)|\*\*[^*]+\*\*|__[^_]+__|(?<![*\w])\*[^*\s][^*]*\*|(?<![\w])_[^_\s][^_]*_(?![\w])|https?:\/\/[^\s)>\]]+/g;

function markdownLine(line, open) {
  const spans = [];
  const push = (text, color = null) => { if (text) spans.push([text, color]); };
  const fence = /^\s*(```+|~~~+)\s*([\w+#-]*)/.exec(line);
  if (open?.fence) {
    // A fence closes with at least as many of the same mark and no language.
    if (fence && fence[1].startsWith(open.fence) && !fence[2]) {
      push(line, "dim");
      return { spans, open: null };
    }
    if (!open.language) {
      push(line, "ansi2");
      return { spans, open };
    }
    const inner = highlightLine(open.language, line, open.inner);
    return { spans: inner.spans, open: { ...open, inner: inner.open } };
  }
  if (fence) {
    push(line, "dim");
    const name = fence[2].toLowerCase();
    const language = name && !MARKDOWN.has(name) ? languageOf(`code.${FENCES[name] ?? name}`) : null;
    return { spans, open: { fence: fence[1], language, inner: null } };
  }
  if (/^ {0,3}#{1,6}(\s|$)/.test(line)) { push(line, "ansi5"); return { spans, open: null }; }
  if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line) || /^\s*\|?[\s:|-]*-{3}[\s:|-]*$/.test(line)) {
    push(line, "dim");
    return { spans, open: null };
  }
  // A leading quote or list marker, then inline text.
  const marker = /^(\s*(?:>\s?)+|\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?)/.exec(line);
  let at = 0;
  if (marker) { push(marker[0], marker[0].includes(">") ? "dim" : "ansi4"); at = marker[0].length; }
  const token = new RegExp(INLINE.source, "g");
  token.lastIndex = at;
  for (let match; (match = token.exec(line));) {
    const [text] = match;
    push(line.slice(at, match.index));
    at = match.index + text.length;
    if (text.startsWith("`")) push(text, "ansi2");
    else if (text.startsWith("<!--")) push(text, "dim");
    else if (/^!?\[/.test(text)) {
      const split = text.indexOf("](") + 1;
      push(text.slice(0, split), "ansi4");
      push(text.slice(split), "dim");
    } else if (text.startsWith("http")) push(text, "ansi4");
    else if (text.startsWith("**") || text.startsWith("__")) push(text, "ansi3");
    else push(text, "ansi6");
  }
  push(line.slice(at));
  return { spans, open: null };
}

// The language of a path, or null: then its lines stay plain.
export function languageOf(path) {
  const name = path.split("/").pop().toLowerCase();
  const extension = name.includes(".") ? name.split(".").pop() : "";
  if (MARKDOWN.has(extension)) return { markdown: true };
  const key = FILENAMES[name] ?? EXTENSIONS[extension];
  if (!key) return null;
  const language = LANGUAGES[key];
  // Longer openers first, so `--[[` wins over `--` and `"""` over `"`.
  const openers = [
    ...language.blocks.map(([open]) => ({ open, source: escape(open) })),
    ...language.line.map((open) => ({ open, source: escape(open) + ".*" })),
  ].sort((a, b) => b.open.length - a.open.length).map((o) => o.source);
  const pattern = [
    ...openers, ...language.strings,
    ...(language.tags ? [String.raw`<\/?[A-Za-z][\w:.-]*|\/?>`] : []),
    String.raw`\b\d[\w.]*`,
    String.raw`[A-Za-z_$][\w$]*`,
  ].join("|");
  return { ...language, pattern };
}

// Splits one line into [text, themeColor | null] spans. `open` is the block
// (comment or long string) left open by the line before, or null.
export function highlightLine(language, line, open) {
  if (language.markdown) return markdownLine(line, open);
  const spans = [];
  const push = (text, color = null) => {
    if (!text) return;
    const last = spans[spans.length - 1];
    if (last && last[1] === color) last[0] += text;
    else spans.push([text, color]);
  };
  const color = (kind) => kind === "comment" ? "dim" : "ansi2";
  const token = new RegExp(language.pattern, "g");
  let at = 0;
  // Finishes the open block from `from`; true if it closes on this line.
  const close = (start, from) => {
    const [, end, kind] = open;
    const found = line.indexOf(end, from);
    const stop = found < 0 ? line.length : found + end.length;
    push(line.slice(start, stop), color(kind));
    at = stop;
    if (found >= 0) open = null;
    return found >= 0;
  };
  if (open && !close(0, 0)) return { spans, open };
  while (at < line.length) {
    token.lastIndex = at;
    const match = token.exec(line);
    if (!match) break;
    const [text] = match, start = match.index;
    push(line.slice(at, start));
    at = start + text.length;
    const block = language.blocks.find(([o]) => text === o);
    if (block) { open = block; close(start, at); continue; }
    if (language.line.some((o) => text.startsWith(o))) push(text, "dim");
    else if (/^["'`]/.test(text)) push(text, "ansi2");
    else if (/^\d/.test(text)) push(text, "ansi1");
    else if (/^[<\/>]/.test(text)) push(text, "ansi5");
    else if (language.keywords.has(language.anyCase ? text.toLowerCase() : text)) push(text, "ansi5");
    else if (/^\s*\(/.test(line.slice(at))) push(text, "ansi4");
    else if (/^[A-Z][A-Z0-9_]+$/.test(text)) push(text, "ansi6");
    else if (/^[A-Z]/.test(text)) push(text, "ansi3");
    else push(text);
  }
  push(line.slice(at));
  return { spans, open };
}

// Adds `spans` to a diff's rows. The old and new file each keep their own open
// block, and every hunk starts clean (what came before it isn't in the diff).
export function highlightRows(rows, path) {
  const language = languageOf(path);
  if (!language) return rows;
  let before = null, after = null;
  for (const row of rows) {
    if (row.kind === "@") { before = after = null; continue; }
    if (row.kind !== "+" && row.kind !== "-" && row.kind !== " ") continue;
    const result = highlightLine(language, row.text, row.kind === "-" ? before : after);
    row.spans = result.spans;
    if (row.kind === "-") before = result.open;
    else after = result.open;
    if (row.kind === " ") before = highlightLine(language, row.text, before).open;
  }
  return rows;
}
