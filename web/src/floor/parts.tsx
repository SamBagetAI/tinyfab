// The pieces of the floor, drawn as in design mock v3: the ant, the sleeping ant, crates, the tools
// per role, the YOU sign, your desk's booth and flag, and the truck. Light only.
// An animation runs only through a class given when `motion` is on: off, the drawing is a still frame.
import type { Crate, Tool } from "./model";

export const INK = "#141414";
const BODY = "#5b3a29";
const HEAD = "#6d4633";
export const HAT = "#fab219";
export const PAPER = "#ffffff";
export const BELT = "#e6e6e6";
const CRATE = "#e9d6a6";

const anim = (motion: boolean, cls: string) => (motion ? cls : undefined);

/** The standing ant with its hard hat, `w` wide (its drawing is 60 x 50). */
export function Ant({ x, y, w, className }: { x: number; y: number; w: number; className?: string }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${w / 60})`} aria-hidden="true">
      <g className={className}>
        <g stroke={INK} strokeWidth="2" strokeLinecap="round" fill="none">
          <path d="M22 34 l-5 13" />
          <path d="M30 35 l0 12" />
          <path d="M38 34 l5 13" />
        </g>
        <ellipse cx="18" cy="28" rx="12" ry="9" fill={BODY} stroke={INK} strokeWidth="2" />
        <ellipse cx="34" cy="30" rx="7.5" ry="6" fill={BODY} stroke={INK} strokeWidth="2" />
        <circle cx="48" cy="26" r="8" fill={HEAD} stroke={INK} strokeWidth="2" />
        <path d="M41 21 q7 -12 14 0 Z" fill={HAT} stroke={INK} strokeWidth="2" strokeLinejoin="round" />
        <path d="M39 21.5 h18" stroke={INK} strokeWidth="2.2" strokeLinecap="round" />
        <circle cx="51" cy="27" r="3" fill="#fff" stroke={INK} strokeWidth="1.3" />
        <circle cx="52" cy="27.5" r="1.3" fill={INK} />
        <path d="M51 18 q6 -7 9 -6" stroke={INK} strokeWidth="1.6" fill="none" strokeLinecap="round" />
      </g>
    </g>
  );
}

/** The ant asleep, lying down with its hat on, `w` wide (60 x 50 drawing). */
export function SleepingAnt({ x, y, w }: { x: number; y: number; w: number }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${w / 60})`} aria-hidden="true">
      <ellipse cx="22" cy="38" rx="13" ry="8" fill={BODY} stroke={INK} strokeWidth="2" />
      <ellipse cx="38" cy="40" rx="7" ry="5" fill={BODY} stroke={INK} strokeWidth="2" />
      <circle cx="50" cy="40" r="7.5" fill={HEAD} stroke={INK} strokeWidth="2" />
      <path d="M43 36 q7 -11 14 0 Z" fill={HAT} stroke={INK} strokeWidth="2" strokeLinejoin="round" />
      <path d="M41 36.5 h18" stroke={INK} strokeWidth="2.2" strokeLinecap="round" />
      <path d="M50 41 q2 1.5 4 0" stroke={INK} strokeWidth="1.4" fill="none" strokeLinecap="round" />
    </g>
  );
}

/** Two z's fading in turn above a sleeping ant. */
export function Zs({ x, y, size, motion }: { x: number; y: number; size: number; motion: boolean }) {
  return (
    <g className="fl-z" aria-hidden="true">
      <text x={x} y={y} fontSize={size} className={anim(motion, "fl-z1")} opacity="0.6">
        z
      </text>
      <text x={x + size * 0.8} y={y - size * 1.1} fontSize={size * 1.25} className={anim(motion, "fl-z2")} opacity="0.45">
        z
      </text>
    </g>
  );
}

/** A plain crate, as the sleeping ant's bed. */
export function Bed({ x, y, w, h }: { x: number; y: number; w: number; h: number }) {
  return <rect x={x} y={y} width={w} height={h} fill={CRATE} stroke={INK} strokeWidth="2" aria-hidden="true" />;
}

const STATE_WORDS: Record<string, string> = {
  queued: "queued",
  working: "being worked",
  checking: "being checked",
  awaiting_approval: "needs you",
  blocked: "blocked",
};

/** A task as a crate with its number stencilled on it, linked to the task. */
export function CrateBox({ crate, x, y, w, h, href, slide }: { crate: Crate; x: number; y: number; w: number; h: number; href: string; slide: boolean }) {
  const label = `Task #${crate.id} at ${crate.station}, ${STATE_WORDS[crate.state] ?? crate.state}: ${crate.title}`;
  const size = Math.round(h * 0.32);
  return (
    <a href={href} className={`fl-crate${slide ? " fl-slide" : ""}`} aria-label={label}>
      <title>{label}</title>
      <rect x={x} y={y} width={w} height={h} fill={CRATE} stroke={INK} strokeWidth="2" />
      <path d={`M${x + 4} ${y + 5} h${w - 8}`} stroke={INK} strokeWidth="1" opacity="0.25" />
      <text x={x + w / 2} y={y + h / 2 + size * 0.38} fontSize={size} textAnchor="middle" className="num">
        #{crate.id}
      </text>
    </a>
  );
}

/** The crate that stands for every task beyond the cap: dashed, "+N". */
export function MoreCrate({ n, x, y, w, h }: { n: number; x: number; y: number; w: number; h: number }) {
  const size = Math.round(h * 0.32);
  return (
    <g aria-hidden="true">
      <rect x={x} y={y} width={w} height={h} fill={PAPER} stroke={INK} strokeWidth="1.5" strokeDasharray="4 3" />
      <text x={x + w / 2} y={y + h / 2 + size * 0.38} fontSize={size} textAnchor="middle" className="num">
        +{n}
      </text>
    </g>
  );
}

/**
 * The tool the ant holds, drawn around its grip at (x, y): wrench (builder and any other role),
 * checklist (tester), clipboard (planner), magnifier (reviewer), pen (writer). `working` animates it, when motion is on.
 */
export function ToolFor({ tool, x, y, s = 1, working, motion }: { tool: Tool; x: number; y: number; s?: number; working: boolean; motion: boolean }) {
  const move = working && motion;
  const t = `translate(${x} ${y}) scale(${s})`;
  switch (tool) {
    case "wrench":
      return (
        <g transform={t} aria-hidden="true">
          <g className={move ? "fl-swing" : undefined}>
            <path d="M0 0 l13 -13" stroke={INK} strokeWidth="5" strokeLinecap="round" />
            <path d="M0 0 l13 -13" stroke="#b8bdc2" strokeWidth="2" strokeLinecap="round" />
            <path d="M10 -22 a7 7 0 1 0 10 10 l-4 -2 l-3 -3 l-1 -4 z" fill="#b8bdc2" stroke={INK} strokeWidth="2" strokeLinejoin="round" />
          </g>
        </g>
      );
    case "pen":
      return (
        <g transform={t} aria-hidden="true">
          <g className={move ? "fl-write" : undefined}>
            <path d="M0 0 l16 -16 l4 4 l-16 16 z" fill={HAT} stroke={INK} strokeWidth="2" strokeLinejoin="round" />
            <path d="M0 0 l-4 8 l8 -4" fill={PAPER} stroke={INK} strokeWidth="1.5" strokeLinejoin="round" />
          </g>
        </g>
      );
    case "checklist":
      return (
        <g transform={t} aria-hidden="true">
          <g className={move ? "fl-tick" : undefined}>
            <rect x="0" y="-16" width="20" height="26" fill={PAPER} stroke={INK} strokeWidth="2" />
            <path d="M4 -8 l3 3 l6 -6 M4 1 l3 3 l6 -6" stroke={INK} strokeWidth="1.6" fill="none" />
          </g>
        </g>
      );
    case "clipboard":
      return (
        <g transform={t} aria-hidden="true">
          <g className={move ? "fl-tick" : undefined}>
            <rect x="0" y="-16" width="20" height="26" fill="#c98f5a" stroke={INK} strokeWidth="2" />
            <rect x="3" y="-12" width="14" height="19" fill={PAPER} />
            <path d="M6 -7 h8 M6 -2 h8 M6 3 h5" stroke={INK} strokeWidth="1.2" />
            <rect x="6" y="-19" width="8" height="5" fill={BELT} stroke={INK} strokeWidth="1.5" />
          </g>
        </g>
      );
    case "magnifier":
      return (
        <g transform={t} aria-hidden="true">
          <g className={move ? "fl-scan" : undefined}>
            <path d="M0 0 l8 -8" stroke={INK} strokeWidth="3.5" strokeLinecap="round" />
            <circle cx="14" cy="-14" r="8" fill="#dfeaf2" stroke={INK} strokeWidth="2" />
          </g>
        </g>
      );
    default:
      return null;
  }
}

/** The yellow YOU sign an ant holds up when a task waits for the human. */
export function Sign({ x, y, s = 1, motion }: { x: number; y: number; s?: number; motion: boolean }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${s})`} aria-hidden="true">
      <g className={anim(motion, "fl-sign")}>
        <path d="M14 38 V22" stroke={INK} strokeWidth="2" />
        <rect x="0" y="0" width="34" height="22" fill={HAT} stroke={INK} strokeWidth="2" />
        <text x="17" y="15" textAnchor="middle" fontSize="10" className="sign">
          YOU
        </text>
      </g>
    </g>
  );
}

/** Your desk: a booth with a window and a hard-hat yellow flag, raised and waving while something waits for you. */
export function Booth({ x, up, motion }: { x: number; up: boolean; motion: boolean }) {
  return (
    <g aria-hidden="true">
      <rect x={x} y="70" width="92" height="98" fill={PAPER} stroke={INK} strokeWidth="2" />
      <rect x={x + 12} y="84" width="68" height="34" fill={BELT} stroke={INK} strokeWidth="1.5" />
      <path d={`M${x} 70 l46 -22 l46 22`} fill={PAPER} stroke={INK} strokeWidth="2" strokeLinejoin="round" />
      <path d={`M${x + 92} 48 V10`} stroke={INK} strokeWidth="2" />
      <path
        d={up ? `M${x + 92} 12 h30 l-8 9 l8 9 h-30 Z` : `M${x + 92} 30 h18 l-5 6 l5 6 h-18 Z`}
        fill={HAT}
        stroke={INK}
        strokeWidth="2"
        strokeLinejoin="round"
        className={up ? anim(motion, "fl-flag") : undefined}
      />
    </g>
  );
}

/** The truck at the end of the line, with the shipped count on its side. */
export function Truck({ x, y, s = 1, count }: { x: number; y: number; s?: number; count: number }) {
  const digits = String(count).length;
  return (
    <g transform={`translate(${x} ${y}) scale(${s})`} aria-hidden="true">
      <rect x="0" y="0" width="108" height="64" fill={PAPER} stroke={INK} strokeWidth="2" />
      <path d="M108 20 h34 l22 22 v22 h-56 Z" fill={BELT} stroke={INK} strokeWidth="2" strokeLinejoin="round" />
      <rect x="118" y="26" width="20" height="14" fill={PAPER} stroke={INK} strokeWidth="1.5" />
      <text x="54" y="42" textAnchor="middle" fontSize={digits > 3 ? 18 : 24} className="truck-n">
        {count}
      </text>
      <circle cx="28" cy="70" r="10" fill={INK} />
      <circle cx="140" cy="70" r="10" fill={INK} />
    </g>
  );
}
