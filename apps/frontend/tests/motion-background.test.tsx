import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MotionBackground } from '../src/components/MotionBackground';
import { useThemeStore } from '../src/stores/themeStore';

/** Accepts every drawing call, and counts the lines. */
function fakeContext() {
  const moveTo = vi.fn();
  const gradient = { addColorStop: vi.fn() };
  const context = new Proxy(
    { moveTo } as Record<string, unknown>,
    {
      get: (target, key: string) =>
        target[key] ??
        (key.startsWith('create') ? () => gradient : () => undefined),
      set: () => true,
    },
  );
  return { context, line: moveTo };
}

function preferReducedMotion(matches: boolean) {
  vi.stubGlobal('matchMedia', () => ({
    matches,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

describe('sign-in background', () => {
  let line: ReturnType<typeof vi.fn>;
  const request = vi.fn(() => 7);
  const cancel = vi.fn();

  beforeEach(() => {
    const fake = fakeContext();
    line = fake.line;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      fake.context as never,
    );
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1440);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(900);
    preferReducedMotion(false);
    request.mockClear();
    cancel.mockClear();
    vi.stubGlobal('requestAnimationFrame', request);
    vi.stubGlobal('cancelAnimationFrame', cancel);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('never takes a pointer event, and stops when it leaves the page', () => {
    const { container, unmount } = render(<MotionBackground />);
    expect(container.querySelector('canvas')).toHaveClass('pointer-events-none');
    expect(line).toHaveBeenCalledTimes(40);
    expect(request).toHaveBeenCalled();
    unmount();
    expect(cancel).toHaveBeenCalledWith(7);
  });

  it('repaints at once when the theme changes', () => {
    render(<MotionBackground />);
    line.mockClear();
    act(() => useThemeStore.getState().toggle());
    expect(line).toHaveBeenCalled();
  });

  it('draws once and holds still for reduced motion', () => {
    preferReducedMotion(true);
    render(<MotionBackground />);
    expect(line).toHaveBeenCalledTimes(40);
    expect(request).not.toHaveBeenCalled();
  });
});
