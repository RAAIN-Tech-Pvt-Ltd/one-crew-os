#!/usr/bin/env node
// Thin launcher: the product is TypeScript run directly by Node 24 (type stripping), so there is no build step.
import { enableCompileCache } from 'node:module';
import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const major = Number(process.versions.node.split('.')[0]);
if (major < 24) {
  console.error(`onecrew needs Node 24 or newer (found ${process.versions.node}).`);
  process.exit(1);
}
// Node strips the types on every run; its cache of the result takes about 0.6s off each start.
enableCompileCache();
const here = dirname(fileURLToPath(import.meta.url));
const load = (file) => import(pathToFileURL(join(here, '..', 'src', ...file)).href);
// The workspace screen runs under a small process that puts the terminal back if the screen is killed.
const { opensScreen, runGuarded } = process.stdin.isTTY && process.stdout.isTTY && !process.env.ONECREW_GUARDED ? await load(['ui', 'guard.ts']) : {};
if (opensScreen?.(process.argv.slice(2))) process.exitCode = await runGuarded(fileURLToPath(import.meta.url), process.argv.slice(2));
else await load(['core', 'cli.ts']);
