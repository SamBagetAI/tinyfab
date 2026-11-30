// The floor strip: the animated factory floor as a slim band above the board on Home. It shows the
// same facts as the board, drawn as a line of ants and crates, so you see the line working. Read-only.
import { useEffect, useMemo, useState } from "react";
import { Floor } from "@/floor/Floor";
import { FloorError } from "@/floor/FloorError";
import { floorModel, type Metrics } from "@/floor/model";
import type { Live } from "@/lib/api";
import { type Board, doneCountOf } from "@/lib/board";
import type { Factory } from "./Home";
import { hrefOf } from "@/lib/route";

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

export function FloorStrip({ board, factory, metrics, error, live }: { board: Board | null; factory: Factory | null; metrics: unknown; error: string | null; live: Live }) {
  const floor = useMemo(() => (board && factory ? floorModel(board, doneCountOf(factory) ?? 0, metrics as Metrics | null) : null), [board, factory, metrics]);
  const streamDown = useStreamDown(live);
  return (
    <section className="floor-wrap strip" aria-label="Factory floor">
      {error || streamDown ? <FloorError message={error ?? "live updates stopped"} /> : floor ? <Floor model={floor} taskHref={hrefOf.task} /> : null}
    </section>
  );
}
