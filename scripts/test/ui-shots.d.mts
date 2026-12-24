// Types of ui-shots.mjs, for the tests that import it.
export interface Cell { ch: string; w: number; fg?: string; bg?: string; bold?: boolean; dim?: boolean; under?: boolean }
export interface Scene { id: string; title: string; workspace: 'empty' | 'busy'; size?: [number, number]; start?: number; logo?: 'image' | 'text'; steps: { text: string; wait: number }[] }
export const SCENES: Scene[];
export function text(screen: Cell[][]): string;
export function problems(screen: Cell[][]): string[];
export interface Image { x: number; y: number; width: number; height: number }
export function svg(screen: Cell[][], title: string, images?: Image[]): string;
