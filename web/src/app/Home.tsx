// Home (design mock v3): the floor on top, then the status list grouped as Needs you, Working and
// Waiting for an agent, each row with its five-step track and its status in words, then "N shipped".
import { floorModel, floorSvg } from "@classic/floor";
import { useMemo } from "react";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { type Board, type Cell, doneCountOf, listModel, type Row } from "@/lib/board";

export interface Factory {
  name?: string;
  stations?: { id: string; counts?: Record<string, number> }[];
}

/** Task pages are still the classic ones until task 27 brings the decision page over. */
const taskHref = (id: number) => `/classic/#/task/${id}`;

export function Home({ board, factory, metrics, error }: { board: Board | null; factory: Factory | null; metrics: unknown; error: string | null }) {
  const model = useMemo(() => (board ? listModel(board, doneCountOf(factory)) : null), [board, factory]);
  const floor = useMemo(() => (board && factory ? floorSvg(floorModel(board, factory, metrics)) : ""), [board, factory, metrics]);

  if (error && !board) {
    return (
      <div className="notice" role="alert">
        <p className="m-0 mb-4">Could not read the factory: {error}</p>
        <Button variant="outline" size="sm" onClick={() => location.reload()}>
          Reload
        </Button>
      </div>
    );
  }

  return (
    <>
      <section className="floor-wrap" aria-label="Factory floor">
        {/* floorSvg escapes every task and agent text it draws. */}
        <div className="floor" dangerouslySetInnerHTML={{ __html: floor }} />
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
        </span>
        <span className="short">{row.short}</span>
      </span>
    </a>
  );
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
