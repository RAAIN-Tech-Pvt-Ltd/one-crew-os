/** A stand-in for a coding agent's program: it writes down how it was started and answers from a script the test gives. */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface Asked { args: string[]; input: string; cwd: string; provider: string }

/**
 * Writes the program and returns its path and the calls it got. `body` is JavaScript that sees `args`, `input` and `n`
 * (the number of this call, from 1) and prints with `say(object)`.
 */
export function fakeAgent(dir: string, body: string, name = 'agent'): { path: string; asked: () => Asked[] } {
  const log = join(dir, `${name}.log`);
  const script = join(dir, `${name}.cjs`);
  writeFileSync(script, `const fs=require('fs');const args=process.argv.slice(2);let input='';
const say=(o)=>console.log(JSON.stringify(o));
process.stdin.on('data',(d)=>input+=d).on('end',()=>{
fs.appendFileSync(${JSON.stringify(log)},JSON.stringify({args,input,cwd:process.cwd(),provider:process.env.ONECREW_AGENT||''})+'\\n');
const n=fs.readFileSync(${JSON.stringify(log)},'utf8').trim().split('\\n').length;
${body}
});`);
  const path = join(dir, process.platform === 'win32' ? `${name}.cmd` : `${name}.sh`);
  writeFileSync(path, process.platform === 'win32' ? `@node "${script}" %*\r\n` : `#!/bin/sh\nexec node "${script}" "$@"\n`, { mode: 0o755 });
  return { path, asked: () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Asked) : []) };
}

/** What Claude Code prints for one reply. */
export const CLAUDE_OK = `say({type:'system',subtype:'init',session_id:'c1'});say({type:'assistant',message:{content:[{type:'text',text:'ok'}]}});say({type:'result',session_id:'c1',is_error:false,result:'ok'});`;
