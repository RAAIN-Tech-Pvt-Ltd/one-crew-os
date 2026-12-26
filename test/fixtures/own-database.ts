/**
 * An empty database of a test file's own on the server a connection string names, or undefined without one. Test files run
 * at the same time, and two of them in one database would clear each other's records.
 */
import pg from 'pg';

export async function ownDatabase(url: string | undefined, name: string): Promise<string | undefined> {
  if (!url) return undefined;
  const own = new URL(url);
  own.pathname = `/onecrew_test_${name}`;
  if (url.startsWith('mongodb')) return own.href;
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(`DROP DATABASE IF EXISTS onecrew_test_${name} WITH (FORCE)`);
    await client.query(`CREATE DATABASE onecrew_test_${name}`);
  } finally { await client.end(); }
  return own.href;
}
