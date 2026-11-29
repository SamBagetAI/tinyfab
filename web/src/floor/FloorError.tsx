// The floor when the API or the live stream fails: the belt snapped in two, the ant puzzled, and a
// lever that only reloads the page. Nothing else happens: the UI stays read-only.
import { Ant, BELT, INK, PAPER } from "./parts";

export function FloorError({ message }: { message: string }) {
  return (
    <div className="floor floor-error" role="alert">
      <svg viewBox="0 0 340 120" className="floor-snap" role="img" aria-label="The belt has snapped: the floor cannot be read">
        <path d="M0 92 H150 l8 6 l-6 6 H0 Z" fill={BELT} stroke={INK} strokeWidth="2" strokeLinejoin="round" />
        <path d="M340 92 H186 l-6 5 l8 7 H340 Z" fill={BELT} stroke={INK} strokeWidth="2" strokeLinejoin="round" />
        <path d="M162 92 l4 -6 M174 90 l2 -7 M168 108 l2 6" stroke={INK} strokeWidth="1.5" strokeLinecap="round" />
        <Ant x={70} y={44} w={58} />
        <text x="122" y="38" fontSize="18" className="num">
          ?
        </text>
      </svg>
      <div className="snap-text">
        <p>The belt snapped: {message}</p>
        <button type="button" className="lever" onClick={() => location.reload()}>
          <svg viewBox="0 0 28 28" aria-hidden="true">
            <rect x="4" y="18" width="20" height="8" fill={PAPER} stroke={INK} strokeWidth="2" />
            <path className="lever-arm" d="M14 18 L20 5" stroke={INK} strokeWidth="2.5" strokeLinecap="round" />
            <circle className="lever-arm" cx="20" cy="5" r="3.5" fill={INK} stroke={INK} strokeWidth="2" />
          </svg>
          RELOAD
        </button>
      </div>
    </div>
  );
}
