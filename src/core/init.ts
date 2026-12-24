/**
 * `onecrew init`: declares what makes up a workspace. The code repository is the root; business, visuals and website
 * companions are found (or created) as sibling repositories or folders, under default or custom names.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { dataHome, workspacePaths } from './paths.ts';
import { writeJsonAtomic } from './state.ts';
import { COMPANION_ROLES, defaultCompanionPath, guessCompanion, loadConfig, registerWorkspace } from './workspace.ts';
import { discoverScripts } from './scripts.ts';
import { addProduct, addProductToOs, executeRename, loadCompany, planRename, saveCompany } from './company/identity.ts';
import type { CompanyRecord, RenamePlan, RenameResult, Run } from './company/identity.ts';
import type { CompanionRole, Config, ExtraProject } from './workspace.ts';

export interface InitOptions {
  root: string;
  /** Explicit companion paths (absolute or relative to the current directory). */
  paths: Partial<Record<CompanionRole, string>>;
  /** Folder or repository names to use instead of the defaults when creating. */
  names: Partial<Record<CompanionRole, string>>;
  skip: CompanionRole[];
  singleRepo: boolean;
  create: boolean;
  defaults?: string[];
  checkCommand?: string;
  /** Runnable projects the person registered during setup (`onecrew projects add`). */
  projects?: ExtraProject[];
  /** Further settings merged into the saved config (autoStart, autoDash, agent, ...). */
  extra?: Partial<Config>;
  cwd: string;
  /** The company this repository's product belongs to, as the person confirmed it. */
  company?: { owner: string; name: string; slug: string };
  /** This repository's product name in the company OS (`products/<product>/`). Absent: no product folder is made. */
  product?: string;
  /** Other products of the same company, confirmed by the person: each gets its folder in the company OS. */
  otherProducts?: { name: string; dir: string }[];
  /** Renames the business folder first, as the person confirmed from `planRename`. */
  rename?: RenamePlan;
  /** Test seam for the rename: how git and gh are run. */
  run?: Run;
}

export interface InitResult {
  root: string;
  companions: { role: CompanionRole; path: string | null; how: string; created: boolean }[];
  config: Config;
  configFile: string;
  /** What the rename did, when one was asked for. */
  rename?: RenameResult;
  /** Files written in the company OS for the products. */
  productFiles: string[];
}

export function initWorkspace(o: InitOptions): InitResult {
  const root = resolve(o.root);
  const paths = workspacePaths(root);
  const config: Config = { ...loadConfig(paths.config) };
  const companions: InitResult['companions'] = [];
  // A confirmed rename happens before anything else uses the folder; a failed one leaves the folder where it is, and says so.
  let rename: RenameResult | undefined;
  if (o.rename) {
    const record = o.company ? loadCompany(o.company.owner) : null;
    // Planned again now: what was true when the person confirmed may not be true when they saved.
    const fresh = planRename(o.rename.from, basename(o.rename.to), o.run);
    rename = executeRename(fresh, { company: record, ...(o.run ? { run: o.run } : {}) });
    o = { ...o, paths: { ...o.paths, business: existsSync(o.rename.to) ? o.rename.to : o.rename.from } };
  }
  for (const role of COMPANION_ROLES) {
    if (o.skip.includes(role)) { companions.push({ role, path: null, how: 'skipped (--no-' + role + ')', created: false }); continue; }
    const explicit = o.paths[role];
    let path: string | null = null;
    let how = '';
    if (explicit) {
      path = resolve(o.cwd, explicit);
      how = 'given';
    } else if (o.names[role]) {
      path = defaultCompanionPath(root, role, o.singleRepo, o.names[role]);
      how = `named ${o.names[role]}`;
    } else {
      const g = guessCompanion(root, role);
      path = g.path;
      how = g.how;
      if (!path && o.create) { path = defaultCompanionPath(root, role, o.singleRepo); how = 'default name'; }
    }
    let created = false;
    if (path && !existsSync(path)) {
      if (o.create) { scaffold(role, path, role === 'business' && o.company ? o.company.name : basename(root)); created = true; }
      else how += ' (does not exist yet; add --create to create it)';
    }
    companions.push({ role, path, how, created });
  }
  config.companions = Object.fromEntries(companions.map((c) => [c.role, c.path && existsSync(c.path) ? c.path : null]));
  // Companions with scripts of their own (a visuals rendering project, a website) join the dev environment.
  // Projects registered with `onecrew projects add` (they have a command) are kept, whatever their name.
  const extras = (config.extraProjects ?? []).filter((e) => e.command !== undefined || (e.name !== 'visuals' && e.name !== 'website'));
  for (const c of companions) {
    if (!c.path || c.role === 'business' || !existsSync(c.path)) continue;
    if (discoverScripts(c.path).length) extras.push({ name: c.role, dir: c.path, kind: 'scripts' });
  }
  config.extraProjects = [...extras, ...(o.projects ?? []).filter((p) => !extras.some((e) => e.name === p.name))];
  if (o.company) config.company = o.company;
  if (o.product) config.product = o.product;
  // The company OS gets a folder for each product, and the company record keeps what belongs to what.
  const productFiles: string[] = [];
  const os = companions.find((c) => c.role === 'business')?.path ?? null;
  if (o.company) {
    let rec: CompanyRecord = loadCompany(o.company.owner) ?? { owner: o.company.owner, name: o.company.name, slug: o.company.slug, os: null, products: [], renamed: [] };
    rec = { ...rec, name: o.company.name, slug: o.company.slug, os: os && existsSync(os) ? os : rec.os };
    const products = [...(o.product ? [{ name: o.product, dir: root }] : []), ...(o.otherProducts ?? [])];
    for (const p of products) {
      rec = addProduct(rec, p.name, p.dir);
      if (rec.os) productFiles.push(...addProductToOs(rec.os, p.name));
    }
    saveCompany(rec);
  }
  if (o.defaults) config.defaultProjects = o.defaults;
  if (o.checkCommand) config.checkCommand = o.checkCommand;
  Object.assign(config, o.extra ?? {});
  writeJsonAtomic(paths.config, config);
  registerWorkspace(root, companions.flatMap((c) => (c.path ? [c.path] : [])), dataHome());
  return { root, companions, config, configFile: paths.config, productFiles, ...(rename ? { rename } : {}) };
}

/** A new companion gets only what says what it is for; content is added as the founder writes it. */
function scaffold(role: CompanionRole, path: string, workspace: string): void {
  mkdirSync(path, { recursive: true });
  if (role === 'business') {
    mkdirSync(join(path, 'products'), { recursive: true });
    mkdirSync(join(path, 'company'), { recursive: true });
    writeFileSync(join(path, 'README.md'), `# ${workspace}: business\n\nRestricted. What the company has decided and why: products, market, pricing, finance, fundraising, pilots and evidence. How to build or run the product belongs in the code repository.\n\n| Section | Holds |\n| --- | --- |\n| [products/](products/README.md) | One folder per product: status, product, market, pricing, finance, fundraising, evidence, decisions |\n| company/ | The legal entity, founders, team |\n\nRules: [CONTRIBUTING.md](CONTRIBUTING.md). Manage it with \`onecrew biz\`.\n`);
    writeFileSync(join(path, 'CONTRIBUTING.md'), `# Contributing\n\n1. **One fact lives in one place.** Other documents link to it.\n2. **Header.** Every document starts with a title and a table: **Owner** (a role), **Status**, **Last reviewed** (a date) and, where it cites anything, **Sources**.\n3. **Evidence before claims.** Every number is sourced (a link and a date) or labeled **[A]** assumption, **[D]** derived or **[O]** owner decision. A figure that is not known is written as **missing**, never invented.\n4. **Honest status.** Nothing is "validated" or "complete" unless the evidence is linked.\n5. **Decisions are records** in \`products/<product>/decisions/NNNN-title.md\`: Proposed, Accepted or Superseded. An accepted decision is never rewritten.\n6. **Dated research** goes in \`products/<product>/research/YYYY-MM-DD-title.md\` and is not edited afterwards.\n7. **Names** are lowercase kebab-case, except README.md and CONTRIBUTING.md.\n\n\`onecrew biz check\` checks these rules.\n`);
    writeFileSync(join(path, 'products', 'README.md'), `# Products\n\n| Product | What it is | Stage | Owner |\n| --- | --- | --- | --- |\n`);
  } else if (role === 'visuals') {
    writeFileSync(join(path, 'README.md'), `# ${workspace}: visuals\n\nThe brand kit, icons, product videos and other digital assets. If this becomes a rendering project (a package.json with a \`start\` script), \`onecrew init\` adds it to the dev environment as the \`visuals\` project.\n`);
  } else {
    writeFileSync(join(path, 'README.md'), `# ${workspace}: website\n\nThe public product site. If it has a package.json with a \`start\` or \`dev\` script, \`onecrew init\` adds it to the dev environment as the \`website\` project.\n`);
  }
}
