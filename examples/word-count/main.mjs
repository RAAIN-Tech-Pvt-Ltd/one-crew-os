import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

/** Every Markdown file under a folder, leaving out dependencies and hidden folders. */
function markdown(dir, found = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) markdown(path, found);
    else if (entry.name.endsWith('.md')) found.push(path);
  }
  return found;
}

export function activate(ctx) {
  ctx.addCommand({
    name: 'count',
    summary: 'words in every Markdown file, most first',
    run(args) {
      const root = process.cwd();
      const rows = markdown(root).map((file) => ({ file: relative(root, file), words: readFileSync(file, 'utf8').split(/\s+/).filter(Boolean).length }));
      rows.sort((a, b) => b.words - a.words);
      if (args.includes('--json')) console.log(JSON.stringify(rows));
      else for (const r of rows) console.log(`${String(r.words).padStart(7)}  ${r.file}`);
      return 0;
    },
  });
}
