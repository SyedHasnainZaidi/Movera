import { Link } from 'react-router-dom';

/**
 * The Movera logo: an infinity loop whose right-hand turn opens into a leaf.
 *
 * The mark carries no tile and is transparent everywhere it is not drawn, so it
 * can sit on any surface. Where it stands alone and the name matters to someone
 * who cannot see it, pass `label`.
 *
 * The same drawing is in public/favicon.svg.
 */

export const LOGO_VIEW_BOX = '7 7 192 92';

/** The pieces of the ribbon, shared with the opening animation. */
export const LOGO_PATHS = {
  /** Over the top of the left-hand loop, down to the crossing. */
  sweep: 'M9 41C14 21 31 8 53 8C74 8 86 21 102 38L90 51.5C80 41 75 37 69 32C60 25 51 23 42 23C27 23 16 31 9 41Z',
  /** From the crossing, under the right-hand loop. */
  undertow: 'M114.3 54.2C120 60 126 66.5 133 72.5C142 81 151 84 163 84C178 84 190 77 196.5 62C192 84 175 98 153 98C131 98 118 85 103 67.6Z',
  /** The leaf. */
  leaf: 'M116 49.5C114.5 35 119 22 131 13.5C144 6.5 162 6 179 13C169.5 14.5 171.5 22 165 32C156 46.5 144 50.5 123 49.5C127 39 137 28 150 22C136 23.5 124 34 116 49.5Z',
  /** Round the left-hand loop and up across the crossing. */
  strand: 'M69 32C60 24 52 20 42 20C22 20 8 34 8 54C8 79 27 98 52 98C76 98 88 83 100 69.5L114.6 51.5C115.3 49.5 115.2 47 116.8 44C117.2 33 121 22 131 13.5C121 18 112 28 101.5 39.5L87 56C77 68 68 80 52 80C37 80 25 68 25 53C25 38 37 26 52 26C59 26 64 28.5 69 32Z',
  /** The right-hand turn. */
  turn: 'M180 18C184 19 197.5 34 197.5 53C197.5 71 183 86 163 86C151 86 141 81 133 72.5C139 77 145 80 153 80C168 80 180 68 180 53C180 45 177 38.5 172 34.5C170.5 33 170.3 31.5 170.8 30C172.5 25 176 20.5 178.8 18.3C179.2 18 179.6 17.9 180 18Z',
} as const;

const SIZES = {
  sm: 'h-6',
  md: 'h-7',
  lg: 'h-12',
} as const;

export function MoveraMark({
  size = 'md',
  label,
}: {
  size?: keyof typeof SIZES;
  label?: string;
}) {
  return (
    <svg
      viewBox={LOGO_VIEW_BOX}
      className={`movera-mark block shrink-0 ${SIZES[size]}`}
      {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
    >
      <g className="fill-(--logo-leaf)">
        <path d={LOGO_PATHS.sweep} />
        <path d={LOGO_PATHS.undertow} />
      </g>
      <g className="fill-(--logo-deep)">
        <path d={LOGO_PATHS.strand} />
        <path d={LOGO_PATHS.turn} />
      </g>
      {/* Last, so it lies over the ribbon with no gap between them. */}
      <path className="fill-(--logo-leaf)" d={LOGO_PATHS.leaf} />
    </svg>
  );
}

/**
 * The brand button in the navigation bar.
 *
 * Links to `/`, which the router resolves to whichever dashboard the signed-in
 * user belongs to - so "home" means the right home for a patient and for a
 * therapist without a second route or a duplicated landing page.
 */
export function MoveraBrand() {
  return (
    <Link
      to="/"
      // An accessible name is supplied here because the mark itself is
      // aria-hidden decoration.
      aria-label="Movera home"
      className="brand-link flex items-center rounded-panel focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/40"
    >
      <MoveraMark />
    </Link>
  );
}
