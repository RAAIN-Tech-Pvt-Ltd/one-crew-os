// What jsdom lacks that the app's components use.
import { afterEach } from 'vitest';
import { cleanup, configure } from '@testing-library/react';
import { toast } from 'sonner';

// A wait ends as soon as what it waits for is there. One second is too short on a computer that is busy with other work.
configure({ asyncUtilTimeout: 4000 });

// Notifications outlive the page they were shown on; kept, every later test draws all of them again.
afterEach(() => { toast.dismiss(); cleanup(); localStorage.clear(); history.replaceState(null, '', '/app/inbox'); });
class RO { observe() {} unobserve() {} disconnect() {} }
Object.assign(globalThis, { ResizeObserver: (globalThis as { ResizeObserver?: unknown }).ResizeObserver ?? RO });
window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
Element.prototype.scrollIntoView ??= function scrollIntoView() {};
Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.releasePointerCapture ??= () => {};
