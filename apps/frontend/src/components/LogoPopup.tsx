import { useEffect, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useAuthStore } from '../stores/authStore';
import { LOGO_PATHS, LOGO_VIEW_BOX } from './MoveraLogo';
import { usePrefersReducedMotion } from './motion';

/**
 * The logo drawing itself in the middle of the screen as Movera opens.
 *
 * One ribbon flows round the loop in a single stroke, the leaf unfolds where
 * it ends, and light runs along the finished shape. Then it fades, and only
 * once it has gone does the page arrive. Nothing is drawn behind it, so what
 * shows around it is the application's own background.
 *
 * It stays while the session is being restored, which used to be a blank
 * screen; the light keeps running for as long as that takes.
 */

/** The drawing and one pass of light. Timings are in index.css. */
const SHOW_MS = 2700;
/** With no drawing to watch, only long enough to be recognised. */
const STILL_MS = 900;
/** Matches the `.logo-popup` transition in index.css. */
const LEAVE_MS = 500;

/*
 * The middle of the ribbon, in the order it is drawn: down the right-hand
 * turn, under the crossing and over the left, then back up across the top.
 * In two parts, so passing beneath the crossing does not uncover what is above.
 */
const FLOW_UNDER =
  'M176 12C186 24 189.5 38 189.5 53A36.5 36.5 0 0 1 153 89.5C128 89.5 120 72 103 53C86 34 78 16.5 53 16.5C34 16.5 20 27 12 46';
const FLOW_OVER =
  'M74 35C62 26 54 21 46 21.5C28 22 16.5 36 16.5 53A36 36 0 0 0 52 89C77 89 86 72 101 54C112 40 118 26 134 10';
const FLOW_LOOP =
  'M103 53C120 72 128 89.5 153 89.5A36.5 36.5 0 0 0 153 16.5C128 16.5 120 34 103 53C86 72 78 89.5 53 89.5A36.5 36.5 0 0 1 53 16.5C78 16.5 86 34 103 53Z';

function FlowingLogo() {
  const { sweep, undertow, leaf, strand, turn } = LOGO_PATHS;
  return (
    <svg viewBox={LOGO_VIEW_BOX} className="logo-flow" aria-hidden="true">
      <defs>
        <mask id="logo-flow-under" maskUnits="userSpaceOnUse" x="0" y="0" width="208" height="108">
          <path className="logo-flow-pen" d={FLOW_UNDER} pathLength={1} />
        </mask>
        <mask id="logo-flow-over" maskUnits="userSpaceOnUse" x="0" y="0" width="208" height="108">
          <path className="logo-flow-pen logo-flow-pen-over" d={FLOW_OVER} pathLength={1} />
        </mask>
        <clipPath id="logo-flow-shape">
          {Object.values(LOGO_PATHS).map((d) => (
            <path key={d} d={d} />
          ))}
        </clipPath>
        <filter id="logo-flow-soft" filterUnits="userSpaceOnUse" x="0" y="0" width="208" height="108">
          <feGaussianBlur stdDeviation="4" />
        </filter>
      </defs>
      <g mask="url(#logo-flow-under)">
        <path className="fill-(--logo-leaf)" d={sweep} />
        <path className="fill-(--logo-leaf)" d={undertow} />
        <path className="fill-(--logo-deep)" d={turn} />
      </g>
      <g mask="url(#logo-flow-over)">
        <path className="fill-(--logo-deep)" d={strand} />
      </g>
      <path className="logo-flow-leaf fill-(--logo-leaf)" d={leaf} />
      <g clipPath="url(#logo-flow-shape)">
        <path className="logo-flow-light" d={FLOW_LOOP} pathLength={1} filter="url(#logo-flow-soft)" />
      </g>
    </svg>
  );
}

export function LogoPopup() {
  const restoring = useAuthStore((state) => state.initialising);
  const reduced = usePrefersReducedMotion();
  const [shown, setShown] = useState(false);
  const [gone, setGone] = useState(false);
  const leaving = shown && !restoring;

  useEffect(() => {
    const timer = setTimeout(() => setShown(true), reduced ? STILL_MS : SHOW_MS);
    return () => clearTimeout(timer);
  }, [reduced]);

  useEffect(() => {
    if (!leaving) return undefined;
    const timer = setTimeout(() => setGone(true), LEAVE_MS);
    return () => clearTimeout(timer);
  }, [leaving]);

  // Before paint, so the page is never glimpsed underneath first; and held
  // until the logo has gone, so the two are never on screen together.
  useLayoutEffect(() => {
    if (gone) return undefined;
    const root = document.documentElement;
    root.dataset.logoPopup = '';
    return () => {
      delete root.dataset.logoPopup;
    };
  }, [gone]);

  if (gone) return null;
  return createPortal(
    <div className="logo-popup" data-leaving={leaving || undefined}>
      <div className="logo-popup-float">
        <FlowingLogo />
      </div>
    </div>,
    document.body,
  );
}
