// tinyfab factory floor: the Factory page's live picture. Pure functions, no DOM, no fetch.
// floorModel() turns /api/board, /api/factory and /api/metrics into a scene; floorSvg() draws it as an SVG string.
// Everything shown comes from what the store recorded: no made-up activity.

export const MAX_BOXES = 6;

const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const STATE_LABEL = {
  queued: "queued",
  working: "being worked",
  checking: "being checked",
  awaiting_approval: "needs you",
  blocked: "blocked",
};

/** Roles that get their own outfit. Any other role gets the plain hard-hat ant. */
export const OUTFITS = { planner: "clipboard", builder: "wrench", reviewer: "magnifier", tester: "flask" };

const cap = (list, max) => ({ shown: list.slice(0, max), more: Math.max(0, list.length - max) });
const box = (t) => ({ id: t.id, state: t.state, brief: t.brief ?? "" });

/**
 * The scene: one entry per station, in order, then the truck.
 * - ant (agent stations only): its role, outfit, state (working when an agent holds a claim there,
 *   checking when a task there waits for its checks, napping otherwise) and the agents holding claims.
 * - belt: the station's active tasks; booth (human gates): the tasks waiting for a person.
 * - truck: the number of done tasks, from the factory counts (the board only returns the latest 30).
 * - metrics (optional, /api/metrics): the first agent's record on its ant's tag (`stats`: tasks shipped
 *   and first-try streak) and each agent station's passes today (`passedToday`). Null without metrics,
 *   and always null at a human-only station.
 */
export function floorModel(board, factory, metrics, max = MAX_BOXES) {
  const tasks = (board && board.tasks) || [];
  const agentStats = new Map(((metrics && metrics.agents) || []).map((a) => [a.name, { shipped: a.shipped ?? 0, streak: a.first_try_streak ?? 0 }]));
  const passedToday = new Map(((metrics && metrics.stations) || []).map((s) => [s.id, s.passed_today ?? 0]));
  const stations = ((board && board.stations) || []).map((s) => {
    const here = tasks.filter((t) => t.station === s.id && t.state !== "done" && t.state !== "cancelled");
    const human = !s.role;
    const gate = human || s.gate === "human";
    const atBooth = human ? here : here.filter((t) => t.state === "awaiting_approval");
    const onBelt = human ? [] : here.filter((t) => t.state !== "awaiting_approval");
    let ant = null;
    if (!human) {
      const working = here.filter((t) => t.state === "working");
      const agents = [...new Set(working.map((t) => t.agent_name).filter(Boolean))];
      const state = working.length ? "working" : here.some((t) => t.state === "checking") ? "checking" : "napping";
      ant = { role: s.role, outfit: OUTFITS[s.role] || "plain", state, agents, stats: (agents.length && agentStats.get(agents[0])) || null };
    }
    return {
      id: s.id,
      role: s.role ?? null,
      gate,
      ant,
      // A human-only station records approvals, not attempts, so it has no pass count to show.
      passedToday: metrics && !human ? (passedToday.get(s.id) ?? 0) : null,
      belt: cap(onBelt.map(box), max),
      booth: gate ? { ...cap(atBooth.map(box), max), waiting: atBooth.filter((t) => t.state === "awaiting_approval").length } : null,
    };
  });
  const done = ((factory && factory.stations) || []).reduce((n, s) => n + ((s.counts && s.counts.done) || 0), 0);
  const moving = tasks.some((t) => t.state === "working" || t.state === "checking");
  return { stations, truck: { done }, moving };
}

// ---------- drawing ----------
// Sizes in px. The ant shapes are the ones in ant.svg, drawn in its coordinates and scaled down.

const H = 214;
const BELT = 168; // top of the belt
const AGENT_W = 214;
const BOOTH_W = 150;
const TRUCK_W = 180;
const ANT_SCALE = 0.75;

function prop(kind, cx, cy) {
  switch (kind) {
    case "clipboard":
      return `<g><rect x="${cx - 13}" y="${cy - 16}" width="26" height="32" rx="3" class="fl-wood fl-ink" stroke-width="3"/>
        <rect x="${cx - 9}" y="${cy - 11}" width="18" height="23" class="fl-paper"/>
        <path d="M${cx - 6} ${cy - 5} h12 M${cx - 6} ${cy + 1} h12 M${cx - 6} ${cy + 7} h8" class="fl-line" stroke-width="2"/>
        <rect x="${cx - 6}" y="${cy - 19}" width="12" height="6" rx="2" class="fl-metal fl-ink" stroke-width="2"/></g>`;
    case "wrench":
      return `<g stroke-linecap="round"><path d="M${cx - 12} ${cy + 14} L${cx + 5} ${cy - 5}" class="fl-ink" stroke-width="9"/>
        <path d="M${cx - 12} ${cy + 14} L${cx + 5} ${cy - 5}" class="fl-metal-s" stroke-width="4"/>
        <circle cx="${cx + 8}" cy="${cy - 8}" r="8" class="fl-metal fl-ink" stroke-width="3"/>
        <path d="M${cx + 8} ${cy - 8} l6 -6" class="fl-ink" stroke-width="5"/></g>`;
    case "magnifier":
      return `<g stroke-linecap="round"><path d="M${cx - 3} ${cy + 3} L${cx - 13} ${cy + 13}" class="fl-ink" stroke-width="6"/>
        <circle cx="${cx + 4}" cy="${cy - 4}" r="10" class="fl-glass fl-ink" stroke-width="3"/>
        <path d="M${cx} ${cy - 9} q3 -2 7 0" class="fl-shine" stroke-width="2"/></g>`;
    case "flask":
      return `<g stroke-linejoin="round"><path d="M${cx - 4} ${cy - 16} h8 v10 l10 18 q2 5 -3 5 h-22 q-5 0 -3 -5 l10 -18 z" class="fl-paper fl-ink" stroke-width="3"/>
        <path d="M${cx - 9} ${cy + 6} h18 l3 6 q1 3 -2 3 h-20 q-3 0 -2 -3 z" class="fl-potion"/>
        <path d="M${cx - 6} ${cy - 16} h12" class="fl-ink" stroke-width="3" stroke-linecap="round"/></g>`;
    default:
      return `<g><rect x="${cx - 15}" y="${cy - 11}" width="30" height="22" rx="3" class="fl-card fl-ink" stroke-width="3"/>
        <path d="M${cx - 6} ${cy} h12" class="fl-tape" stroke-width="3" stroke-linecap="round"/></g>`;
  }
}

/** One ant, standing on the belt with its feet at (x, BELT). */
function antSvg(ant, x) {
  const working = ant.state === "working";
  const a = (cls) => (working ? ` class="${cls}"` : "");
  const tx = x - 160 * ANT_SCALE;
  const ty = BELT - 148 * ANT_SCALE;
  const hat = ant.outfit === "wrench" || ant.outfit === "plain";
  const arms = working
    ? `<path d="M160 102 l-6 -28"/><path d="M168 104 l4 -30"/>`
    : `<path d="M160 104 l-6 16"/><path d="M168 106 l6 15"/>`;
  const held = working ? prop(ant.outfit, 165, 60) : prop(ant.outfit, 214, 132);
  const eyes = working || ant.state === "checking"
    ? `<g${a("fl-blink")}><circle cx="193" cy="101" r="5.5" class="fl-paper fl-ink" stroke-width="2"/><circle cx="195" cy="102" r="2.4" class="fl-dot"/></g>`
    : `<path d="M188 101 q5 4 10 0" class="fl-ink" stroke-width="2.5" stroke-linecap="round"/>`;
  return `<g transform="translate(${tx.toFixed(1)} ${ty.toFixed(1)}) scale(${ANT_SCALE})">
    <g${a("fl-bob")}>
      <g class="fl-ink" stroke-width="3.5" stroke-linecap="round">
        <path${a("fl-leg-a")} d="M142 118 l-8 30"/><path${a("fl-leg-b")} d="M158 118 l0 30"/><path${a("fl-leg-a")} d="M172 116 l8 32"/>
        <path${a("fl-leg-b")} d="M146 120 l-12 28" opacity="0.45"/><path${a("fl-leg-a")} d="M160 120 l2 28" opacity="0.45"/><path${a("fl-leg-b")} d="M174 118 l12 30" opacity="0.45"/>
      </g>
      <ellipse cx="128" cy="108" rx="22" ry="17" class="fl-body fl-ink" stroke-width="3"/>
      <path d="M114 101 q14 -6 28 0" class="fl-stripe" stroke-width="3" stroke-linecap="round"/>
      <ellipse cx="158" cy="110" rx="14" ry="11" class="fl-body fl-ink" stroke-width="3"/>
      <g class="fl-ink" stroke-width="3.5" stroke-linecap="round">${arms}</g>
      ${held}
      <circle cx="188" cy="100" r="15" class="fl-head fl-ink" stroke-width="3"/>
      <g${a("fl-antenna")} class="fl-ink" stroke-width="3" stroke-linecap="round"><path d="M194 87 q10 -12 22 -12"/><circle cx="217" cy="75" r="2.5" class="fl-dot"/></g>
      ${hat ? `<path d="M172 92 q16 -22 32 0 Z" class="fl-hat fl-ink" stroke-width="3" stroke-linejoin="round"/><path d="M168 93 h40" class="fl-ink" stroke-width="3.5" stroke-linecap="round"/>` : ""}
      ${eyes}
      <path d="M186 110 q5 4 10 0" class="fl-ink" stroke-width="2.5" stroke-linecap="round"/>
    </g>
  </g>`;
}

/** A task box with its id on it, a link to the task. */
function boxSvg(b, x, y) {
  const label = `Task #${b.id}, ${STATE_LABEL[b.state] || b.state}: ${b.brief}`;
  const cls = b.state === "awaiting_approval" ? "fl-box needs" : b.state === "blocked" ? "fl-box blocked" : b.state === "working" || b.state === "checking" ? "fl-box moving" : "fl-box";
  const band =
    b.state === "blocked"
      ? `<rect x="${x}" y="${y + 13}" width="26" height="7" class="fl-band-blocked"/>`
      : b.state === "working" || b.state === "checking"
        ? `<rect x="${x}" y="${y + 15}" width="26" height="5" class="fl-band-moving"/>`
        : "";
  return `<a href="#/task/${b.id}" class="${cls}" aria-label="${esc(label)}"><title>${esc(label)}</title>
    <rect x="${x}" y="${y}" width="26" height="20" rx="3" class="fl-card fl-ink" stroke-width="2"/>${band}
    <text x="${x + 13}" y="${y + 12}" class="fl-id">${b.id}</text></a>`;
}

/** Boxes stacked from (x, bottom) up: `cols` per row, then "+N" above. */
function stack(c, x, bottom, cols) {
  const boxes = c.shown.map((b, i) => boxSvg(b, x + (i % cols) * 28, bottom - 20 - Math.floor(i / cols) * 22)).join("");
  const rows = Math.ceil(c.shown.length / cols);
  const more = c.more ? `<text x="${x}" y="${bottom - rows * 22 - 6}" class="fl-small">+${c.more} more</text>` : "";
  return boxes + more;
}

function label(x, y, text, cls = "fl-label") {
  return `<text x="${x}" y="${y}" class="${cls}" text-anchor="middle">${esc(text)}</text>`;
}

/** The tag under an agent's name: "7 shipped · 3 in a row", the streak part only when there is one. */
export function statsText(stats) {
  if (!stats) return "";
  return `${stats.shipped} shipped` + (stats.streak ? ` · ${stats.streak} in a row` : "");
}

/** The station sign: its id, then "· N today" when the metrics are known. */
function signText(s, name = s.id) {
  return s.passedToday == null ? name : `${name} · ${s.passedToday} today`;
}

function agentCell(s, x0) {
  const cx = x0 + 62;
  const ant = s.ant;
  const who = ant.agents.length ? ant.agents[0] + (ant.agents.length > 1 ? ` +${ant.agents.length - 1}` : "") : "";
  const status = ant.state === "working" ? "working" : ant.state === "checking" ? "waiting for checks" : "napping";
  const zzz =
    ant.state === "napping"
      ? `<g class="fl-zzz"><text x="${cx + 34}" y="104" class="fl-z">z</text><text x="${cx + 42}" y="92" class="fl-z">z</text><text x="${cx + 51}" y="78" class="fl-z big">Z</text></g>`
      : "";
  return `<g class="fl-station ${ant.state}" data-station="${esc(s.id)}">
    ${label(cx, 22, who || s.role, who ? "fl-name" : "fl-label")}
    ${label(cx, 38, status, "fl-small")}
    ${who && ant.stats ? label(cx, 54, statsText(ant.stats), "fl-tag") : ""}
    ${antSvg(ant, cx)}${zzz}
    ${stack(s.belt, x0 + 124, BELT, 3)}
    ${label(x0 + AGENT_W / 2, BELT + 40, signText(s), "fl-station-id")}
  </g>`;
}

function boothCell(s, x0) {
  const waiting = s.booth.waiting;
  const flag = waiting
    ? `<path d="M${x0 + 78} ${BELT - 88} l26 7 l-26 7 z" class="fl-flag up fl-ink" stroke-width="2"/>`
    : `<path d="M${x0 + 78} ${BELT - 30} l18 5 l-18 5 z" class="fl-flag fl-ink" stroke-width="2"/>`;
  return `<g class="fl-booth${waiting ? " waiting" : ""}" data-station="${esc(s.id)}">
    ${label(x0 + BOOTH_W / 2, 22, waiting ? `needs you: ${waiting}` : "your checkpoint", waiting ? "fl-name needs" : "fl-label")}
    <path d="M${x0 + 8} ${BELT - 58} l32 -20 l32 20 z" class="fl-roof fl-ink" stroke-width="3" stroke-linejoin="round"/>
    <rect x="${x0 + 14}" y="${BELT - 58}" width="52" height="58" class="fl-wall fl-ink" stroke-width="3"/>
    <rect x="${x0 + 24}" y="${BELT - 48}" width="32" height="20" rx="2" class="fl-glass fl-ink" stroke-width="2.5"/>
    <path d="M${x0 + 78} ${BELT} V${BELT - 90}" class="fl-ink" stroke-width="3" stroke-linecap="round"/>
    ${flag}
    ${stack(s.booth, x0 + 90, BELT, 2)}
    ${label(x0 + BOOTH_W / 2, BELT + 40, s.role ? `${s.id}: human gate` : s.id, "fl-station-id")}
  </g>`;
}

function truckCell(truck, x0) {
  const n = truck.done;
  const loaded = Math.min(n, MAX_BOXES);
  const boxes = Array.from({ length: loaded }, (_, i) => {
    const x = x0 + 22 + (i % 3) * 30;
    const y = BELT - 12 - Math.floor(i / 3) * 22;
    return `<rect x="${x}" y="${y}" width="26" height="20" rx="3" class="fl-card fl-ink" stroke-width="2"/><path d="M${x + 8} ${y + 10} l4 4 l7 -8" class="fl-check" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>`;
  }).join("");
  return `<g class="fl-truck">
    ${label(x0 + TRUCK_W / 2 - 10, 22, n ? `${n} done` : "nothing done yet", "fl-name")}
    ${label(x0 + TRUCK_W / 2 - 10, 38, "ready for a person", "fl-small")}
    ${boxes}
    <rect x="${x0 + 14}" y="${BELT + 8}" width="104" height="14" rx="2" class="fl-truck-bed fl-ink" stroke-width="3"/>
    <path d="M${x0 + 118} ${BELT + 22} V${BELT - 18} h26 l16 20 v20 z" class="fl-truck-cab fl-ink" stroke-width="3" stroke-linejoin="round"/>
    <path d="M${x0 + 124} ${BELT - 12} h16 l10 13 h-26 z" class="fl-glass fl-ink" stroke-width="2"/>
    <circle cx="${x0 + 40}" cy="${BELT + 26}" r="9" class="fl-wheel fl-ink" stroke-width="3"/>
    <circle cx="${x0 + 140}" cy="${BELT + 26}" r="9" class="fl-wheel fl-ink" stroke-width="3"/>
    ${label(x0 + TRUCK_W / 2 - 10, BELT + 40, "done", "fl-station-id")}
  </g>`;
}

/** The whole floor as one SVG string, ready for innerHTML. Text from tasks and agents is escaped. */
export function floorSvg(model) {
  let x = 8;
  const cells = [];
  for (const s of model.stations) {
    if (s.ant) {
      cells.push(agentCell(s, x));
      x += AGENT_W;
    }
    if (s.booth) {
      cells.push(boothCell(s, x));
      x += BOOTH_W;
    }
  }
  const beltEnd = x;
  cells.push(truckCell(model.truck, x));
  const width = x + TRUCK_W;
  const rollers = [];
  for (let r = 24; r < beltEnd - 8; r += 60) rollers.push(`<g class="fl-roller"><circle cx="${r}" cy="${BELT + 9}" r="5"/><path d="M${r - 3} ${BELT + 9} h6"/></g>`);
  const summary = model.stations
    .map((s) => {
      const n = s.belt.shown.length + s.belt.more + (s.booth ? s.booth.shown.length + s.booth.more : 0);
      const who = s.ant ? (s.ant.state === "working" ? `, ${s.ant.agents.join(", ") || "an agent"} working` : `, ant ${s.ant.state}`) : "";
      const record = s.ant && s.ant.state === "working" && s.ant.stats ? ` (${statsText(s.ant.stats)})` : "";
      const today = s.passedToday == null ? "" : `, ${s.passedToday} passed today`;
      return `${s.id}: ${n} task${n === 1 ? "" : "s"}${who}${record}${today}`;
    })
    .concat(`done: ${model.truck.done}`)
    .join("; ");
  return `<svg xmlns="http://www.w3.org/2000/svg" class="floor-svg${model.moving ? " moving" : ""}" viewBox="0 0 ${width} ${H}" width="${width}" height="${H}" role="group" aria-label="${esc(`Factory floor. ${summary}`)}">
    <rect x="0" y="${BELT}" width="${beltEnd}" height="18" rx="9" class="fl-belt fl-ink" stroke-width="3"/>
    <path d="M10 ${BELT} H${beltEnd - 10}" class="fl-belt-dash" stroke-width="4" stroke-dasharray="8 8"/>
    <g class="fl-paper fl-ink" stroke-width="2.5">${rollers.join("")}</g>
    ${cells.join("\n")}
  </svg>`;
}
