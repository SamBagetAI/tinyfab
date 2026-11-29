// Home (design mock v3): the floor on top, then the status list grouped as Needs you, Working and
// Waiting for an agent, each row with its five-step track and its status in words, then "N shipped".
import { useEffect, useMemo, useState } from "react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Floor } from "@/floor/Floor";
import { FloorError } from "@/floor/FloorError";
import { floorModel, type Metrics } from "@/floor/model";
import type { Live } from "@/lib/api";
import { ago, type Board, type Cell, doneCountOf, listModel, type Row } from "@/lib/board";
import { taskHref } from "./TaskPage";

export interface Factory {
  name?: string;
  stations?: { id: string; counts?: Record<string, number> }[];
}

/** The live stream counts as down once it has not been live for this long. */
const STREAM_GRACE_MS = 10_000;

/** True once `live` has stayed away from "live" for STREAM_GRACE_MS. */
function useStreamDown(live: Live): boolean {
  const [down, setDown] = useState(false);
  useEffect(() => {
    if (live === "live") {
      setDown(false);
      return;
    }
    const t = window.setTimeout(() => setDown(true), STREAM_GRACE_MS);
    return () => window.clearTimeout(t);
  }, [live]);
  return down;
}

export function Home({ board, factory, metrics, error, live }: { board: Board | null; factory: Factory | null; metrics: unknown; error: string | null; live: Live }) {
  const model = useMemo(() => (board ? listModel(board, doneCountOf(factory)) : null), [board, factory]);
  const floor = useMemo(() => (board && factory ? floorModel(board, doneCountOf(factory) ?? 0, metrics as Metrics | null) : null), [board, factory, metrics]);
  const streamDown = useStreamDown(live);

  if (error && !board) {
    return (
      <section className="floor-wrap" aria-label="Factory floor">
        <FloorError message={error} />
      </section>
    );
  }

  return (
    <>
      <section className="floor-wrap" aria-label="Factory floor">
        {error || streamDown ? (
          <FloorError message={error ?? "live updates stopped"} />
        ) : floor ? (
          <Floor model={floor} taskHref={taskHref} />
        ) : null}
      </section>
      <section className="list" aria-label="Tasks by status">
        {model && model.groups.length === 0 ? <p className="empty">Nothing on the line yet. Ask your agent to create a task.</p> : null}
        {model?.groups.map((g) => (
          <div key={g.key} role="group" aria-label={`${g.label}, ${g.rows.length}`}>
            <h2 className="label group">
              {g.label} <span className="count">{g.rows.length}</span>
            </h2>
            {g.rows.map((r) => (
              <TaskRow key={r.id} row={r} />
            ))}
          </div>
        ))}
        {model && model.shipped.count > 0 ? <Shipped shipped={model.shipped} /> : null}
      </section>
    </>
  );
}

function TaskRow({ row }: { row: Row }) {
  const needs = row.marker === "needs";
  return (
    <a className={`row${needs ? " needs" : ""}`} href={taskHref(row.id)} title={row.brief}>
      <i className={`marker ${row.marker}`} aria-hidden="true" />
      <span className="id">#{row.id}</span>
      <span className="t">
        <span>{row.title}</span>
        {row.from ? <span className="from">from #{row.from}</span> : null}
      </span>
      <Track cells={row.track} />
      <span className={`state${needs ? " needs" : ""}`}>
        <span className="long">
          {row.state}
          {row.who ? <span className="who"> · {row.who}</span> : null}
          {row.note ? (
            <span className="who">
              {" "}
              · {row.note}
              {row.noteAt ? <NoteAge at={row.noteAt} /> : null}
            </span>
          ) : null}
        </span>
        <span className="short">{row.short}</span>
      </span>
    </a>
  );
}

/** "· 40s ago", ticking every 10 seconds so it moves between board updates. */
function NoteAge({ at }: { at: string }) {
  const now = useNow(10_000);
  const words = ago(at, now);
  return words ? <time dateTime={at}> · {words}</time> : null;
}

function useNow(everyMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(t);
  }, [everyMs]);
  return now;
}

function Track({ cells }: { cells: Cell[] }) {
  const here = cells.find((c) => c.at === "here");
  const words = `${cells.map((c) => c.label).join(", ")}${here ? `. Now at ${here.label}` : ""}`;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="track" role="img" aria-label={words}>
          {cells.map((c) => (
            <i key={c.label} className={c.at === "here" ? `here ${c.tone ?? ""}` : c.at === "past" ? "past" : ""} />
          ))}
        </span>
      </TooltipTrigger>
      <TooltipContent>{cells.map((c) => (c.at === "here" ? `[${c.label}]` : c.label)).join(" · ")}</TooltipContent>
    </Tooltip>
  );
}

function Shipped({ shipped }: { shipped: { count: number; recent: { id: number; title: string; brief: string }[] } }) {
  return (
    <Collapsible className="shipped">
      <CollapsibleTrigger className="shipped-toggle" disabled={shipped.recent.length === 0}>
        <span className="caret" aria-hidden="true" />
        {shipped.count} shipped
      </CollapsibleTrigger>
      <CollapsibleContent>
        {shipped.recent.map((t) => (
          <a key={t.id} className="shipped-row" href={taskHref(t.id)} title={t.brief}>
            <span aria-hidden="true" />
            <span className="id">#{t.id}</span>
            <span className="t">{t.title}</span>
          </a>
        ))}
      </CollapsibleContent>
    </Collapsible>
  );
}
