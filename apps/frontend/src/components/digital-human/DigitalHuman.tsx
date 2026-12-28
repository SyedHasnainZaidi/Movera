import { useEffect, useRef } from 'react';
import { useThemeStore } from '../../stores/themeStore';
import { usePrefersReducedMotion } from '../motion';
import { loadBodyMesh, type BodyMesh } from './body';
import { FigureRenderer, type Palette } from './renderer';
import { Rig, type Attention } from './rig';

/**
 * The digital human on the signed-out screens.
 *
 * A wireframe body that breathes, works quietly through a few shoulder
 * exercises, and raises its arms when someone comes near it, with the range it
 * covers measured the way a live session measures a patient's.
 *
 * It costs nothing it does not have to: the mesh is only built once the figure
 * is first on screen, and frames stop whenever it is off screen, the tab is
 * hidden, or the reader has asked for less movement. In that last case the
 * same figure is drawn standing still.
 */

/** Seconds for one theme's colours to become the other's. */
const THEME_FADE = 0.45;
/** How long a tap holds the arms up, there being no hover to end. */
const TAP_HOLD_MS = 2600;

function readPalette(element: Element): Palette {
  const style = getComputedStyle(element);
  const colour = (name: string) => {
    const hex = style.getPropertyValue(name).trim().replace('#', '');
    const full =
      hex.length === 3 ? [...hex].map((digit) => digit + digit).join('') : hex;
    const value = Number.parseInt(full, 16) || 0;
    return [(value >> 16) & 255, (value >> 8) & 255, value & 255].map(
      (channel) => channel / 255,
    );
  };
  const number = (name: string) =>
    Number.parseFloat(style.getPropertyValue(name)) || 0;
  return {
    line: colour('--figure-line'),
    highlight: colour('--figure-highlight'),
    glow: colour('--figure-glow'),
    shadow: colour('--figure-shadow'),
    strength: [
      number('--figure-line-strength'),
      number('--figure-glow-strength'),
      number('--figure-fill-strength'),
      number('--figure-shadow-strength'),
    ],
  };
}

/** Moves every channel of `from` towards `to`, in place. */
function fadePalette(from: Palette, to: Palette, amount: number): void {
  for (const key of Object.keys(to) as Array<keyof Palette>) {
    to[key].forEach((target, i) => {
      const current = from[key][i] ?? target;
      from[key][i] = current + (target - current) * amount;
    });
  }
}

export function DigitalHuman({ className = '' }: { className?: string }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const reduced = usePrefersReducedMotion();

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof IntersectionObserver === 'undefined') {
      return undefined;
    }

    const rig = new Rig();
    const attention: Attention = { active: false, x: 0, y: 0 };
    let renderer: FigureRenderer | null = null;
    let mesh: BodyMesh | null = null;
    let disposed = false;
    let unsupported = false;
    let visible = false;
    let frame: number | null = null;
    let previous = 0;
    let tapTimer: ReturnType<typeof setTimeout> | undefined;
    let target = readPalette(canvas);
    const shown = readPalette(canvas);

    const render = (dt: number) => {
      if (!renderer?.resize()) return;
      fadePalette(shown, target, reduced ? 1 : 1 - Math.exp((-4 * dt) / THEME_FADE));
      renderer.draw(rig.step(dt, attention), rig.seconds, shown);
    };

    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      // Capped, so returning to the tab resumes rather than leaps.
      const dt = Math.min((now - previous) / 1000, 0.05);
      previous = now;
      render(dt);
    };

    const stop = () => {
      if (frame !== null) cancelAnimationFrame(frame);
      frame = null;
    };

    const update = () => {
      if (!visible || document.hidden || unsupported) {
        stop();
        return;
      }
      if (!mesh) {
        void loadBodyMesh().then((loaded) => {
          if (disposed || mesh) return;
          mesh = loaded;
          update();
        });
        return;
      }
      if (!renderer) {
        try {
          renderer = new FigureRenderer(canvas, mesh);
          canvas.dataset.ready = 'true';
        } catch {
          // No WebGL2: the panel simply has no figure. Its words still stand.
          unsupported = true;
          return;
        }
      }
      if (reduced) {
        render(0);
      } else if (frame === null) {
        previous = performance.now();
        frame = requestAnimationFrame(tick);
      }
    };

    const intersection = new IntersectionObserver((entries) => {
      visible = entries[entries.length - 1]?.isIntersecting ?? false;
      update();
    });
    intersection.observe(canvas);

    // The loop picks a new size up by itself; a still figure has to be told.
    const resize = new ResizeObserver(() => {
      if (reduced) update();
    });
    resize.observe(canvas);

    const unsubscribe = useThemeStore.subscribe(() => {
      target = readPalette(canvas);
      if (reduced) update();
    });

    const onMove = (event: PointerEvent) => {
      const bounds = canvas.getBoundingClientRect();
      attention.active = true;
      // Measured against the height both ways: the box is often far wider
      // than the figure standing in it.
      const half = bounds.height / 2;
      const clamp = (value: number) => Math.max(-1, Math.min(1, value));
      attention.x = clamp((event.clientX - bounds.left - bounds.width / 2) / half);
      attention.y = clamp((bounds.top + half * 0.6 - event.clientY) / half);
      clearTimeout(tapTimer);
    };
    const onLeave = (event: PointerEvent) => {
      clearTimeout(tapTimer);
      if (event.pointerType === 'mouse') {
        attention.active = false;
      } else {
        tapTimer = setTimeout(() => {
          attention.active = false;
        }, TAP_HOLD_MS);
      }
    };
    const onLost = (event: Event) => {
      event.preventDefault();
      stop();
      renderer = null;
    };

    canvas.addEventListener('pointerenter', onMove);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerleave', onLeave);
    canvas.addEventListener('pointercancel', onLeave);
    canvas.addEventListener('webglcontextlost', onLost);
    canvas.addEventListener('webglcontextrestored', update);
    document.addEventListener('visibilitychange', update);

    return () => {
      disposed = true;
      stop();
      clearTimeout(tapTimer);
      intersection.disconnect();
      resize.disconnect();
      unsubscribe();
      canvas.removeEventListener('pointerenter', onMove);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerleave', onLeave);
      canvas.removeEventListener('pointercancel', onLeave);
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('webglcontextrestored', update);
      document.removeEventListener('visibilitychange', update);
      renderer?.dispose();
    };
  }, [reduced]);

  return (
    <canvas
      ref={canvasRef}
      role="img"
      aria-label="A three-dimensional wireframe figure gently exercising its shoulders"
      className={`digital-human block ${className}`}
    />
  );
}
