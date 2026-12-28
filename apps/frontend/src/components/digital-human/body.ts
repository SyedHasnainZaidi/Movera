/**
 * The body, as a surface.
 *
 * Built rather than downloaded. The anatomy is described as a few dozen
 * overlapping muscle and bone volumes that blend into one another, and each
 * part is then skinned with rings cast outwards from its own axis until they
 * meet that surface. The result is a mesh whose grid follows the limbs, the way
 * a hand-made one does, so the wireframe reads as contour lines on a body.
 *
 * Trunk, arms and legs share one continuous surface. Each part draws its own
 * side of a crease at the shoulder and the hip, and both sides are weighted
 * identically there, so they stay joined however far the limb moves.
 *
 * Units are metres, y is up, +z faces the viewer. Bind pose: standing, arms
 * held away from the body by `BIND_ABDUCTION`.
 */

type Field = (x: number, y: number, z: number) => number;
type Vec3 = readonly [number, number, number];

/** Bone indices, shared with the rig. The +x side of the body comes first. */
export const BONE = {
  pelvis: 0,
  spine: 1,
  chest: 2,
  neck: 3,
  head: 4,
  clavicle: 5,
  upperArm: 6,
  forearm: 7,
  hand: 8,
  thigh: 13,
  shin: 14,
  foot: 15,
} as const;
/** Added to an arm bone to reach the same bone on the -x side. */
export const ARM_MIRROR = 4;
/** Added to a leg bone to reach the same bone on the -x side. */
export const LEG_MIRROR = 3;
export const BONE_COUNT = 19;

/**
 * Joint centres with the arms hanging straight down, for the +x side where
 * there are two.
 */
export const JOINT = {
  pelvis: [0, 0.95, 0],
  spine: [0, 1.05, -0.01],
  chest: [0, 1.22, -0.015],
  neck: [0, 1.52, -0.015],
  head: [0, 1.6, 0],
  clavicle: [0.025, 1.465, 0],
  shoulder: [0.186, 1.452, -0.014],
  elbow: [0.186, 1.162, -0.014],
  wrist: [0.186, 0.902, -0.014],
  hip: [0.09, 0.93, 0],
  knee: [0.093, 0.5, 0.004],
  ankle: [0.09, 0.085, -0.02],
} as const satisfies Record<string, Vec3>;

/** How far the arms are lifted while the surface is built. */
export const BIND_ABDUCTION = Math.PI / 4;

/* --- volumes ------------------------------------------------------------- */

function ellipsoid(
  cx: number,
  cy: number,
  cz: number,
  rx: number,
  ry: number,
  rz: number,
): Field {
  const least = Math.min(rx, ry, rz);
  return (x, y, z) => {
    const a = (x - cx) / rx;
    const b = (y - cy) / ry;
    const c = (z - cz) / rz;
    const k0 = Math.sqrt(a * a + b * b + c * c);
    if (k0 < 1e-5) return -least;
    const k1 = Math.sqrt(
      (a * a) / (rx * rx) + (b * b) / (ry * ry) + (c * c) / (rz * rz),
    );
    const d = (k0 * (k0 - 1)) / k1;
    // The estimate runs long near the middle, which would step past the skin.
    return k0 < 1 ? Math.max(d, (k0 - 1) * least) : d;
  };
}

/** A capsule whose radius changes from one end to the other. */
function taper(a: Vec3, b: Vec3, ra: number, rb: number): Field {
  const [ax, ay, az] = a;
  const dx = b[0] - ax;
  const dy = b[1] - ay;
  const dz = b[2] - az;
  const length2 = dx * dx + dy * dy + dz * dz;
  return (x, y, z) => {
    const px = x - ax;
    const py = y - ay;
    const pz = z - az;
    const h = clamp01((px * dx + py * dy + pz * dz) / length2);
    const ex = px - dx * h;
    const ey = py - dy * h;
    const ez = pz - dz * h;
    return Math.sqrt(ex * ex + ey * ey + ez * ez) - (ra + (rb - ra) * h);
  };
}

/** Joins volumes with a soft fillet of roughly `k` metres. */
function blend(k: number, parts: Field[]): Field {
  return (x, y, z) => {
    let d = 1e3;
    for (const part of parts) {
      const e = part(x, y, z);
      const h = Math.max(k - Math.abs(d - e), 0) / k;
      d = Math.min(d, e) - h * h * k * 0.25;
    }
    return d;
  };
}

function carve(k: number, from: Field, tool: Field): Field {
  return (x, y, z) => {
    const d = from(x, y, z);
    const e = -tool(x, y, z);
    const h = Math.max(k - Math.abs(d - e), 0) / k;
    return Math.max(d, e) + h * h * k * 0.25;
  };
}

/** Evaluates one half for both, so left and right can never drift apart. */
const symmetric =
  (field: Field): Field =>
  (x, y, z) =>
    field(Math.abs(x), y, z);

/* --- anatomy ------------------------------------------------------------- */

const TORSO = blend(0.05, [
  ellipsoid(0, 1.3, -0.006, 0.136, 0.2, 0.098), // rib cage
  ellipsoid(0, 1.1, 0, 0.114, 0.18, 0.084), // abdomen
  ellipsoid(0, 0.95, -0.006, 0.14, 0.112, 0.096), // pelvis
  taper([0, 1.435, -0.018], [0.15, 1.448, -0.016], 0.058, 0.048), // girdle
  ellipsoid(0.064, 1.362, 0.056, 0.074, 0.05, 0.036), // pectoral
  ellipsoid(0.096, 1.28, -0.036, 0.05, 0.12, 0.054), // latissimus
  ellipsoid(0.074, 1.375, -0.07, 0.07, 0.09, 0.036), // scapula
  ellipsoid(0.082, 1.06, 0.004, 0.046, 0.09, 0.066), // oblique
  ellipsoid(0.076, 0.9, -0.064, 0.074, 0.08, 0.064), // gluteal
]);
/** Smaller forms, joined with a tighter fillet so they stay legible. */
const TORSO_DETAIL = blend(0.018, [
  TORSO,
  taper([0, 1.56, -0.032], [0.13, 1.482, -0.03], 0.034, 0.022), // trapezius
  taper([0, 1.45, -0.018], [0, 1.64, 0.0], 0.052, 0.046), // neck
  taper([0.014, 1.482, 0.03], [0.041, 1.61, -0.012], 0.012, 0.012), // sternomastoid
  taper([0.018, 1.479, 0.036], [0.15, 1.494, -0.004], 0.0105, 0.0105), // clavicle
  ellipsoid(0.031, 1.205, 0.079, 0.026, 0.03, 0.013), // rectus, upper
  ellipsoid(0.031, 1.14, 0.075, 0.026, 0.031, 0.013), // rectus, middle
  ellipsoid(0.029, 1.055, 0.07, 0.026, 0.05, 0.013), // rectus, lower
]);

const HEAD = symmetric(
  carve(
    0.012,
    blend(0.016, [
      ellipsoid(0, 1.7, -0.014, 0.073, 0.094, 0.093), // cranium
      ellipsoid(0, 1.735, -0.022, 0.069, 0.061, 0.084), // crown
      ellipsoid(0, 1.645, 0.027, 0.054, 0.072, 0.058), // face
      taper([0.05, 1.634, 0.006], [0.012, 1.594, 0.064], 0.012, 0.014), // jaw
      ellipsoid(0, 1.592, 0.071, 0.02, 0.016, 0.017), // chin
      ellipsoid(0.038, 1.656, 0.054, 0.024, 0.02, 0.021), // cheekbone
      taper([0.012, 1.706, 0.081], [0.046, 1.703, 0.062], 0.0095, 0.008), // brow
      taper([0, 1.7, 0.084], [0, 1.66, 0.111], 0.0075, 0.0105), // nose
      ellipsoid(0.01, 1.655, 0.096, 0.008, 0.008, 0.011), // nostril
      ellipsoid(0, 1.631, 0.085, 0.022, 0.0055, 0.01), // upper lip
      ellipsoid(0, 1.62, 0.084, 0.018, 0.006, 0.01), // lower lip
      ellipsoid(0.077, 1.67, -0.012, 0.007, 0.028, 0.016), // ear
    ]),
    ellipsoid(0.031, 1.686, 0.0935, 0.016, 0.0085, 0.017), // eye socket
  ),
);

const LEG = blend(0.034, [
  taper(JOINT.hip, JOINT.knee, 0.082, 0.049),
  taper(JOINT.knee, [0.09, 0.05, -0.022], 0.046, 0.03),
  ellipsoid(0.112, 0.88, -0.014, 0.05, 0.12, 0.064), // hip abductor
  ellipsoid(0.1, 0.715, 0.03, 0.06, 0.17, 0.052), // quadriceps
  ellipsoid(0.066, 0.57, 0.028, 0.026, 0.055, 0.028), // vastus medialis
  ellipsoid(0.09, 0.69, -0.038, 0.054, 0.16, 0.044), // hamstring
  ellipsoid(0.093, 0.505, 0.038, 0.03, 0.036, 0.02), // patella
  ellipsoid(0.078, 0.375, -0.042, 0.034, 0.1, 0.04), // calf, inner head
  ellipsoid(0.108, 0.385, -0.036, 0.031, 0.095, 0.036), // calf, outer head
  ellipsoid(0.066, 0.094, -0.016, 0.013, 0.016, 0.015), // inner malleolus
  ellipsoid(0.113, 0.084, -0.022, 0.013, 0.016, 0.015), // outer malleolus
]);

const FOOT_VOLUME = blend(0.026, [
  ellipsoid(0.09, 0.04, -0.046, 0.032, 0.044, 0.041), // heel
  taper([0.09, 0.1, -0.02], [0.09, 0.05, -0.014], 0.031, 0.035), // ankle
  taper([0.09, 0.066, -0.008], [0.096, 0.03, 0.095], 0.036, 0.022), // arch
  ellipsoid(0.098, 0.022, 0.105, 0.045, 0.022, 0.036), // ball
  taper([0.07, 0.016, 0.125], [0.071, 0.014, 0.166], 0.016, 0.013),
  taper([0.093, 0.014, 0.128], [0.097, 0.012, 0.164], 0.012, 0.01),
  taper([0.111, 0.013, 0.122], [0.118, 0.011, 0.152], 0.011, 0.009),
  taper([0.127, 0.012, 0.112], [0.136, 0.01, 0.136], 0.01, 0.008),
]);
/** The sole is flat, because it is standing on something. */
const FOOT: Field = (x, y, z) => Math.max(FOOT_VOLUME(x, y, z), -y);

const [SX, SY, SZ] = JOINT.shoulder;
const ARM = blend(0.026, [
  taper(JOINT.shoulder, JOINT.elbow, 0.044, 0.034),
  taper(JOINT.elbow, JOINT.wrist, 0.034, 0.023),
  ellipsoid(SX + 0.006, SY - 0.045, SZ, 0.054, 0.095, 0.058), // deltoid
  ellipsoid(SX, SY - 0.175, SZ + 0.02, 0.033, 0.085, 0.031), // biceps
  ellipsoid(SX, SY - 0.155, SZ - 0.022, 0.035, 0.095, 0.032), // triceps
  ellipsoid(SX, SY - 0.292, SZ - 0.012, 0.033, 0.034, 0.032), // elbow
  ellipsoid(SX + 0.012, SY - 0.355, SZ + 0.008, 0.031, 0.085, 0.032), // extensors
  ellipsoid(SX - 0.013, SY - 0.362, SZ, 0.028, 0.085, 0.032), // flexors
  ellipsoid(SX, SY - 0.548, SZ, 0.019, 0.032, 0.027), // wrist
]);

const PALM = blend(0.016, [
  ellipsoid(SX, SY - 0.548, SZ, 0.018, 0.032, 0.026),
  ellipsoid(SX, SY - 0.6, SZ, 0.0155, 0.058, 0.032),
  taper([SX, SY - 0.55, SZ + 0.012], [SX, SY - 0.632, SZ + 0.031], 0.013, 0.0105),
  taper([SX, SY - 0.55, SZ - 0.012], [SX, SY - 0.628, SZ - 0.031], 0.0125, 0.0095),
  ellipsoid(SX - 0.007, SY - 0.585, SZ + 0.022, 0.0125, 0.03, 0.015), // thenar
  taper([SX, SY - 0.642, SZ + 0.03], [SX, SY - 0.638, SZ - 0.03], 0.0105, 0.0095),
]);

/** The arm and the hand up to the knuckles. */
const ARM_AND_PALM = blend(0.012, [ARM, PALM]);

const BIND_COS = Math.cos(BIND_ABDUCTION);
const BIND_SIN = Math.sin(BIND_ABDUCTION);
/** From a hanging arm to the lifted arm of the bind pose, about the shoulder. */
const lifted = ([x, y, z]: Vec3): Vec3 => [
  SX + (x - SX) * BIND_COS - (y - SY) * BIND_SIN,
  SY + (x - SX) * BIND_SIN + (y - SY) * BIND_COS,
  z,
];
const LIFTED_ARM: Field = (x, y, z) =>
  ARM_AND_PALM(
    SX + (x - SX) * BIND_COS + (y - SY) * BIND_SIN,
    SY - (x - SX) * BIND_SIN + (y - SY) * BIND_COS,
    z,
  );

/**
 * One surface from neck to ankles and knuckles. Split where only some of it
 * can be near, because most of the cost of building the mesh is asking.
 */
const TRUNK = symmetric(TORSO_DETAIL);
const TRUNK_AND_ARMS = symmetric(blend(0.03, [TORSO_DETAIL, LIFTED_ARM]));
const TRUNK_AND_LEGS = symmetric(blend(0.03, [TORSO_DETAIL, LEG]));

/** Finger paths: base, middle, tip, and the radius at the base. */
const FINGERS: Array<[Vec3, Vec3, Vec3, number]> = (
  [
    [0.031, 0.036, 0.072, 0.0092],
    [0.0105, 0.041, 0.083, 0.0095],
    [-0.0105, 0.038, 0.077, 0.0092],
    [-0.03, 0.03, 0.06, 0.008],
  ] as const
).map(([z, mid, tip, radius]) => [
  [SX, SY - 0.632, SZ + z],
  [SX - 0.004, SY - 0.642 - mid, SZ + z * 1.1],
  [SX - 0.018, SY - 0.642 - tip, SZ + z * 1.12],
  radius,
]);
FINGERS.push([
  [SX - 0.004, SY - 0.578, SZ + 0.03],
  [SX - 0.01, SY - 0.622, SZ + 0.057],
  [SX - 0.016, SY - 0.662, SZ + 0.066],
  0.0125,
]);

/* --- meshing ------------------------------------------------------------- */

export interface BodyMesh {
  /**
   * position(3) normal(3) grid(2) bones(2) blend(1) breath(1) arm(1) side(1)
   * per vertex
   */
  vertices: Float32Array;
  indices: Uint16Array;
}
export const FLOATS_PER_VERTEX = 14;

interface Influence {
  a: number;
  b: number;
  /** Share of bone `b`. */
  weight: number;
  /** Share then given to the bone after `b`: the upper arm, at the shoulder. */
  next?: number;
}

interface Frame {
  centre: Vec3;
  u: Vec3;
  v: Vec3;
  /** Lifts the sides of a ring, so it meets the top of a shoulder squarely. */
  lift?: number;
}

interface Shell {
  rings: number;
  /** Highly composite, so the drawn grid can thin itself and still close. */
  segments: number;
  /** Axis point and the two directions rings are cast in, at 0..1 along. */
  frame: (t: number) => Frame;
  radius: (centre: Vec3, direction: Vec3, t: number) => number;
  influence: (p: Vec3) => Influence;
  breath?: (p: Vec3) => number;
  /** Whether its left half mirrors its right, so only one need be cast. */
  even?: boolean;
  /** Whether it ends in a rounded tip rather than inside another part. */
  closed?: boolean;
  /** Positive where this part is the one that draws the shared surface. */
  side?: (p: Vec3) => number;
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (from: number, to: number, v: number) => {
  const t = clamp01((v - from) / (to - from));
  return t * t * (3 - 2 * t);
};
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** Walks out from the axis until it leaves the body. */
function castOutOf(field: Field, reach: number): Shell['radius'] {
  return ([cx, cy, cz], [dx, dy, dz]) => {
    let t = 0;
    for (let i = 0; i < 70 && t < reach; i++) {
      const d = -field(cx + dx * t, cy + dy * t, cz + dz * t);
      if (d < 0.0006) return t;
      t += d * 0.85;
    }
    return Math.min(t, reach);
  };
}

/** Walks in from outside until it touches the surface. */
function castInto(field: Field, reach: number): Shell['radius'] {
  return ([cx, cy, cz], [dx, dy, dz]) => {
    let t = reach;
    for (let i = 0; i < 40; i++) {
      const d = field(cx + dx * t, cy + dy * t, cz + dz * t);
      if (d < 0.0006) return t;
      t -= d * 0.85;
      if (t <= 0) return 0;
    }
    return Math.max(t, 0);
  };
}

const only = (bone: number): Influence => ({ a: bone, b: bone, weight: 0 });
const between = (a: number, b: number, weight: number): Influence => ({
  a,
  b,
  weight,
});

const X: Vec3 = [1, 0, 0];
const Y: Vec3 = [0, 1, 0];
const Z: Vec3 = [0, 0, 1];

/** The hip crease rises from the crotch to the outside of the pelvis. */
const HIP_SLOPE = 0.72;
const aboveHip = (x: number, y: number) =>
  y - (0.842 + HIP_SLOPE * Math.abs(x));
/** The shoulder crease runs straight up from the armpit. */
const SHOULDER_CREASE = 0.158;

function hipInfluence(x: number, y: number): Influence {
  return between(
    BONE.pelvis,
    BONE.thigh + (x < 0 ? LEG_MIRROR : 0),
    1 - smooth(-0.07, 0.07, aboveHip(x, y)),
  );
}

function shoulderInfluence(x: number, high = 1): Influence {
  const out = Math.abs(x);
  return {
    a: BONE.chest,
    b: BONE.clavicle + (x < 0 ? ARM_MIRROR : 0),
    weight: smooth(0.05, 0.14, out) * high,
    next: smooth(0.12, 0.25, out) * high,
  };
}

const castShoulders = castOutOf(TRUNK_AND_ARMS, 0.26);
const castPelvis = castOutOf(TRUNK_AND_LEGS, 0.26);
const castTrunk = castOutOf(TRUNK, 0.26);
const castLeg = castOutOf(LEG, 0.2);
const castHip = castOutOf(
  (x, y, z) => Math.max(TRUNK_AND_LEGS(x, y, z), -x),
  0.2,
);
const castArm = castOutOf(LIFTED_ARM, 0.12);

const torsoShell: Shell = {
  rings: 60,
  segments: 64,
  side: ([x, y]) => Math.min(aboveHip(x, y), SHOULDER_CREASE - Math.abs(x)),
  frame: (t) => {
    const y = mix(0.834, 1.63, t);
    return {
      centre: [0, y, -0.008],
      u: Z,
      v: X,
      lift: 0.52 * smooth(1.31, 1.43, y) * (1 - smooth(1.5, 1.58, y)),
    };
  },
  radius: (centre, direction, t) =>
    centre[1] < 1.08
      ? castPelvis(centre, direction, t)
      : centre[1] < 1.22 || centre[1] > 1.59
        ? castTrunk(centre, direction, t)
        : castShoulders(centre, direction, t),
  even: true,
  influence: ([x, y]) => {
    if (aboveHip(x, y) < 0.07) return hipInfluence(x, y);
    if (y < 1.15) {
      return between(BONE.pelvis, BONE.spine, smooth(1.04, 1.15, y));
    }
    if (y < 1.31) return between(BONE.spine, BONE.chest, smooth(1.15, 1.31, y));
    if (y < 1.5 || Math.abs(x) > 0.09) {
      return shoulderInfluence(x, smooth(1.31, 1.38, y));
    }
    return between(BONE.chest, BONE.neck, smooth(1.5, 1.58, y));
  },
  breath: ([, y, z]) =>
    smooth(1.08, 1.32, y) * (1 - smooth(1.4, 1.5, y)) * (z > 0 ? 1 : 0.45) +
    0.35 * smooth(0.98, 1.08, y) * (1 - smooth(1.12, 1.24, y)) * (z > 0 ? 1 : 0),
};

const headShell: Shell = {
  rings: 48,
  segments: 64,
  closed: true,
  even: true,
  // Cosine spacing: rings gather at the crown and under the chin, where a
  // horizontal slice changes size fastest.
  frame: (t) => ({
    centre: [0, 1.6862 - Math.cos(t * Math.PI) * 0.1112, 0.002],
    u: Z,
    v: X,
  }),
  radius: castInto(HEAD, 0.16),
  influence: () => only(BONE.head),
};

const legShell: Shell = {
  rings: 60,
  segments: 32,
  frame: (t) => {
    const y = mix(0.925, 0.045, t);
    const [hx, hy, hz] = JOINT.hip;
    const [kx, ky, kz] = JOINT.knee;
    const [ax, ay, az] = JOINT.ankle;
    const s = y > ky ? (hy - y) / (hy - ky) : (ky - y) / (ky - ay);
    // Rings leave the hip along the crease and level out down the thigh.
    const tilt = Math.atan(HIP_SLOPE) * smooth(0.7, 0.925, y);
    return {
      centre:
        y > ky
          ? [mix(hx, kx, s), y, mix(hz, kz, s)]
          : [mix(kx, ax, s), y, mix(kz, az, s)],
      u: Z,
      v: [Math.cos(tilt), Math.sin(tilt), 0],
    };
  },
  // Stops at the midline, so one leg never runs on into the other.
  radius: (centre, direction, t) =>
    centre[1] < 0.7
      ? castLeg(centre, direction, t)
      : castHip(centre, direction, t),
  side: ([x, y]) => -aboveHip(x, y),
  influence: ([x, y]) => {
    if (y > 0.65) return hipInfluence(x, y);
    return y > 0.3
      ? between(BONE.shin, BONE.thigh, smooth(0.46, 0.54, y))
      : between(BONE.foot, BONE.shin, smooth(0.06, 0.12, y));
  },
};

const footShell: Shell = {
  rings: 28,
  segments: 24,
  closed: true,
  frame: (t) => {
    const s = (1 - Math.cos(t * Math.PI)) / 2;
    return {
      centre: [
        mix(0.09, 0.098, s),
        mix(0.036, 0.012, smooth(0.15, 0.75, s)),
        mix(-0.0855, 0.1785, s),
      ],
      u: Y,
      v: X,
    };
  },
  radius: castInto(FOOT, 0.12),
  influence: () => only(BONE.foot),
};

const armShell: Shell = {
  rings: 64,
  segments: 24,
  frame: (t) => {
    const along = mix(-0.045, 0.662, t);
    // Rings start flat against the shoulder crease and turn to face the arm.
    const angle = mix(Math.PI / 2, BIND_ABDUCTION, smooth(-0.045, 0.1, along));
    return {
      centre: lifted([SX, SY - along, SZ]),
      u: Z,
      v: [Math.cos(angle), Math.sin(angle), 0],
    };
  },
  radius: (centre, direction, t) =>
    centre[0] > 0.33
      ? castArm(centre, direction, t)
      : castShoulders(centre, direction, t),
  side: ([x]) => x - SHOULDER_CREASE,
  influence: ([x, y]) => {
    if (x < 0.25) return shoulderInfluence(x);
    // Distance down the arm from the shoulder.
    const along = (x - SX) * BIND_SIN - (y - SY) * BIND_COS;
    return along < 0.45
      ? between(BONE.upperArm, BONE.forearm, smooth(0.255, 0.325, along))
      : between(BONE.forearm, BONE.hand, smooth(0.525, 0.575, along));
  },
};

function fingerShell([base, middle, tip, thickness]: (typeof FINGERS)[number]): Shell {
  return {
    rings: 12,
    segments: 8,
    frame: (step) => {
      const t = 1 - Math.pow(1 - step, 1.8);
      const i = 1 - t;
      const at = (k: 0 | 1 | 2) =>
        i * i * base[k] + 2 * i * t * middle[k] + t * t * tip[k];
      return {
        centre: lifted([at(0), at(1), at(2)]),
        u: Z,
        v: [BIND_COS, BIND_SIN, 0],
      };
    },
    radius: (_centre, _direction, step) => {
      const t = 1 - Math.pow(1 - step, 1.8);
      return thickness * mix(1, 0.78, t) * Math.sqrt(1 - Math.pow(t, 9));
    },
    influence: () => only(BONE.hand),
  };
}

function mirrorBone(bone: number): number {
  if (bone >= BONE.clavicle && bone <= BONE.hand) return bone + ARM_MIRROR;
  if (bone >= BONE.thigh && bone <= BONE.foot) return bone + LEG_MIRROR;
  return bone;
}

/** Skins one part and appends it, twice when it has a mirrored twin. */
function append(
  shell: Shell,
  mirrored: boolean,
  vertices: number[],
  indices: number[],
): void {
  const { rings, segments } = shell;
  const stride = segments + 1;
  const points: Vec3[] = [];
  const frames = Array.from({ length: rings + 1 }, (_, r) =>
    shell.frame(r / rings),
  );

  for (let r = 0; r <= rings; r++) {
    const t = r / rings;
    const { centre, u, v, lift = 0 } = frames[r] as Frame;
    const radii: number[] = [];
    for (let s = 0; s <= segments; s++) {
      // Starts at the back, which puts the join where it is never seen.
      const angle = ((s % segments) / segments) * Math.PI * 2 + Math.PI;
      const c = Math.cos(angle);
      const n = Math.sin(angle);
      const direction: Vec3 = [
        u[0] * c + v[0] * n,
        u[1] * c + v[1] * n + n * n * lift,
        u[2] * c + v[2] * n,
      ];
      const twin = shell.even && s > segments / 2 ? segments - s : s % segments;
      const radius =
        shell.closed && (r === 0 || r === rings)
          ? 0
          : twin < s
            ? (radii[twin] as number)
            : shell.radius(centre, direction, t);
      radii[s] = radius;
      points.push([
        centre[0] + direction[0] * radius,
        centre[1] + direction[1] * radius,
        centre[2] + direction[2] * radius,
      ]);
    }
  }

  const normals = points.map((_, index): Vec3 => {
    const r = Math.floor(index / stride);
    const s = index % stride;
    const at = (ring: number, seg: number) =>
      points[
        Math.min(Math.max(ring, 0), rings) * stride +
          ((seg + segments) % segments)
      ] as Vec3;
    const p = at(r, s + 1);
    const q = at(r, s - 1);
    const a = at(r + 1, s);
    const b = at(r - 1, s);
    const e: Vec3 = [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
    const f: Vec3 = [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    let n: Vec3 = [
      e[1] * f[2] - e[2] * f[1],
      e[2] * f[0] - e[0] * f[2],
      e[0] * f[1] - e[1] * f[0],
    ];
    const length = Math.hypot(...n);
    const here = points[index] as Vec3;
    const { centre } = frames[r] as Frame;
    const out: Vec3 = [
      here[0] - centre[0],
      here[1] - centre[1],
      here[2] - centre[2],
    ];
    if (length < 1e-9 || (shell.closed && (r === 0 || r === rings))) {
      // A closed end: point along the axis, away from the body of the part.
      const inner = shell.frame(r === 0 ? 0.08 : 0.92).centre;
      n = [centre[0] - inner[0], centre[1] - inner[1], centre[2] - inner[2]];
      const l = Math.hypot(...n) || 1;
      return [n[0] / l, n[1] / l, n[2] / l];
    }
    const sign =
      n[0] * out[0] + n[1] * out[1] + n[2] * out[2] < 0 ? -length : length;
    return [n[0] / sign, n[1] / sign, n[2] / sign];
  });

  for (const side of mirrored ? [1, -1] : [1]) {
    const base = vertices.length / FLOATS_PER_VERTEX;
    points.forEach((p, index) => {
      const n = normals[index] as Vec3;
      const { a, b, weight, next = 0 } = shell.influence(p);
      vertices.push(
        p[0] * side, p[1], p[2],
        n[0] * side, n[1], n[2],
        index % stride, Math.floor(index / stride),
        side > 0 ? a : mirrorBone(a),
        side > 0 ? b : mirrorBone(b),
        weight,
        shell.breath?.(p) ?? 0,
        next,
        shell.side?.(p) ?? 1,
      );
    });
    for (let r = 0; r < rings; r++) {
      for (let s = 0; s < segments; s++) {
        const i = base + r * stride + s;
        indices.push(i, i + 1, i + stride, i + 1, i + stride + 1, i + stride);
      }
    }
  }
}

async function build(): Promise<BodyMesh> {
  const vertices: number[] = [];
  const indices: number[] = [];
  const parts: Array<[Shell, boolean]> = [
    [torsoShell, false],
    [headShell, false],
    [legShell, true],
    [footShell, true],
    [armShell, true],
    ...FINGERS.map((finger): [Shell, boolean] => [fingerShell(finger), true]),
  ];
  for (const [shell, mirrored] of parts) {
    append(shell, mirrored, vertices, indices);
    // One part at a time, so typing into the form is never held up.
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return {
    vertices: new Float32Array(vertices),
    indices: new Uint16Array(indices),
  };
}

let mesh: Promise<BodyMesh> | null = null;

/** Built once, the first time anything asks, then shared. */
export function loadBodyMesh(): Promise<BodyMesh> {
  mesh ??= build();
  return mesh;
}
