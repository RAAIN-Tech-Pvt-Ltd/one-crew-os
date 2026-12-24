/**
 * Whether a project is something a person runs, or code other projects use. Read from each ecosystem's own
 * manifest; when the manifest says both or neither, the answer is `unsure` and the person is asked.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export type ProjectRole = 'app' | 'library' | 'unsure';
export interface Kind { role: ProjectRole; why: string }

const text = (dir: string, file: string): string | null => {
  try { return readFileSync(join(dir, file), 'utf8'); } catch { return null; }
};
const has = (dir: string, ...files: string[]): boolean => files.some((f) => existsSync(join(dir, f)));

const both = (runs: string | false, used: string | false, neither: string): Kind => (runs && used ? { role: 'unsure', why: `${runs}, and ${used}` }
  : runs ? { role: 'app', why: runs } : used ? { role: 'library', why: used } : { role: 'unsure', why: neither });

interface Package { private?: boolean; bin?: unknown; main?: string; exports?: unknown; types?: string; typings?: string; peerDependencies?: unknown; scripts?: Record<string, string> }

function node(dir: string): Kind | null {
  const raw = text(dir, 'package.json');
  if (raw === null) return null;
  let p: Package;
  try { p = JSON.parse(raw) as Package; } catch { return { role: 'unsure', why: 'its package.json cannot be read' }; }
  const starts = ['start', 'dev', 'serve'].find((s) => p.scripts?.[s]);
  if (p.bin) return { role: 'app', why: 'it installs a command' };
  const published = !p.private && (p.exports || p.types || p.typings || p.peerDependencies);
  return both(starts ? `it has a ${starts} script` : false, published || (!starts && !p.private && p.main) ? 'it is set up to be imported' : false, 'nothing in package.json says it is run or imported');
}

function rust(dir: string): Kind | null {
  const raw = text(dir, 'Cargo.toml');
  if (raw === null) return null;
  return both(has(dir, 'src/main.rs', 'src/bin') || /^\[\[bin\]\]/m.test(raw) ? 'it builds a program' : false, has(dir, 'src/lib.rs') || /^\[lib\]/m.test(raw) ? 'it builds a crate others use' : false, 'it has no main.rs or lib.rs');
}

function python(dir: string): Kind | null {
  const raw = text(dir, 'pyproject.toml') ?? (has(dir, 'setup.py') ? '' : null);
  const entry = ['manage.py', 'main.py', 'app.py', '__main__.py'].find((f) => has(dir, f));
  if (raw === null) return entry ? { role: 'app', why: `it has ${entry}` } : null;
  if (entry || /^\[project\.(gui-)?scripts\]|^\[tool\.poetry\.scripts\]/m.test(raw)) return { role: 'app', why: entry ? `it has ${entry}` : 'it installs a command' };
  return { role: 'library', why: 'it is a package with no program to run' };
}

function go(dir: string): Kind | null {
  if (!has(dir, 'go.mod')) return null;
  return has(dir, 'main.go', 'cmd') ? { role: 'app', why: 'it has a main program' } : { role: 'library', why: 'it is a module with no main program' };
}

function dotnet(dir: string): Kind | null {
  let file: string | undefined;
  try { file = readdirSync(dir).find((f) => /\.(cs|fs|vb)proj$/i.test(f)); } catch { return null; }
  if (!file) return null;
  const raw = text(dir, file) ?? '';
  return /Sdk="Microsoft\.NET\.Sdk\.(Web|Worker)"|<OutputType>\s*(Win)?Exe\s*<\/OutputType>/i.test(raw) ? { role: 'app', why: 'it builds a program' } : { role: 'library', why: 'it builds a class library' };
}

function dart(dir: string): Kind | null {
  if (!has(dir, 'pubspec.yaml')) return null;
  return has(dir, 'lib/main.dart', 'bin') ? { role: 'app', why: 'it has a program to start' } : { role: 'library', why: 'it is a package with no program to start' };
}

/** A file name in `dir` matching `pattern`, if any. */
const named = (dir: string, pattern: RegExp): string | undefined => {
  try { return readdirSync(dir).find((f) => pattern.test(f)); } catch { return undefined; }
};

const GRADLE_RUNS = new Set(['application', 'war', 'org.springframework.boot', 'io.quarkus', 'io.micronaut.application', 'com.android.application', 'org.jetbrains.compose']);
const GRADLE_USED = new Set(['java-library', 'com.android.library', 'maven-publish', 'io.micronaut.library', 'java-platform']);

/** The plugin ids a Gradle build applies: `id("x")`, `apply plugin: 'x'`, and bare names in the plugins block. */
function gradlePlugins(raw: string): Set<string> {
  const ids = new Set<string>();
  for (const m of raw.matchAll(/\bid\s*\(?\s*["']([\w.-]+)["']/g)) ids.add(m[1]!);
  for (const m of raw.matchAll(/apply\s+plugin:\s*["']([\w.-]+)["']/g)) ids.add(m[1]!);
  const block = /\bplugins\s*\{([^}]*)\}/.exec(raw)?.[1] ?? '';
  for (const m of block.matchAll(/^\s*`?([\w-]+)`?\s*$/gm)) ids.add(m[1]!);
  return ids;
}

function java(dir: string): Kind | null {
  const pom = text(dir, 'pom.xml');
  if (pom !== null) {
    const packaging = /<packaging>\s*(\w+)\s*<\/packaging>/.exec(pom)?.[1] ?? 'jar';
    if (packaging === 'pom') return { role: 'unsure', why: 'its pom.xml only groups other modules' };
    if (packaging === 'war' || packaging === 'ear') return { role: 'app', why: `it builds a ${packaging} to deploy` };
    if (/spring-boot-maven-plugin|<mainClass>|quarkus-maven-plugin|micronaut-maven-plugin/.test(pom)) return { role: 'app', why: 'it builds a program' };
    return { role: 'library', why: 'it builds a jar with no main class' };
  }
  const file = ['build.gradle.kts', 'build.gradle'].find((f) => has(dir, f));
  if (!file) return null;
  const raw = text(dir, file) ?? '';
  const plugins = gradlePlugins(raw);
  const runs = [...plugins].find((id) => GRADLE_RUNS.has(id)) ?? (/\bmainClass\b/.test(raw) ? 'mainClass' : undefined);
  const used = [...plugins].find((id) => GRADLE_USED.has(id));
  return both(runs ? `its build uses ${runs}` : false, used ? `its build uses ${used}` : false, `nothing in ${file} says it is run or published`);
}

interface Composer { type?: string; bin?: unknown }

function php(dir: string): Kind | null {
  const raw = text(dir, 'composer.json');
  if (raw === null) return has(dir, 'index.php', 'public/index.php') ? { role: 'app', why: 'it has an index.php' } : null;
  let c: Composer;
  try { c = JSON.parse(raw) as Composer; } catch { return { role: 'unsure', why: 'its composer.json cannot be read' }; }
  const entry = ['artisan', 'bin/console', 'public/index.php', 'index.php'].find((f) => has(dir, f));
  if (entry) return { role: 'app', why: `it has ${entry}` };
  if (c.type === 'project') return { role: 'app', why: 'composer.json says it is a project' };
  if (c.bin) return { role: 'app', why: 'it installs a command' };
  // Composer's own default type is library, but apps often leave it out, so only a stated type counts.
  if (c.type) return { role: 'library', why: `composer.json says it is a ${c.type}` };
  return { role: 'unsure', why: 'composer.json gives no type and it has no entry file' };
}

function ruby(dir: string): Kind | null {
  const gemspec = named(dir, /\.gemspec$/);
  if (!gemspec && !has(dir, 'Gemfile')) return null;
  const entry = ['config.ru', 'config/application.rb', 'bin/rails'].find((f) => has(dir, f));
  if (entry) return { role: 'app', why: `it has ${entry}` };
  if (!gemspec) return { role: 'unsure', why: 'it has a Gemfile but no gemspec or Rack file' };
  const spec = text(dir, gemspec) ?? '';
  // Bundler's template always sets executables from exe/, so a command shows as files in exe/ or a listed name.
  const exe = ((): string[] => { try { return readdirSync(join(dir, 'exe')); } catch { return []; } })();
  if (exe.length || /\.executables\s*=\s*(\[\s*["']|%w)/.test(spec)) return { role: 'app', why: 'it installs a command' };
  return { role: 'library', why: 'it builds a gem with no command' };
}

function swift(dir: string): Kind | null {
  const raw = text(dir, 'Package.swift');
  if (raw !== null) {
    return both(/\.executable(Target)?\s*\(/.test(raw) ? 'it builds a program' : false, /\.library\s*\(/.test(raw) ? 'it builds a library others use' : false, 'Package.swift names no program or library');
  }
  const project = named(dir, /\.xcodeproj$/);
  if (!project) return null;
  const pbx = text(join(dir, project), 'project.pbxproj') ?? '';
  return both(/com\.apple\.product-type\.(application|tool|app-extension)/.test(pbx) ? 'it builds an app' : false,
    /com\.apple\.product-type\.(framework|library)/.test(pbx) && !/com\.apple\.product-type\.application/.test(pbx) ? 'it builds a framework others use' : false,
    'its Xcode project names no app or framework');
}

function cpp(dir: string): Kind | null {
  // Test, benchmark and example programs are how libraries check themselves, not what a person runs.
  const helper = /test|bench|example|demo|sample/i;
  const cmake = text(dir, 'CMakeLists.txt');
  const meson = cmake === null ? text(dir, 'meson.build') : null;
  const raw = cmake ?? meson;
  if (raw === null) return null;
  const targets = (re: RegExp): string[] => [...raw.matchAll(re)].map((m) => m[1] ?? '');
  const programs = (cmake !== null ? targets(/add_executable\s*\(\s*([^\s)]+)/gi) : targets(/\bexecutable\s*\(\s*['"]([^'"]+)/g)).filter((t) => !helper.test(t));
  const libraries = cmake !== null ? targets(/add_library\s*\(\s*([^\s)]+)/gi) : targets(/\b(?:shared_|static_|both_)?library\s*\(\s*['"]([^'"]+)/g);
  return both(programs.length ? `it builds the program ${programs[0]}` : false, libraries.length ? `it builds the library ${libraries[0]}` : false, `its ${cmake !== null ? 'CMakeLists.txt' : 'meson.build'} builds no program or library here`);
}

/** A runner file means the person runs it. Otherwise the first manifest found decides. */
export function projectRole(dir: string): Kind {
  if (has(dir, 'dev-run.ps1', 'dev-run.sh')) return { role: 'app', why: 'it has a run script' };
  for (const read of [node, rust, python, go, dotnet, dart, java, php, ruby, swift, cpp]) {
    const kind = read(dir);
    if (kind) return kind;
  }
  return { role: 'app', why: 'it has commands of its own' };
}
