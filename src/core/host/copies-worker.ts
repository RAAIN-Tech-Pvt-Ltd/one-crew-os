/** Copies the company's repositories and indexes them in a process of its own, so the server answers people meanwhile. Usage: copies-worker.ts <company folder> <data folder> */
import { copyAll } from './repos.ts';

const [root, home] = process.argv.slice(2);
if (!root || !home) throw new Error('copies-worker needs the company folder and the data folder');
copyAll(root, home);
