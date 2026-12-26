/** The name the engine is published under on npm, from the brand file that ships beside it. */
import { readFileSync } from 'node:fs';

const brand = JSON.parse(readFileSync(new URL('../../brand.json', import.meta.url), 'utf8')) as { npmPackage?: string; source?: string; company?: string };
if (!brand.npmPackage) throw new Error('brand.json has no npmPackage');
export const NPM_PACKAGE: string = brand.npmPackage;
if (!brand.source) throw new Error('brand.json has no source');
/** Where a released version is downloaded from. */
export const SOURCE: string = brand.source;

/** Who makes the product, as its pages name them. */
export const MAKER = brand.company ?? '';
