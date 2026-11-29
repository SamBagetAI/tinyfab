// The animated factory floor at the top of Home (design mock v3): one belt, a numbered column per
// station, crates for tasks, an ant per station (working with its tool, holding up YOU, standing by,
// or asleep on a crate), your desk's booth and flag, and the truck with the shipped count.
// Every task that waits for you sits at one YOUR DESK, before the truck. A phone shows the same line,
// scrolled sideways in its own box, opening on your desk when something waits there.
// Under reduced motion, or while the tab is hidden, nothing moves.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import "./floor.css";
import type { Column, FloorModel } from "./model";
import { Ant, BELT, Bed, Booth, CrateBox, INK, MoreCrate, PAPER, Sign, SleepingAnt, ToolFor, Truck, Zs } from "./parts";
import type React from "react";

/** Desktop: the mock's 1232 x 250 frame for four stations and "shipped"; more stations widen it. */
const FRAME_W = 1232;
const H = 250;
const BELT_Y = 168;
const MIN_COL = 230;

/** Columns are at least this many pixels wide on screen; past that the floor scrolls in its box. */
const MIN_SCREEN_COL = 150;
/** On a phone the line is drawn at this scale, so labels and crates stay readable; the belt scrolls. */
const PHONE_SCALE = 0.76;
const PHONE = "(max-width: 720px)";

const CRATE_W = 46;
const CRATE_H = 38;
/** Crate spots of a station, left of its ant: two on the belt, then one on top of the first; the "+N" crate on top of the second. */
const SLOTS = [
  [10, BELT_Y - CRATE_H],
  [58, BELT_Y - CRATE_H],
  [10, BELT_Y - 2 * CRATE_H],
] as const;
const MORE_SLOT = [58, BELT_Y - 2 * CRATE_H] as const;
/** At your desk the crates stack in front of the booth. */
const DESK_SLOTS = [
  [6, BELT_Y - CRATE_H],
  [6, BELT_Y - 2 * CRATE_H],
  [6, BELT_Y - 3 * CRATE_H],
] as const;
const DESK_MORE = [6, BELT_Y - 4 * CRATE_H] as const;

export function useReducedMotion(): boolean {
  const query = "(prefers-reduced-motion: reduce)";
  const [reduced, setReduced] = useState(() => typeof window !== "undefined" && !!window.matchMedia?.(query).matches);
  useEffect(() => {
    const mq = window.matchMedia?.(query);
    if (!mq) return;
    const on = () => setReduced(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return reduced;
}

function usePageVisible(): boolean {
  const [visible, setVisible] = useState(() => typeof document === "undefined" || !document.hidden);
  useEffect(() => {
    const on = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, []);
  return visible;
}

/** Task ids drawn before: only a crate that arrives after the first frame slides in. */
function useArrivals(model: FloorModel): (id: number) => boolean {
  const seen = useRef<Set<number> | null>(null);
  const ids = model.columns.flatMap((c) => c.crates.map((k) => k.id));
  const before = seen.current;
  useEffect(() => {
    seen.current = new Set(ids);
  });
  return (id) => !!before && !before.has(id);
}

export function Floor({ model, taskHref, motion }: { model: FloorModel; taskHref: (id: number) => string; motion?: boolean }) {
  const reduced = useReducedMotion();
  const visible = usePageVisible();
  const moves = motion ?? !reduced;
  const arrived = useArrivals(model);
  const box = useRef<HTMLDivElement>(null);
  const waiting = model.columns.some((c) => c.desk && c.waiting > 0);
  // A phone opens on your desk when something waits there (with a bit of the station before it),
  // and at the start of the line otherwise. Only on first draw and when that changes.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !window.matchMedia?.(PHONE).matches || el.scrollWidth <= el.clientWidth) return;
    const desk = model.columns.findIndex((c) => c.desk);
    el.scrollLeft = waiting ? Math.max(0, (desk * el.scrollWidth) / (model.columns.length + 1) - 64) : 0;
  }, [waiting]);
  return (
    <div ref={box} className={`floor${moves && !visible ? " paused" : ""}`}>
      <Line model={model} taskHref={taskHref} motion={moves} arrived={arrived} />
    </div>
  );
}

interface Draw {
  model: FloorModel;
  taskHref: (id: number) => string;
  motion: boolean;
}

function Line({ model, taskHref, motion, arrived }: Draw & { arrived: (id: number) => boolean }) {
  const n = model.columns.length + 1;
  const col = Math.max(MIN_COL, FRAME_W / n);
  const width = Math.round(col * n);
  const belt = model.moving && motion;
  return (
    <svg
      className="floor-line"
      viewBox={`0 0 ${width} ${H}`}
      style={{ "--min-w": `${Math.round(n * MIN_SCREEN_COL)}px`, "--phone-w": `${Math.round(width * PHONE_SCALE)}px` } as React.CSSProperties}
      role="group"
      aria-label={`Factory floor: ${model.summary}`}
    >
      <rect x="0" y={BELT_Y} width={width} height="18" fill={BELT} stroke={INK} strokeWidth="2" />
      <path d={`M0 ${BELT_Y + 9} H${width}`} stroke={INK} strokeWidth="2" strokeDasharray="10 10" opacity="0.35" className={belt ? "fl-belt" : undefined} />
      <g fill={PAPER} stroke={INK} strokeWidth="2" aria-hidden="true">
        {Array.from({ length: n }, (_, i) => (
          <g key={i} transform={`translate(${Math.round(i * col + 40)} ${BELT_Y + 30})`}>
            <g className={belt ? "fl-roll" : undefined}>
              <circle r="8" />
              <path d="M-4 0 h8" strokeWidth="1.5" />
            </g>
          </g>
        ))}
      </g>
      <g stroke={INK} strokeWidth="1" opacity="0.15" aria-hidden="true">
        {Array.from({ length: n - 1 }, (_, i) => (
          <path key={i} d={`M${Math.round((i + 1) * col)} 10 V160`} />
        ))}
      </g>
      {model.columns.map((c, i) => (
        <g key={c.id} transform={`translate(${Math.round(i * col)} 0)`} data-station={c.id} data-ant={c.ant}>
          <Label c={c} />
          {c.desk ? <DeskColumn c={c} taskHref={taskHref} motion={motion} arrived={arrived} /> : <StationColumn c={c} taskHref={taskHref} motion={motion} arrived={arrived} />}
        </g>
      ))}
      <g transform={`translate(${Math.round(model.columns.length * col)} 0)`} data-station="shipped">
        <text className="st" x="16" y="24">
          {model.shippedLabel}
        </text>
        <Truck x={40} y={92} count={model.shipped} />
      </g>
    </svg>
  );
}

function Label({ c }: { c: Column }) {
  return (
    <text className="st" x="16" y="24">
      {c.label}
      {c.passedToday != null ? <tspan className="today">{` · ${c.passedToday} today`}</tspan> : null}
    </text>
  );
}

interface ColumnDraw {
  c: Column;
  taskHref: (id: number) => string;
  motion: boolean;
  arrived: (id: number) => boolean;
}

function Crates({ c, taskHref, motion, arrived, slots, more }: ColumnDraw & { slots: readonly (readonly [number, number])[]; more: readonly [number, number] }) {
  return (
    <>
      {c.crates.map((k, i) => {
        const [x, y] = slots[i] ?? slots[slots.length - 1]!;
        return <CrateBox key={k.id} crate={k} x={x} y={y} w={CRATE_W} h={CRATE_H} href={taskHref(k.id)} slide={motion && arrived(k.id)} />;
      })}
      {c.more ? <MoreCrate n={c.more} x={more[0]} y={more[1]} w={CRATE_W} h={CRATE_H} /> : null}
    </>
  );
}

/** An agent station: crates, then the ant with its tool, still when only queued work waits. */
function StationColumn(props: ColumnDraw) {
  const { c, motion } = props;
  if (c.ant === "asleep") return <Asleep x={38} motion={motion} />;
  const ax = 108;
  const ay = 112;
  return (
    <>
      <Crates {...props} slots={SLOTS} more={MORE_SLOT} />
      <Ant x={ax} y={ay} w={70} className={c.ant === "working" && motion ? "fl-bob" : undefined} />
      <ToolFor tool={c.tool} x={ax + 62} y={ay + 16} working={c.ant === "working"} motion={motion} />
      {c.agents.length ? (
        <text className="who" x={ax + 35} y="232" textAnchor="middle">
          {c.agents[0]}
          {c.agents.length > 1 ? ` +${c.agents.length - 1}` : ""}
        </text>
      ) : null}
    </>
  );
}

/** Your desk: every task that waits for you in front of the booth, the flag up and the ant with YOU. */
function DeskColumn(props: ColumnDraw) {
  const { c, motion } = props;
  const up = c.waiting > 0;
  return (
    <>
      <Booth x={58} up={up} motion={motion} />
      <Crates {...props} slots={DESK_SLOTS} more={DESK_MORE} />
      {c.ant === "asleep" ? (
        <>
          <SleepingAnt x={146} y={108} w={64} />
          <Zs x={204} y={136} size={13} motion={motion} />
        </>
      ) : (
        <>
          <Ant x={160} y={112} w={70} />
          {up ? <Sign x={176} y={66} motion={motion} /> : null}
        </>
      )}
    </>
  );
}

/** Nothing at this station: the ant sleeps on a crate. */
function Asleep({ x, motion }: { x: number; motion: boolean }) {
  return (
    <g className="asleep">
      <Bed x={x} y={124} w={52} h={44} />
      <SleepingAnt x={x - 10} y={88} w={76} />
      <Zs x={x + 62} y={98} size={13} motion={motion} />
    </g>
  );
}
