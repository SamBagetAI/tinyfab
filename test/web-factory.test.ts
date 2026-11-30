import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FactoryPage } from "../web/src/app/FactoryPage.js";
import { type FactoryDescription, factoryModel } from "../web/src/lib/factory.js";
import { makeEngine, tempProject } from "./helpers.js";

// The Factory page of the React UI (web/src/lib/factory.ts and FactoryPage.tsx), from /api/factory.

/** What /api/factory serves for a template, with its recorded versions. */
function described(template: string): FactoryDescription {
  const e = makeEngine(tempProject(template));
  return { ...e.describe(), versions: [{ id: 7, at: "2026-11-29T10:00:00.000Z", hash: "abcdef0123456789", reason: "factory_update" }] } as FactoryDescription;
}

const lines = (f: FactoryDescription) => factoryModel(f).cards.map((c) => [`${c.num} ${c.title}`, c.who, c.desk, c.items.map((i) => `${i.name}: ${i.kind}`), c.rules]);

describe("web factory model", () => {
  it("draws the dev factory: a card per station, your desk, then Shipped", () => {
    expect(lines(described("dev"))).toEqual([
      ["01 plan", "planner", false, ["plan: output"], ["passes: your approval, then build", "you reject: back to plan"]],
      ["02 build", "builder", false, ["branch: output", "summary: output", "diff: by tinyfab", "typecheck: command", "tests: command", "review: reviewer · score >= 4"], ["passes: test", "fails 4 times: back to plan", "caps: 80000 chars"]],
      ["03 test", "tester", false, ["verdict: output", "report: output", "verdict: command"], ["passes: your desk", "fails: back to build"]],
      ["04 Your desk", "you", true, ["merge-ready: your approval"], ["you approve: shipped", "you reject: back to test"]],
      ["05 Shipped", "done", false, ["ready for a person: tinyfab stops"], ["a person merges or publishes it"]],
    ]);
  });

  it("draws the content template, whose first station is your desk", () => {
    const cards = factoryModel(described("content")).cards;
    expect(cards.map((c) => `${c.num} ${c.title}`)).toEqual(["01 Your desk", "02 draft", "03 Your desk", "04 Shipped"]);
    expect(cards[1]).toMatchObject({ role: "writer", rules: expect.arrayContaining(["fails 3 times: blocked"]) });
    expect(cards[0]!.rules).toEqual(["you approve: draft", "you reject: blocked"]);
  });

  it("shows a holdout check as hidden, never its files", () => {
    const f: FactoryDescription = {
      name: "x",
      stations: [{ id: "build", role: "builder", gate: "auto", outputs: [], checks: [{ name: "secret-tests", type: "holdout", files: "../holdout" } as never], on_fail: { retry: 0, then: "block" } }],
    };
    const card = factoryModel(f).cards[0]!;
    expect(card.items).toEqual([{ name: "secret-tests", kind: "hidden" }]);
    expect(JSON.stringify(factoryModel(f))).not.toContain("../holdout");
    expect(card.rules).toEqual(["passes: shipped", "fails: blocked"]);
  });

  it("writes the meta line: version, roles, and what tinyfab never does", () => {
    const now = Date.parse("2026-11-29T12:00:00.000Z");
    expect(factoryModel(described("dev"), now).meta).toEqual(["factory.yaml · version 7 · changed 2h ago", "4 roles", "never pushes to main, never merges on its own"]);
    expect(factoryModel({ ...described("dev"), versions: [] }).meta[0]).toBe("factory.yaml");
  });
});

describe("web factory page", () => {
  it("renders the cards in order, your desk tinted, and the versions behind a closed row", () => {
    const out = renderToStaticMarkup(createElement(FactoryPage, { factory: described("dev") }));
    expect(out).toContain('<ol class="fx-flow" aria-label="Stations, in order"><li class="fx-st"><h2>01 plan</h2>');
    expect(out).toContain('<li class="fx-st desk"><h2>04 Your desk</h2>');
    expect(out).toContain("<li>review <span>reviewer · score &gt;= 4</span></li>");
    expect(out).toMatch(/data-state="closed"[^>]*><span class="caret" aria-hidden="true"><\/span>Versions<\/button>/);
  });
});
