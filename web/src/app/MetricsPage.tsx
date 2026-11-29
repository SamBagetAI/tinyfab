// Metrics (design mock v3): three big mono numbers, one first-try bar per agent station, and the
// tables behind a closed "More". Empty tables are not drawn. Read-only.
import { useMemo, useState } from "react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { type Metrics, metricsModel, type Table } from "@/lib/metrics";

export function MetricsPage({ metrics, now }: { metrics: Metrics | null; now?: number }) {
  const [showRetired, setShowRetired] = useState(false);
  const m = useMemo(() => (metrics ? metricsModel(metrics, { now, showRetired }) : null), [metrics, now, showRetired]);
  if (!m) return null;
  return (
    <div className="page metrics">
      <div className="readout">
        {m.numbers.map((n) => (
          <div key={n.label}>
            <b>{n.value}</b>
            <span>{n.label}</span>
          </div>
        ))}
      </div>
      {m.bars.length ? (
        <div className="bars" aria-label="Pass on the first try, per station">
          {m.bars.map((b) => (
            <div className="bar-row" key={b.station}>
              <span>{b.station}</span>
              <i role="img" aria-label={`${b.station}: ${b.label} on the first try`} style={{ "--v": `${b.value * 100}%` } as React.CSSProperties} />
              <em>{b.label}</em>
            </div>
          ))}
        </div>
      ) : null}
      <Collapsible className="more">
        <CollapsibleTrigger className="more-toggle">
          <span className="caret" aria-hidden="true" />
          More
        </CollapsibleTrigger>
        <CollapsibleContent>
          {m.agents || m.retired ? (
            <section>
              <h2 className="label">
                Agents
                {m.retired ? (
                  <button type="button" className="toggle" aria-pressed={showRetired} onClick={() => setShowRetired((v) => !v)}>
                    {showRetired ? "hide retired" : `show ${m.retired} retired`}
                  </button>
                ) : null}
              </h2>
              {m.agents ? <DataTable t={m.agents} /> : null}
            </section>
          ) : null}
          {m.byRole ? (
            <section>
              <h2 className="label">Cost by role</h2>
              <DataTable t={m.byRole} />
            </section>
          ) : null}
          {m.retries ? (
            <section>
              <h2 className="label">What retries cost</h2>
              <DataTable t={m.retries} />
            </section>
          ) : null}
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}

/** A table that becomes stacked rows on a phone: each cell carries its column name. */
export function DataTable({ t }: { t: Table }) {
  const num = (i: number) => (i >= t.numFrom ? "num" : undefined);
  return (
    <table className="data">
      <thead>
        <tr>
          {t.head.map((h, i) => (
            <th key={h} className={num(i)}>
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {t.rows.map((r) => (
          <tr key={r[0]}>
            {r.map((v, i) => (
              <td key={t.head[i]} className={num(i)} data-label={t.head[i]}>
                {v}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
