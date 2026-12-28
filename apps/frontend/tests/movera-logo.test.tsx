import { act, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LogoPopup } from '../src/components/LogoPopup';
import { MoveraBrand, MoveraMark } from '../src/components/MoveraLogo';
import { useAuthStore } from '../src/stores/authStore';

const popup = () => document.querySelector('.logo-popup');

describe('Movera logo', () => {
  it('is the symbol alone, with no wordmark or backing shape', () => {
    const { container } = render(<MoveraMark label="Movera" />);
    expect(screen.getByRole('img', { name: 'Movera' })).toBeInTheDocument();
    expect(container.querySelectorAll('rect, circle, text')).toHaveLength(0);
    expect(container).toHaveTextContent('');
  });

  it('still names the home link for a screen reader', () => {
    render(<MoveraBrand />, { wrapper: MemoryRouter });
    const link = screen.getByRole('link', { name: 'Movera home' });
    expect(link.textContent).toBe('');
  });
});

describe('logo popup', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('draws itself, fades, and only then lets the page in', () => {
    useAuthStore.setState({ initialising: false });
    render(<LogoPopup />);
    expect(popup()).toBeInTheDocument();
    expect(document.documentElement).toHaveAttribute('data-logo-popup');
    act(() => vi.advanceTimersByTime(2700));
    expect(popup()).toHaveAttribute('data-leaving');
    expect(document.documentElement).toHaveAttribute('data-logo-popup');
    act(() => vi.advanceTimersByTime(500));
    expect(popup()).toBeNull();
    expect(document.documentElement).not.toHaveAttribute('data-logo-popup');
  });

  it('waits for the session to be restored', () => {
    useAuthStore.setState({ initialising: true });
    render(<LogoPopup />);
    act(() => vi.advanceTimersByTime(5000));
    expect(popup()).toBeInTheDocument();
    act(() => useAuthStore.setState({ initialising: false }));
    act(() => vi.advanceTimersByTime(500));
    expect(popup()).toBeNull();
  });
});
