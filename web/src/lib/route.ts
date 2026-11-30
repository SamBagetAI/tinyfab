// Hash routes, so the server only ever serves "/": #/ (the board), #/floor, #/metrics, #/factory, #/task/<id>.
import { useEffect, useState } from "react";

export type Route = { page: "home" } | { page: "floor" } | { page: "metrics" } | { page: "factory" } | { page: "task"; id: number };

export function parseRoute(hash: string): Route {
  const path = hash.replace(/^#\/?/, "");
  if (path === "floor") return { page: "floor" };
  if (path === "metrics") return { page: "metrics" };
  if (path === "factory") return { page: "factory" };
  const task = /^task\/(\d+)$/.exec(path);
  if (task) return { page: "task", id: Number(task[1]) };
  return { page: "home" };
}

export const hrefOf = {
  home: "#/",
  floor: "#/floor",
  metrics: "#/metrics",
  factory: "#/factory",
  task: (id: number) => `#/task/${id}`,
};

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseRoute(location.hash));
  useEffect(() => {
    const on = () => {
      setRoute(parseRoute(location.hash));
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return route;
}
