// A second test reporter that keeps what a failure leaves behind. A test file whose process dies reports only
// 'test failed', and the hooks show only the end of the output, so the exit code and the file's error output are
// appended to a log that a passing rerun does not erase.
import { appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const LOG = process.env.ONECREW_TEST_LOG || join(tmpdir(), 'onecrew-test-failures.log');

export default async function* failureLog(source) {
  const stderr = new Map();
  for await (const { type, data } of source) {
    if (type === 'test:stderr') stderr.set(data.file, `${stderr.get(data.file) ?? ''}${data.message}`.slice(-8000));
    if (type !== 'test:fail') continue;
    const error = data.details?.error ?? {};
    const cause = error.cause ?? error;
    appendFileSync(LOG, `\n=== ${new Date().toISOString()} ${data.file ?? ''}\n${data.name}\nexit code ${error.exitCode ?? '-'}  signal ${error.signal ?? '-'}\n${cause.stack ?? cause.message ?? cause}\n${stderr.get(data.file) ?? ''}`);
    yield `failure details kept in ${LOG}\n`;
  }
}
