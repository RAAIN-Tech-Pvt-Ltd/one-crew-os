/**
 * An environment template holds names and placeholders and is meant to be read, edited and committed. The file filled in
 * from it holds secrets. One definition for both, so no guard mistakes one for the other.
 */
const TEMPLATE = /(^|\/)\.env(\.[\w-]+)*\.(example|sample|template|dist)$/i;
const ENV_RULE = /(^|\/)\.env[^/]*$/;

export const isEnvTemplate = (file: string): boolean => TEMPLATE.test(file);

/** A rule about env files in general leaves templates alone; one that names a template exactly still protects it. */
export const sparesTemplate = (glob: string, file: string): boolean => isEnvTemplate(file) && ENV_RULE.test(glob) && glob.includes('*') && !isEnvTemplate(glob);
