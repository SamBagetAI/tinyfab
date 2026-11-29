/// <reference types="vite/client" />

declare module "@classic/floor" {
  export function floorModel(board: unknown, factory: unknown, metrics?: unknown, max?: number): unknown;
  export function floorSvg(model: unknown): string;
}
