// The shell of design mock v3: the ant and "tinyfab", the factory name, Floor / Metrics / Factory,
// and a small live marker fed by /api/stream. No footer. Read-only: nothing here changes state.
import { useEffect, useState } from "react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { getJson, useLiveEvents } from "@/lib/api";
import type { Board } from "@/lib/board";
import { AntMark } from "./AntMark";
import { Home, type Factory } from "./Home";
import { TaskPage } from "./TaskPage";

/** The route from the hash: "#/task/27" opens task 27, anything else is the floor. */
function useTaskRoute(): number | null {
  const read = () => {
    const m = /^#\/task\/(\d+)/.exec(location.hash);
    return m ? Number(m[1]) : null;
  };
  const [id, setId] = useState(read);
  useEffect(() => {
    const on = () => setId(read());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return id;
}

/** Metrics and Factory still live in the classic UI until task 29 brings them over. */
const NAV = [
  { label: "Floor", href: "/#/", current: true },
  { label: "Metrics", href: "/classic/#/metrics", current: false },
  { label: "Factory", href: "/classic/#/factory", current: false },
];

export function App() {
  const { live, tick, pulse } = useLiveEvents();
  const taskId = useTaskRoute();
  const [board, setBoard] = useState<Board | null>(null);
  const [factory, setFactory] = useState<Factory | null>(null);
  const [metrics, setMetrics] = useState<unknown>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stale = false;
    Promise.all([getJson<Board>("/api/board"), getJson<Factory>("/api/factory"), getJson<unknown>("/api/metrics").catch(() => null)])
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
          <a className="brand" href="/#/">
            <AntMark />
            tinyfab
          </a>
          {factory?.name ? <span className="factory-name">{factory.name}</span> : null}
          <nav className="nav" aria-label="Pages">
            {NAV.map((n) => (
              <a key={n.label} href={n.href} aria-current={n.current && taskId == null ? "page" : undefined}>
                {n.label}
              </a>
            ))}
          </nav>
          <span className={`live${live === "live" ? " on" : ""}${pulse ? " pulse" : ""}`} key={pulse} title={`Live updates: ${live}`} aria-label={`Live updates: ${live}`}>
            <span>{live}</span>
          </span>
        </header>
        <main aria-live="polite">
          {taskId != null ? <TaskPage id={taskId} tick={tick} /> : <Home board={board} factory={factory} metrics={metrics} error={error} live={live} />}
        </main>
      </div>
    </TooltipProvider>
  );
}
