import type { BodySide, ExerciseSideMode, PoseError } from '../../../types/api';

/**
 * What the voice says.
 *
 * Deliberately NOT the on-screen text read aloud. The screen can afford
 * "Keep your torso upright - avoid leaning forward as your leg goes back";
 * someone holding that position cannot listen to four seconds of it. Every
 * correction here is a few words, saying what to DO.
 *
 * Left and right are always the patient's own.
 */

export interface PhraseContext {
  slug: string;
  side: BodySide | null;
  sideMode: ExerciseSideMode;
  missingLandmarks: string[];
}

/** Problems with being seen. They pause counting, so they come first. */
const FRAMING_CODES = new Set([
  'NO_PERSON_DETECTED',
  'PARTIAL_BODY_VISIBLE',
  'WRONG_CAMERA_VIEW',
  'WRONG_SIDE_FACING',
]);

/** True for anything that stops repetitions being counted. */
export function isFraming(error: PoseError): boolean {
  return (
    FRAMING_CODES.has(error.code) || /counting is paused/i.test(error.message)
  );
}

/** Used when an exercise has nothing more specific to say. */
const BY_CODE: Record<string, string> = {
  INSUFFICIENT_DEPTH: 'Bend a little lower',
  EXCESSIVE_DEPTH: 'Not so deep',
  TRUNK_LEAN: 'Keep your body upright',
  ASYMMETRIC_LOAD: 'Keep both sides even',
  KNEE_ALIGNMENT: 'Knees in line with your toes',
  ELBOW_DRIFT: 'Keep your elbow still',
  INCOMPLETE_ROM: 'A little further',
  SHOULDER_HITCH: 'Relax your shoulders',
  TRUNK_COMPENSATION: 'Keep your body still',
  MOVEMENT_TOO_FAST: 'Slow down',
  KNEE_FLEXED: 'Keep your knee straight',
  SHOULDER_ALIGNMENT: 'Level your shoulders',
  HIP_ALIGNMENT: 'Level your hips',
  SPINE_ALIGNMENT: 'Straighten your back',
  LOSS_OF_BALANCE: 'Hold on for balance',
  EXCESSIVE_MOVEMENT: 'Keep the rest of your body still',
  LOW_CONFIDENCE: 'Try some more light',
  MULTIPLE_PEOPLE: 'Only one person in view, please',
};

/** The same code means different things in different exercises. */
const BY_EXERCISE: Record<string, Record<string, string>> = {
  squat: { INCOMPLETE_ROM: 'Bend a little lower', TRUNK_LEAN: 'Keep your chest up' },
  'shoulder-abduction': { INCOMPLETE_ROM: 'Raise your arm higher' },
  'straight-leg-raise': {
    INCOMPLETE_ROM: 'Lift a little higher',
    TRUNK_LEAN: 'Lie flat on your back',
  },
  'trunk-flexion': {
    TRUNK_LEAN: "Don't lean back",
    KNEE_FLEXED: 'Keep your knees straight',
  },
  'neck-side-bend': { TRUNK_COMPENSATION: 'Move only your neck' },
  'knee-extension': {
    INCOMPLETE_ROM: 'Straighten your knee',
    EXCESSIVE_MOVEMENT: 'Keep your thigh down',
    TRUNK_LEAN: 'Sit upright',
  },
  'standing-hip-extension': {
    INCOMPLETE_ROM: 'Leg a little further back',
    TRUNK_LEAN: "Don't lean forward",
  },
  'elbow-extension': {
    INCOMPLETE_ROM: 'Straighten your elbow',
    EXCESSIVE_MOVEMENT: 'Keep your upper arm still',
    TRUNK_LEAN: 'Stand tall',
  },
  'neck-flexion': {
    INCOMPLETE_ROM: 'Chin a little lower',
    EXCESSIVE_MOVEMENT: "Don't tip your head back",
    TRUNK_COMPENSATION: 'Move only your head',
  },
  'neck-extension': {
    // "If comfortable" is a safety condition from the on-screen text, not
    // filler: this is the one movement nobody should be pushed further into.
    INCOMPLETE_ROM: 'Look up a little more, if comfortable',
    EXCESSIVE_MOVEMENT: 'Stay in a comfortable range',
    TRUNK_COMPENSATION: 'Move only your head',
  },
  'seated-trunk-rotation': {
    INCOMPLETE_ROM: 'Turn a little more',
    TRUNK_LEAN: 'Sit tall',
  },
  'seated-side-bending': {
    EXCESSIVE_MOVEMENT: 'Ease up a little',
    HIP_ALIGNMENT: 'Keep both hips on the chair',
  },
  'standing-side-bends': {
    EXCESSIVE_MOVEMENT: 'Ease up a little',
    HIP_ALIGNMENT: 'Keep your hips still',
  },
  'front-arm-raise': {
    INCOMPLETE_ROM: 'Raise your hand higher',
    EXCESSIVE_MOVEMENT: 'Stop at shoulder height',
    ELBOW_DRIFT: 'Arm straight in front of you',
  },
  'shoulder-external-rotation': {
    INCOMPLETE_ROM: 'Rotate a little further out',
    ELBOW_DRIFT: 'Elbow against your side',
    EXCESSIVE_MOVEMENT: 'Elbow bent to ninety degrees',
  },
  'wall-arm-slides': {
    INCOMPLETE_ROM: 'Arms a little higher',
    ELBOW_DRIFT: 'Hands above your elbows',
    EXCESSIVE_MOVEMENT: "Don't drop your elbows",
    ASYMMETRIC_LOAD: 'Keep both arms level',
    TRUNK_COMPENSATION: 'Keep your back flat on the wall',
  },
  'sit-to-stand': {
    INCOMPLETE_ROM: 'Stand up fully',
    TRUNK_LEAN: "Don't bend so far forward",
  },
  'heel-to-toe-raises': {
    INCOMPLETE_ROM: 'Lift your heels higher',
    KNEE_FLEXED: 'Keep your knees straight',
  },
};

const LIMB: Record<string, string> = {
  'knee-extension': 'leg',
  'standing-hip-extension': 'leg',
  'elbow-extension': 'arm',
};

/** What to call a missing keypoint. Nobody thinks of their "left ankle". */
const BODY_PART: [RegExp, string][] = [
  [/ankle/, 'feet'],
  [/knee/, 'knees'],
  [/hip/, 'hips'],
  [/shoulder/, 'shoulders'],
  [/elbow/, 'elbows'],
  [/wrist/, 'hands'],
  [/nose|eye|ear/, 'face'],
];

function outOfFrame(missing: string[]): string {
  const parts = new Set<string>();
  for (const landmark of missing) {
    const part = BODY_PART.find(([pattern]) => pattern.test(landmark))?.[1];
    if (part) parts.add(part);
  }
  // One named part tells the patient which way to move. A list does not.
  return parts.size === 1
    ? `I can't see your ${[...parts][0]}`
    : "Move back a little. I can't see all of you";
}

function wrongSide({ slug, side, sideMode }: PhraseContext): string {
  if (!side) return 'Use the side you chose';
  const word = side.toLowerCase();
  if (sideMode === 'DIRECTION') {
    return /rotation/.test(slug)
      ? `Wrong way. Turn to your ${word}`
      : `Wrong way. Bend to your ${word}`;
  }
  return `Use your ${word} ${LIMB[slug] ?? 'side'}`;
}

/** The spoken form of one on-screen message, or null to stay silent. */
export function phraseFor(
  error: PoseError,
  context: PhraseContext,
): string | null {
  switch (error.code) {
    case 'FRAME_DECODE_ERROR':
      return null; // nothing the patient can do about it
    case 'NO_PERSON_DETECTED':
      return "I can't see you. Step into view";
    case 'PARTIAL_BODY_VISIBLE':
      return outOfFrame(context.missingLandmarks);
    case 'WRONG_CAMERA_VIEW':
      return /face the camera directly/i.test(error.message)
        ? 'Face the camera'
        : 'Turn sideways to the camera';
    case 'WRONG_SIDE_FACING':
      return context.side
        ? `Turn around. ${context.side === 'LEFT' ? 'Left' : 'Right'} side to the camera`
        : 'Turn around';
    case 'WRONG_SIDE_MOVEMENT':
      return wrongSide(context);
    default:
      return (
        BY_EXERCISE[context.slug]?.[error.code] ??
        BY_CODE[error.code] ??
        // A code added to the analysis later still gets spoken, using the
        // first clause of its on-screen message, rather than going silent.
        (error.message.split(/\s[-–(]|[.;]/)[0]?.trim() || null)
      );
  }
}
