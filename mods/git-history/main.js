import { View, div } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, v_virtual_list } from "gpui-base";
import { spaces, panes, focused, exec, theme, settings, window } from "herdr";
import { highlightRows } from "./highlight.js";

const LIMIT = 500;
const ROW = 24;
const POLL = 3000;
// Text sizes to choose from with A− / A+. Everything in the panel scales with
// the choice; the other numbers here are written for a 12px base.
const FONT_SIZES = [["Small", 12], ["Medium", 14], ["Large", 16], ["Extra large", 18]];
const DEFAULT_FONT = "Large";
const diffRowHeight = (size) => Math.ceil(size * 1.6);
const charWidth = (size) => size * 0.64;
const DIFF_LINES = 3000;
const HANDLE = 7;
// The least each section can be dragged to.
const MIN_LIST = 60, MIN_DETAIL = 60, MIN_DIFF = 80;
const clamp = (n, low, high) => Math.max(low, Math.min(high, n));
// Glyphs that take two columns, so the diff is scrollable to the end of such lines.
const WIDE = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\ufe30-\ufe6f\uff01-\uff60\p{Emoji_Presentation}]/gu;
const columns = (text) => text.length + (text.match(WIDE)?.length ?? 0);
// Reads must not write under .git (no index refresh, no fsmonitor).
const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "log.showSignature=false"];

function ago(seconds) {
  const s = Math.max(0, Date.now() / 1000 - seconds);
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d`;
  if (s < 86400 * 365) return `${Math.floor(s / (86400 * 30))}mo`;
  return `${Math.floor(s / (86400 * 365))}y`;
}

// `git log --graph` lines: commits carry \x1f-separated fields after the graph,
// the lines between them are graph only.
function parseLog(text) {
  return text.split("\n").filter(Boolean).map((line) => {
    const [graph, hash, short, author, time, refs, ...subject] = line.split("\x1f");
    if (!hash) return { graph };
    return {
      graph, hash, short, author, time: Number(time),
      refs: refs ? refs.split(", ") : [],
      subject: subject.join("\x1f"),
    };
  });
}

// Text draws a tab as nothing: pad each to the next 4-column stop.
const untab = (text) => text.replace(/[^\t]*\t/g, (s) => s.slice(0, -1).padEnd((s.length - 1) - (s.length - 1) % 4 + 4));

// The hunks of a one-file diff, each line with its number in the new file (old for removals).
function parseDiff(text) {
  const lines = text.replace(/\n$/, "").split("\n"), first = lines.findIndex((l) => l.startsWith("@@"));
  if (first < 0) {
    const binary = lines.some((l) => l.startsWith("Binary files"));
    return [{ kind: "", text: binary ? "Binary file · no text diff" : "No text diff (empty file or mode change)" }];
  }
  let old = 0, next = 0;
  const rows = lines.slice(first, first + DIFF_LINES).map((full) => {
    const line = full.length > 2000 ? `${full.slice(0, 2000)}…` : full;
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (hunk) { old = +hunk[1]; next = +hunk[2]; return { kind: "@", text: line }; }
    const kind = line[0], text = untab(line.slice(1)) || " ";
    if (kind === "-") return { kind, number: old++, text };
    if (kind === "+") return { kind, number: next++, text };
    if (kind === " ") { old++; return { kind, number: next++, text }; }
    return { kind: "", text: line };
  });
  if (lines.length - first > DIFF_LINES) rows.push({ kind: "", text: `Showing the first ${DIFF_LINES} lines` });
  return rows;
}

export default class GitHistory extends View {
  init(_props, cx) {
    this.lastPane = {};
    const stored = localStorage.getItem("font");
    this.font = FONT_SIZES.some(([name]) => name === stored) ? stored : DEFAULT_FONT;
    this.panelHeight = 0;
    this.drag = null;
    // Dragged heights are kept; null means an even share of the panel.
    this.sizes = { detail: null, diff: null };
    try {
      const saved = JSON.parse(localStorage.getItem("sizes") ?? "{}");
      for (const key of ["detail", "diff"]) if (Number.isFinite(saved?.[key])) this.sizes[key] = saved[key];
    } catch {}
    this.rows = [];
    this.reset();
    this.refresh(cx);
    cx.timer.every(POLL, (cx) => {
      if (window()?.visible !== false) this.refresh(cx);
    });
  }

  reset() {
    this.rows = []; this.root = null; this.head = ""; this.state = null;
    this.message = "Loading…"; this.select(null);
  }

  // The folder of the shown tab: its focused terminal, else the one focused
  // last (this panel itself may hold the focus), else its first terminal.
  location() {
    const f = focused(), space = spaces().find((s) => s.active);
    if (f && f.pane === null) {
      const on = f.terminal?.includes("/") ? f.terminal.split("/")[0] : null;
      return { cwd: f.cwd, on };
    }
    const terms = panes().filter((p) => p.tab === f?.tab && p.terminal);
    const current = terms.find((p) => p.pane === f?.pane);
    if (current) this.lastPane[f.tab] = current.pane;
    const pane = current ?? terms.find((p) => p.pane === this.lastPane[f?.tab]) ?? terms[0];
    return { cwd: pane?.cwd ?? null, on: space?.machine ?? null };
  }

  refresh(cx) {
    const { cwd, on } = this.location(), key = JSON.stringify([cwd, on]);
    if (key !== this.key) {
      this.key = key;
      this.visit = (this.visit ?? 0) + 1;
      this.loading = false;
      this.reset();
    }
    if (this.loading) return;
    if (!cwd) { this.message = "No folder"; return; }
    this.loading = true;
    // Results from a folder we have since left are dropped.
    const visit = this.visit, current = () => visit === this.visit;
    cx.spawn(async (cx) => {
      let changed = false;
      const show = (message) => {
        changed = this.message !== message || this.rows.length > 0;
        this.rows = []; this.root = null; this.state = null; this.select(null);
        this.message = message;
      };
      try {
        const git = (args) => exec("git", [...READ, ...args], { cwd, on });
        const top = await git(["rev-parse", "--show-toplevel"]);
        if (!current()) return;
        if (top.code !== 0) return show("Not a git repository");
        // Every ref and what it points at, plus HEAD: the log is read again only when this moves.
        const [refs, head] = await Promise.all([
          git(["for-each-ref", "--format=%(objectname) %(refname)"]),
          git(["rev-parse", "--symbolic-full-name", "HEAD", "--verify", "HEAD"]),
        ]);
        const branch = await git(["branch", "--show-current"]);
        if (!current()) return;
        if (head.code !== 0) return show("No commits yet");
        const root = top.stdout.trim();
        const state = [root, branch.stdout, head.stdout, refs.stdout].join("\n");
        if (state === this.state) return;
        const log = await git([
          "log", "--graph", "--no-color", "--decorate=short", "-n", String(LIMIT),
          "--pretty=format:%x1f%H%x1f%h%x1f%an%x1f%at%x1f%D%x1f%s", "HEAD", "--",
        ]);
        if (!current()) return;
        if (log.code !== 0) return show(log.stderr.trim());
        this.rows = parseLog(log.stdout);
        this.root = root; this.state = state; this.message = null;
        this.head = branch.stdout.trim() || "detached HEAD";
        if (this.selected && !this.rows.some((r) => r.hash === this.selected)) {
          this.select(null);
        }
        changed = true;
      } catch (error) {
        if (current()) show(String(error));
      } finally {
        if (current()) this.loading = false;
        // Relative times age even when nothing else moves.
        const minute = Math.floor(Date.now() / 60000);
        if (changed || minute !== this.minute) { this.minute = minute; cx.notify(); }
      }
    });
  }

  select(hash) {
    this.selected = hash; this.detail = null; this.file = null; this.diff = null;
  }

  pick(hash, cx) {
    this.select(this.selected === hash ? null : hash);
    cx.notify();
    if (!this.selected) return;
    const { on } = this.location(), root = this.root, visit = this.visit;
    cx.spawn(async (cx) => {
      let detail;
      try {
        const r = await exec("git", [
          ...READ, "show", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames",
          "--diff-merges=first-parent", "--numstat", "-z", "--date=format:%Y-%m-%d %H:%M",
          "--format=%an%x00%ae%x00%ad%x00%B%x00", hash, "--",
        ], { cwd: root, on });
        if (r.code !== 0) throw new Error(r.stderr.trim());
        // -z keeps paths unquoted: one NUL-terminated entry per file after the message.
        const [author, email, date, body, ...stats] = r.stdout.split("\0");
        const files = stats.map((s) => s.replace(/^\n+/, "")).filter(Boolean).map((line) => {
          const [add, del, ...path] = line.split("\t");
          return { add, del, path: path.join("\t") };
        });
        detail = { author, email, date, body: body.trim(), files };
      } catch (error) {
        detail = { error: String(error) };
      }
      if (visit !== this.visit || this.selected !== hash) return;
      this.detail = detail;
      cx.notify();
    });
  }

  pickFile(path, cx) {
    this.file = this.file === path ? null : path;
    this.diff = null;
    cx.notify();
    if (!this.file) return;
    const { on } = this.location(), root = this.root, visit = this.visit, hash = this.selected;
    cx.spawn(async (cx) => {
      let diff;
      try {
        const r = await exec("git", [
          ...READ, "--literal-pathspecs", "show", "--format=", "--no-color", "--no-ext-diff",
          "--no-textconv", "--no-renames", "--diff-merges=first-parent", "--patch", hash, "--", path,
        ], { cwd: root, on });
        if (r.code !== 0) throw new Error(r.stderr.trim());
        diff = highlightRows(parseDiff(r.stdout), path);
      } catch (error) {
        diff = [{ kind: "", text: `Cannot show this diff: ${error}` }];
      }
      if (visit !== this.visit || this.selected !== hash || this.file !== path) return;
      this.diff = diff;
      this.diffColumns = diff.reduce((n, row) => Math.max(n, columns(row.text)), 0);
      cx.notify();
    });
  }

  // A size written for the 12px base, at the chosen font size.
  px(n) {
    const base = FONT_SIZES.find(([name]) => name === this.font)[1];
    return Math.round(n * base / 12);
  }

  headerHeight() {
    return Math.max(42, this.px(32));
  }

  zoomFont(by, cx) {
    const index = FONT_SIZES.findIndex(([name]) => name === this.font);
    const next = FONT_SIZES[index + by];
    if (!next) return;
    this.font = next[0];
    localStorage.setItem("font", this.font);
    cx.notify();
  }

  fontButton(id, label, by, t) {
    const index = FONT_SIZES.findIndex(([name]) => name === this.font);
    const enabled = Boolean(FONT_SIZES[index + by]);
    return div().id(id).flex_none().px(6).py(2).rounded(5).text_size(12)
      .text_color(enabled ? t.muted : t.dim)
      .when(enabled, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => this.zoomFont(by, cx)))
      .child(label);
  }

  // Section heights that fit the panel. The commit list takes what is left.
  heights() {
    const handles = this.file ? 2 : 1;
    const room = Math.max(0, (this.panelHeight || 600) - this.headerHeight() - handles * HANDLE);
    const share = room / (handles + 1);
    const diff = this.file
      ? clamp(this.sizes.diff ?? share, MIN_DIFF, Math.max(MIN_DIFF, room - MIN_LIST - MIN_DETAIL))
      : 0;
    const detail = clamp(this.sizes.detail ?? share, MIN_DETAIL, Math.max(MIN_DETAIL, room - MIN_LIST - diff));
    return { detail: Math.round(detail), diff: Math.round(diff), room };
  }

  startDrag(section, event, cx) {
    this.drag = { section, y: event.position.y, from: this.heights() };
    cx.stop_propagation();
    cx.notify();
  }

  moveDrag(event, cx) {
    if (!this.drag) return;
    // Released outside the window: no mouse-up arrived.
    if (event.pressed_button !== "left") return this.endDrag(cx);
    // Events are in window px; sizes are written before zoom.
    const up = (this.drag.y - event.position.y) / (settings().zoom || 1);
    const { section, from } = this.drag;
    if (section === "detail") {
      // The divider under the list: the list and the commit details trade space.
      this.sizes.detail = clamp(from.detail + up, MIN_DETAIL, from.room - MIN_LIST - from.diff);
    } else {
      // The divider above the diff: the commit details and the diff trade space.
      const moved = clamp(up, MIN_DIFF - from.diff, from.detail - MIN_DETAIL);
      this.sizes.diff = from.diff + moved;
      this.sizes.detail = from.detail - moved;
    }
    cx.notify();
  }

  endDrag(cx) {
    if (!this.drag) return;
    this.drag = null;
    localStorage.setItem("sizes", JSON.stringify(this.sizes));
    cx.notify();
  }

  handle(section, t) {
    const active = this.drag?.section === section;
    return v_flex().id(`resize-${section}`).h(HANDLE).w_full().flex_none().justify_center().cursor_row_resize()
      .hover((s) => s.bg(t.accent + "40")).when(active, (e) => e.bg(t.accent + "40"))
      .on_mouse_down("left", (e, cx) => this.startDrag(section, e, cx))
      .child(div().h(1).w_full().bg(active ? t.accent : t.border));
  }

  row(r, index, t, mono, graphWidth) {
    const graph = div().w(graphWidth).flex_none().overflow_hidden().whitespace_nowrap()
      .font_family(mono).text_color(t.accent).child(r.graph);
    const line = h_flex().id(`row-${r.hash ?? index}`).w_full().h(this.px(ROW)).flex_none().px(10).gap(8).items_center().child(graph);
    if (!r.hash) return line;
    return line.cursor_pointer()
      .when(this.selected === r.hash, (e) => e.bg(t.selected))
      .hover((s) => s.bg(t.hover))
      .child(div().flex_none().font_family(mono).text_size(this.px(11)).text_color(t.dim).child(r.short))
      .children(r.refs.slice(0, 2).map((ref) =>
        div().flex_none().max_w(this.px(110)).truncate().px(5).rounded(4).border_1().border_color(t.border)
          .text_size(this.px(10)).text_color(ref.startsWith("HEAD") ? t.accent : t.muted)
          .child(ref.replace("HEAD -> ", ""))))
      .when(r.refs.length > 2, (e) => e.child(div().flex_none().text_size(this.px(10)).text_color(t.dim).child(`+${r.refs.length - 2}`)))
      .child(div().flex_1().min_w(0).truncate().child(r.subject))
      .child(div().flex_none().text_size(this.px(11)).text_color(t.dim).child(ago(r.time)));
  }

  details(t, mono, height) {
    const d = this.detail;
    const box = v_flex().id("detail").absolute().inset_0().overflow_y_scroll().p(12).gap(4);
    const frame = (content) => div().h(height).flex_none().relative().child(content);
    if (!d) return frame(box.child(div().text_color(t.dim).child("Loading commit…")));
    if (d.error) return frame(box.child(div().text_color(t.ansi1).child(d.error)));
    return frame(box
      .child(div().font_family(mono).text_size(this.px(11)).text_color(t.dim).child(this.selected))
      .child(div().text_size(this.px(11)).text_color(t.muted).child(`${d.author} <${d.email}> · ${d.date}`))
      .child(v_flex().flex_none().py(6).children(d.body.split("\n").map((l) => div().min_h(this.px(18)).child(l))))
      .children(d.files.map((f) =>
        h_flex().id(`file-${f.path}`).h(this.px(22)).px(6).gap(8).flex_none().items_center().rounded(5).font_family(mono).text_size(this.px(11))
          .cursor_pointer().when(this.file === f.path, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => this.pickFile(f.path, cx))
          .child(div().flex_1().min_w(0).truncate().child(f.path))
          .when(f.add === "-", (e) => e.child(div().text_color(t.dim).child("binary")))
          .when(f.add !== "-", (e) => e
            .child(div().text_color(t.ansi2).child(`+${f.add}`))
            .child(div().text_color(t.ansi1).child(`−${f.del}`))))));
  }

  diffRow({ kind, number, text, spans }, t, size) {
    const height = diffRowHeight(size);
    if (kind === "@") return div().w_full().h(height).flex_none().px(12).truncate().bg(t.raised).text_color(t.dim).child(text);
    return h_flex().w_full().h(height).flex_none().gap(10).items_center()
      .when(kind === "+", (e) => e.bg(t.ansi2 + "18")).when(kind === "-", (e) => e.bg(t.ansi1 + "18"))
      .child(div().w(Math.ceil(charWidth(size) * 5)).flex_none().text_right().text_color(t.dim).child(number === undefined ? "" : String(number)))
      .child(h_flex().flex_1().min_w(0).whitespace_nowrap().children((spans ?? [[text, null]]).map(([part, color]) =>
        div().flex_none().whitespace_nowrap().when(color !== null, (e) => e.text_color(t[color])).child(part))));
  }

  diffView(t, mono, height) {
    const rows = this.diff ?? [{ kind: "", text: "Loading diff…" }];
    const size = this.px(12), rowHeight = diffRowHeight(size);
    // The longest line, plus the gutter and its gap.
    const width = this.diff ? (this.diffColumns + 5) * charWidth(size) + 24 : 0;
    return v_flex().h(height).flex_none()
      .child(h_flex().h(this.px(26)).flex_none().px(12).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().flex_1().min_w(0).truncate().text_size(this.px(12)).text_color(t.muted).child(this.file))
        .child(div().id("diff-close").px(6).rounded(4).cursor_pointer().text_color(t.dim).hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => this.pickFile(this.file, cx)).child("×")))
      .child(div().flex_1().min_h(0).relative().font_family(mono).text_size(size)
        // The scrollbar wrapper drops absolute positioning, so the area is sized instead.
        // An id per file opens each one scrolled to the left.
        .child(div().id(`diff-x-${this.selected}-${this.file}`).size_full().overflow_x_scrollbar()
          .child(div().w_full().min_w(width).h_full().child(v_virtual_list("diff-list", rows.length, rowHeight, (i) => String(i),
            (range) => rows.slice(range.start, range.end).map((r) => this.diffRow(r, t, size))).size_full())))
        .child(Scrollbar.vertical("diff-list").viewport_from_layout().absolute().inset_0()));
  }

  render(cx) {
    // Switching tab or pane, or `cd`, redraws: follow it without waiting for the poll.
    const { cwd, on } = this.location();
    if (JSON.stringify([cwd, on]) !== this.key) this.refresh(cx);

    const t = theme(), mono = settings().font_family ?? "JetBrains Mono";
    const rows = this.rows;
    const commits = rows.filter((r) => r.hash).length;
    // A very branchy history is clipped rather than pushing the subjects off.
    const graphWidth = Math.min(this.px(96), Math.max(1, ...rows.map((r) => r.graph.trimEnd().length)) * this.px(8));
    const name = (this.root ?? cwd ?? "").split("/").filter(Boolean).pop() ?? "";

    const size = this.heights();

    return v_flex().id("git-history").size_full().min_h(0)
      .on_size_change(({ height }, cx) => {
        if (height !== this.panelHeight) { this.panelHeight = height; cx.notify(); }
      })
      .on_window_mouse_move((e, cx) => this.moveDrag(e, cx))
      .on_window_mouse_up("left", (_e, cx) => this.endDrag(cx)).rounded(10).overflow_hidden()
      .bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(this.px(12))
      .child(h_flex().h(this.headerHeight()).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().flex_none().text_size(this.px(13)).font_semibold().child("History"))
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted)
          .child(this.root ? `${name} · ${this.head}` : name))
        .when(commits > 0, (e) => e.child(div().flex_none().text_size(this.px(11)).text_color(t.dim)
          .child(commits === LIMIT ? `latest ${LIMIT}` : `${commits} commits`)))
        .child(h_flex().flex_none().items_center()
          .child(this.fontButton("font-smaller", "A−", -1, t))
          .child(this.fontButton("font-larger", "A+", 1, t))))
      .when(Boolean(this.message), (e) => e.child(div().p(14).text_color(t.dim).child(this.message)))
      .when(!this.message, (e) => e.child(div().flex_1().min_h(0).relative()
        .child(div().absolute().inset_0().child(v_virtual_list("history-list", rows.length, this.px(ROW), (i) => rows[i].hash ?? `graph-${i}`,
          (range) => rows.slice(range.start, range.end).map((r, i) => this.row(r, range.start + i, t, mono, graphWidth))).size_full()
          .on_item_click((key, cx) => { if (!key.startsWith("graph-")) this.pick(key, cx); })))
        .child(Scrollbar.vertical("history-list").viewport_from_layout().absolute().inset_0())))
      .when(Boolean(this.selected), (e) => e.child(this.handle("detail", t)).child(this.details(t, mono, size.detail)))
      .when(Boolean(this.file), (e) => e.child(this.handle("diff", t)).child(this.diffView(t, mono, size.diff)));
  }
}
