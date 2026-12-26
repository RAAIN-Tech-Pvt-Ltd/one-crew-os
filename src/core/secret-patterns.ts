/** High-confidence secret shapes, shared by everything that must refuse or flag text that carries one. */
export const SECRET_PATTERNS: [RegExp, string][] = [
  [/\bsk-[A-Za-z0-9_-]{16,}/, 'an API key'],
  [/gh[pousr]_[A-Za-z0-9]{20,}/, 'a GitHub token'],
  [/AIza[0-9A-Za-z_-]{20,}/, 'a Google API key'],
  [/AKIA[0-9A-Z]{16}/, 'an AWS access key'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'a private key'],
  [/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, 'a signed token'],
  [/\b(?:password|passwd|secret|token)\s*[:=]\s*\S{6,}/i, 'a credential assignment'],
];
