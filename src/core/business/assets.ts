/**
 * The visuals companion: brand kit, icons, videos and other digital assets.
 * Understands the common layout (brand-kit/<brand>/<kind>/, brand-kit/icons/,
 * apps/<app>/src/compositions/<product>/<kind>/<id>/), with a generic fallback for any other layout.
 */
import { readdirSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import { npmScripts } from '../workspace.ts';
import { walk } from './docs.ts';

export interface AssetInventory {
  root: string;
  brands: { name: string; kinds: { kind: string; files: number }[]; files: number }[];
  icons: number;
  videos: { product: string; kind: string; count: number }[];
  byExtension: { ext: string; files: number }[];
  scripts: string[];
  newestAsset: { file: string; at: number } | null;
}

const ASSET_EXT = new Set(['.svg', '.png', '.jpg', '.jpeg', '.webp', '.ico', '.gif', '.mp4', '.webm', '.mov', '.mp3', '.wav', '.pdf', '.woff', '.woff2']);

export function inventoryAssets(root: string): AssetInventory {
  const inv: AssetInventory = { root, brands: [], icons: 0, videos: [], byExtension: [], scripts: Object.keys(npmScripts(root)), newestAsset: null };
  const kit = join(root, 'brand-kit');
  if (isDir(kit)) {
    for (const brand of list(kit)) {
      const bdir = join(kit, brand);
      if (!isDir(bdir) || brand === 'icons' || brand === 'colors') continue;
      const kinds = list(bdir).filter((k) => isDir(join(bdir, k))).map((kind) => ({ kind, files: walk(join(bdir, kind), isAsset).length }));
      inv.brands.push({ name: brand, kinds, files: kinds.reduce((s, k) => s + k.files, 0) });
    }
    inv.icons = walk(join(kit, 'icons'), (f) => f.endsWith('.svg')).length;
  }
  const products = join(root, 'products');
  for (const brand of isDir(products) ? list(products) : []) {
    const bdir = join(products, brand);
    if (!isDir(bdir) || !list(bdir).includes('brand.json')) continue;
    const kinds = list(bdir).filter((k) => isDir(join(bdir, k))).map((kind) => ({ kind, files: walk(join(bdir, kind), isAsset).length }));
    inv.brands.push({ name: brand, kinds, files: kinds.reduce((s, k) => s + k.files, 0) });
  }
  const apps = join(root, 'apps');
  for (const app of isDir(apps) ? list(apps) : []) {
    const comps = join(apps, app, 'src', 'compositions');
    for (const product of isDir(comps) ? list(comps) : []) {
      const pdir = join(comps, product);
      if (!isDir(pdir) || product === 'assets') continue;
      for (const kind of list(pdir)) {
        const kdir = join(pdir, kind);
        if (!isDir(kdir)) continue;
        const count = list(kdir).filter((v) => isDir(join(kdir, v))).length;
        inv.videos.push({ product, kind, count });
      }
    }
  }
  const counts = new Map<string, number>();
  let newest: { file: string; at: number } | null = null;
  for (const f of walk(root, isAsset)) {
    if (/[\\/](node_modules|out|dist|\.git)[\\/]/.test(f)) continue;
    const ext = extname(f).toLowerCase();
    counts.set(ext, (counts.get(ext) ?? 0) + 1);
    try {
      const at = statSync(f).mtimeMs;
      if (!newest || at > newest.at) newest = { file: f, at };
    } catch { /* ignore */ }
  }
  inv.byExtension = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([ext, files]) => ({ ext, files }));
  inv.newestAsset = newest;
  return inv;
}

function isAsset(f: string): boolean {
  return ASSET_EXT.has(extname(f).toLowerCase());
}

function list(dir: string): string[] {
  try {
    return readdirSync(dir).filter((n) => !n.startsWith('.')).sort();
  } catch {
    return [];
  }
}

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}
