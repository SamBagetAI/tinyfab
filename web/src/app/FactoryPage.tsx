// Factory (design mock v3): how the line is built. One card per station, joined edge to edge, your
// desk tinted yellow, then "Shipped". Every card has the same parts: who works it (an ant), what it
// makes and checks, and at its foot where work goes next. The meta line, and the versions behind a
// closed row. Read-only.
import { useMemo } from "react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { type FactoryDescription, factoryModel } from "@/lib/factory";
import { ago } from "@/lib/format";
import { stationLearningLines } from "@/lib/learnings";
import { AntMark } from "./AntMark";
import { LearningList } from "./Learnings";

export function FactoryPage({ factory, now }: { factory: FactoryDescription | null; now?: number }) {
  const m = useMemo(() => (factory ? factoryModel(factory, now) : null), [factory, now]);
  if (!factory || !m) return null;
  const at = now ?? Date.now();
  const learned = factory.learnings ? stationLearningLines(factory.learnings, factory.stations.map((s) => s.id)) : [];
  return (
    <div className="page factory">
      <h1 className="fx-name">{factory.name}</h1>
      {factory.description ? <p className="fx-desc">{factory.description}</p> : null}
      <ol className="fx-flow" aria-label="Stations, in order">
        {m.cards.map((c) => (
          <li key={c.num} className={`fx-st${c.desk ? " desk" : ""}`}>
            <h2>
              {c.num} {c.title}
            </h2>
            <div className="role">
              <AntMark />
              {c.who}
            </div>
            <ul>
              {c.items.map((it) => (
                <li key={`${it.name} ${it.kind}`}>
                  {it.name} <span>{it.kind}</span>
                </li>
              ))}
            </ul>
            <ul className="rules" aria-label="Where work goes next">
              {c.rules.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          </li>
        ))}
      </ol>
      <div className="fx-meta">
        {m.meta.map((x) => (
          <span key={x}>{x}</span>
        ))}
      </div>
      {learned.length ? (
        <ul className="fx-learned" aria-label="Learnings per station">
          {learned.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      ) : null}
      <LearningList learnings={factory.learnings?.waiting ?? []} label="Learnings waiting for you" />
      {factory.versions?.length ? (
        <Collapsible className="more">
          <CollapsibleTrigger className="more-toggle">
            <span className="caret" aria-hidden="true" />
            Versions
          </CollapsibleTrigger>
          <CollapsibleContent>
            {factory.versions.map((v) => (
              <div key={v.id} className="version">
                <span className="num">{v.id}</span>
                <span>{v.reason || "loaded"}</span>
                <span className="num">{v.hash.slice(0, 8)}</span>
                <span className="num">{ago(v.at, at)}</span>
              </div>
            ))}
          </CollapsibleContent>
        </Collapsible>
      ) : null}
    </div>
  );
}
