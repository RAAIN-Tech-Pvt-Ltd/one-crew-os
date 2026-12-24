/**
 * The packages this product runs with. It has none of its own that it must have: the few here draw the shell tab and
 * the browser's terminal, so an install leaves out everything that only builds and tests the product.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** What installs them. `npm ci` is for people who develop the product. */
export const INSTALL_ARGS: readonly string[] = ['install', '--omit=dev', '--no-audit', '--no-fund'];
export const INSTALL = `npm ${INSTALL_ARGS.join(' ')}`;

/** How many packages an install adds, from the lock file beside the product. */
export function packageCount(product: string): number {
  const lock = join(product, 'package-lock.json');
  if (!existsSync(lock)) return 0;
  const { packages = {} } = JSON.parse(readFileSync(lock, 'utf8')) as { packages?: Record<string, { dev?: boolean; link?: boolean }> };
  return Object.entries(packages).filter(([path, p]) => path && !p.dev && !p.link).length;
}

/** Said before an install: how many, and what they are for. */
export const installLine = (product: string): string => {
  const n = packageCount(product);
  return `installing ${n} package${n === 1 ? '' : 's'}, for the shell tab and the terminal in your browser; everything else runs without any`;
};
