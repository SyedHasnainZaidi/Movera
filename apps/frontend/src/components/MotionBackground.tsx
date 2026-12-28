import { useEffect, useRef } from 'react';
import { useThemeStore } from '../stores/themeStore';
import { usePrefersReducedMotion } from './motion';

/**
 * The moving backdrop of the sign-in page.
 *
 * One canvas behind everything: slow light, a ribbon of fine lines, drifting
 * dots, and ripples spreading from the ring the digital human stands on. It
 * never takes a pointer event, and it only ever reads where the figure is.
 *
 * Every colour comes from the `--motion-*` tokens in index.css.
 */

const TAU = Math.PI * 2;
const NARROW = 768;
/** How far each layer follows the mouse, in pixels: nearer layers go further. */
const DEPTH = { glow: 12, lines: 22, dots: 36 };
/** The floor ring as drawn by the figure, in fractions of its canvas height. */
const RING = { y: 0.919, rx: 0.191, ry: 0.0637 };
const RIPPLES = 4;
/** The light has no detail, so it is painted this much smaller and enlarged. */
const GLOW_SCALE = 1 / 8;
/** The moment a still background is drawn at. */
const STILL_SECONDS = 9;

interface Colours {
  ground: string;
  line: string;
  glows: string[];
}

interface Scene {
  width: number;
  height: number;
  /** What the light and the lines gather around: the figure, if it is shown. */
  focus: { x: number; y: number };
  figure: DOMRect | null;
}

function readColours(element: Element): Colours {
  const style = getComputedStyle(element);
  const token = (name: string) => style.getPropertyValue(name).trim();
  return {
    ground: token('--motion-ground'),
    line: token('--motion-line'),
    glows: ['--motion-glow-1', '--motion-glow-2', '--motion-glow-3'].map(token),
  };
}

/** Repeatable scatter, so the dots do not rearrange between visits. */
function scatter(index: number, salt: number): number {
  const value = Math.sin(index * 127.1 + salt * 311.7) * 43758.5453;
  return value - Math.floor(value);
}

function drawGlow(
  ctx: CanvasRenderingContext2D,
  { width, height, focus }: Scene,
  { glows }: Colours,
  t: number,
) {
  const size = Math.max(width, height);
  const lights = [
    // The strongest, behind the figure.
    [focus.x + Math.sin(t * 0.11) * 40, focus.y + Math.cos(t * 0.09) * 30, 0.46],
    [width * (0.12 + 0.06 * Math.sin(t * 0.07)), height * 0.85, 0.5],
    [width * 0.95, height * (0.8 + 0.08 * Math.cos(t * 0.08)), 0.44],
  ] as const;
  lights.forEach(([x, y, reach], i) => {
    const colour = glows[i] ?? '';
    const radius = size * reach;
    const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
    const [rgb = '', alpha = '0'] = colour.split('/');
    for (const [stop, share] of [[0, 1], [0.35, 0.6], [0.7, 0.16], [1, 0]] as const) {
      gradient.addColorStop(stop, `rgb(${rgb} / ${Number(alpha) * share})`);
    }
    ctx.fillStyle = gradient;
    ctx.fillRect(-60, -60, width + 120, height + 120);
  });
}

function drawLines(
  ctx: CanvasRenderingContext2D,
  { width, height, focus }: Scene,
  { line }: Colours,
  t: number,
) {
  const count = width < NARROW ? 20 : 40;
  const from = -40;
  const to = width + 40;
  const at = (x: number) => Math.min(1, Math.max(0, (x - from) / (to - from)));

  // Faint by the form, clearest behind the figure, quiet again at the edge.
  const fade = ctx.createLinearGradient(from, 0, to, 0);
  const centre = at(focus.x);
  fade.addColorStop(0, `rgb(${line} / 0.04)`);
  fade.addColorStop(centre * 0.55, `rgb(${line} / 0.11)`);
  fade.addColorStop(centre, `rgb(${line} / 0.38)`);
  fade.addColorStop(1, `rgb(${line} / 0.12)`);
  ctx.strokeStyle = fade;
  ctx.lineWidth = 0.8;

  const reach = Math.min(height * 0.17, 150);
  const step = Math.max(8, width / 80);
  // One path for all of them: far cheaper than a stroke each, and lines that
  // cross do not add up to more than the opacity asked for.
  ctx.beginPath();
  for (let i = 0; i < count; i++) {
    const across = (i / (count - 1)) * 2 - 1;
    for (let x = from; x <= to + step; x += step) {
      const u = x / Math.max(width, 700);
      const middle =
        focus.y +
        Math.sin(u * 4.2 - t * 0.16) * reach * 0.42 +
        Math.sin(u * 7.1 + t * 0.11) * reach * 0.14;
      // Lines cross where the ribbon turns over, which is what makes it silk.
      const twist = u * 5.2 + t * 0.13 + across * 1.25;
      const spread = reach * (0.72 + 0.28 * Math.sin(u * 3.1 + t * 0.09));
      const y = middle + Math.sin(twist) * spread + across * reach * 0.16;
      if (x === from) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
  }
  ctx.stroke();
}

function drawDots(
  ctx: CanvasRenderingContext2D,
  { width, height }: Scene,
  { line }: Colours,
  t: number,
) {
  const count = width < NARROW ? 25 : 60;
  for (let i = 0; i < count; i++) {
    const speed = 0.006 + scatter(i, 3) * 0.01;
    const rise = (scatter(i, 2) + t * speed) % 1;
    const x = scatter(i, 1) * width + Math.sin(t * 0.25 + i) * 10;
    // In at the bottom and out at the top, never popping.
    const alpha = Math.sin(rise * Math.PI) * (0.2 + scatter(i, 4) * 0.4);
    ctx.fillStyle = `rgb(${line} / ${alpha.toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(x, (1 - rise) * height, 0.6 + scatter(i, 5) * 0.9, 0, TAU);
    ctx.fill();
  }
}

function drawRipples(
  ctx: CanvasRenderingContext2D,
  { figure }: Scene,
  { line }: Colours,
  t: number,
) {
  if (!figure) return;
  const x = figure.left + figure.width / 2;
  const y = figure.top + figure.height * RING.y;
  ctx.lineWidth = 1;
  for (let i = 0; i < RIPPLES; i++) {
    const age = (t / 9 + i / RIPPLES) % 1;
    const size = 1 + age * 0.95;
    const alpha = Math.min(1, age * 8) * (1 - age) ** 2 * 0.5;
    ctx.strokeStyle = `rgb(${line} / ${alpha.toFixed(3)})`;
    ctx.beginPath();
    ctx.ellipse(
      x,
      y,
      figure.height * RING.rx * size,
      figure.height * RING.ry * size,
      0,
      0,
      TAU,
    );
    ctx.stroke();
  }
}

export function MotionBackground() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const reduced = usePrefersReducedMotion();

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d', { alpha: false });
    const light = document.createElement('canvas');
    const lightCtx = light.getContext('2d', { alpha: false });
    if (!canvas || !ctx || !lightCtx) return undefined;

    let colours = readColours(canvas);
    let frame: number | null = null;
    let previous = 0;
    let seconds = STILL_SECONDS;
    const mouse = { x: 0, y: 0 };
    const eased = { x: 0, y: 0 };

    const measure = (): Scene => {
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      const ratio = Math.min(window.devicePixelRatio || 1, 1.5);
      const w = Math.round(width * ratio);
      const h = Math.round(height * ratio);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        light.width = Math.ceil(width * GLOW_SCALE);
        light.height = Math.ceil(height * GLOW_SCALE);
      }
      // Two are mounted, one per layout; the hidden one has no size.
      const figure =
        [...document.querySelectorAll('.digital-human')]
          .map((element) => element.getBoundingClientRect())
          .find((box) => box.width > 0) ?? null;
      return {
        width,
        height,
        figure,
        focus: figure
          ? {
              x: figure.left + figure.width / 2,
              y: figure.top + figure.height * 0.5,
            }
          : { x: width * 0.6, y: height * 0.3 },
      };
    };

    const draw = () => {
      const scene = measure();
      if (!scene.width || !scene.height) return;
      const ratio = canvas.width / scene.width;
      const layer = (depth: number) =>
        ctx.setTransform(
          ratio, 0, 0, ratio,
          -eased.x * depth * ratio,
          -eased.y * depth * ratio,
        );

      lightCtx.setTransform(
        GLOW_SCALE, 0, 0, GLOW_SCALE,
        -eased.x * DEPTH.glow * GLOW_SCALE,
        -eased.y * DEPTH.glow * GLOW_SCALE,
      );
      lightCtx.fillStyle = colours.ground;
      lightCtx.fillRect(-60, -60, scene.width + 120, scene.height + 120);
      drawGlow(lightCtx, scene, colours, seconds);
      layer(0);
      ctx.drawImage(
        light,
        0,
        0,
        light.width / GLOW_SCALE,
        light.height / GLOW_SCALE,
      );
      layer(DEPTH.lines);
      drawLines(ctx, scene, colours, seconds);
      layer(DEPTH.dots);
      drawDots(ctx, scene, colours, seconds);
      // Fixed to the ring, so these do not follow the mouse.
      layer(0);
      drawRipples(ctx, scene, colours, seconds);
    };

    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      const dt = Math.min((now - previous) / 1000, 0.05);
      previous = now;
      seconds += dt;
      const follow = 1 - Math.exp(-3 * dt);
      eased.x += (mouse.x - eased.x) * follow;
      eased.y += (mouse.y - eased.y) * follow;
      draw();
    };

    const stop = () => {
      if (frame !== null) cancelAnimationFrame(frame);
      frame = null;
    };

    const update = () => {
      if (document.hidden) {
        stop();
      } else if (reduced) {
        draw();
      } else if (frame === null) {
        previous = performance.now();
        frame = requestAnimationFrame(tick);
      }
    };

    const onMove = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse') return;
      mouse.x = (event.clientX / window.innerWidth) * 2 - 1;
      mouse.y = (event.clientY / window.innerHeight) * 2 - 1;
    };

    const unsubscribe = useThemeStore.subscribe(() => {
      colours = readColours(canvas);
      if (!document.hidden) draw();
    });

    // The loop follows these by itself; a still background has to be told.
    const redraw = () => {
      if (reduced && !document.hidden) draw();
    };

    // Painted before the first frame, so the page never opens on a blank.
    if (!reduced) draw();
    update();
    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('resize', redraw);
    window.addEventListener('scroll', redraw, { passive: true, capture: true });
    document.addEventListener('visibilitychange', update);

    return () => {
      stop();
      unsubscribe();
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('resize', redraw);
      window.removeEventListener('scroll', redraw, { capture: true });
      document.removeEventListener('visibilitychange', update);
    };
  }, [reduced]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="motion-background pointer-events-none fixed inset-0 -z-10 h-full w-full"
    />
  );
}
