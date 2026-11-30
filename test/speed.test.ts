import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadFactory } from "../src/factory/schema.js";

const speed = join(dirname(fileURLToPath(import.meta.url)), "..", "speed");

describe("the speed line", () => {
  const factory = loadFactory(speed);
  const build = factory.stations.find((s) => s.id === "build")!;
  const names = build.checks.map((c) => c.name);

  it("loads, and measures weight and looks on the branch before the reviewer is asked", () => {
    expect(factory.name).toBe("tinyfab-speed");
    expect(names.indexOf("weight")).toBeGreaterThan(names.indexOf("tests"));
    expect(names.indexOf("looks")).toBeGreaterThan(names.indexOf("weight"));
    expect(names.indexOf("review")).toBeGreaterThan(names.indexOf("looks"));
  });

  it("runs its two checks from this folder, so a branch cannot change what measures it", () => {
    for (const name of ["weight", "looks"]) {
      const check = build.checks.find((c) => c.name === name)!;
      expect(check.type).toBe("command");
      expect("run" in check && check.run).toContain(`"$PWD/checks/${name}.mjs"`);
      expect(existsSync(join(speed, "checks", `${name}.mjs`))).toBe(true);
    }
  });

  it("keeps you at both ends: the plan and the merge", () => {
    expect(factory.stations.filter((s) => s.gate === "human").map((s) => s.id)).toEqual(["plan", "merge-ready"]);
  });
});
