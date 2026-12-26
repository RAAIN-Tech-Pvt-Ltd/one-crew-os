// An assistant's name as a person would write it, for the terminal and the pages.
const SHORT = ['ceo', 'cto', 'cfo', 'cpo', 'qa', 'hr'];
/** `chief-of-staff` as a person would write it. */
export const roleName = (r: string): string => r.split('-').map((w, i) => (SHORT.includes(w) ? w.toUpperCase() : i ? w : w.charAt(0).toUpperCase() + w.slice(1))).join(' ');
