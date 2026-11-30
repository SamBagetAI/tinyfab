// The task page (design mock v3): the decision first. A NEEDS YOU tag, the recommendation as the
// headline, three facts, one command to say to your agent, then everything else behind one closed
// "Plan, brief and history" row. Read-only: the only buttons copy to the clipboard or open a section.
import { useEffect, useRef, useState } from "react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { getJson } from "@/lib/api";
import { hrefOf } from "@/lib/route";
import { cleanTitle, taskTitle } from "@/lib/board";
import {
  attemptCost,
  attemptLine,
  clip,
  countLabel,
  latestPlan,
  logTail,
  taskModel,
  type Fact,
  type TaskView,
  type ViewCheck,
} from "@/lib/task";
import { LearningList } from "./Learnings";


/** Fetches /api/tasks/:id and refetches on every live event (`tick`). */
export function TaskPage({ id, tick }: { id: number; tick: number }) {
  const [view, setView] = useState<TaskView | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let stale = false;
    getJson<TaskView>(`/api/tasks/${id}`)
      .then((v) => !stale && (setView(v), setError(null)))
      .catch((e: Error) => !stale && setError(e.message));
    return () => {
      stale = true;
    };
  }, [id, tick]);
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [id]);

  if (error && !view) {
    return (
      <div className="notice" role="alert">
        Could not read task #{id}: {error}. <a href="#/">Back to the floor</a>
      </div>
    );
  }
  if (!view || view.task.id !== id) return <div className="dec" aria-busy="true" />;
  return <TaskBody view={view} />;
}

/** The page for one task view, without fetching (rendered as is by the tests). */
export function TaskBody({ view }: { view: TaskView }) {
  const m = taskModel(view);
  return (
    <article aria-labelledby="task-headline">
      <div className="dec">
        <p className="dec-top">
          {m.tag ? <span className="tag">{m.tag}</span> : null}
          <span className="meta">{m.meta}</span>
          {/* The task's plain title, when the headline is something else (the recommendation, the block). */}
          {m.headline.includes(m.title) ? null : <span className="meta task-title">{m.title}</span>}
        </p>
        <h1 id="task-headline">{m.headline}</h1>
        <dl className="facts">
          {m.facts.map((f) => (
            <FactRow key={f.k} fact={f} />
          ))}
        </dl>
        {m.work.length ? (
          <dl className="facts work" aria-label="The work">
            {m.work.map((f) => (
              <FactRow key={f.k} fact={f} lines={10} />
            ))}
          </dl>
        ) : null}
        {m.command ? (
          <>
            <CopyCommand command={m.command} />
            <p className="hint">{m.hint}</p>
          </>
        ) : null}
        <LearningList learnings={view.learnings ?? []} label="Learnings from this task" />
      </div>
      <History view={view} />
    </article>
  );
}

function FactRow({ fact, lines = 4 }: { fact: Fact; lines?: number }) {
  const [open, setOpen] = useState(false);
  const { short, more } = clip(fact.v, lines, lines * 90);
  return (
    <div className="fact">
      <dt>{fact.k}</dt>
      <dd>
        <span className="pre">{open || !more ? fact.v : short}</span>
        {more ? (
          <button type="button" className="inline-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            {open ? "show less" : "show all"}
          </button>
        ) : null}
      </dd>
    </div>
  );
}

/** The command bar: the command in mono and a COPY button. Clipboard only, it never calls tinyfab. */
export function CopyCommand({ command }: { command: string }) {
  const [copied, setCopied] = useState<"idle" | "copied" | "select">("idle");
  const text = useRef<HTMLElement>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = async () => {
    window.clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(command);
      setCopied("copied");
    } catch {
      // No clipboard access: select the text so one key press copies it.
      const range = document.createRange();
      if (text.current) range.selectNodeContents(text.current);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
      setCopied("select");
    }
    timer.current = window.setTimeout(() => setCopied("idle"), 2000);
  };
  return (
    <div className="cmd">
      <code ref={text}>{command}</code>
      <button type="button" onClick={copy} aria-label={`Copy "${command}"`}>
        {copied === "copied" ? "COPIED" : "COPY"}
      </button>
      <span className="sr-only" aria-live="polite">
        {copied === "copied" ? `Copied "${command}"` : copied === "select" ? "Selected. Press Command C or Control C to copy." : ""}
      </span>
    </div>
  );
}

// ---------- Plan, brief and history ----------

function History({ view }: { view: TaskView }) {
  const plan = latestPlan(view);
  const checks = view.attempts.flatMap((a) => (a.checks ?? []).map((c) => ({ ...c, station: a.station, n: a.n })));
  const card = view.gate.card;
  const cardExtra = card ? Object.entries(card.sections).filter(([k]) => !["Impact", "What changes", "Risk", "Recommendation"].includes(k)) : [];
  const links = (view.found_in ? 1 : 0) + view.follow_ups.length;
  return (
    <Collapsible className="more">
      <CollapsibleTrigger className="more-toggle">
        <span className="caret" aria-hidden="true" />
        Plan, brief and history
      </CollapsibleTrigger>
      <CollapsibleContent className="more-body">
        {card && (cardExtra.length || card.sections.Recommendation) ? (
          <Part title="Decision card" summary={`by ${card.by ?? "agent"} at ${card.station}`}>
            {card.sections.Recommendation ? <Block k="Recommendation" v={card.sections.Recommendation} /> : null}
            {cardExtra.map(([k, v]) => (
              <Block key={k} k={k} v={v} />
            ))}
          </Part>
        ) : null}
        {plan ? (
          <Part title="Plan" summary={firstWords(plan)}>
            <p className="pre">{plan}</p>
          </Part>
        ) : null}
        <Part title="Brief" summary={cleanTitle(view.task.brief).title}>
          <p className="pre">{view.task.brief}</p>
        </Part>
        {view.task.feedback ? (
          <Part title="Feedback" summary={firstWords(view.task.feedback)}>
            <Log text={view.task.feedback} />
          </Part>
        ) : null}
        <Part title="Attempts" summary={countLabel(view.attempts.length, "attempt")}>
          {view.attempts.length === 0 ? <p className="quiet">No attempts yet.</p> : null}
          {view.attempts
            .slice()
            .reverse()
            .map((a) => (
              <div key={a.id} className="entry">
                <p className="entry-line">{attemptLine(a)}</p>
                {a.measured_usd == null && a.measured_note ? <p className="quiet">cost not measured ({a.measured_note})</p> : null}
                {Object.entries(a.outputs ?? {}).map(([name, o]) => (
                  <Part key={name} title={name} summary={o.file} nested>
                    <Log text={o.text} />
                  </Part>
                ))}
                {(a.evidence ?? []).map((e, i) => (
                  <p key={i} className="quiet">
                    {e.kind}: {e.value}
                    {e.note ? ` (${e.note})` : ""}
                  </p>
                ))}
              </div>
            ))}
        </Part>
        <Part title="Checks" summary={countLabel(checks.length, "check")}>
          {checks.length === 0 ? <p className="quiet">No checks ran.</p> : null}
          {checks
            .slice()
            .reverse()
            .map((c) => (
              <CheckEntry key={`${c.station}-${c.n}-${c.name}-${c.status}-${String(c.score)}`} check={c} station={c.station} n={c.n} />
            ))}
        </Part>
        <Part title="Approvals and notes" summary={countLabel(view.approvals.length, "decision")}>
          {view.approvals.length === 0 ? <p className="quiet">No human decision yet.</p> : null}
          {view.approvals.map((a, i) => (
            <div key={a.id ?? i} className="entry">
              <p className="entry-line">
                {a.decision} at {a.station} · {when(a.at)}
              </p>
              {a.note ? <p className="pre">{a.note}</p> : null}
            </div>
          ))}
        </Part>
        {links ? (
          <Part title="Follow-ups" summary={countLabel(links, "linked task")}>
            {view.found_in ? (
              <a className="link-row" href={hrefOf.task(view.found_in.id)}>
                <span className="id">from #{view.found_in.id}</span>
                <span className="t">{taskTitle(view.found_in).title}</span>
              </a>
            ) : null}
            {view.follow_ups.map((f) => (
              <a key={f.id} className="link-row" href={hrefOf.task(f.id)}>
                <span className="id">#{f.id}</span>
                <span className="t">{taskTitle(f).title}</span>
                <span className="quiet">{f.state === "done" ? "shipped" : `${f.state} at ${f.station}`}</span>
              </a>
            ))}
          </Part>
        ) : null}
      </CollapsibleContent>
    </Collapsible>
  );
}

function CheckEntry({ check, station, n }: { check: ViewCheck; station: string; n: number }) {
  const cost = check.measured_usd != null ? attemptCost({ measured_usd: check.measured_usd }) : null;
  const line = [`${check.name}`, check.status, check.score != null ? `score ${check.score}` : "", `${station} attempt ${n}`, check.run_by_name ? `by ${check.run_by_name}` : "", cost ?? ""]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className="entry">
      <p className={`entry-line${check.status === "failed" ? " bad" : ""}`}>{line}</p>
      {check.output ? <Log text={check.output} /> : null}
      {check.private_output ? (
        <Part title="Hidden scorer log" summary="shown here only, never to agents" nested>
          <Log text={check.private_output} />
        </Part>
      ) : null}
    </div>
  );
}

/** A log in a mono block: its last 12 lines (repeats grouped as ×N), and "show all" for the rest. */
export function Log({ text, initialFull = false }: { text: string; initialFull?: boolean }) {
  const [full, setFull] = useState(initialFull);
  const { lines, hidden, all } = logTail(text);
  return (
    <div className="log">
      {hidden > 0 ? (
        <button type="button" className="inline-toggle" aria-expanded={full} onClick={() => setFull((f) => !f)}>
          {full ? "show the last 12 lines" : `show all (${hidden} more line${hidden === 1 ? "" : "s"})`}
        </button>
      ) : null}
      <pre>{(full ? all : lines).join("\n")}</pre>
    </div>
  );
}

function Part({ title, summary, nested, children }: { title: string; summary: string; nested?: boolean; children: React.ReactNode }) {
  return (
    <Collapsible className={`part${nested ? " nested" : ""}`}>
      <CollapsibleTrigger className="part-toggle">
        <span className="caret" aria-hidden="true" />
        <span className="part-title">{title}</span>
        <span className="part-summary">{summary}</span>
      </CollapsibleTrigger>
      <CollapsibleContent className="part-body">{children}</CollapsibleContent>
    </Collapsible>
  );
}

function Block({ k, v }: { k: string; v: string }) {
  return (
    <div className="block">
      <p className="label">{k}</p>
      <p className="pre">{v}</p>
    </div>
  );
}

const firstWords = (text: string) => {
  const line = text.split("\n").map((l) => l.replace(/^#+\s*/, "").trim()).find(Boolean) ?? "";
  return line.length > 90 ? `${line.slice(0, 89)}…` : line;
};

const when = (at: string) => {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? at : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
};
