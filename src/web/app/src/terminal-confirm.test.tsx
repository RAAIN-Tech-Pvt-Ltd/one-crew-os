// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';

vi.mock('./components/TerminalScreen.tsx', () => ({ TerminalScreen: (p: { onConfirm?: (s: string) => void; className?: string }) => <button className={p.className} onClick={() => p.onConfirm?.('Confirm it is you.')}>ask</button> }));
const { TerminalDrawer } = await import('./components/TerminalDrawer.tsx');
afterEach(cleanup);

it('offers to confirm with GitHub and comes back to the same page', () => {
  history.replaceState(null, '', '/app/people?tab=teams');
  const { container } = render(<TerminalDrawer open onClose={() => undefined} />);
  expect(container.querySelector('form')).toBeNull();
  act(() => screen.getByText('ask').click());
  const form = container.querySelector('form')!;
  expect([form.getAttribute('method'), form.getAttribute('action')]).toEqual(['post', '/signin']);
  expect(new FormData(form).get('back')).toBe('/app/people?tab=teams');
  expect(screen.getByRole('button', { name: 'Confirm with GitHub' })).toBeTruthy();
});
