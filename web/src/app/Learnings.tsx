// Proposed and decided learnings, shown the same way on the task and factory pages. Read-only: the
// only button copies the sentence to say to your agent.
import { LEARNING_HINT, type Learning, learningItem } from "@/lib/learnings";
import { CopyCommand } from "./TaskPage";

export function LearningList({ learnings, label }: { learnings: Learning[]; label: string }) {
  if (!learnings.length) return null;
  const items = learnings.map(learningItem);
  return (
    <section className="learnings" aria-label={label}>
      <h2>{label}</h2>
      {items.map((it) => (
        <div key={it.id} className="learning">
          <p className="learning-text">{it.text}</p>
          <p className="learning-meta">
            #{it.id} · {it.state} · {it.meta}
          </p>
          {it.command ? <CopyCommand command={it.command} /> : null}
        </div>
      ))}
      {items.some((it) => it.command) ? <p className="hint">{LEARNING_HINT}</p> : null}
    </section>
  );
}
