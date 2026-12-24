/**
 * Running the hub on a company server (#256, stage 4): a systemd unit for the hub's listener, written from the same
 * options `hub serve` takes. It is printed, never installed: putting a service on a server is the administrator's step.
 * The unit runs as one unprivileged account, may bind a low port without root, and can write only the hub's data home
 * and the report folder. A renewed certificate is picked up on reload (SIGHUP) without dropping sessions.
 */
import { fileURLToPath } from 'node:url';
import type { ListenerOptions } from './server.ts';

export interface ServiceOptions extends ListenerOptions {
  /** The company workspace the hub reads the registry and scope tree from. */
  root: string;
  folder: string;
  home: string;
  /** The OS account the hub runs as. */
  user: string;
  node?: string;
  bin?: string;
}

const ACCOUNT = /^[a-z_][a-z0-9_-]{0,31}$/;
const SAFE = /^[^"\\\n\r%$`]+$/;

/** A value systemd reads as one argument: quoted, and refused when it holds a character that could change the line. */
function arg(name: string, v: string): string {
  if (!SAFE.test(v)) throw new Error(`${name} ${JSON.stringify(v)} holds a character a service line cannot carry (quote, backslash, %, $, \` or a line break)`);
  return `"${v}"`;
}

export const defaultBin = (): string => fileURLToPath(new URL('../../../bin/onecrew.js', import.meta.url));

export function serviceUnit(o: ServiceOptions): string {
  if (!ACCOUNT.test(o.user)) throw new Error(`--user ${o.user} is not an account name`);
  const node = o.node ?? process.execPath;
  const bin = o.bin ?? defaultBin();
  const exec = [arg('node', node), arg('bin', bin), 'hub', 'serve', arg('folder', o.folder), '--origin', arg('--origin', o.origin), '--cert', arg('--cert', o.cert), '--key', arg('--key', o.key), '--host', arg('--host', o.host), '--port', String(o.port)].join(' ');
  return `# The OneCrew company hub. Install as /etc/systemd/system/onecrew-hub.service, then:
#   systemctl daemon-reload && systemctl enable --now onecrew-hub
# After renewing the certificate: systemctl reload onecrew-hub
[Unit]
Description=OneCrew company hub (TLS listener)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${o.user}
WorkingDirectory=${arg('root', o.root)}
Environment=${arg('ONECREW_HOME', `ONECREW_HOME=${o.home}`)}
ExecStart=${exec}
ExecReload=/bin/kill -HUP $MAINPID
Restart=on-failure
RestartSec=5
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=read-only
ReadWritePaths=${arg('home', o.home)} ${arg('folder', o.folder)}
PrivateTmp=true
PrivateDevices=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
LockPersonality=true
RestrictSUIDSGID=true
UMask=0077

[Install]
WantedBy=multi-user.target
`;
}
