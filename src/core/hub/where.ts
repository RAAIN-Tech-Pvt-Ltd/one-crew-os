/** Where this product runs, for the badge both headers show: this computer, this computer connected, or the server. */
import { dataHome } from '../paths.ts';
import { whereBadge, type WhereBadge } from '../places.ts';
import { hubAddress, remoteSession } from './client.ts';

export function whereHere(env: NodeJS.ProcessEnv = process.env, home: string = dataHome()): WhereBadge {
  if (env.ONECREW_SERVER !== undefined) return whereBadge({ server: env.ONECREW_SERVER });
  const address = hubAddress(home);
  // An address without a sign-in is not a connection: nothing is shared until the person signed in.
  return whereBadge(address && remoteSession(home, address) ? { connectedTo: address } : {});
}
