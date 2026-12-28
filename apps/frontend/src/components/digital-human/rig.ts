import {
  ARM_MIRROR,
  BIND_ABDUCTION,
  BONE,
  BONE_COUNT,
  JOINT,
  LEG_MIRROR,
} from './body';

/**
 * How the body moves.
 *
 * Everything is a function of time plus a handful of eased inputs, so there
 * are no clips to load and nothing can snap: a movement that is interrupted
 * half way is simply eased somewhere else.
 */

const RAD = Math.PI / 180;
const TAU = Math.PI * 2;

/** What the pointer is asking for. Horizontal and vertical run from -1 to 1. */
export interface Attention {
  active: boolean;
  x: number;
  y: number;
}

export interface Pose {
  /** Skinning matrices, column-major, one per bone. */
  bones: Float32Array;
  /** Angle of each arm away from the body, in radians: +x side, then -x. */
  abduction: [number, number];
  /** Chest expansion in metres. */
  breath: number;
  /** 0 at rest, 1 in full movement. Drives glow and mesh ripple. */
  energy: number;
}

type Matrix = Float32Array;

function multiply(a: Matrix, b: Matrix): Matrix {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) {
        sum += (a[k * 4 + r] as number) * (b[c * 4 + k] as number);
      }
      out[c * 4 + r] = sum;
    }
  }
  return out;
}

function translation(x: number, y: number, z: number): Matrix {
  return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]);
}

function rotation(axis: 'x' | 'y' | 'z', angle: number): Matrix {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  if (axis === 'x') {
    return new Float32Array([1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]);
  }
  if (axis === 'y') {
    return new Float32Array([c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]);
  }
  return new Float32Array([c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
}

const chain = (...matrices: Matrix[]) => matrices.reduce(multiply);

/** Perspective view of a standing person, seen from slightly above. */
export function viewProjection(aspect: number): Matrix {
  const distance = 5.2;
  // Tall enough for a hand reaching straight up, with its glow.
  const visibleHeight = 2.62;
  const f = (2 * distance) / visibleHeight;
  const near = 2;
  const far = 9;
  const projection = new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) / (near - far), -1,
    0, 0, (2 * far * near) / (near - far), 0,
  ]);
  return chain(
    projection,
    translation(0, 0, -distance),
    rotation('x', 7 * RAD),
    translation(0, -1.12, 0),
  );
}

/** A value that eases towards a target with no overshoot and no jerk. */
class Eased {
  private velocity = 0;
  constructor(
    public value: number,
    private readonly seconds: number,
  ) {}
  step(target: number, dt: number): number {
    const w = 2 / this.seconds;
    const x = w * dt;
    const decay = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
    const change = this.value - target;
    const temp = (this.velocity + w * change) * dt;
    this.velocity = (this.velocity - w * temp) * decay;
    this.value = target + (change + temp) * decay;
    return this.value;
  }
}

/** Up, a short hold, and down again: the shape of one controlled repetition. */
function repetition(t: number): number {
  if (t <= 0 || t >= 1) return 0;
  const edge = t < 0.4 ? t / 0.4 : t > 0.6 ? (1 - t) / 0.4 : 1;
  return edge * edge * edge * (edge * (edge * 6 - 15) + 10);
}

/**
 * The programme it works through on its own, one exercise at a time, in a
 * fixed order. Raises are fractions of the full abduction range.
 */
const PROGRAMME = [
  { left: 0.62, right: 0.62, bend: 0, roll: 0 }, // both arms to the side
  { left: 1.12, right: 0, bend: 1, roll: 0 }, // overhead side stretch
  { left: 0, right: 0, bend: 0, roll: 1 }, // shoulder shrug and release
  { left: 0, right: 1.12, bend: -1, roll: 0 }, // the other side
] as const;
const FIRST_EXERCISE_AT = 2.5;
const EXERCISE_EVERY = 15;
const EXERCISE_LASTS = 7;

const REST_ABDUCTION = 11 * RAD;
const FULL_ABDUCTION = 138 * RAD;

export class Rig {
  private time = 0;
  private readonly hover = new Eased(0, 0.9);
  private readonly leftRaise = new Eased(0, 0.75);
  private readonly rightRaise = new Eased(0, 0.75);
  private readonly turn = new Eased(0, 0.55);
  private readonly look = new Eased(0, 0.35);
  private readonly tilt = new Eased(0, 0.35);
  readonly pose: Pose = {
    bones: new Float32Array(BONE_COUNT * 16),
    abduction: [REST_ABDUCTION, REST_ABDUCTION],
    breath: 0,
    energy: 0,
  };

  get seconds(): number {
    return this.time;
  }

  step(dt: number, attention: Attention): Pose {
    this.time += dt;
    const t = this.time;
    const { active } = attention;
    const wave = (period: number, phase = 0) =>
      Math.sin((t / period) * TAU + phase);

    const hover = this.hover.step(active ? 1 : 0, dt);
    const px = active ? attention.x : 0;
    const py = active ? attention.y : 0;

    // -- its own programme, which gives way to the visitor
    const since = t - FIRST_EXERCISE_AT;
    const index = Math.max(0, Math.floor(since / EXERCISE_EVERY));
    const exercise = PROGRAMME[index % PROGRAMME.length] ?? PROGRAMME[0];
    const own =
      repetition((since - index * EXERCISE_EVERY) / EXERCISE_LASTS) *
      (1 - hover);

    // The arm nearer the pointer leads very slightly.
    const left = this.leftRaise.step(active ? 0.95 + px * 0.07 : 0, dt);
    const right = this.rightRaise.step(active ? 0.95 - px * 0.07 : 0, dt);
    const raise: [number, number] = [
      Math.max(left, exercise.left * own),
      Math.max(right, exercise.right * own),
    ];

    // -- idle: periods that do not share a multiple, so it never visibly loops
    const breathing = wave(4.6);
    const sway = wave(9.7) * 0.7 + wave(15.1, 1) * 0.3;
    const bend = exercise.bend * own;
    const shrug = exercise.roll * own;
    const turn = this.turn.step(px * 13 * RAD, dt);
    const look = this.look.step(px * 20 * RAD, dt);
    const tilt = this.tilt.step(-py * 9 * RAD, dt);

    const shift = sway * 0.013 + bend * 0.018;
    const yaw = -15 * RAD + wave(19) * 3.5 * RAD + turn;

    const world: Matrix[] = new Array<Matrix>(BONE_COUNT);
    const attach = (
      bone: number,
      parent: number | null,
      joint: readonly [number, number, number],
      parentJoint: readonly [number, number, number],
      ...turns: Matrix[]
    ) => {
      const offset = translation(
        joint[0] - parentJoint[0],
        joint[1] - parentJoint[1],
        joint[2] - parentJoint[2],
      );
      world[bone] =
        parent === null
          ? chain(...turns)
          : chain(world[parent] as Matrix, offset, ...turns);
      const home = translation(-joint[0], -joint[1], -joint[2]);
      this.pose.bones.set(
        multiply(world[bone], lowered ? multiply(home, lowered) : home),
        bone * 16,
      );
    };
    /** Undoes the bind pose's lifted arm, for the bones that need it. */
    let lowered: Matrix | null = null;

    // -- trunk
    const [, pelvisY] = JOINT.pelvis;
    attach(
      BONE.pelvis,
      null,
      JOINT.pelvis,
      JOINT.pelvis,
      rotation('y', yaw),
      translation(shift, pelvisY - Math.abs(shift) * 0.05, 0),
      rotation('z', sway * 0.9 * RAD),
    );
    attach(
      BONE.spine,
      BONE.pelvis,
      JOINT.spine,
      JOINT.pelvis,
      rotation('z', -sway * 1.3 * RAD + bend * 5 * RAD),
      rotation('y', wave(11.3) * 1.1 * RAD + turn * 0.2),
    );
    attach(
      BONE.chest,
      BONE.spine,
      JOINT.chest,
      JOINT.spine,
      rotation('x', -breathing * 0.7 * RAD - hover * 2 * RAD),
      rotation('z', -sway * 0.3 * RAD + bend * 7 * RAD),
      rotation('y', turn * 0.2),
    );
    attach(
      BONE.neck,
      BONE.chest,
      JOINT.neck,
      JOINT.chest,
      rotation('y', look * 0.4 + wave(13.7) * 1.6 * RAD),
      rotation('x', tilt * 0.4 + breathing * 0.5 * RAD),
      rotation('z', bend * 3 * RAD),
    );
    attach(
      BONE.head,
      BONE.neck,
      JOINT.head,
      JOINT.neck,
      rotation('y', look * 0.6 + wave(17.3, 2) * 2.4 * RAD),
      rotation('x', tilt * 0.6 + wave(8.9, 1) * 1.1 * RAD),
      rotation('z', wave(12.1) * 0.9 * RAD + bend * 3 * RAD),
    );

    // -- limbs
    for (const side of [1, -1] as const) {
      const at = (joint: readonly [number, number, number]) =>
        [joint[0] * side, joint[1], joint[2]] as const;
      const arm = side > 0 ? 0 : ARM_MIRROR;
      const leg = side > 0 ? 0 : LEG_MIRROR;
      const phase = side > 0 ? 0 : 1.4;
      const lift = raise[side > 0 ? 0 : 1];

      const abduction =
        REST_ABDUCTION +
        (FULL_ABDUCTION - REST_ABDUCTION) * lift +
        (wave(6.7, phase) * 0.9 + breathing * 0.5) * RAD;
      // Past the first part of the range the shoulder blade contributes about
      // a third of the movement, as it does in a real shoulder.
      const girdle = Math.max(0, abduction - 30 * RAD) * 0.24;
      this.pose.abduction[side > 0 ? 0 : 1] = abduction;

      attach(
        BONE.clavicle + arm,
        BONE.chest,
        at(JOINT.clavicle),
        JOINT.chest,
        rotation('z', side * (girdle + (breathing * 0.7 + shrug * 13) * RAD)),
      );
      const [sx, sy, sz] = at(JOINT.shoulder);
      lowered = chain(
        translation(sx, sy, sz),
        rotation('z', -side * BIND_ABDUCTION),
        translation(-sx, -sy, -sz),
      );
      attach(
        BONE.upperArm + arm,
        BONE.clavicle + arm,
        at(JOINT.shoulder),
        at(JOINT.clavicle),
        rotation('y', -side * (4 + 10 * lift) * RAD),
        rotation('z', side * (abduction - girdle)),
        // Turning the palm out is what lets an arm clear the shoulder.
        rotation('y', side * (22 + 46 * Math.min(1, lift)) * RAD),
      );
      attach(
        BONE.forearm + arm,
        BONE.upperArm + arm,
        at(JOINT.elbow),
        at(JOINT.shoulder),
        rotation('x', -(13 + wave(7.9, phase) * 1.8 + lift * 5) * RAD),
        rotation('y', side * 14 * lift * RAD),
      );
      attach(
        BONE.hand + arm,
        BONE.forearm + arm,
        at(JOINT.wrist),
        at(JOINT.elbow),
        rotation('x', (wave(5.9, phase) * 3 + 2) * RAD),
        rotation('z', -side * (4 + wave(8.3, phase) * 2.5) * RAD),
      );

      lowered = null;

      // Feet stay planted: the leg leans by exactly what the hips moved.
      const lean = -Math.atan2(shift, 0.845);
      const hipTilt = sway * 0.9 * RAD;
      attach(
        BONE.thigh + leg,
        BONE.pelvis,
        at(JOINT.hip),
        JOINT.pelvis,
        rotation('z', lean - hipTilt),
        rotation('y', side * 7 * RAD),
      );
      attach(
        BONE.shin + leg,
        BONE.thigh + leg,
        at(JOINT.knee),
        at(JOINT.hip),
      );
      attach(
        BONE.foot + leg,
        BONE.shin + leg,
        at(JOINT.ankle),
        at(JOINT.knee),
        rotation('z', -lean),
      );
    }

    this.pose.breath = (breathing * 0.5 + 0.5) * 0.0075;
    this.pose.energy = Math.min(
      1,
      Math.max(hover, own * 0.7),
    );
    return this.pose;
  }
}
