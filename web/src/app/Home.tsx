// Home: the column board of the line. One column per station in factory order, a card per task, then
// Shipped. A station only you work is titled "Your desk" and tinted; a card that needs you carries the
// yellow NEEDS YOU tag, so yellow still means only "needs you". The animated floor sits above it (FloorStrip).
// On a phone the columns scroll sideways, one per screen, and the board opens on the column that
// needs you (else the first with work). Read-only.
import { useEffect, useMemo, useRef, useState } from "react";
import { type Board, type Card, type Column, columnsModel, doneCountOf, SHIPPED, startColumn } from "@/lib/board";
import { ago } from "@/lib/format";
import { waitingLabel } from "@/lib/learnings";
import { hrefOf } from "@/lib/route";

export interface Factory {
  name?: string;
  stations?: { id: string; counts?: Record<string, number> }[];
}

export function Home({ board, factory, error }: { board: Board | null; factory: Factory | null; error: string | null }) {
  const columns = useMemo(() => (board ? columnsModel(board, doneCountOf(factory)) : null), [board, factory]);
  const now = useNow(10_000);
  const boardRef = useRef<HTMLElement>(null);
  const placed = useRef(false);

  // On a phone, open once on the column that matters; later live updates never move the view.
  useEffect(() => {
    const el = boardRef.current;
    if (!el || !columns || placed.current) return;
    placed.current = true;
    if (el.scrollWidth <= el.clientWidth) return;
    const col = el.children[startColumn(columns)] as HTMLElement | undefined;
    if (col) el.scrollLeft = col.offsetLeft - el.offsetLeft - parseFloat(getComputedStyle(el).paddingLeft);
  }, [columns]);

  if (error && !board) {
    return (
      <p className="notice" role="alert">
        The board cannot be read: {error}
      </p>
    );
  }
  if (!columns) return null;
  const empty = columns.every((c) => c.count === 0);
  const learnings = waitingLabel(board?.learnings_waiting);

  return (
    <>
      {error ? (
        <p className="notice" role="alert">
          Live updates stopped: {error}
        </p>
      ) : null}
      {learnings ? (
        <p className="board-learnings">
          <a href={hrefOf.factory}>{learnings}</a>
        </p>
      ) : null}
      {empty ? <p className="empty board-empty">Nothing on the line yet. Ask your agent to create a task.</p> : null}
      <section ref={boardRef} className="board" aria-label="The line, one column per station">
        {columns.map((c) => (
          <BoardColumn key={c.id} column={c} now={now} />
        ))}
      </section>
    </>
  );
}

function BoardColumn({ column, now }: { column: Column; now: number }) {
  const shipped = column.id === SHIPPED;
  const sub = column.desk ? column.id : column.role ? column.role : shipped ? "done" : "";
  return (
    <div className={`col${column.desk ? " desk" : ""}`} role="group" aria-label={`${column.title}, ${column.count}`}>
      <h2 className="col-head">
        <span className="label">{column.title}</span>
        <span className="col-count">{column.count}</span>
        {sub ? <span className="col-sub">{sub}</span> : null}
      </h2>
      {column.cards.length === 0 ? <p className="col-empty">{shipped ? "Nothing shipped yet" : "Nothing here"}</p> : null}
      {column.cards.map((card) => (shipped ? <ShippedCard key={card.id} card={card} /> : <TaskCard key={card.id} card={card} now={now} />))}
      {shipped && column.count > column.cards.length ? <p className="col-empty">and {column.count - column.cards.length} more</p> : null}
    </div>
  );
}

function TaskCard({ card, now }: { card: Card; now: number }) {
  const needs = card.marker === "needs";
  const age = card.since ? ago(card.since, now) : "";
  const noteAge = card.noteAt ? ago(card.noteAt, now) : "";
  return (
    <a className={`card ${card.marker}`} href={hrefOf.task(card.id)} title={card.brief}>
      <span className="card-top">
        <span className="id">#{card.id}</span>
        {needs ? <span className="needs-tag">Needs you</span> : null}
        {card.from ? <span className="from">from #{card.from}</span> : null}
      </span>
      <span className="card-title">{card.title}</span>
      {card.recommendation ? <span className="card-line">{card.recommendation}</span> : null}
      {card.note ? (
        <span className="card-line note">
          {card.note}
          {noteAge ? <time dateTime={card.noteAt ?? undefined}> · {noteAge}</time> : null}
        </span>
      ) : null}
      <span className="card-foot">
        <i className={`marker ${card.marker}`} aria-hidden="true" />
        <span className="card-state">
          {card.state}
          {card.who ? <span className="who"> · {card.who}</span> : null}
        </span>
        {age ? (
          <time className="card-age" dateTime={card.since ?? undefined} title="Time at this station">
            {age.replace(/ ago$/, "")}
          </time>
        ) : null}
      </span>
    </a>
  );
}

function ShippedCard({ card }: { card: Card }) {
  return (
    <a className="card shipped" href={hrefOf.task(card.id)} title={card.brief}>
      <span className="card-top">
        <span className="id">#{card.id}</span>
      </span>
      <span className="card-title">{card.title}</span>
    </a>
  );
}

/** The current time, ticking every `everyMs`, so ages move between board updates. */
function useNow(everyMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(t);
  }, [everyMs]);
  return now;
}
