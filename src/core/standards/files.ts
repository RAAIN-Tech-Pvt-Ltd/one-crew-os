/** Where a repository keeps its standards settings. Its own module, so what reads them never imports in a circle. */
import { join } from 'node:path';

export const OPTIONS_FILE = join('.onecrew', 'standards.json');
export const LOCK_FILE = join('.onecrew', 'standards.lock.json');
