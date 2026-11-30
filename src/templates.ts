import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { parseFactory } from "./factory/schema.js";

/** One template under templates/, as `tinyfab templates` shows it. */
export interface TemplateInfo {
  name: string;
  description: string;
  /** Stations in order: the role that works each, or "you" for a person's step. */
  stations: { id: string; by: string }[];
}

/** Every folder under `dir` that holds a factory.yaml, loaded with the real schema, by name. */
export function listTemplates(dir: string): TemplateInfo[] {
  return readdirSync(dir)
    .filter((name) => statSync(join(dir, name)).isDirectory() && existsSync(join(dir, name, "factory.yaml")))
    .sort()
    .map((name) => {
      const folder = join(dir, name);
      const f = parseFactory(readFileSync(join(folder, "factory.yaml"), "utf8"), folder);
      return {
        name,
        description: f.description ?? "",
        stations: f.stations.map((s) => ({ id: s.id, by: s.role ?? "you" })),
      };
    });
}

/** One block per template: the name, what it makes, and its steps. */
export function templatesText(list: TemplateInfo[]): string {
  const blocks = list.map((t) => `${t.name}\n  ${t.description}\n  ${t.stations.map((s) => `${s.id} (${s.by})`).join(" -> ")}`);
  return `${blocks.join("\n\n")}\n\nStart one here: tinyfab init --template <name>`;
}
