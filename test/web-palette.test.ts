import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The neutral light palette of the React UI (task 34): no beige left, and grey text stays readable.

const WEB = join(import.meta.dirname, "..", "web", "src");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : /\.(css|tsx?|html)$/.test(n) ? [p] : [];
  });
}

const tokens = Object.fromEntries([...readFileSync(join(WEB, "styles.css"), "utf8").matchAll(/--([a-z0-9-]+):\s*(#[0-9a-f]{6})\s*;/gi)].map((m) => [m[1]!, m[2]!.toLowerCase()]));

/** WCAG relative luminance and contrast ratio of two #rrggbb colours. */
function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};

describe("web palette", () => {
  it("has no beige left in web/src", () => {
    const beige = /#f2efe6|#fbfaf6|#e4dfd2|#5a574f|#8a867b/i;
    const hits = files(WEB).filter((f) => beige.test(readFileSync(f, "utf8")));
    expect(hits).toEqual([]);
  });

  it("uses the neutral values Sam picked", () => {
    expect(tokens).toMatchObject({ paper: "#fafafa", "paper-2": "#ffffff", ink: "#141414", "ink-2": "#525252", "ink-3": "#737373", rule: "#e6e6e6", hat: "#fab219" });
  });

  it("keeps muted and quiet ink readable on both surfaces (at least 4.5:1)", () => {
    for (const ink of ["ink", "ink-2", "ink-3"]) {
      for (const surface of ["paper", "paper-2"]) {
        expect(contrast(tokens[ink]!, tokens[surface]!), `${ink} on ${surface}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
