/** The company's Google Drive as a connector. Who may open a file is the Drive layout's rule and the Drive's own sharing. */
import { mayOpen } from '../drive/access.ts';
import { DOC, FOLDER, type DriveApi, type DriveFile } from '../drive/api.ts';
import type { DriveConfig, Expanded } from '../drive/layout.ts';
import type { Connector, Resource } from './connector.ts';

export function driveConnector(api: DriveApi, layout: Expanded[], config: DriveConfig, account = ''): Connector {
  const thing = (f: DriveFile, place: string): Resource => ({ id: f.id, name: f.name, place, changed: f.modifiedTime, ...(f.webViewLink ? { url: f.webViewLink } : {}) });
  return {
    id: 'drive', label: 'Google Drive', eachItsOwn: true,
    status: () => (!Object.keys(config.folders).length ? { ready: false, says: 'its folders are not set up yet (onecrew company drive setup)' }
      : { ready: true, says: api.kind === 'google' ? `the company's Drive, as ${account}` : 'the stand-in Drive, until the company connects its own (ONECREW_DRIVE_KEY)' }),
    async places(p) {
      const out: Resource[] = [];
      for (const e of layout) { const id = config.folders[e.key]; if (id && (await mayOpen(api, layout, config, p, id)).ok) out.push({ id, name: e.key }); }
      return out;
    },
    items: async (place, since) => (await api.children(place)).filter((f) => f.mimeType !== FOLDER && (since === undefined || Date.parse(f.modifiedTime) > since))
      .sort((a, b) => b.modifiedTime.localeCompare(a.modifiedTime)).map((f) => thing(f, place)),
    content: (id) => api.content(id),
    mayOpen: (p, id, write) => mayOpen(api, layout, config, p, id, write),
    add: async (place, o) => thing(await api.create(place, o.name ?? `Note from ${o.by}`, DOC, { text: o.text, type: 'text/plain' }), place),
  };
}
