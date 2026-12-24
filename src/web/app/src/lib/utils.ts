import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

/** Joins class names, the later Tailwind class winning over an earlier one for the same property. */
export function cn(...inputs: ClassValue[]): string { return twMerge(clsx(inputs)); }
