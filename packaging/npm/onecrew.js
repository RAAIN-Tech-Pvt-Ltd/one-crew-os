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
await import(pathToFileURL(join(here, '..', 'dist', 'core', 'cli.js')).href);
