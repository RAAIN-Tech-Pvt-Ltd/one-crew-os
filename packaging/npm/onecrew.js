#!/usr/bin/env node
// Launcher for the packaged engine (compiled JavaScript). The npm package runs this file.
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const major = Number(process.versions.node.split('.')[0]);
if (major < 24) {
  console.error(`onecrew needs Node 24 or newer (found ${process.versions.node}). Install it from https://nodejs.org.`);
  process.exit(1);
}
const here = dirname(fileURLToPath(import.meta.url));
const load = (file) => import(pathToFileURL(join(here, '..', 'dist', ...file)).href);
// The workspace screen runs under a small process that puts the terminal back if the screen is killed.
const { opensScreen, runGuarded } = process.stdin.isTTY && process.stdout.isTTY && !process.env.ONECREW_GUARDED ? await load(['ui', 'guard.js']) : {};
if (opensScreen?.(process.argv.slice(2))) process.exitCode = await runGuarded(fileURLToPath(import.meta.url), process.argv.slice(2));
else await load(['core', 'cli.js']);
