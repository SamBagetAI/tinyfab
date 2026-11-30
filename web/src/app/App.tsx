// The shell of design mock v3: the ant and "tinyfab", Board / Metrics / Factory, and a small live
// marker fed by /api/stream. No footer. Read-only: nothing here changes state.
import { useEffect, useState } from "react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { getJson, useLiveEvents } from "@/lib/api";
import type { Board } from "@/lib/board";
import type { FactoryDescription } from "@/lib/factory";
import type { Metrics } from "@/lib/metrics";
import { hrefOf, type Route, useRoute } from "@/lib/route";
import { AntMark } from "./AntMark";
import { FactoryPage } from "./FactoryPage";
import { FloorStrip } from "./FloorStrip";
import { Home, type Factory } from "./Home";
import { MetricsPage } from "./MetricsPage";
import { TaskPage } from "./TaskPage";

const NAV: { label: string; href: string; page: Route["page"] }[] = [
  { label: "Board", href: hrefOf.home, page: "home" },
  { label: "Metrics", href: hrefOf.metrics, page: "metrics" },
  { label: "Factory", href: hrefOf.factory, page: "factory" },
];

export function App() {
  const route = useRoute();
  const { live, tick, pulse } = useLiveEvents();
  const [board, setBoard] = useState<Board | null>(null);
  const [factory, setFactory] = useState<(Factory & FactoryDescription) | null>(null);
  const [metrics, setMetrics] = useState<Metrics | null>(null);
  const [error, setError] = useState<string | null>(null);

  // On each live event, fetch only what the open page shows: Home needs the board, the factory
  // (its done count) and the metrics (the floor's labels); Metrics and Factory need their own data.
  // The task page fetches its own task. The factory is also fetched once anywhere, for the tab title.
  const page = route.page;
  const haveFactory = factory !== null;
  useEffect(() => {
    let stale = false;
    const wantBoard = page === "home";
    const wantFactory = page === "home" || page === "factory" || !haveFactory;
    const wantMetrics = page === "home" || page === "metrics";
    Promise.all([
      wantBoard ? getJson<Board>("/api/board") : null,
      wantFactory ? getJson<Factory & FactoryDescription>("/api/factory") : null,
      wantMetrics ? getJson<Metrics>("/api/metrics").catch(() => null) : undefined,
    ])
      .then(([b, f, m]) => {
        if (stale) return;
        if (b) setBoard(b);
        if (f) setFactory(f);
        if (m !== undefined) setMetrics(m);
        setError(null);
      })
      .catch((e: Error) => !stale && setError(e.message));
    return () => {
      stale = true;
    };
  }, [tick, page, haveFactory]);

  useEffect(() => {
    document.title = factory?.name ? `${factory.name} · tinyfab` : "tinyfab";
  }, [factory?.name]);

  return (
    <TooltipProvider>
      <div className="shell">
        <header className="bar">
          <a className="brand" href={hrefOf.home}>
            <AntMark />
            tinyfab
          </a>
          <nav className="nav" aria-label="Pages">
            {NAV.map((n) => (
              <a key={n.label} href={n.href} aria-current={route.page === n.page ? "page" : undefined}>
                {n.label}
              </a>
            ))}
          </nav>
          <span className={`live${live === "live" ? " on" : ""}${pulse ? " pulse" : ""}`} key={pulse} title={`Live updates: ${live}`} aria-label={`Live updates: ${live}`}>
            <span>{live}</span>
          </span>
        </header>
        <main>
          {route.page === "metrics" ? (
            <MetricsPage metrics={metrics} />
          ) : route.page === "factory" ? (
            <FactoryPage factory={factory} />
          ) : route.page === "task" ? (
            <TaskPage id={route.id} tick={tick} />
          ) : (
            <>
              <FloorStrip board={board} factory={factory} metrics={metrics} error={error} live={live} />
              <Home board={board} factory={factory} error={error} />
            </>
          )}
        </main>
      </div>
    </TooltipProvider>
  );
}
