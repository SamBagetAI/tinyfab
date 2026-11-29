#!/usr/bin/env node
// Entry point. node:sqlite still prints an ExperimentalWarning on Node 22; hide that one only,
// before anything imports it.
const emit = process.emitWarning.bind(process);
process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
  const msg = typeof warning === "string" ? warning : warning.message;
  if (/SQLite is an experimental feature/.test(msg)) return;
  return (emit as (...a: unknown[]) => void)(warning, ...rest);
}) as typeof process.emitWarning;

const { main } = await import("./main.js");
process.exitCode = await main(process.argv.slice(2));
