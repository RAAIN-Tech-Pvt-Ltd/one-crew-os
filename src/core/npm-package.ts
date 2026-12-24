/** The name the engine is published under on npm, from the brand file that ships beside it. */
import { readFileSync } from 'node:fs';

const brand = JSON.parse(readFileSync(new URL('../../brand.json', import.meta.url), 'utf8')) as { npmPackage?: string };
if (!brand.npmPackage) throw new Error('brand.json has no npmPackage');
export const NPM_PACKAGE: string = brand.npmPackage;
