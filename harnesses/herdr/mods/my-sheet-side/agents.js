import { div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, terminals, panes, focused, spaces, hc, exec, home, readTextFile, run, shared, setAgentOrder, window, layoutOptions } from "herdr";
import { claudeResetFromUsage, cooldownFor, cooldownTooltip, mergePoolUsage } from "./cooldown.js";
import { agentTitle, rowDisplay } from "./row.js";

// "todo" marks an idle agent for follow-up; sorted below blocked/done and above working/idle.
// "scheduled" marks an idle agent that wakes itself (a loop, a cron); it rests just above idle.
const rank = { blocked: 6, done: 5, todo: 4, working: 3, scheduled: 2, idle: 1 };
const urgency = status => rank[status] ?? 0;
const sections = { blocked: "Needs you", done: "Done", todo: "TODO", working: "Working", scheduled: "Scheduled", idle: "Idle" };
const tone = (t, state) => state === "todo" ? t.accent : state === "scheduled" ? t.muted : t[state];
export const groupedBySpace = () => shared("agents.sort") === "grouped";

// Claude Code writes away_summary recaps into the session transcript when the user returns.
async function latestRecap(pid) {
  const session = JSON.parse((await readTextFile(`${home()}/.claude/sessions/${pid}.json`)) ?? "null");
  if (!session?.sessionId) return null;
  const found = await exec("sh", ["-c", `grep -h '"subtype":"away_summary"' "$HOME"/.claude/projects/*/"$1".jsonl | tail -n 1`, "sh", session.sessionId]);
  const line = found.stdout.trim();
  return line ? wrapped(JSON.parse(line).content.replace(/\s*\(disable recaps in \/config\)$/, ""), 48) : null;
}

// Tooltips don't wrap automatically, so insert line breaks explicitly.
const wrapped = (text, width) => text.replace(new RegExp(`(.{1,${width}})(\\s+|$)`, "g"), "$1\n").trim();

const CLAUDE_POLL_MS = 120_000;

async function readClaudeOAuthToken(now) {
  try {
    const raw = await readTextFile(`${home()}/.claude/.credentials.json`);
    const oauth = raw ? JSON.parse(raw)?.claudeAiOauth : null;
    if (oauth?.accessToken && (oauth.expiresAt === undefined || oauth.expiresAt > now)) return oauth.accessToken;
  } catch {}
  try {
    const raw = await readTextFile(`${home()}/.pi/agent/auth.json`);
    const oauth = raw ? JSON.parse(raw)?.anthropic : null;
    if (oauth?.type === "oauth" && oauth.access && oauth.expires > now) return oauth.access;
  } catch {}
  return null;
}

async function fetchClaudeCooldown(now) {
  const token = await readClaudeOAuthToken(now);
  if (!token) return null;
  try {
    const res = await fetch("https://api.anthropic.com/api/oauth/usage", {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        "anthropic-beta": "oauth-2025-04-20",
      },
    });
    if (!res.ok) return null;
    return claudeResetFromUsage(await res.json(), now);
  } catch {
    return null;
  }
}

// Each agent's title. A tab holding several agents names each by its own title.
function titlesFor(list, terminalsByAddress) {
  const leads = new Map();
  for (const pane of panes()) {
    if (!pane.terminal) continue;
    const lead = leads.get(pane.tab);
    if (!lead || (!lead.program?.agent && (pane.program?.agent || (!lead.focused && pane.focused)))) leads.set(pane.tab, pane);
  }
  const tabs = new Map(spaces().flatMap(s => s.tabs).map(tab => [tab.id, tab]));
  const counts = new Map();
  for (const a of list) counts.set(a.tab, (counts.get(a.tab) ?? 0) + 1);
  return new Map(list.map(a => {
    const lead = counts.get(a.tab) > 1 ? a : (leads.get(a.tab) ?? a);
    return [a.address, agentTitle(tabs.get(a.tab), lead, terminalsByAddress.get(lead.terminal ?? lead.address))];
  }));
}

function age(ms) {
  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return "<1m";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

function appIcon(program, size, t) {
  if (!program?.icon) return null;
  return program.tint
    ? svg(program.icon).size(size).flex_none().text_color(t.foreground)
    : image(program.icon).size(size).flex_none();
}

function mark(t, status, compact = false) {
  if (status === "blocked") return h_flex().h(18).px(compact ? 4 : 6).flex_none().items_center().justify_center().rounded(5)
    .bg(t.blocked + "26").text_color(t.blocked).text_size(10.5).font_semibold().child(compact ? "!" : "Needs you");
  const slot = h_flex().w(14).flex_none().items_center().justify_center();
  if (status === "working") return slot.child(svg("mods/workspace-chrome/spinner.svg").size(12).text_color(t.working).spin(900));
  const dot = div().size(7).rounded_full();
  if (status === "idle") return slot.child(dot.border(1.5).border_color(t.idle ?? t.dim));
  return status === "done" ? slot.child(dot.bg(t.done)) : slot;
}

// Map of agent address -> whether helper rows are folded; read fresh so multiple mod instances don't overwrite each other.
function helperChoices() {
  try {
    const value = JSON.parse(localStorage.getItem("helpers.folded") ?? "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}
const saveHelperChoices = choices => localStorage.setItem("helpers.folded", JSON.stringify(choices));

export class AgentList {
  constructor(cx, persist) {
    this.persist = persist;
    this.idleOpen = localStorage.getItem("idle.open") === "true";
    this.folded = new Set();
    this.pendingPins = new Map();
    this.writingPins = new Set();
    this.restoringPins = new Set();
    try { this.changed = JSON.parse(localStorage.getItem("agents.changed") ?? "{}"); }
    catch { this.changed = {}; }
    if (!this.changed || typeof this.changed !== "object" || Array.isArray(this.changed)) this.changed = {};
    this.recaps = new Map();
    try { this.pools = JSON.parse(localStorage.getItem("usagePools") ?? "{}"); } catch { this.pools = {}; }
    if (!this.pools || typeof this.pools !== "object" || Array.isArray(this.pools)) this.pools = {};
    this.claudePollAt = 0;
    this.pollingClaude = false;

    if (persist) cx.timer.every(30000, cx => { if (window()?.visible && agents().length) cx.notify(); });
  }

  restorePins(all) {
    const stored = localStorage.getItem("agents.pendingPins");
    if (!stored) return;
    let pins;
    try { pins = JSON.parse(stored); } catch { return; }
    if (!Array.isArray(pins) || !pins.length) return;

    const live = new Map(all.filter(terminal => terminal.state === "live").map(terminal => [terminal.address, terminal]));
    // The core's label is the confirmation, even if the write was sent earlier.
    const pending = pins.filter(address => {
      if (typeof address !== "string" || !address) return false;
      const terminal = live.get(address);
      if (!terminal || terminal.labels?.["herdr.pinned"]) {
        this.restoringPins.delete(address);
        return !terminal;
      }
      if (!this.restoringPins.has(address)) {
        this.restoringPins.add(address);
        run("terminal.pin", { terminal: address, pinned: true });
      }
      return true;
    });
    if (pending.length !== pins.length) localStorage.setItem("agents.pendingPins", JSON.stringify(pending));
  }

  togglePin(agent, cx) {
    const request = this.pendingPins.get(agent.address);
    this.writePin(agent.address, !(request?.visible ? request.pinned : agent.pinned), cx);
  }

  writePin(address, pinned, cx) {
    const request = { pinned, accepted: false, visible: true };
    this.pendingPins.set(address, request);
    this.hovered = null;
    cx.notify();
    // The feedback can expire while an older request still holds up this one.
    cx.timer.after(4000, cx => {
      if (this.pendingPins.get(address) !== request) return;
      request.visible = false;
      if (request.accepted) this.pendingPins.delete(address);
      cx.notify();
    });

    // Use the same core label as terminal.pin, with a result we can check.
    // Serialize clicks on one row so a slow pin cannot overwrite a newer unpin.
    if (this.writingPins.has(address)) return;
    this.writingPins.add(address);
    cx.spawn(async cx => {
      try {
        for (let next = this.pendingPins.get(address); next; next = this.pendingPins.get(address)) {
          let accepted = false;
          try {
            const result = await hc(["label", address, `herdr.pinned=${next.pinned ? "1" : ""}`]);
            accepted = result.code === 0;
          } catch {}
          if (this.pendingPins.get(address) !== next) continue;
          if (accepted && next.visible) next.accepted = true;
          else this.pendingPins.delete(address);
          cx.notify();
          break;
        }
      } finally {
        this.writingPins.delete(address);
      }
    });
  }

  syncUsage(list, all, now, cx) {
    if (mergePoolUsage(this.pools, all, now)) localStorage.setItem("usagePools", JSON.stringify(this.pools));
    if (!this.persist || window()?.visible === false || this.pollingClaude) return;
    if (!list.some(a => a.app === "claude-code" && !a.address.includes("/"))) return;
    const claudeEntry = this.pools[":claude"];
    if (now - this.claudePollAt < CLAUDE_POLL_MS || (claudeEntry && now - claudeEntry.at < CLAUDE_POLL_MS)) return;
    this.claudePollAt = now;
    this.pollingClaude = true;
    cx.spawn(async cx => {
      try {
        const result = await fetchClaudeCooldown(Date.now());
        if (!result?.checked) return;
        const at = Date.now();
        if (!this.pools[":claude"] || at >= this.pools[":claude"].at) {
          this.pools[":claude"] = { resetAt: result.resetAt, at };
          localStorage.setItem("usagePools", JSON.stringify(this.pools));
          cx.notify();
        }
      } finally {
        this.pollingClaude = false;
      }
    });
  }

  isTodo(a) {
    return a.status === "idle" && this.todo.has(a.address);
  }

  isScheduled(a) {
    return a.status === "idle" && this.scheduled.has(a.address) && !this.todo.has(a.address);
  }

  remember(list, all, cx) {
    const todos = new Set(list.filter(a => this.isTodo(a)).map(a => a.address));
    for (const address of [...this.recaps.keys()]) if (!todos.has(address)) this.recaps.delete(address);
    for (const a of list) if (todos.has(a.address) && !this.recaps.has(a.address)) this.recall(a, all, cx);
  }

  // Only local Claude Code sessions write away recaps; re-check on hover since one may arrive while idle.
  recall(a, all, cx) {
    this.recaps.set(a.address, this.recaps.get(a.address) ?? null);
    const pid = all.find(k => k.address === a.address)?.foreground?.pid;
    if (a.app !== "claude-code" || a.address.includes("/") || !pid) return;
    cx.spawn(async cx => {
      const recap = await latestRecap(pid);
      if (!recap) return;
      this.recaps.set(a.address, recap);
      cx.notify();
    });
  }

  cooldown(t, a, resetAt, recap = null) {
    return h_flex().id(`cooldown-${a.address}`).w(14).h(18).flex_none().items_center().justify_center()
      .text_color(t.blocked).tooltip(cooldownTooltip(resetAt, this.now, recap))
      .child(svg("mods/my-sheet-side/cooldown.svg").size(12));
  }

  bookmark(t, a) {
    const recap = this.recaps.get(a.address);
    const mark = h_flex().id(`todo-mark-${a.address}`).w(14).flex_none().justify_center()
      .text_color(recap ? t.accent : t.dim)
      .child(svg("mods/my-sheet-side/bookmark.svg").size(12));
    return recap ? mark.tooltip(recap) : mark;
  }

  clock(t, a) {
    return h_flex().id(`scheduled-mark-${a.address}`).w(14).flex_none().justify_center()
      .text_color(t.dim).child(svg("mods/workspace-chrome/clock.svg").size(12));
  }

  statusMark(t, a, status, compact = false, singleSlot = false) {
    const resetAt = cooldownFor(a, this.terminalsByAddress.get(a.address), this.pools, this.now);
    const todo = this.isTodo(a);
    if (resetAt && todo && !singleSlot) return h_flex().flex_none().items_center().gap(4).child(this.bookmark(t, a)).child(this.cooldown(t, a, resetAt));
    if (resetAt) return this.cooldown(t, a, resetAt, todo ? this.recaps.get(a.address) : null);
    if (todo) return this.bookmark(t, a);
    return this.isScheduled(a) ? this.clock(t, a) : mark(t, status, compact);
  }

  hoverButton(t, id, glyph, tip, act) {
    return div().id(id).p(2).rounded(4).flex_none().text_color(t.dim).cursor_pointer()
      .hover(s => s.bg(t.hover).text_color(t.foreground))
      .tooltip(tip)
      .on_click((_e, cx) => {
        cx.stop_propagation();
        act(cx);
      })
      .child(svg(`mods/workspace-chrome/${glyph}.svg`).size(13));
  }

  // Priority order: the most urgent section first. Inside a section a space's agents
  // sit together, and the space that changed most recently leads.
  clusteredBySpace(items) {
    const since = ({ agent }) => this.changed[agent.address].at;
    const cluster = item => `${item.state} ${item.agent.space}`;
    const freshest = new Map();
    for (const item of items) freshest.set(cluster(item), Math.max(freshest.get(cluster(item)) ?? 0, since(item)));
    items.sort((x, y) => urgency(y.state) - urgency(x.state)
      || freshest.get(cluster(y)) - freshest.get(cluster(x))
      || x.agent.space.localeCompare(y.agent.space)
      || since(y) - since(x)
      || y.agent.seq - x.agent.seq);
  }

  track(list, now) {
    let dirty = false;
    for (const a of list) {
      const status = a.status === "done" ? "idle" : a.status;
      const previous = this.changed[a.address];
      if ((previous?.s ?? previous?.status) === status) continue;
      this.changed[a.address] = { s: status, at: now };
      dirty = true;
    }
    if (!dirty) return;
    const addresses = new Set(list.map(a => a.address));
    for (const [address, entry] of Object.entries(this.changed)) {
      if (!addresses.has(address) && now - entry.at > 30 * 86400000) {
        delete this.changed[address];
      }
    }
    // A fold outlives its agent only as long as the agent's age record does.
    if (this.persist) {
      const choices = helperChoices();
      const stale = Object.keys(choices).filter(a => !addresses.has(a) && !(a in this.changed));
      if (stale.length) { for (const a of stale) delete choices[a]; saveHelperChoices(choices); }
    }
    if (this.persist) localStorage.setItem("agents.changed", JSON.stringify(this.changed));
  }

  row(t, a, title, members, now, byPriority, folded, forced, all) {
    const toggle = (_e, cx) => {
      cx.stop_propagation();
      saveHelperChoices({ ...helperChoices(), [a.address]: !folded });
      cx.notify();
    };
    const duration = age(now - this.changed[a.address].at);
    const pic = appIcon(a.program, 15, t);
    // Without a space header above (priority, pinned) the row names its space.
    const { name, subtitle } = rowDisplay(a, title, { showSpace: byPriority || a.pinned });
    const helperStatus = members.reduce((top, kid) => urgency(kid.status) > urgency(top) ? kid.status : top, null);
    const marked = this.todo.has(a.address);
    const looped = this.scheduled.has(a.address);
    const pin = this.hoverButton(t, `pin-${a.address}`, a.pinned ? "pin-off" : "pin", a.pinned ? "Unpin" : "Pin to the top",
      cx => this.togglePin(a, cx));
    const todo = this.hoverButton(t, `todo-${a.address}`, marked ? "circle-check" : "square", marked ? "Clear TODO" : "Mark as TODO",
      cx => {
        hc(["label", a.address, marked ? "todo=" : "todo=1"]);
        // The row moves away from under the pointer, and no hover-out comes.
        this.hovered = null;
        cx.notify();
      });
    const schedule = this.hoverButton(t, `schedule-${a.address}`, "clock", looped ? "Clear scheduled" : "Mark as scheduled",
      cx => {
        hc(["label", a.address, looped ? "scheduled=" : "scheduled=1"]);
        this.hovered = null;
        cx.notify();
      });
    return h_flex().id(`agent-${a.address}`).h(42).px(8).gap(7).rounded(7).flex_none().items_center()
      .when(a.focused, el => el.bg(t.selected))
      .hover(s => s.bg(t.hover)).cursor_pointer()
      .on_hover((over, cx) => {
        if (over) this.hovered = a.address;
        else if (this.hovered === a.address) this.hovered = null;
        if (over && this.isTodo(a)) this.recall(a, all, cx);
        cx.notify();
      })
      .on_click(() => run("pane.focus", { pane: a.pane }))
      .when(Boolean(pic), el => el.child(div().id(`agent-icon-${a.address}`).flex_none().child(pic)
        .when(members.length > 0 && !forced, icon => icon.on_click(toggle))))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(div().truncate().text_size(13).line_height("16px").text_color(a.status === "idle" && !a.focused ? t.muted : t.foreground).child(name))
        .when(Boolean(subtitle), el => el.child(div().truncate().text_size(11).line_height("14px").text_color(t.dim).child(subtitle))))
      .when(members.length > 0, el => el.child(h_flex().id(`helper-fold-${a.address}`).gap(2).flex_none().items_center()
        .text_size(11.5).text_color(folded ? t[helperStatus] ?? t.dim : t.dim)
        .when(!forced, btn => btn.h(18).px(3).rounded(4).cursor_pointer()
          .hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click(toggle).tooltip(folded ? "Show helpers" : "Hide helpers"))
        .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11))
        .when(folded, btn => btn.child(String(members.length)))))
      .when(this.hovered === a.address, el => el.child(todo).child(schedule).child(pin))
      .when(this.hovered !== a.address, el => el.child(div().flex_none().text_size(11.5).text_color(t.dim).child(duration)))
      .child(this.statusMark(t, a, a.status, byPriority && !a.pinned));
  }

  subRow(t, parent, { terminal: k, status, lines }, shown, listed, byPriority) {
    const pic = appIcon(k.program, 14, t);
    const name = k.name || k.template || k.program?.name || k.address;
    return h_flex().id(`helper-${parent}-${k.address}`).h(26).pl(28).pr(8).rounded(7).flex_none().items_center()
      .when(k.address === shown, el => el.bg(t.selected)).hover(s => s.bg(t.hover)).cursor_pointer()
      .on_click(() => run(listed.has(k.address) ? "pane.focus" : "terminal.peek", { terminal: k.address }))
      .children(lines.map(line => div().self_start().mt(-4).w(9).h(17).mr(4).flex_none()
        .when(Boolean(line), el => el.border_l(1.5).border_color(t.input))
        .when(line === "└" || line === "├", el => el.border_b(1.5).rounded_bl(6))))
      .when(Boolean(pic), el => el.child(div().mr(8).child(pic)))
      .child(div().flex_1().min_w(0).truncate().text_color(k.address === shown ? t.foreground : t.muted).child(name))
      .when(name !== k.address, el => el.child(div().flex_none().mx(6).text_size(11).text_color(t.dim).child(k.address)))
      .child(this.statusMark(t, k, status, byPriority));
  }

  rows(t, rail, cx) {
    const all = terminals();
    const now = Date.now();
    this.now = now;
    this.todo = new Set(all.filter(k => k.labels?.todo).map(k => k.address));
    this.scheduled = new Set(all.filter(k => k.labels?.scheduled).map(k => k.address));
    this.terminalsByAddress = new Map(all.map(k => [k.address, k]));
    if (this.persist) this.restorePins(all);
    const list = agents().map(agent => {
      const request = this.pendingPins.get(agent.address);
      if (!request?.visible) return agent;
      if (request.accepted && agent.pinned === request.pinned) {
        this.pendingPins.delete(agent.address);
        return agent;
      }
      return { ...agent, pinned: request.pinned };
    });
    const listed = new Map(list.map(a => [a.address, a.status]));
    const families = new Map();
    for (const k of all) {
      if (!k.parent || k.state !== "live") continue;
      if (!families.has(k.parent)) families.set(k.parent, []);
      families.get(k.parent).push(k);
    }
    const tree = (parent, lead = []) => {
      const members = families.get(parent) ?? [];
      return members.flatMap((k, i) => {
        const last = i === members.length - 1;
        const status = listed.get(k.address) ?? (k.status === "error" ? "blocked" : k.status === "done" ? "idle" : k.status);
        return [{ terminal: k, status, lines: [...lead, last ? "└" : "├"] }, ...tree(k.address, [...lead, last ? "" : "│"])];
      });
    };
    const helpers = new Map(list.map(a => [a.address, tree(a.address)]));
    const nested = new Set([...helpers.values()].flatMap(ks => ks.map(k => k.terminal.address)));
    const status = a => [this.isTodo(a) ? "todo" : this.isScheduled(a) ? "scheduled" : a.status, ...helpers.get(a.address).map(k => k.status === "done" ? "idle" : k.status)]
      .reduce((top, next) => urgency(next) > urgency(top) ? next : top, null);
    this.track(list, now);
    this.syncUsage(list, all, now, cx);
    this.remember(list, all, cx);
    const top = list.filter(a => rail || a.pinned || !nested.has(a.address)).map(a => ({ agent: a, state: status(a) }));
    const byPriority = !groupedBySpace();
    if (byPriority) this.clusteredBySpace(top);
    const pinned = top.filter(item => item.agent.pinned);
    const rest = top.filter(item => !item.agent.pinned);

    const ordered = [...pinned, ...rest];
    setAgentOrder(ordered.map(({ agent }) => agent.address));
    // A fixed cell centered in the rail: the rail is wider where window buttons sit above it.
    if (rail) return ordered.map(({ agent: a }, i) => h_flex().flex_none().justify_center().child(h_flex().id(`agent-${a.address}`).w(36).h(26).px(1).gap(3)
      .rounded(6).flex_none().items_center().when(a.focused, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
      .tooltip(`${a.space_name} · ${a.tab_name}`).on_click(() => run("pane.focus", { pane: a.pane }))
      .child(h_flex().flex_1().min_w(0).justify_end().child(appIcon(a.program, 15, t) ?? div().text_color(a.focused ? t.foreground : t.muted).child(String(i + 1))))
      .child(this.statusMark(t, a, a.status, true, true))));

    const titles = titlesFor(ordered.map(({ agent }) => agent), this.terminalsByAddress);
    const shown = focused()?.agent;
    const groups = pinned.length ? [{ id: "pinned", label: "Pinned", members: pinned }] : [];
    for (const item of rest) {
      const { agent, state } = item;
      const section = state ?? "idle";
      const id = byPriority ? `status-${section}` : `space-${agent.space}`;
      if (groups.at(-1)?.id === id) groups.at(-1).members.push(item);
      else groups.push({ id, label: byPriority ? sections[section] : agent.space_name, members: [item], state: byPriority ? section : null });
    }
    return groups.flatMap(({ id, label, members, state }) => {
      const idle = state === "idle";
      const open = idle ? this.idleOpen : !this.folded.has(id);
      const top = members.reduce((top, { agent }) => urgency(agent.status) > urgency(top) ? agent.status : top, null);
      const header = h_flex().id(`agent-section-${id}`).mt(4).h(26).px(8).gap(7).flex_none().items_center().text_size(11.5)
        .text_color(idle ? t.muted : tone(t, state) ?? t.dim).child(div().font_medium().truncate().child(label))
        .when(byPriority || !open, el => el.child(div().text_color(t.dim).child(String(members.length))))
        .rounded(7).hover(s => s.bg(t.hover)).cursor_pointer()
        .on_click((_e, cx) => {
          if (idle) {
            this.idleOpen = !open;
            if (this.persist) localStorage.setItem("idle.open", String(this.idleOpen));
          } else if (open) this.folded.add(id);
          else this.folded.delete(id);
          cx.notify();
        })
        .child(div().flex_1())
        .when(!open && !byPriority && top && top !== "idle", el => el.child(mark(t, top, true)))
        .when(!open || idle, el => el.child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(13).text_color(t.dim)));
      const choices = helperChoices();
      return [header, ...(open ? members.flatMap(({ agent: a }) => {
        const kids = helpers.get(a.address);
        const forced = kids.some(k => k.status === "blocked");
        const folded = (choices[a.address] ?? layoutOptions().helpers === "folded") && !forced;
        return [this.row(t, a, titles.get(a.address), kids, now, byPriority, folded, forced, all),
          ...(folded ? [] : kids.map(k => this.subRow(t, a.address, k, shown, listed, byPriority)))];
      }) : [])];
    });
  }
}
