// Read-only access to the local tinyfab server: GET /api/* and the /api/stream live events.
import { useEffect, useRef, useState } from "react";

export async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(path, { headers: { accept: "application/json" } });
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(body.error || res.statusText);
  return body;
}

export type Live = "connecting" | "live" | "offline";

/**
 * Listens to /api/stream. Returns the connection state and a counter that grows on every event
 * (debounced), so pages refetch when the store records something.
 */
export function useLiveEvents(debounceMs = 250): { live: Live; tick: number; pulse: number } {
  const [live, setLive] = useState<Live>("connecting");
  const [tick, setTick] = useState(0);
  const [pulse, setPulse] = useState(0);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => {
    const es = new EventSource("/api/stream");
    es.onopen = () => setLive("live");
    es.onerror = () => setLive(es.readyState === EventSource.CLOSED ? "offline" : "connecting");
    es.onmessage = () => {
      setPulse((p) => p + 1);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setTick((t) => t + 1), debounceMs);
    };
    return () => {
      window.clearTimeout(timer.current);
      es.close();
    };
  }, [debounceMs]);
  return { live, tick, pulse };
}
