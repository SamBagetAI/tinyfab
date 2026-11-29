// The animated factory floor at the top of Home (design mock v3): one belt, a numbered column per
// station, crates for tasks, an ant per station (working with its tool, holding up YOU, standing by,
// or asleep on a crate), your desk's booth and flag, and the truck with the shipped count.
// Desktop draws every station; a phone draws the station that needs you (or the busiest one), a
// sleeping ant and the truck. Under reduced motion, or while the tab is hidden, nothing moves.
import { useEffect, useRef, useState } from "react";
import "./floor.css";
import { phoneLabel, type Column, type FloorModel } from "./model";
import { Ant, BELT, Bed, Booth, CrateBox, INK, MoreCrate, PAPER, Sign, SleepingAnt, ToolFor, Truck, Zs } from "./parts";

/** Desktop: the mock's 1232 x 250 frame for four stations and "shipped"; more stations widen it. */
const FRAME_W = 1232;
const H = 250;
const BELT_Y = 168;
const MIN_COL = 230;

/** Columns are at least this many pixels wide on screen; past that the floor scrolls in its box. */
const MIN_SCREEN_COL = 150;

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
  return (
    <div className={`floor${moves && !visible ? " paused" : ""}`}>
      <Desktop model={model} taskHref={taskHref} motion={moves} arrived={arrived} />
      <Phone model={model} taskHref={taskHref} motion={moves} />
    </div>
  );
}

interface Draw {
  model: FloorModel;
  taskHref: (id: number) => string;
  motion: boolean;
}

function Desktop({ model, taskHref, motion, arrived }: Draw & { arrived: (id: number) => boolean }) {
  const n = model.columns.length + 1;
  const col = Math.max(MIN_COL, FRAME_W / n);
  const width = Math.round(col * n);
  const belt = model.moving && motion;
  return (
    <svg className="floor-desk" viewBox={`0 0 ${width} ${H}`} style={{ minWidth: Math.round(n * MIN_SCREEN_COL) }} role="group" aria-label={`Factory floor: ${model.summary}`}>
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

/** An agent station: crates, then the ant with its tool, the YOU sign when it needs you. */
function StationColumn(props: ColumnDraw) {
  const { c, motion } = props;
  if (c.ant === "asleep") return <Asleep x={38} motion={motion} />;
  const ax = 108;
  const ay = 112;
  return (
    <>
      <Crates {...props} slots={SLOTS} more={MORE_SLOT} />
      <Ant x={ax} y={ay} w={70} className={c.ant === "working" && motion ? "fl-bob" : undefined} />
      {c.ant === "needs" ? <Sign x={ax + 16} y={ay - 46} motion={motion} /> : <ToolFor tool={c.tool} x={ax + 62} y={ay + 16} working={c.ant === "working"} motion={motion} />}
      {c.agents.length ? (
        <text className="who" x={ax + 35} y="232" textAnchor="middle">
          {c.agents[0]}
          {c.agents.length > 1 ? ` +${c.agents.length - 1}` : ""}
        </text>
      ) : null}
    </>
  );
}

/** Your desk: crates in front of the booth, the flag up and the ant with YOU when one waits. */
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

/** Phone (mock: 340 x 120): the station that matters, a sleeping ant if one sleeps, and the truck. */
function Phone({ model, taskHref, motion }: Draw) {
  const c = model.columns[model.focus];
  const sleeper = model.columns.some((k, i) => i !== model.focus && k.ant === "asleep");
  const k = c?.crates[0];
  const extra = c ? c.crates.length - 1 + c.more : 0;
  return (
    <svg className="floor-phone" viewBox="0 0 340 130" role="group" aria-label={`Factory floor: ${model.summary}`}>
      <g transform="translate(0 10)">
        <rect x="0" y="92" width="340" height="12" fill={BELT} stroke={INK} strokeWidth="2" />
        <path d="M0 98 H340" stroke={INK} strokeWidth="1.5" strokeDasharray="8 8" opacity="0.35" className={model.moving && motion ? "fl-belt" : undefined} />
        {c ? (
          <g data-station={c.id} data-ant={c.ant}>
            <text className="st" x="0" y="0">
              {phoneLabel(c)}
            </text>
            {c.ant === "asleep" ? (
              <>
                <Bed x={18} y={60} w={40} h={32} />
                <SleepingAnt x={10} y={34} w={58} />
                <Zs x={66} y={44} size={11} motion={motion} />
              </>
            ) : (
              <>
                {k ? <CrateBox crate={k} x={8} y={56} w={44} h={36} href={taskHref(k.id)} slide={false} /> : null}
                {extra > 0 ? (
                  <text className="more" x="30" y="50" textAnchor="middle">
                    +{extra}
                  </text>
                ) : null}
                <Ant x={58} y={44} w={58} />
                {c.ant === "needs" ? <Sign x={96} y={8} motion={motion} /> : <ToolFor tool={c.tool} x={109} y={57} s={0.83} working={c.ant === "working"} motion={motion} />}
              </>
            )}
          </g>
        ) : null}
        {sleeper ? (
          <g className="asleep">
            <SleepingAnt x={146} y={44} w={60} />
            <Zs x={200} y={56} size={11} motion={motion} />
          </g>
        ) : null}
        <g data-station="shipped">
          <text className="st" x="250" y="0">
            SHIPPED
          </text>
          <Truck x={250} y={46} s={0.52} count={model.shipped} />
        </g>
      </g>
    </svg>
  );
}
