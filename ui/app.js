// tinyfab UI: read-only. Reads /api, re-renders on live events from /api/stream.
"use strict";

const view = document.getElementById("view");
const liveEl = document.getElementById("live");

// ---------- helpers ----------

const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

async function api(path) {
  const res = await fetch(path, { headers: { accept: "application/json" } });
  const body = await res.json();
  if (!res.ok) throw new Error(body.error || res.statusText);
  return body;
}

function ago(iso) {
  if (!iso) return "";
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return `${Math.round(s)}s`;
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  return `${Math.round(s / 86400)}d`;
}

function clock(iso) {
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function minutes(m) {
  if (m == null) return "–";
  if (m < 1) return `${Math.round(m * 60)}s`;
  if (m < 60) return `${m.toFixed(1)}m`;
  return `${(m / 60).toFixed(1)}h`;
}

const pct = (x) => (x == null ? "–" : `${Math.round(x * 100)}%`);
const usd = (x) => (x == null ? "not reported" : `$${x.toFixed(x < 1 ? 4 : 2)}`);
const dash = (x) => (x == null ? "–" : usd(x));

// Task states: status color + label, never color alone.
const STATE = {
  queued: ["Queued", ""],
  working: ["Working", "accent"],
  checking: ["Checking", "accent"],
  awaiting_approval: ["Needs you", "warning"],
  blocked: ["Blocked", "critical"],
  done: ["Done", "good"],
  cancelled: ["Cancelled", ""],
};
const badge = (label, tone = "") => `<span class="badge ${tone}"><span class="dot" aria-hidden="true"></span>${esc(label)}</span>`;
const stateBadge = (state) => badge(...(STATE[state] || [state, ""]));
const checkBadge = (status) =>
  ({
    passed: badge("Passed", "good"),
    failed: badge("Failed", "critical"),
    pending: badge("Waiting for a judge", "warning"),
    claimed: badge("Being graded", "accent"),
    cancelled: badge("Cancelled"),
  })[status] || badge(status);

const EVENT_LABEL = {
  task_created: "Created",
  follow_up_filed: "Follow-up filed",
  task_entered_station: "Entered station",
  task_approved: "Approved",
  task_rejected: "Rejected",
  task_claimed: "Claimed",
  task_submitted: "Submitted",
  task_retry: "Queued for retry",
  task_blocked: "Blocked",
  task_released: "Released",
  task_cancelled: "Cancelled",
  task_done: "Done",
  lease_expired: "Lease expired",
  session_closed: "Session closed",
  check_passed: "Check passed",
  check_failed: "Check failed",
  check_pending: "Check waiting for a judge",
  check_claimed: "Judge claimed check",
  check_lease_expired: "Judge lease expired",
  check_session_closed: "Judge session closed",
  failure_tagged: "Failure tagged",
  agent_registered: "Agent registered",
  factory_updated: "Factory updated",
};

function eventDetail(e) {
  const p = e.payload || {};
  const parts = [];
  if (p.station) parts.push(`station ${p.station}`);
  if (p.state) parts.push(p.state.replace("_", " "));
  if (p.check) parts.push(`check ${p.check}`);
  if (p.score != null) parts.push(`score ${p.score} (${p.rule})`);
  if (p.attempt) parts.push(`attempt ${p.attempt}`);
  if (p.cause) parts.push(`cause ${p.cause}`);
  if (p.reason) parts.push(p.reason);
  if (p.note) parts.push(`“${p.note}”`);
  if (p.found_in) parts.push(`found while working on #${p.found_in}`);
  if (e.type === "follow_up_filed" && p.task) parts.push(`#${p.task}`);
  return parts.join(" · ");
}

// ---------- views ----------

async function renderBoard() {
  const { stations, tasks } = await api("/api/board");
  const by = (pred) => tasks.filter(pred);
  const needs = by((t) => t.state === "awaiting_approval").length;
  const blocked = by((t) => t.state === "blocked").length;
  const working = by((t) => t.state === "working" || t.state === "checking").length;
  const queued = by((t) => t.state === "queued").length;

  const card = (t) => {
    const cls = t.state === "awaiting_approval" ? "attention" : t.state === "blocked" ? "blocked" : "";
    const who =
      t.state === "working" && t.agent_name ? ` · ${esc(t.agent_name)}` : t.state === "checking" && t.waiting_check ? ` · ${esc(t.waiting_check)}` : "";
    return `<a class="card ${cls}" href="#/task/${t.id}">
      <div class="id">#${t.id}</div>
      <div class="brief">${esc(t.brief)}</div>
      ${t.recommendation ? `<div class="rec small"><b>Recommendation:</b> ${esc(t.recommendation)}</div>` : ""}
      <div class="meta">${stateBadge(t.state)}<span>${who.replace(/^ · /, "")}</span>
        <span title="Time at this station">${t.state === "done" || t.state === "cancelled" ? ago(t.updated_at) + " ago" : "here " + ago(t.entered_at)}</span>
        ${t.attempts_total ? `<span>${t.attempts_total} attempt${t.attempts_total > 1 ? "s" : ""}</span>` : ""}</div>
    </a>`;
  };

  const column = (title, sub, list, emptyText) => `<section class="col" aria-label="${esc(title)}">
      <div class="col-head"><h3>${esc(title)}</h3><span class="count">${list.length}</span></div>
      <div class="col-sub">${sub}</div>
      ${list.map(card).join("") || `<div class="empty">${esc(emptyText)}</div>`}
    </section>`;

  const active = (s) => by((t) => t.station === s.id && t.state !== "done" && t.state !== "cancelled");
  const finished = by((t) => t.state === "done" || t.state === "cancelled");

  liveEl.classList.toggle("busy", working > 0);
  const welcome = tasks.length
    ? ""
    : `<div class="empty-board">
        <img src="/ant.svg" alt="tinyfab ant" width="240" height="180" />
        <p>Nothing on the line yet. Ask your agent to create a task.</p>
      </div>`;

  view.innerHTML = `${welcome}
    <div class="strip">
      <span class="pill">${badge("Needs you", "warning")} <b>${needs}</b></span>
      <span class="pill">${badge("Blocked", "critical")} <b>${blocked}</b></span>
      <span class="pill">${badge("In progress", "accent")} <b>${working}</b></span>
      <span class="pill">${badge("Queued")} <b>${queued}</b></span>
    </div>
    <div class="board">
      ${stations
        .map((s) => column(s.id, s.role ? `role <code>${esc(s.role)}</code>${s.gate === "human" ? " · human gate" : ""}` : "human step", active(s), "Nothing here"))
        .join("")}
      ${column("finished", "done and cancelled, newest first", finished, "Nothing finished yet")}
    </div>`;
}

async function renderTask(id) {
  const { task, found_in, follow_ups, gate, attempts, approvals, trace } = await api(`/api/tasks/${id}`);
  const short = (text, n = 80) => (text.length > n ? text.slice(0, n - 1) + "…" : text);
  const foundInHtml = found_in
    ? `<div class="small muted">Found while working on <a href="#/task/${found_in.id}">#${found_in.id}</a>: ${esc(short(found_in.brief))}</div>`
    : "";
  const followUpsHtml = (follow_ups || [])
    .map((f) => `<li><div class="row"><a href="#/task/${f.id}">#${f.id}</a>${stateBadge(f.state)}<span class="muted small">at ${esc(f.station)}</span></div>
      <div class="small">${esc(short(f.brief, 160))}</div></li>`)
    .join("");
  const attemptHtml = attempts
    .slice()
    .reverse()
    .map((a) => {
      const outs = Object.entries(a.outputs || {})
        .map(([name, o]) => `<div class="out-name">${esc(name)} · <code>${esc(o.file)}</code></div><pre>${esc(o.text)}</pre>`)
        .join("");
      const checks = (a.checks || [])
        .map(
          (c) => `<li><div class="row"><b>${esc(c.name)}</b><span class="muted small">${esc(c.type)}</span>${checkBadge(c.status)}
            ${c.score != null ? `<span class="small">score ${c.score}</span>` : ""}
            ${c.measured_usd != null ? `<span class="muted small">${esc(usd(c.measured_usd))} measured</span>` : c.measured_note ? `<span class="muted small">cost not measured (${esc(c.measured_note)})</span>` : ""}
            ${c.run_by_name ? `<span class="muted small">by ${esc(c.run_by_name)}</span>` : ""}</div>
            ${c.output ? `<pre>${esc(c.output)}</pre>` : ""}
            ${c.private_output ? `<details><summary class="small muted">Hidden scorer log (only shown here, never to agents)</summary><pre>${esc(c.private_output)}</pre></details>` : ""}</li>`,
        )
        .join("");
      const costs = [];
      if (a.measured_usd != null) costs.push(`${usd(a.measured_usd)} measured`);
      if (a.cost_usd != null) costs.push(`${usd(a.cost_usd)} reported`);
      const cost = costs.length ? costs.join(", ") : a.measured_note ? `cost not measured (${a.measured_note})` : "cost not reported";
      return `<div class="panel">
        <div class="panel-head"><b>${esc(a.station)}</b><span class="muted">attempt ${a.n}</span>${badge(a.status, a.status === "passed" ? "good" : a.status === "failed" ? "critical" : "")}
          <span class="muted small">by ${esc(a.agent_name)} · ${a.started_at ? clock(a.started_at) : ""} · ${esc(cost)}</span></div>
        ${outs || '<div class="muted small">No outputs yet.</div>'}
        ${checks ? `<ul class="checks">${checks}</ul>` : ""}
      </div>`;
    })
    .join("");
  const approvalsHtml = approvals
    .map((a) => `<li><div class="row">${badge(a.decision === "approved" ? "Approved" : "Rejected", a.decision === "approved" ? "good" : "critical")}
      <span class="small">at <b>${esc(a.station)}</b> · ${clock(a.at)}</span></div>${a.note ? `<pre>${esc(a.note)}</pre>` : ""}</li>`)
    .join("");
  const timeline = trace
    .map((e) => `<li><span class="t">${clock(e.at)}</span><div><div class="what">${esc(EVENT_LABEL[e.type] || e.type)}</div>
      <div class="who">${esc(e.actor)}${eventDetail(e) ? " · " + esc(eventDetail(e)) : ""}</div></div></li>`)
    .join("");

  const deciding = task.state === "awaiting_approval";
  view.innerHTML = `
    <a href="#/">← Board</a>
    <div class="task-head"><h1>#${task.id}</h1>${stateBadge(task.state)}<span class="muted">at <b>${esc(task.station)}</b> · updated ${ago(task.updated_at)} ago</span></div>
    ${foundInHtml}
    <div class="brief-box">${esc(task.brief)}</div>
    ${deciding ? decisionCard(gate) : ""}
    ${task.feedback ? `<div class="brief-box feedback"><div class="small muted">Feedback for the next attempt</div><pre>${esc(task.feedback)}</pre></div>` : ""}
    ${deciding ? '<details class="details"><summary>All details: attempts, outputs, checks, timeline</summary>' : ""}
    <div class="two">
      <div>
        <h2>Attempts</h2>
        ${attemptHtml || '<div class="muted">No attempts yet.</div>'}
        ${approvalsHtml ? `<h2>Human decisions</h2><div class="panel"><ul class="checks">${approvalsHtml}</ul></div>` : ""}
        ${followUpsHtml ? `<h2>Follow-ups</h2><div class="panel"><ul class="checks">${followUpsHtml}</ul></div>` : ""}
      </div>
      <div>
        <h2>Timeline</h2>
        <div class="panel"><ol class="timeline">${timeline}</ol></div>
      </div>
    </div>${deciding ? "</details>" : ""}`;
}

/** The one screen a human needs at a gate. Checks and size come from tinyfab, the rest from the agent's card. */
function decisionCard(gate) {
  const sec = (gate.card && gate.card.sections) || {};
  const block = (title, body) => `<div class="dc-row"><div class="dc-k">${esc(title)}</div><div class="dc-v">${body}</div></div>`;
  const text = (name) => (sec[name] ? `<div class="pre-line">${esc(sec[name])}</div>` : '<span class="muted">Not written by the agent.</span>');
  const checks = gate.checks.length
    ? gate.checks
        .map((c) => `${badge(`${c.name}${c.score != null ? " " + c.score : ""}`, c.status === "passed" ? "good" : "critical")}`)
        .join(" ")
    : '<span class="muted">No checks ran.</span>';
  const size = gate.size ? `<span class="muted small"> · ${gate.size.files} file${gate.size.files === 1 ? "" : "s"}, +${gate.size.added} / -${gate.size.removed}</span>` : "";
  const by = gate.card ? `<span class="muted small">Card written by ${esc(gate.card.by || "agent")} at ${esc(gate.card.station)}. Checks and size are measured by tinyfab.</span>` : "";
  return `<section class="decision" aria-label="Decision">
    <div class="dc-head"><h2>Your decision</h2>${
      gate.all_checks_passed ? badge("All checks passed", "good") : gate.checks.length ? badge("Some checks did not pass", "critical") : badge("No checks ran", "warning")
    }</div>
    ${block("What changes", text("What changes"))}
    ${((gate.card && gate.card.work) || []).map((w) => block(w.name, `<pre class="work">${esc(w.text)}</pre>`)).join("")}
    ${block("Your conditions", text("Your conditions"))}
    ${block("Checks", `<div class="chips">${checks}</div>${size}`)}
    ${block("Risk", text("Risk"))}
    ${block("Recommendation", sec.Recommendation ? `<b class="pre-line">${esc(sec.Recommendation)}</b>` : text("Recommendation"))}
    <div class="dc-foot">${by}<span class="small">Approve or reject through your agent: "approve task ${gate.task.id}" or "reject task ${gate.task.id}: why".</span></div>
  </section>`;
}

async function renderFactory() {
  const f = await api("/api/factory");
  const stations = f.stations
    .map((s) => {
      const checks = s.checks
        .map((c) => `<li><b>${esc(c.name)}</b> <span class="muted small">${esc(c.type)}${c.role ? ` by ${esc(c.role)}, ${esc(c.pass)}` : ""}</span></li>`)
        .join("");
      const outs = s.outputs.map((o) => `<span class="chip">${esc(o.name)}${o.required ? "" : "?"} <span class="muted">${esc(o.kind)}</span></span>`).join("");
      return `<div class="station ${s.role ? "" : "human"}">
        <h3>${esc(s.id)}</h3>
        <div class="small">${s.role ? `role <code>${esc(s.role)}</code>` : "human step"}${s.gate === "human" && s.role ? " · then human gate" : ""}</div>
        ${s.description ? `<div class="small muted" style="margin-top:6px">${esc(s.description)}</div>` : ""}
        ${outs ? `<div class="label">Outputs</div><div class="chips">${outs}</div>` : ""}
        ${checks ? `<div class="label">Checks, in order</div><ol>${checks}</ol>` : ""}
        ${s.role ? `<div class="label">On fail</div><div class="small">retry ${s.on_fail.retry}, then ${esc(s.on_fail.then)}</div>` : ""}
      </div>`;
    })
    .join('<div class="arrow" aria-hidden="true">→</div>');
  const versions = f.versions
    .map((v) => `<tr><td>${new Date(v.at).toLocaleString()}</td><td><code>${esc(v.hash)}</code></td><td>${esc(v.reason || "")}</td></tr>`)
    .join("");
  const roles = Object.entries(f.roles || {})
    .map(([k, r]) => `<tr><td><code>${esc(k)}</code></td><td>${esc(r.description || "")}</td></tr>`)
    .join("");
  view.innerHTML = `
    <h1>${esc(f.name)}</h1>
    ${f.description ? `<p class="muted">${esc(f.description)}</p>` : ""}
    <section class="floor" id="floor" aria-label="Factory floor"></section>
    <p class="note">Each box is a task: click it to open it. An ant works while an agent holds a claim at its station and naps otherwise. Done tasks ride the truck.</p>
    <h2>Stations</h2>
    <div class="flow">${stations}<div class="arrow" aria-hidden="true">→</div><div class="station"><h3>done</h3><div class="small muted">Ready. tinyfab stops here; a human takes it on.</div></div></div>
    <h2>Roles</h2>
    <div class="table-wrap"><table><thead><tr><th>Role</th><th>Description</th></tr></thead><tbody>${roles || '<tr><td colspan="2" class="muted">No roles</td></tr>'}</tbody></table></div>
    <h2>Versions of factory.yaml</h2>
    <div class="table-wrap"><table><thead><tr><th>Loaded</th><th>Hash</th><th>Reason</th></tr></thead><tbody>${versions || '<tr><td colspan="3" class="muted">No versions recorded</td></tr>'}</tbody></table></div>
    <p class="note">tinyfab ${esc(f.version)}</p>`;
  await renderFloor(f);
}

/** The live factory floor at the top of the Factory page (ui/floor.js). Only this part re-renders on events. */
async function renderFloor(factory) {
  const [floor, board, f, m] = await Promise.all([
    import("/floor.js"),
    api("/api/board"),
    factory || api("/api/factory"),
    api("/api/metrics").catch(() => null), // without metrics the floor draws without numbers
  ]);
  const el = document.getElementById("floor");
  if (!el || current !== "factory") return;
  el.innerHTML = floor.floorSvg(floor.floorModel(board, f, m));
}

async function renderMetrics() {
  const m = await api("/api/metrics");
  const last = (n) => m.throughput.slice(-n).reduce((a, d) => a + d.done, 0);
  const tile = (k, v, s = "") => `<div class="tile"><div class="k">${esc(k)}</div><div class="v">${esc(v)}</div>${s ? `<div class="s">${esc(s)}</div>` : ""}</div>`;
  const st = m.tasks.by_state;

  const stationRows = m.stations
    .map((s) => {
      const now = Object.entries(s.now).map(([k, v]) => `${v} ${(STATE[k] || [k])[0].toLowerCase()}`).join(", ") || "–";
      return `<tr><td><b>${esc(s.id)}</b><div class="small muted">${s.role ? "role " + esc(s.role) : "human step"}</div></td><td>${esc(now)}</td>
        <td class="num">${s.visits}</td><td class="num">${minutes(s.avg_minutes)}</td><td class="num">${s.attempts}</td><td class="num">${pct(s.first_try_pass_rate)}</td></tr>`;
    })
    .join("");
  const checkRows = m.checks
    .map((c) => `<tr><td>${esc(c.station)}</td><td><b>${esc(c.name)}</b></td><td>${esc(c.type)}</td><td class="num">${c.runs}</td>
      <td class="num">${c.passed}</td><td class="num">${c.failed}</td><td class="num">${pct(c.pass_rate)}</td><td class="num">${c.avg_score ?? "–"}</td></tr>`)
    .join("");
  const causes = ["spec", "harness", "agent", "other"]
    .map((c) => `<tr><td>${c}</td><td class="num">${m.failures.tagged[c] || 0}</td></tr>`)
    .join("");
  const agentRows = m.agents
    .map((a) => `<tr><td><b>${esc(a.name)}</b></td><td>${esc(a.roles.join(", ") || "human relay")}</td><td class="num">${a.attempts}</td>
      <td class="num">${a.graded}</td><td class="num">${dash(a.measured_usd)}</td><td class="num">${dash(a.reported_usd)}</td><td>${ago(a.last_seen)} ago</td></tr>`)
    .join("");

  const c = m.cost;
  const roleRows = c.by_role
    .map((r) => `<tr><td><b>${esc(r.role || "no role")}</b></td><td class="num">${r.attempts}</td><td class="num">${r.judge_checks}</td>
      <td class="num">${dash(r.measured_usd)}</td><td class="num">${dash(r.reported_usd)}</td><td class="num">${r.without_cost}</td></tr>`)
    .join("");
  const taskRows = c.by_task
    .map((t) => `<tr><td><a href="#/task/${t.id}">#${t.id}</a> <span class="small">${esc(t.brief)}</span></td><td class="num">${t.attempts}</td>
      <td class="num">${dash(t.measured_usd)}</td><td class="num">${dash(t.reported_usd)}</td></tr>`)
    .join("");
  const share = (x) => (x == null ? "" : ` <span class="muted small">${pct(x)}</span>`);
  const retryRows = c.retries.by_station
    .map((r) => `<tr><td><b>${esc(r.station)}</b></td><td class="num">${r.retry_attempts}</td>
      <td class="num">${dash(r.measured_usd)}${share(r.measured_share)}</td><td class="num">${dash(r.reported_usd)}${share(r.reported_share)}</td></tr>`)
    .join("");
  const judgeRows = c.judges.by_check
    .map((j) => `<tr><td>${esc(j.station)}</td><td><b>${esc(j.name)}</b></td><td>${esc(j.role || "–")}</td><td class="num">${j.checks}</td>
      <td class="num">${dash(j.measured_usd)}</td><td class="num">${j.without_cost}</td></tr>`)
    .join("");
  // Measured share when anything was measured, else reported share; the tile says which.
  const retryKind = c.retries.measured_share != null ? "measured" : c.retries.reported_share != null ? "reported" : null;
  const retryTile = retryKind
    ? tile("Retries cost", pct(c.retries[`${retryKind}_share`]), `of the ${retryKind} attempt cost`)
    : tile("Retries cost", "–", "no cost recorded yet");

  view.innerHTML = `
    <h1>Metrics</h1>
    <div class="tiles" style="margin-top:14px">
      ${tile("Tasks", m.tasks.total, `${m.tasks.done} done`)}
      ${tile("Needs you", st.awaiting_approval || 0, "awaiting approval")}
      ${tile("Blocked", st.blocked || 0)}
      ${tile("Done, last 7 days", last(7), `${m.throughput.at(-1).done} today`)}
      ${tile("Human touchpoints", m.human.touchpoints_per_done_task ?? "–", "decisions per done task")}
      ${tile("Measured cost", dash(m.cost.measured_usd), `${m.cost.measured_attempts} of ${m.cost.attempts} attempts measured`)}
      ${tile("Reported cost", dash(m.cost.reported_usd), `${m.cost.attempts_without_cost} of ${m.cost.attempts} attempts have no cost`)}
      ${retryTile}
    </div>

    <h2>Stations</h2>
    <div class="table-wrap"><table><thead><tr><th>Station</th><th>Now</th><th class="num">Visits</th><th class="num">Avg time</th><th class="num">Attempts</th><th class="num">First-try pass</th></tr></thead><tbody>${stationRows}</tbody></table></div>

    <h2>Checks</h2>
    <div class="table-wrap"><table><thead><tr><th>Station</th><th>Check</th><th>Type</th><th class="num">Runs</th><th class="num">Passed</th><th class="num">Failed</th><th class="num">Pass rate</th><th class="num">Avg score</th></tr></thead>
    <tbody>${checkRows || '<tr><td colspan="8" class="muted">No checks run yet</td></tr>'}</tbody></table></div>

    <h2>Failures by root cause</h2>
    <div class="table-wrap"><table><thead><tr><th>Cause</th><th class="num">Tagged</th></tr></thead><tbody>${causes}
      <tr><td class="muted">untagged</td><td class="num">${m.failures.untagged}</td></tr></tbody></table></div>
    <p class="note">${m.failures.failed_attempts} failed attempts. Tag them with <code>failure_tag</code> to see whether specs, the harness or agents need work.</p>

    <h2>Human decisions</h2>
    <div class="table-wrap"><table><thead><tr><th>Decision</th><th class="num">Count</th></tr></thead><tbody>
      <tr><td>approved</td><td class="num">${m.human.approvals.approved || 0}</td></tr>
      <tr><td>rejected</td><td class="num">${m.human.approvals.rejected || 0}</td></tr></tbody></table></div>

    <h2>Cost</h2>
    <h3>By role</h3>
    <div class="table-wrap"><table><thead><tr><th>Role</th><th class="num">Attempts</th><th class="num">Judge checks</th><th class="num">Measured</th><th class="num">Reported</th><th class="num">No cost</th></tr></thead>
    <tbody>${roleRows || '<tr><td colspan="6" class="muted">No cost recorded yet</td></tr>'}</tbody></table></div>
    <h3>Most expensive tasks</h3>
    <div class="table-wrap"><table><thead><tr><th>Task</th><th class="num">Attempts</th><th class="num">Measured</th><th class="num">Reported</th></tr></thead>
    <tbody>${taskRows || '<tr><td colspan="4" class="muted">No cost recorded yet</td></tr>'}</tbody></table></div>
    <h3>Retries by station</h3>
    <div class="table-wrap"><table><thead><tr><th>Station</th><th class="num">Retries</th><th class="num">Measured (share)</th><th class="num">Reported (share)</th></tr></thead>
    <tbody>${retryRows || '<tr><td colspan="4" class="muted">No attempts yet</td></tr>'}</tbody></table></div>
    <h3>Judge checks</h3>
    <div class="table-wrap"><table><thead><tr><th>Station</th><th>Check</th><th>Role</th><th class="num">Graded</th><th class="num">Measured</th><th class="num">Not measured</th></tr></thead>
    <tbody>${judgeRows || '<tr><td colspan="6" class="muted">No judge checks graded yet</td></tr>'}</tbody></table></div>
    <p class="note">A retry is an attempt after the first at a station; its share is of that station's attempt cost. Judge checks are measured from the reviewer's own Claude Code transcript, from check_claim to check_report, and never report a cost.</p>

    <h2>Agents</h2>
    <div class="table-wrap"><table><thead><tr><th>Agent</th><th>Roles</th><th class="num">Attempts</th><th class="num">Checks graded</th><th class="num">Measured</th><th class="num">Reported</th><th>Last seen</th></tr></thead>
    <tbody>${agentRows || '<tr><td colspan="7" class="muted">No agents yet</td></tr>'}</tbody></table></div>
    <p class="note">Measured from the agent's own Claude Code transcript; reported costs come from the agent.</p>`;
}

// ---------- router + live updates ----------

let current = null;
async function render() {
  const hash = location.hash || "#/";
  const task = /^#\/task\/(\d+)$/.exec(hash);
  const name = task ? "task" : hash === "#/metrics" ? "metrics" : hash === "#/factory" ? "factory" : "board";
  for (const a of document.querySelectorAll("[data-nav]")) {
    if (a.dataset.nav === name || (name === "task" && a.dataset.nav === "board")) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  }
  current = name;
  try {
    if (task) await renderTask(task[1]);
    else if (name === "metrics") await renderMetrics();
    else if (name === "factory") await renderFactory();
    else await renderBoard();
  } catch (e) {
    view.innerHTML = `<div class="panel">Could not load this view: ${esc(e.message)}</div>`;
  }
}

let timer = null;
function refreshSoon() {
  clearTimeout(timer);
  timer = setTimeout(() => {
    if (current === "factory") renderFloor().catch(() => {});
    else render();
  }, 250);
}

function connect() {
  const es = new EventSource("/api/stream");
  es.onopen = () => {
    liveEl.textContent = "live";
    liveEl.classList.add("on");
    liveEl.classList.remove("off");
  };
  es.onmessage = refreshSoon;
  es.onerror = () => {
    liveEl.textContent = "reconnecting";
    liveEl.classList.add("off");
    liveEl.classList.remove("on");
  };
}

api("/api/factory")
  .then((f) => {
    document.getElementById("factory-name").textContent = f.name;
    document.title = `${f.name} · tinyfab`;
  })
  .catch(() => {});
window.addEventListener("hashchange", render);
render();
connect();
setInterval(() => current === "board" && render(), 30_000); // keeps "time here" fresh
