// The tinyfab ant with its hard hat, as in design mock v3. Static: the logo never moves.
export function AntMark({ title }: { title?: string }) {
  return (
    <svg viewBox="0 0 60 50" role={title ? "img" : undefined} aria-hidden={title ? undefined : true} aria-label={title}>
      <g stroke="#141414" strokeWidth="2" strokeLinecap="round" fill="none">
        <path d="M22 34 l-5 13" />
        <path d="M30 35 l0 12" />
        <path d="M38 34 l5 13" />
      </g>
      <ellipse cx="18" cy="28" rx="12" ry="9" fill="#5b3a29" stroke="#141414" strokeWidth="2" />
      <ellipse cx="34" cy="30" rx="7.5" ry="6" fill="#5b3a29" stroke="#141414" strokeWidth="2" />
      <circle cx="48" cy="26" r="8" fill="#6d4633" stroke="#141414" strokeWidth="2" />
      <path d="M41 21 q7 -12 14 0 Z" fill="#fab219" stroke="#141414" strokeWidth="2" strokeLinejoin="round" />
      <path d="M39 21.5 h18" stroke="#141414" strokeWidth="2.2" strokeLinecap="round" />
      <circle cx="51" cy="27" r="3" fill="#fff" stroke="#141414" strokeWidth="1.3" />
      <circle cx="52" cy="27.5" r="1.3" fill="#141414" />
      <path d="M51 18 q6 -7 9 -6" stroke="#141414" strokeWidth="1.6" fill="none" strokeLinecap="round" />
    </svg>
  );
}
