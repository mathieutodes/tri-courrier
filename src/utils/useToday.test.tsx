// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { useToday } from './useToday';

function Probe() {
  return <span data-testid="today">{useToday()}</span>;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('useToday — changement de journée application ouverte', () => {
  it('passe au lendemain à minuit local, sans intervention', () => {
    vi.setSystemTime(new Date(2026, 11, 31, 23, 59, 0));
    render(<Probe />);
    expect(screen.getByTestId('today').textContent).toBe('2026-12-31');

    act(() => {
      vi.advanceTimersByTime(2 * 60 * 1000); // 00:01 le 01/01/2027
    });
    expect(screen.getByTestId('today').textContent).toBe('2027-01-01');
  });

  it('enchaîne plusieurs minuits successifs', () => {
    vi.setSystemTime(new Date(2027, 5, 29, 12, 0, 0));
    render(<Probe />);
    act(() => {
      vi.advanceTimersByTime(24 * 60 * 60 * 1000);
    });
    expect(screen.getByTestId('today').textContent).toBe('2027-06-30');
    act(() => {
      vi.advanceTimersByTime(24 * 60 * 60 * 1000);
    });
    expect(screen.getByTestId('today').textContent).toBe('2027-07-01');
  });

  it('se met à jour au retour au premier plan (minuteries suspendues par iOS)', () => {
    vi.setSystemTime(new Date(2027, 0, 1, 10, 0, 0));
    render(<Probe />);
    // L'horloge avance sans qu'aucune minuterie ne se déclenche (PWA en
    // arrière-plan), puis l'app revient au premier plan.
    vi.setSystemTime(new Date(2027, 0, 3, 8, 0, 0));
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(screen.getByTestId('today').textContent).toBe('2027-01-03');
  });

  it('nettoie ses minuteries et écouteurs au démontage', () => {
    vi.setSystemTime(new Date(2027, 0, 1, 10, 0, 0));
    const { unmount } = render(<Probe />);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
