// The shell of design mock v3: the ant and "tinyfab", Floor / Metrics / Factory, and a small live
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
import { Home, type Factory } from "./Home";
import { MetricsPage } from "./MetricsPage";

const NAV: { label: string; href: string; page: Route["page"] }[] = [
  { label: "Floor", href: hrefOf.home, page: "home" },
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

  useEffect(() => {
    let stale = false;
    Promise.all([getJson<Board>("/api/board"), getJson<Factory & FactoryDescription>("/api/factory"), getJson<Metrics>("/api/metrics").catch(() => null)])
      .then(([b, f, m]) => {
        if (stale) return;
        setBoard(b);
        setFactory(f);
        setMetrics(m);
        setError(null);
      })
      .catch((e: Error) => !stale && setError(e.message));
    return () => {
      stale = true;
    };
  }, [tick]);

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
        <main aria-live="polite">
          {route.page === "metrics" ? (
            <MetricsPage metrics={metrics} />
          ) : route.page === "factory" ? (
            <FactoryPage factory={factory} />
          ) : route.page === "task" ? (
            <TaskPage id={route.id} board={board} />
          ) : (
            <Home board={board} factory={factory} metrics={metrics} error={error} />
          )}
        </main>
      </div>
    </TooltipProvider>
  );
}

/** Placeholder until task 27 brings the decision page: the task's brief and where it is. */
function TaskPage({ id, board }: { id: number; board: Board | null }) {
  const t = board?.tasks.find((x) => x.id === id);
  return (
    <div className="page stub">
      <p className="label">#{id}</p>
      <p>{t ? t.brief : "This task is not on the line."}</p>
      {t ? <p className="label">{`${t.station} · ${t.state.replace("_", " ")}`}</p> : null}
    </div>
  );
}
