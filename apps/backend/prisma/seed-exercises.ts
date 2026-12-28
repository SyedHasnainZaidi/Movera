import {
  CameraView,
  Difficulty,
  ExerciseGoalType,
  ExerciseSideMode,
} from '@prisma/client';

/**
 * The exercise library and its computer-vision rule configurations.
 *
 * ============================ IMPORTANT ============================
 * Every threshold below is a PROTOTYPE DEMONSTRATION VALUE.
 *
 * They are taken from the project's own YOLOv8 analyzers in
 * `FYP/FYP/physio_backend/analysis/` - one file per exercise - and each is
 * annotated with the line it came from. They are NOT clinical standards, they
 * have NOT been validated by a physiotherapist, and they must not be described
 * as either.
 *
 * That is exactly why they live here as data rather than in Python source: a
 * qualified physiotherapist can revise them without touching the analysis code,
 * and each session records which rule VERSION judged it, so a later change
 * cannot silently rewrite a historical report.
 * ===================================================================
 *
 * Units
 * -----
 * ANGLES are degrees, computed in the image plane from YOLOv8's 2-D keypoints.
 *
 * DISTANCES (`gap_x`, `gap_y`) are pixels in a 640-wide reference frame. The
 * prototype ran `cv2.VideoCapture(0)`, which opens at 640x480, so its pixel
 * thresholds - `elbow_drift > 40`, `shoulder_diff > 20` - are distances in a
 * 640-wide image. The browser here sends 480-wide frames, and the pose service
 * rescales every distance into the 640 reference before comparing, so these
 * numbers keep the meaning they were tuned with. See PIXEL_REFERENCE_WIDTH in
 * services/pose-service/app/geometry/angles.py.
 *
 * RATIOS are dimensionless.
 *
 * Single-limb combining
 * ---------------------
 * The prototype averaged left and right for every exercise. That is correct
 * for a squat, where both knees flex together, and WRONG for anything
 * performed one limb at a time: one arm curled to 50 degrees beside one
 * resting at 170 averages to 110, which never crosses a 60-degree threshold,
 * so no repetition can ever complete. Single-limb exercises therefore use
 * `min` (for a DECREASING angle) or `max` (for an INCREASING one). The
 * thresholds are unchanged; only the choice of which limb drives the state
 * machine differs.
 *
 * Personal range
 * --------------
 * Exercises with `movementStateConfig.personalRange` do not ask everyone for
 * the same angle. The pose service learns how far THIS patient can go and sets
 * the target at 80% of it (services/pose-service/app/state/personal_range.py):
 *
 *   floor / ceiling  least and most the target can ever be, in degrees MOVED
 *   limit            beyond this the reading is wrong, not the patient
 *   neutral          band in which their own starting angle is learned, or
 *   reference        a fixed starting angle, where anatomy sets it
 *
 * `peakAngle` stays as the fixed figure the range replaced. Sit-to-stand and
 * heel raises keep fixed targets on purpose: standing up has to mean standing
 * up. These figures need physiotherapist review like every other one here.
 *
 * Camera-view honesty
 * -------------------
 * Single-camera pose estimation is strongly view-dependent, and YOLOv8 returns
 * no depth at all, so each exercise declares the view its rules were written
 * for and only rules measurable from that view are included.
 */

export interface RuleConfigSeed {
  version: number;
  requiredLandmarks: string[];
  angleDefinitions: Record<string, Record<string, unknown>>;
  /**
   * Thresholds for the repetition state machine.
   *
   * Omitted by HOLD exercises, which have no movement cycle to describe. The
   * pose service rejects a missing config for a REPS exercise rather than
   * defaulting one, so this cannot be forgotten by accident.
   */
  movementStateConfig?: Record<string, unknown>;
  postureRules: Record<string, unknown>[];
  minVisibility: number;
  repCorrectnessThreshold: number;
}

export interface ExerciseSeed {
  slug: string;
  name: string;
  description: string;
  instructions: string;
  category: string;
  difficulty: Difficulty;
  targetBodyArea: string;
  recommendedView: CameraView;
  framingInstructions: string;
  defaultSets: number;
  defaultReps: number;
  /**
   * REPS for a countable movement; HOLD for a sustained position.
   *
   * A HOLD exercise still carries defaultSets/defaultReps because the
   * assignment columns are not nullable, but neither number means anything to
   * it - `defaultHoldSeconds` is its prescription.
   */
  goalType?: ExerciseGoalType;
  defaultHoldSeconds?: number;
  /**
   * NONE (default) for exercises without a left/right choice. Anything else
   * makes the patient choose a side, and the rule config is then written with
   * `{side}` / `{other}` placeholders - see "Side-specific exercises" below.
   */
  sideMode?: ExerciseSideMode;
  isActive: boolean;
  ruleConfig?: RuleConfigSeed;
}

// ===========================================================================
// Side-specific exercises - shared building blocks
// ===========================================================================
//
// Placeholders. A side-specific rule config is written once with these, and
// the pose service substitutes the side the patient selected when the session
// starts (services/pose-service/app/exercises/base.py, _apply_side):
//
//   {side} / {other}   -> left / right       landmark names, e.g. {side}_knee
//   {Side} / {Other}   -> Left / Right       patient-facing text
//   {SIDE} / {OTHER}   -> LEFT / RIGHT
//
// Every landmark, angle and message in a session therefore comes from the one
// side that was selected; nothing in the analysis picks a side on its own,
// which is what rules out left/right mix-ups.
//
// Names beginning with "_" are internal measurements (ratios, confidence
// gaps) that rules test but the patient is never shown.
//
// Gates. A posture rule with `gate: true` is a FRAMING check. When it fails,
// the frame is treated like one with missing landmarks: the repetition state
// machine is frozen and a warning is shown, so a movement performed from the
// wrong camera angle can never be counted. Counting resumes on its own once
// the patient is positioned correctly.

/**
 * Side-view check: the two shoulders should sit almost on top of each other.
 *
 * Shoulder width is compared with torso LENGTH (not height), so the check is
 * independent of how far the patient stands from the camera and does not
 * trip when they bend forward. Facing the camera reads roughly 0.7-1.0;
 * side-on reads roughly 0.0-0.3; 0.45 sits between a 45-degree turn and true
 * side-on.
 */
function sideViewMeasures(): Record<string, Record<string, unknown>> {
  return {
    _shoulderWidth: { type: 'gap_x', a: 'left_shoulder', b: 'right_shoulder' },
    _torsoLength: { type: 'distance', a: '{side}_shoulder', b: '{side}_hip' },
    _frontalRatio: {
      type: 'ratio',
      numerator: '_shoulderWidth',
      denominator: '_torsoLength',
    },
    // Side-on, the half of the body nearer the camera is seen clearly and the
    // far half is partly hidden behind it, so YOLO is markedly more confident
    // about the near side. Positive here means the OTHER side is the clearer
    // one - the patient has turned the wrong way.
    _facingGap: {
      type: 'confidence_gap',
      subject: ['{side}_shoulder', '{side}_hip', '{side}_knee'],
      other: ['{other}_shoulder', '{other}_hip', '{other}_knee'],
    },
  };
}

function sideViewGates(what: string): Record<string, unknown>[] {
  return [
    {
      gate: true,
      code: 'WRONG_CAMERA_VIEW',
      angle: '_frontalRatio',
      max: 0.45,
      message:
        'Incorrect camera position - stand side-on, with your {side} shoulder pointing at the camera. Counting is paused.',
    },
    {
      gate: true,
      code: 'WRONG_SIDE_FACING',
      angle: '_facingGap',
      max: 0.2,
      message: `Turn around - your {side} side must face the camera for the ${what}. Counting is paused.`,
    },
  ];
}

// ===========================================================================
// Neck, waist, shoulder and mobility exercises - shared building blocks
// ===========================================================================
//
// Each of these requires ONLY the landmarks its own movement needs, so a neck
// exercise never asks for legs and a shoulder exercise never asks for feet.
// `movementStateConfig.positioning` is what the patient is told when one of
// those landmarks cannot be seen. A landmark a rule uses but the exercise does
// not require (a hip, for a neck exercise) is a bonus check: the rule applies
// when it is in view and is skipped when it is not.

/** Head-and-shoulders side view: no hip or knee is needed to check facing. */
function neckSideMeasures(): Record<string, Record<string, unknown>> {
  return {
    // Ear -> nose direction measured from straight up. Looking straight ahead
    // reads about 100 deg (the nose sits a little below the ear); chin down
    // increases it, chin up decreases it. This measures the HEAD itself; the
    // shoulder is never used as a stand-in for head movement.
    neckAngle: {
      type: 'signed_tilt',
      pivot: '{side}_ear',
      end: 'nose',
      reference: 'up',
      facing: ['{side}_ear', 'nose'],
    },
    // Bowing or arching the whole body also tips the head, so the trunk is
    // checked whenever the hip happens to be in frame.
    _trunkLean: {
      type: 'signed_tilt',
      pivot: '{side}_hip',
      end: '{side}_shoulder',
      reference: 'up',
      facing: ['{side}_ear', 'nose'],
    },
    _shoulderWidth: { type: 'gap_x', a: 'left_shoulder', b: 'right_shoulder' },
    _neckLength: { type: 'distance', a: '{side}_ear', b: '{side}_shoulder' },
    _frontalRatio: {
      type: 'ratio',
      numerator: '_shoulderWidth',
      denominator: '_neckLength',
    },
    _facingGap: {
      type: 'confidence_gap',
      subject: ['{side}_ear', '{side}_shoulder'],
      other: ['{other}_ear', '{other}_shoulder'],
    },
  };
}

function neckSideGates(): Record<string, unknown>[] {
  return [
    {
      gate: true,
      code: 'WRONG_CAMERA_VIEW',
      angle: '_frontalRatio',
      max: 1.0,
      message:
        'Incorrect camera position - turn sideways, with your {side} shoulder pointing at the camera. Counting is paused.',
    },
    {
      gate: true,
      code: 'WRONG_SIDE_FACING',
      angle: '_facingGap',
      max: 0.2,
      message:
        'Turn around - your {side} side must face the camera for the neck. Counting is paused.',
    },
    {
      gate: true,
      code: 'TRUNK_COMPENSATION',
      angle: '_trunkLean',
      min: -15,
      max: 15,
      joint: 'trunk',
      message:
        'Keep your back upright and move only your head. Counting is paused.',
    },
  ];
}

/** Front view with hips in frame: shoulder width against torso length. */
function frontViewMeasures(): Record<string, Record<string, unknown>> {
  return {
    _shoulderWidth: { type: 'gap_x', a: 'left_shoulder', b: 'right_shoulder' },
    _torsoLength: { type: 'distance', a: 'mid_shoulder', b: 'mid_hip' },
    _frontalRatio: {
      type: 'ratio',
      numerator: '_shoulderWidth',
      denominator: '_torsoLength',
    },
  };
}

function frontViewGate(min: number, angle = '_frontalRatio'): Record<string, unknown> {
  return {
    gate: true,
    code: 'WRONG_CAMERA_VIEW',
    angle,
    min,
    message:
      'Incorrect camera position - face the camera directly with both shoulders in view. Counting is paused.',
  };
}

/**
 * Sideways lean of the trunk, positive towards the selected side. "Forward"
 * for signed_tilt is whichever way `facing` points, and here that is from the
 * other shoulder to the selected one.
 */
function sideBendMeasures(): Record<string, Record<string, unknown>> {
  return {
    sideBend: {
      type: 'signed_tilt',
      pivot: 'mid_hip',
      end: 'mid_shoulder',
      reference: 'up',
      facing: ['{other}_shoulder', '{side}_shoulder'],
    },
    // Hips should stay level: one lifting means the pelvis is tipping
    // instead of the waist bending.
    _hipWidth: { type: 'gap_x', a: 'left_hip', b: 'right_hip' },
    _hipDrop: { type: 'gap_y', a: 'left_hip', b: 'right_hip' },
    _hipLevel: { type: 'ratio', numerator: '_hipDrop', denominator: '_hipWidth' },
    ...frontViewMeasures(),
  };
}

export const EXERCISE_SEEDS: ExerciseSeed[] = [
  // =======================================================================
  // analysis/squat.py -> SquatAnalyzer
  // =======================================================================
  {
    slug: 'squat',
    name: 'Bodyweight Squat',
    description:
      'A closed-chain lower-limb exercise that loads the quadriceps, glutes and hamstrings together, commonly used to rebuild functional leg strength.',
    instructions:
      'Stand with your feet about shoulder-width apart. Lower your hips as if sitting into a chair, keeping your heels flat and your chest lifted. Pause briefly, then push through your heels to return to standing.',
    category: 'Lower Body',
    difficulty: Difficulty.MEDIUM,
    targetBodyArea: 'Knee, hip',
    // SIDE, and this is not a preference - it is the only view the movement
    // can be measured from.
    //
    // A squat is a SAGITTAL-plane movement: the knee bends forwards. The
    // thresholds below (rest 160 deg, peak 120 deg) are knee-flexion angles
    // carried over from squat.py, which analysed side-on footage.
    //
    // Face-on, the hip, knee and ankle stay almost vertically stacked in the
    // image however deep the squat is, because the knee travels TOWARDS the
    // camera and that motion is along the axis a 2-D pose estimate cannot
    // see. Measured from the front, a full squat reads about 165-178 deg - a
    // swing of roughly 10 deg, most of it inside the noise of the estimate,
    // and never anywhere near the 120 deg needed to count a repetition. A
    // patient squatting perfectly would score zero repetitions forever, which
    // is exactly what was reported.
    recommendedView: CameraView.SIDE,
    framingInstructions:
      'Stand SIDE-ON to the camera - one shoulder towards it, not your face - about 2-3 metres away, with your whole body from head to feet in frame. Keep your feet in shot the whole way down: the count pauses if your ankles leave the picture. Side-on is what lets the camera see your knee bend; facing it, the bend is hidden and nothing will count.',
    defaultSets: 3,
    defaultReps: 10,
    isActive: true,
    ruleConfig: {
      version: 2,
      requiredLandmarks: [
        'left_shoulder', 'right_shoulder',
        'left_hip', 'right_hip',
        'left_knee', 'right_knee',
        'left_ankle', 'right_ankle',
      ],
      angleDefinitions: {
        leftKnee: { type: 'joint', a: 'left_hip', b: 'left_knee', c: 'left_ankle' },
        rightKnee: { type: 'joint', a: 'right_hip', b: 'right_knee', c: 'right_ankle' },
        // AVERAGE. `min` was tried here and is worse: side-on the far leg is
        // occluded, and a single noisy frame reading it as bent drags the
        // minimum below the rest threshold and holds it there, so the cycle
        // never returns to UP and nothing is ever counted. The mean of the two
        // absorbs that noise instead of being captured by it.
        knee: { type: 'average', of: ['leftKnee', 'rightKnee'] },

        leftHip: { type: 'joint', a: 'left_shoulder', b: 'left_hip', c: 'left_knee' },
        rightHip: { type: 'joint', a: 'right_shoulder', b: 'right_hip', c: 'right_knee' },
        // Reported for the therapist. No rule tests it any more - see trunkTilt.
        hip: { type: 'average', of: ['leftHip', 'rightHip'] },

        // Trunk lean measured against GRAVITY rather than as a joint angle.
        // 0 deg is perfectly upright, 90 deg is folded horizontal.
        trunkTilt: { type: 'vertical', upper: 'mid_shoulder', lower: 'mid_hip' },
      },
      movementStateConfig: {
        primaryAngle: 'knee',
        direction: 'DECREASING',
        personalRange: { floor: 30, ceiling: 75, limit: 130, reference: 175 },
        // squat.py _detect_state used >160 standing, 70-120 down. Both are
        // widened here, because those numbers assume a clean side-on angle
        // measurement and a 2-D pose estimate consistently UNDER-reads knee
        // flexion - the far leg is occluded and the median filter trims the
        // extremes of the descent.
        //
        // Loosened after patient testing found the squat too demanding.
        // peak 140 (was 130) is a comfortable partial squat - still a clear
        // bend, not a token dip. rest 152 (was 155) means the patient does
        // not have to straighten fully between repetitions. Hysteresis 4
        // (was 8) keeps the bands from overlapping at the narrower spacing;
        // the dwell, cooldown and minimum repetition time still reject
        // jitter. A shallower dip (~145 deg) deliberately does not count.
        restAngle: 152,
        peakAngle: 140,
        hysteresisDeg: 4,
        minStateFrames: 2,
        cooldownMs: 600,
        minRepDurationMs: 800,
        maxRepDurationMs: 20000,
      },
      postureRules: [
        {
          // squat.py: not (70 <= knee <= 120) while down -> "Adjust squat depth".
          // The upper bound is already the peak threshold, so what remains to
          // detect is going too deep.
          code: 'EXCESSIVE_DEPTH',
          angle: 'knee',
          when: 'at_peak',
          min: 70,
          joint: 'knee',
        },
        {
          // "Keep your back straight", but measured against gravity.
          //
          // This used to test the shoulder-hip-knee JOINT angle against a
          // minimum of 150 deg, carried over from squat.py. That is impossible
          // to satisfy while squatting: the hip is a hinge, and closing it is
          // how the movement happens. Standing reads about 175 deg, a squat to
          // parallel reads about 90 deg even with a perfectly vertical back -
          // so the rule fired on every correct repetition and told the patient
          // to straighten up while they were doing exactly the right thing.
          //
          // What "leaning too far forward" actually means is the TRUNK tipping
          // away from vertical, which is independent of how deep the hip is
          // folded. 55 deg is deliberately generous: a bodyweight squat
          // normally leans 20-45 deg, so this flags only a genuine fold.
          code: 'TRUNK_LEAN',
          angle: 'trunkTilt',
          when: 'always',
          max: 55,
          joint: 'hip',
        },
        // The knee-alignment (valgus) check from squat.py is deliberately NOT
        // here any more. It compared knee separation against ankle separation,
        // and both are FRONTAL-plane measurements: side-on the two knees sit
        // one behind the other, so the widths collapse towards zero and the
        // ratio becomes meaningless - noise divided by noise, firing at random
        // and marking down repetitions that were performed correctly.
        //
        // It cannot be salvaged from this camera angle. Detecting knee valgus
        // properly needs a face-on view, which is the one the depth
        // measurement cannot use - so it belongs to a separate front-facing
        // assessment, not to this exercise.
      ],
      minVisibility: 0.5,
      repCorrectnessThreshold: 70,
    },
  },

  // =======================================================================
  // analysis/bicep_curl.py -> BicepCurlAnalyzer
  // =======================================================================
  {
    slug: 'bicep-curl',
    name: 'Bicep Curl',
    description:
      'An isolated elbow-flexion exercise for rebuilding upper-arm strength and control after immobilisation.',
    instructions:
      'Stand tall with your arm hanging straight down and your upper arm still against your side. Bend your elbow to bring your hand up towards your shoulder, then lower it under control until your arm is straight again. One arm at a time is fine.',
    category: 'Upper Body',
    difficulty: Difficulty.EASY,
    targetBodyArea: 'Elbow, upper arm',
    recommendedView: CameraView.FRONT,
    framingInstructions:
      'Stand facing the camera, about 2 metres away, with your shoulder, elbow, wrist AND hip all in frame. Straighten your arm fully at the bottom of every repetition - the counter needs to see the arm reach full extension before it will count the next one.',
    defaultSets: 3,
    defaultReps: 12,
    isActive: true,
    ruleConfig: {
      version: 2,
      requiredLandmarks: [
        'left_shoulder', 'right_shoulder',
        'left_elbow', 'right_elbow',
        'left_wrist', 'right_wrist',
      ],
      angleDefinitions: {
        leftElbow: { type: 'joint', a: 'left_shoulder', b: 'left_elbow', c: 'left_wrist' },
        rightElbow: { type: 'joint', a: 'right_shoulder', b: 'right_elbow', c: 'right_wrist' },
        // MIN, not the prototype's average. A curl is usually performed one
        // arm at a time; averaging a curled arm with a resting one produces a
        // value that never reaches the peak threshold. See the header note.
        elbow: { type: 'min', of: ['leftElbow', 'rightElbow'] },

        // bicep_curl.py: abs(elbow.x - shoulder.x) > 40 -> "Keep elbow fixed".
        leftDrift: { type: 'gap_x', a: 'left_elbow', b: 'left_shoulder' },
        rightDrift: { type: 'gap_x', a: 'right_elbow', b: 'right_shoulder' },
        elbowDrift: { type: 'max', of: ['leftDrift', 'rightDrift'] },
      },
      movementStateConfig: {
        primaryAngle: 'elbow',
        direction: 'DECREASING',
        personalRange: { floor: 45, ceiling: 115, limit: 165, reference: 175 },
        // bicep_curl.py _detect_state: >150 open, <60 curl.
        restAngle: 150,
        peakAngle: 60,
        hysteresisDeg: 10,
        minStateFrames: 2,
        cooldownMs: 500,
        minRepDurationMs: 700,
        maxRepDurationMs: 15000,
      },
      postureRules: [
        {
          // bicep_curl.py: elbow_angle > 120 while curled -> "Move through full range".
          code: 'INCOMPLETE_ROM',
          angle: 'elbow',
          when: 'at_peak',
          max: 120,
          joint: 'elbow',
        },
        {
          // bicep_curl.py: elbow_drift > 40 -> "Keep elbow fixed".
          code: 'ELBOW_DRIFT',
          angle: 'elbowDrift',
          when: 'always',
          max: 40,
          joint: 'elbow',
        },
      ],
      minVisibility: 0.5,
      repCorrectnessThreshold: 70,
    },
  },

  // =======================================================================
  // analysis/shoulder_abduction.py -> ShoulderAbductionAnalyzer
  // =======================================================================
  {
    slug: 'shoulder-abduction',
    name: 'Shoulder Abduction',
    description:
      'Lifting the arm sideways away from the body, used to restore shoulder range of motion and deltoid control after injury or immobilisation.',
    instructions:
      'Stand tall with your arms at your sides. Raise your arm out sideways until it is roughly level with your shoulder, keeping your elbow straight and your body still. Lower it slowly back to your side.',
    category: 'Upper Body',
    difficulty: Difficulty.EASY,
    targetBodyArea: 'Shoulder',
    recommendedView: CameraView.FRONT,
    framingInstructions:
      'Stand facing the camera, 2-3 metres away, with both shoulders, both elbows and both hips in frame. Keep your torso upright and still - leaning to the other side to lift higher is what the posture rules look for.',
    defaultSets: 3,
    defaultReps: 12,
    isActive: true,
    ruleConfig: {
      version: 1,
      requiredLandmarks: [
        'left_hip', 'right_hip',
        'left_shoulder', 'right_shoulder',
        'left_elbow', 'right_elbow',
      ],
      angleDefinitions: {
        leftShoulder: { type: 'joint', a: 'left_hip', b: 'left_shoulder', c: 'left_elbow' },
        rightShoulder: { type: 'joint', a: 'right_hip', b: 'right_shoulder', c: 'right_elbow' },
        // MAX: the raised arm drives the movement. This angle INCREASES, so
        // max is the single-limb equivalent of min on a curl.
        shoulder: { type: 'max', of: ['leftShoulder', 'rightShoulder'] },

        // shoulder_abduction.py: hip_tilt > 25 or shoulder_tilt > 20
        //   -> "Maintain posture".
        shoulderTilt: { type: 'gap_y', a: 'left_shoulder', b: 'right_shoulder' },
        hipTilt: { type: 'gap_y', a: 'left_hip', b: 'right_hip' },
      },
      movementStateConfig: {
        primaryAngle: 'shoulder',
        direction: 'INCREASING',
        personalRange: { floor: 45, ceiling: 90, limit: 180, reference: 0 },
        // shoulder_abduction.py _detect_state: <30 down, >90 raised.
        restAngle: 30,
        peakAngle: 90,
        hysteresisDeg: 8,
        minStateFrames: 2,
        cooldownMs: 500,
        minRepDurationMs: 700,
        maxRepDurationMs: 15000,
      },
      postureRules: [
        {
          // shoulder_abduction.py: shoulder < 80 while raised -> "Raise arm properly".
          code: 'INCOMPLETE_ROM',
          angle: 'shoulder',
          when: 'at_peak',
          min: 80,
          joint: 'shoulder',
        },
        {
          code: 'SHOULDER_HITCH',
          angle: 'shoulderTilt',
          when: 'always',
          max: 20,
          joint: 'shoulder',
        },
        {
          code: 'TRUNK_COMPENSATION',
          angle: 'hipTilt',
          when: 'always',
          max: 25,
          joint: 'hip',
        },
      ],
      minVisibility: 0.5,
      repCorrectnessThreshold: 70,
    },
  },

  // =======================================================================
  // analysis/straight_leg_raise.py -> StraightLegRaiseAnalyzer
  // =======================================================================
  {
    slug: 'straight-leg-raise',
    name: 'Straight Leg Raise',
    description:
      'Lifting the whole leg with the knee locked straight, a standard early-stage quadriceps exercise after knee surgery.',
    instructions:
      'Lie on your back with one leg bent and the other straight. Tighten the thigh muscle of the straight leg, then lift it slowly until it is roughly level with the bent knee. Hold briefly and lower it under control. Keep the knee locked straight throughout.',
    category: 'Lower Body',
    difficulty: Difficulty.EASY,
    targetBodyArea: 'Knee, hip',
    recommendedView: CameraView.SIDE,
    framingInstructions:
      'Lie side-on to the camera with the whole body in frame from shoulder to ankle - place the camera on the floor or a low chair 2-3 metres away. The working leg must be the one nearer the camera.',
    defaultSets: 3,
    defaultReps: 10,
    isActive: true,
    ruleConfig: {
      version: 1,
      requiredLandmarks: [
        'left_shoulder', 'right_shoulder',
        'left_hip', 'right_hip',
        'left_knee', 'right_knee',
        'left_ankle', 'right_ankle',
      ],
      angleDefinitions: {
        // Shoulder-hip-ANKLE, not knee. A bent resting leg keeps its foot on
        // the floor, so this reads ~180 for it throughout; only the leg that
        // is really off the floor drops below. That is what lets either leg be
        // used without the patient choosing a side.
        leftLeg: { type: 'joint', a: 'left_shoulder', b: 'left_hip', c: 'left_ankle' },
        rightLeg: { type: 'joint', a: 'right_shoulder', b: 'right_hip', c: 'right_ankle' },
        // MIN: the raised leg drives the movement, 180 flat to ~135 raised.
        hip: { type: 'min', of: ['leftLeg', 'rightLeg'] },

        leftKnee: { type: 'joint', a: 'left_hip', b: 'left_knee', c: 'left_ankle' },
        rightKnee: { type: 'joint', a: 'right_hip', b: 'right_knee', c: 'right_ankle' },
        // The knee of the leg being LIFTED. A leg is only judged once it is
        // off the floor: until then its own ~180 above wins the max, so the
        // resting leg is never corrected for the bend it was told to have.
        _leftLifted: { type: 'max', of: ['leftKnee', 'leftLeg'] },
        _rightLifted: { type: 'max', of: ['rightKnee', 'rightLeg'] },
        knee: { type: 'min', of: ['_leftLifted', '_rightLifted'] },

        // 90 = lying flat. Sitting up closes the same angle as lifting a leg.
        trunkLean: { type: 'vertical', upper: 'mid_shoulder', lower: 'mid_hip' },
      },
      movementStateConfig: {
        primaryAngle: 'hip',
        direction: 'DECREASING',
        // The ceiling is the instruction itself: level with the bent knee.
        personalRange: { floor: 25, ceiling: 45, limit: 100, neutral: [155, 180] },
        restAngle: 168,
        peakAngle: 145,
        hysteresisDeg: 6,
        minStateFrames: 2,
        cooldownMs: 600,
        minRepDurationMs: 900,
        maxRepDurationMs: 20000,
        cues: {
          IDLE: 'Lie on your back with one leg bent and the other straight.',
          UP: 'Keep your knee straight and slowly lift the straight leg.',
          GOING_DOWN: 'Keep lifting, knee straight.',
          DOWN: 'Movement completed - now lower your leg slowly.',
          GOING_UP: 'Lower your leg all the way down, under control.',
          REP: 'Repetition complete.',
        },
      },
      postureRules: [
        {
          gate: true,
          code: 'TRUNK_LEAN',
          angle: 'trunkLean',
          min: 65,
          joint: 'trunk',
          message:
            'Lie flat on your back, side-on to the camera. Counting is paused.',
        },
        {
          // 155 = 180 minus the 25-degree floor above: any bent-knee lift high
          // enough to count is therefore paused before it can.
          gate: true,
          code: 'KNEE_FLEXED',
          angle: 'knee',
          min: 155,
          joint: 'knee',
          message:
            'Straighten the knee of the leg you are lifting. Counting is paused.',
        },
        {
          // straight_leg_raise.py: knee_angle < 160 -> "Keep knee straight".
          code: 'KNEE_FLEXED',
          angle: 'knee',
          when: 'always',
          min: 160,
          joint: 'knee',
        },
        {
          code: 'INCOMPLETE_ROM',
          angle: 'hip',
          when: 'at_peak',
          max: 140,
          joint: 'hip',
        },
      ],
      minVisibility: 0.5,
      repCorrectnessThreshold: 70,
    },
  },

  // =======================================================================
  // analysis/posture.py -> PostureAnalyzer
  // =======================================================================
  {
    slug: 'static-posture',
    name: 'Postural Correction',
    description:
      'A standing postural drill. Rather than counting repetitions, it measures how long you can hold a tall, level, correctly aligned stance: shoulder level, hip level and spine alignment are assessed continuously and corrected as you go.',
    instructions:
      'Stand facing the camera with your feet level and hold a tall stance: lengthen through the spine, level your shoulders and keep your hips even. Follow the on-screen guidance to correct your alignment. The timer runs only while your posture is correct, and the session finishes on its own once you have held it long enough in total - you do not have to hold it all in one go.',
    category: 'Posture',
    difficulty: Difficulty.EASY,
    targetBodyArea: 'Spine, shoulders, hips',
    recommendedView: CameraView.FRONT,
    framingInstructions:
      'Stand facing the camera, 2-3 metres away, with both shoulders, both hips and both knees in frame. Stand square to the camera - a rotated torso reads as uneven shoulders.',
    // Sets and reps are meaningless here and are never shown for a HOLD
    // exercise; they exist only because the assignment columns are NOT NULL.
    defaultSets: 1,
    defaultReps: 1,
    goalType: ExerciseGoalType.HOLD,
    // PROTOTYPE DEFAULT requiring physiotherapist review, exactly like every
    // angle threshold in this file.
    defaultHoldSeconds: 60,
    isActive: true,
    ruleConfig: {
      // v2: the invented repetition cycle removed, SPINE_ALIGNMENT moved to
      // `always`. Sessions judged under v1 keep their recorded version, so
      // their reports still describe what actually happened.
      version: 2,
      requiredLandmarks: [
        'left_shoulder', 'right_shoulder',
        'left_hip', 'right_hip',
        'left_knee', 'right_knee',
      ],
      angleDefinitions: {
        // posture.py _spine_angle: angle at the hip midpoint between the
        // shoulder midpoint and the knee. 180 degrees is perfectly upright.
        spine: { type: 'joint', a: 'mid_shoulder', b: 'mid_hip', c: 'mid_knee' },
        // posture.py: abs(left.y - right.y) for shoulders and hips.
        shoulderAlignment: { type: 'gap_y', a: 'left_shoulder', b: 'right_shoulder' },
        hipAlignment: { type: 'gap_y', a: 'left_hip', b: 'right_hip' },
      },
      // NO movementStateConfig. The prototype's PostureAnalyzer counts no
      // repetitions - it scores every frame as correct or incorrect and
      // nothing else - and neither does this.
      //
      // An earlier version of this seed invented a "correction cycle" here:
      // slouch below 150 degrees, straighten past 170, call that one rep. It
      // produced a number, but the number was perverse - the only way to score
      // a second repetition was to first undo the first one, and a patient who
      // simply stood correctly for two minutes scored zero. The goal is now
      // seconds held in correct alignment (goalType HOLD), which is what the
      // exercise is actually for.
      postureRules: [
        {
          // posture.py SHOULDER_THRESHOLD = 20.0
          code: 'SHOULDER_ALIGNMENT',
          angle: 'shoulderAlignment',
          when: 'always',
          max: 20,
          joint: 'shoulder',
        },
        {
          // posture.py HIP_THRESHOLD = 20.0
          code: 'HIP_ALIGNMENT',
          angle: 'hipAlignment',
          when: 'always',
          max: 20,
          joint: 'hip',
        },
        {
          // posture.py SPINE_THRESHOLD = 15.0, applied as abs(180 - spine).
          // A joint angle cannot exceed 180, so the deviation only ever falls
          // below - which makes this a simple lower bound at 165.
          //
          // `always`, not `at_peak`: with no movement cycle there is no peak,
          // and this is the rule that tells the patient to straighten up. It
          // is the exercise's primary piece of guidance, so it has to be
          // evaluated on every frame.
          code: 'SPINE_ALIGNMENT',
          angle: 'spine',
          when: 'always',
          min: 165,
          joint: 'spine',
        },
      ],
      minVisibility: 0.5,
      repCorrectnessThreshold: 70,
    },
  },
  // =======================================================================
  // SIDE-SPECIFIC EXERCISES
  //
  // Unlike the five above, these are not ported from a prototype analyzer:
  // they were added later and their thresholds are PROTOTYPE DEMONSTRATION
  // VALUES chosen from typical range-of-motion figures and the limits of a
  // 2-D camera. Like everything in this file they require review by a
  // qualified physiotherapist before any clinical use.
  //
  // Each one counts repetitions with the same MovementMachine as the rest:
  // a rest band, a peak band, hysteresis, a minimum dwell, a cooldown and
  // minimum/maximum repetition durations - so jitter around a threshold, a
  // half movement or a posture adjustment cannot be counted.
  // =======================================================================

  // -----------------------------------------------------------------------
  // Trunk Flexion - side view
  // -----------------------------------------------------------------------
  {
    slug: 'trunk-flexion',
    name: 'Trunk Flexion',
    description:
      'A standing forward bend from the hips, used to restore lower-back and hamstring mobility and controlled movement of the trunk.',
    instructions:
      'Stand tall with your feet hip-width apart and your knees straight but not locked. Slowly bend forward from your hips, letting your upper body tip towards the floor as far as is comfortable. Pause, then return to standing tall. Move slowly and do not bounce.',
    category: 'Spine',
    difficulty: Difficulty.EASY,
    targetBodyArea: 'Lower back, trunk, hips',
    // A forward bend is a sagittal-plane movement: from the front the trunk
    // tips TOWARDS the camera, which a 2-D estimate cannot see.
    recommendedView: CameraView.SIDE,
    framingInstructions:
      'Stand SIDE-ON to the camera, about 2-3 metres away, with your whole body from head to feet in frame. The side you select is the side that faces the camera - stand with that shoulder pointing at the lens. Counting pauses if you face the camera or turn the other way.',
    defaultSets: 2,
    defaultReps: 10,
    // The bend itself is symmetrical; the side chosen is the one nearer the
    // camera, whose shoulder, hip and knee the analysis reads.
    sideMode: ExerciseSideMode.FACING,
    isActive: true,
    ruleConfig: {
      version: 1,
      requiredLandmarks: [
        'nose',
        '{side}_shoulder', '{side}_hip', '{side}_knee', '{side}_ankle',
      ],
      angleDefinitions: {
        // Trunk angle measured from upright: 0 deg standing tall, positive
        // as the shoulders travel FORWARD of the hips, negative for a lean
        // backwards. Forward is read from the body itself (shoulder -> nose),
        // so it works whichever way the patient faces.
        trunkFlexion: {
          type: 'signed_tilt',
          pivot: '{side}_hip',
          end: '{side}_shoulder',
          reference: 'up',
          facing: ['{side}_shoulder', 'nose'],
          positive: 'forward',
        },
        knee: { type: 'joint', a: '{side}_hip', b: '{side}_knee', c: '{side}_ankle' },
        ...sideViewMeasures(),
      },
      movementStateConfig: {
        primaryAngle: 'trunkFlexion',
        direction: 'INCREASING',
        personalRange: { floor: 25, ceiling: 70, limit: 120, reference: 0 },
        // Below 15 deg is standing; past 45 deg is a clear forward bend.
        // Posture adjustments and small sways stay inside the rest band
        // (plus 6 deg hysteresis) and are never counted.
        restAngle: 15,
        peakAngle: 45,
        hysteresisDeg: 6,
        minStateFrames: 3,
        cooldownMs: 800,
        minRepDurationMs: 1200,
        maxRepDurationMs: 20000,
        cues: {
          IDLE: 'Stand tall, {side} side towards the camera, to begin.',
          UP: 'Slowly bend forward from your hips.',
          GOING_DOWN: 'Keep bending forward - move further.',
          DOWN: 'Movement completed - now slowly return to standing.',
          GOING_UP: 'Return to the upright starting position.',
          REP: 'Repetition complete - stand tall before the next one.',
        },
      },
      postureRules: [
        {
          code: 'INCOMPLETE_ROM',
          angle: 'trunkFlexion',
          when: 'at_peak',
          min: 50,
          joint: 'trunk',
          message: 'Move further - bend a little more forward from your hips.',
        },
        {
          code: 'KNEE_FLEXED',
          angle: 'knee',
          when: 'always',
          min: 150,
          joint: 'knee',
          message:
            'Keep your knees almost straight - bend from your hips, not your knees.',
        },
        {
          code: 'TRUNK_LEAN',
          angle: 'trunkFlexion',
          when: 'always',
          min: -15,
          joint: 'trunk',
          message: 'Avoid leaning backwards - return only as far as upright.',
        },
        ...sideViewGates('forward bend'),
      ],
      minVisibility: 0.5,
      repCorrectnessThreshold: 70,
    },
  },

  // -----------------------------------------------------------------------
  // Side Bend (Neck Lateral Flexion) - front view
  // -----------------------------------------------------------------------
  {
    slug: 'neck-side-bend',
    name: 'Side Bend (Neck Lateral Flexion)',
    description:
      'Tilting the head sideways, ear towards shoulder, to restore neck mobility and ease stiffness in the side of the neck.',
    instructions:
      'Stand or sit tall facing forward with your shoulders relaxed. Slowly tilt your head so your ear moves towards your shoulder on the side you selected, keeping your face pointing forward and your shoulders still. Pause, then bring your head back to the centre. Do not lift your shoulder to meet your ear.',
    category: 'Neck',
    difficulty: Difficulty.EASY,
    targetBodyArea: 'Neck',
    // Lateral flexion happens in the frontal plane, so it is only visible
    // face-on.
    recommendedView: CameraView.FRONT,
    framingInstructions:
      'FACE the camera, about 1.5-2 metres away, with your head, both shoulders and your hips in frame. Keep your face and both eyes clearly visible - no hat or hair over the eyes. Stand square to the camera; counting pauses if you turn side-on.',
    defaultSets: 2,
    defaultReps: 10,
    // Each session bends in ONE direction. Left and right are separate
    // sessions, so each direction keeps its own count and report.
    sideMode: ExerciseSideMode.DIRECTION,
    isActive: true,
    ruleConfig: {
      version: 1,
      requiredLandmarks: [
        'nose', 'left_eye', 'right_eye',
        'left_shoulder', 'right_shoulder',
        'left_hip', 'right_hip',
      ],
      angleDefinitions: {
        // Head tilt measured as the eye line against the SHOULDER line, not
        // against the horizontal. Leaning the whole body tilts both lines
        // together and cancels out, so only movement of the head on the
        // shoulders - the neck - is measured. Positive = towards the
        // selected side; negative = bending the other way.
        neckTilt: {
          type: 'line_tilt',
          a: 'right_eye',
          b: 'left_eye',
          refA: 'right_shoulder',
          refB: 'left_shoulder',
          towards: '{side}',
        },
        // Whole-body lean, for the "you are moving your torso" check.
        trunkTilt: { type: 'vertical', upper: 'mid_shoulder', lower: 'mid_hip' },

        _shoulderWidth: { type: 'gap_x', a: 'left_shoulder', b: 'right_shoulder' },
        _torsoLength: { type: 'distance', a: 'mid_shoulder', b: 'mid_hip' },
        _frontalRatio: {
          type: 'ratio',
          numerator: '_shoulderWidth',
          denominator: '_torsoLength',
        },
        // Shoulder elevation, as a fraction of shoulder width so it does not
        // depend on distance from the camera.
        _shoulderDrop: { type: 'gap_y', a: 'left_shoulder', b: 'right_shoulder' },
        _shoulderLevel: {
          type: 'ratio',
          numerator: '_shoulderDrop',
          denominator: '_shoulderWidth',
        },
      },
      movementStateConfig: {
        primaryAngle: 'neckTilt',
        direction: 'INCREASING',
        personalRange: { floor: 8, ceiling: 35, limit: 70, neutral: [-12, 12] },
        // Normal lateral flexion is roughly 35-45 deg, but on camera the
        // eye-line tilt reads lower than the true neck angle, and 25 deg
        // in practice demanded ear-to-shoulder. 15 deg is a clear tilt most
        // people can reach comfortably. Below 5 deg counts as upright.
        //
        // 3 deg hysteresis keeps the rest and peak bands apart at this
        // narrower spacing (return band 5..12 deg), with the same two-frame
        // dwell most exercises use. A fast return that skips that band
        // still counts (see MovementMachine._transition). Head wobble at
        // rest stays inside the rest band, and the 1 s minimum repetition
        // still rejects twitches.
        restAngle: 5,
        peakAngle: 15,
        hysteresisDeg: 3,
        minStateFrames: 2,
        cooldownMs: 700,
        minRepDurationMs: 1000,
        maxRepDurationMs: 15000,
        cues: {
          IDLE: 'Face the camera with your head upright to begin.',
          UP: 'Slowly tilt your {side} ear towards your {side} shoulder.',
          GOING_DOWN: 'Keep tilting - move further, ear towards shoulder.',
          DOWN: 'Movement completed - now bring your head back to the centre.',
          GOING_UP: 'Return your head to upright.',
          REP: 'Repetition complete - head upright before the next one.',
        },
      },
      postureRules: [
        {
          code: 'INCOMPLETE_ROM',
          angle: 'neckTilt',
          when: 'at_peak',
          min: 17,
          joint: 'neck',
          message:
            'Move further - bring your {side} ear a little closer to your shoulder.',
        },
        {
          code: 'WRONG_SIDE_MOVEMENT',
          relative: true,
          angle: 'neckTilt',
          when: 'always',
          min: -10,
          joint: 'neck',
          message:
            'Movement detected on the wrong side - you are tilting towards your {other} shoulder. This session is for the {side} side.',
        },
        {
          code: 'SHOULDER_HITCH',
          angle: '_shoulderLevel',
          when: 'always',
          max: 0.15,
          joint: 'shoulder',
          message:
            "Keep your shoulders relaxed and level - don't lift a shoulder towards your ear.",
        },
        {
          code: 'TRUNK_COMPENSATION',
          angle: 'trunkTilt',
          when: 'always',
          max: 8,
          joint: 'trunk',
          message:
            'Keep your torso upright and still - bend only your neck, not your whole body.',
        },
        {
          gate: true,
          code: 'WRONG_CAMERA_VIEW',
          // Measured 0.63 for a person facing the camera on a real photo
          // through YOLOv8n. 0.5 tolerates a turn of roughly 35 degrees
          // before pausing.
          angle: '_frontalRatio',
          min: 0.5,
          message:
            'Incorrect camera position - face the camera directly with both shoulders in view. Counting is paused.',
        },
      ],
      minVisibility: 0.5,
      repCorrectnessThreshold: 70,
    },
  },

  // -----------------------------------------------------------------------
  // Knee Extension (seated) - side view
  // -----------------------------------------------------------------------
  {
    slug: 'knee-extension',
    name: 'Knee Extension',
    description:
      'A seated quadriceps exercise: straightening the knee from a bent position to rebuild thigh strength and full knee extension.',
    instructions:
      'Sit upright on a firm chair with your back supported and both feet on the floor. Slowly straighten the knee of the leg you selected, lifting your foot until the leg is straight out in front of you. Hold for a moment, then lower the foot back down under control. Keep your thigh resting on the chair throughout.',
    category: 'Lower Body',
    difficulty: Difficulty.EASY,
    targetBodyArea: 'Knee, quadriceps',
    recommendedView: CameraView.SIDE,
    framingInstructions:
      'Sit SIDE-ON to the camera, about 2 metres away, with the leg you are exercising nearer the camera. Your shoulder, hip, knee and ankle on that side must all be in frame - place the camera at about knee-to-hip height. Counting pauses if you face the camera or the other leg is nearer.',
    defaultSets: 3,
    defaultReps: 10,
    sideMode: ExerciseSideMode.LIMB,
    isActive: true,
    ruleConfig: {
      version: 1,
      requiredLandmarks: [
        '{side}_shoulder', '{side}_hip', '{side}_knee', '{side}_ankle',
      ],
      angleDefinitions: {
        // Only the selected leg drives the count - no min/max/average across
        // both legs, so the resting leg cannot affect it.
        knee: { type: 'joint', a: '{side}_hip', b: '{side}_knee', c: '{side}_ankle' },
        // Seated, the thigh is near horizontal (~90 deg from vertical). A
        // thigh lifting off the chair (hip hitching to help) reads higher.
        thighTilt: { type: 'vertical', upper: '{side}_hip', lower: '{side}_knee' },
        trunkLean: { type: 'vertical', upper: '{side}_shoulder', lower: '{side}_hip' },
        _otherKnee: {
          type: 'joint',
          a: '{other}_hip',
          b: '{other}_knee',
          c: '{other}_ankle',
        },
        ...sideViewMeasures(),
      },
      movementStateConfig: {
        primaryAngle: 'knee',
        direction: 'INCREASING',
        personalRange: { floor: 32, ceiling: 75, limit: 95, reference: 90 },
        // Seated rest is ~90 deg; below 110 counts as bent. Past 155 is a
        // clear extension.
        restAngle: 110,
        peakAngle: 155,
        hysteresisDeg: 8,
        minStateFrames: 2,
        cooldownMs: 600,
        minRepDurationMs: 900,
        maxRepDurationMs: 20000,
        cues: {
          IDLE: 'Sit upright with your {side} knee bent to begin.',
          UP: 'Straighten your {side} knee - lift your foot forward.',
          GOING_DOWN: 'Keep straightening - extend your knee fully.',
          DOWN: 'Movement completed - now lower your foot back down slowly.',
          GOING_UP: 'Return to the starting position, knee bent.',
          REP: 'Repetition complete.',
        },
      },
      postureRules: [
        {
          code: 'INCOMPLETE_ROM',
          angle: 'knee',
          when: 'at_peak',
          min: 165,
          joint: 'knee',
          message: 'Extend your knee fully - straighten your {side} leg a little more.',
        },
        {
          code: 'EXCESSIVE_MOVEMENT',
          angle: 'thighTilt',
          when: 'always',
          max: 115,
          joint: 'hip',
          message:
            'Keep your thigh resting on the chair - lift only your lower leg.',
        },
        {
          code: 'TRUNK_LEAN',
          angle: 'trunkLean',
          when: 'always',
          max: 25,
          joint: 'trunk',
          message: "Keep your torso upright - don't lean back to lift the leg.",
        },
        {
          code: 'WRONG_SIDE_MOVEMENT',
          angle: '_otherKnee',
          when: 'always',
          max: 150,
          joint: 'knee',
          message:
            'Movement detected on the wrong side - your {other} leg is straightening. This session is for your {side} leg.',
        },
        ...sideViewGates('{side} leg'),
      ],
      minVisibility: 0.5,
      repCorrectnessThreshold: 70,
    },
  },

  // -----------------------------------------------------------------------
  // Standing Hip Extension (Glute Kickback) - side view
  // -----------------------------------------------------------------------
  {
    slug: 'standing-hip-extension',
    name: 'Standing Hip Extension (Glute Kickback)',
    description:
      'Moving the leg straight back from the hip while standing, to strengthen the gluteal muscles and restore hip extension.',
    instructions:
      'Stand tall holding the back of a chair or a wall for balance. Keeping your body upright and your knee fairly straight, move the leg you selected straight back behind you, squeezing your buttock. Pause, then bring the leg back under you. Do not lean forward or arch your back to get the leg higher.',
    category: 'Lower Body',
    difficulty: Difficulty.MEDIUM,
    targetBodyArea: 'Hip, glutes',
    recommendedView: CameraView.SIDE,
    framingInstructions:
      'Stand SIDE-ON to the camera, about 2-3 metres away, with your whole body from head to feet in frame and the leg you are exercising nearer the camera. A chair for support may be in front of you. Counting pauses if you face the camera or the other leg is nearer.',
    defaultSets: 3,
    defaultReps: 10,
    sideMode: ExerciseSideMode.LIMB,
    isActive: true,
    ruleConfig: {
      version: 1,
      requiredLandmarks: [
        'nose',
        '{side}_shoulder', '{side}_hip', '{side}_knee', '{side}_ankle',
      ],
      angleDefinitions: {
        // Hip extension measured as the THIGH against the line of the TRUNK
        // (shoulder -> hip, continued downward), positive when the knee goes
        // BEHIND the body. Measuring against the trunk rather than gravity
        // means leaning forward cannot fake extension, and measuring the
        // thigh (hip -> knee) means bending the knee cannot either.
        hipExtension: {
          type: 'signed_tilt',
          pivot: '{side}_hip',
          end: '{side}_knee',
          reference: ['{side}_shoulder', '{side}_hip'],
          facing: ['{side}_shoulder', 'nose'],
          positive: 'backward',
        },
        knee: { type: 'joint', a: '{side}_hip', b: '{side}_knee', c: '{side}_ankle' },
        trunkLean: { type: 'vertical', upper: '{side}_shoulder', lower: '{side}_hip' },
        _otherHipExtension: {
          type: 'signed_tilt',
          pivot: '{other}_hip',
          end: '{other}_knee',
          reference: ['{other}_shoulder', '{other}_hip'],
          facing: ['{other}_shoulder', 'nose'],
          positive: 'backward',
        },
        // Balance: how far the shoulders drift from over the standing foot,
        // relative to torso length.
        _balanceOffset: { type: 'gap_x', a: '{side}_shoulder', b: '{other}_ankle' },
        _balanceRatio: {
          type: 'ratio',
          numerator: '_balanceOffset',
          denominator: '_torsoLength',
        },
        ...sideViewMeasures(),
      },
      movementStateConfig: {
        primaryAngle: 'hipExtension',
        direction: 'INCREASING',
        personalRange: { floor: 8, ceiling: 20, limit: 50, neutral: [-12, 12] },
        // True hip extension is only about 10-20 deg, so the bands are
        // narrow: under 6 deg is standing, past 18 deg is a kickback. The
        // 5-frame median filter, 3-frame dwell and 3 deg hysteresis are what
        // keep balance adjustments from being counted.
        restAngle: 6,
        peakAngle: 18,
        hysteresisDeg: 3,
        minStateFrames: 3,
        cooldownMs: 700,
        minRepDurationMs: 900,
        maxRepDurationMs: 15000,
        cues: {
          IDLE: 'Stand tall, holding support, {side} side towards the camera.',
          UP: 'Move your {side} leg straight back, squeezing your glutes.',
          GOING_DOWN: 'Keep extending your hip - move further back.',
          DOWN: 'Movement completed - now bring your leg back under you slowly.',
          GOING_UP: 'Return to the starting position, feet together.',
          REP: 'Repetition complete.',
        },
      },
      postureRules: [
        {
          code: 'INCOMPLETE_ROM',
          angle: 'hipExtension',
          when: 'at_peak',
          min: 20,
          joint: 'hip',
          message: 'Move further - take your leg a little further back.',
        },
        {
          code: 'TRUNK_LEAN',
          angle: 'trunkLean',
          when: 'always',
          max: 20,
          joint: 'trunk',
          message:
            'Keep your torso upright - avoid leaning forward as your leg goes back.',
        },
        {
          code: 'KNEE_FLEXED',
          angle: 'knee',
          when: 'always',
          min: 130,
          joint: 'knee',
          message:
            'Keep your {side} knee fairly straight - move from the hip, not the knee.',
        },
        {
          code: 'LOSS_OF_BALANCE',
          angle: '_balanceRatio',
          when: 'always',
          max: 0.6,
          joint: 'hip',
          message:
            'Maintain balance - keep your shoulders over your standing foot and hold your support.',
        },
        {
          code: 'WRONG_SIDE_MOVEMENT',
          angle: '_otherHipExtension',
          when: 'always',
          max: 15,
          joint: 'hip',
          message:
            'Movement detected on the wrong side - your {other} leg is moving back. This session is for your {side} leg.',
        },
        ...sideViewGates('{side} leg'),
      ],
      minVisibility: 0.5,
      repCorrectnessThreshold: 70,
    },
  },

  // -----------------------------------------------------------------------
  // Elbow Extension - side view
  // -----------------------------------------------------------------------
  {
    slug: 'elbow-extension',
    name: 'Elbow Extension',
    description:
      'Straightening the elbow from a bent position with the upper arm held still, to restore full elbow extension and triceps control.',
    instructions:
      'Stand tall with your upper arm close to your side and your elbow bent so your hand is in front of you at about waist height or higher. Keeping your upper arm still, straighten your elbow fully so your arm points down. Pause, then bend the elbow back to the start. Move only the forearm.',
    category: 'Upper Body',
    difficulty: Difficulty.EASY,
    targetBodyArea: 'Elbow, triceps',
    recommendedView: CameraView.SIDE,
    framingInstructions:
      'Stand SIDE-ON to the camera, about 2 metres away, with the arm you are exercising nearer the camera. Your shoulder, elbow, wrist and hip on that side must be in frame. Start with the elbow bent - counting begins once the camera sees the bent starting position. Counting pauses if you face the camera or the other arm is nearer.',
    defaultSets: 3,
    defaultReps: 12,
    sideMode: ExerciseSideMode.LIMB,
    isActive: true,
    ruleConfig: {
      version: 1,
      requiredLandmarks: [
        '{side}_shoulder', '{side}_elbow', '{side}_wrist', '{side}_hip',
      ],
      angleDefinitions: {
        elbow: {
          type: 'joint',
          a: '{side}_shoulder',
          b: '{side}_elbow',
          c: '{side}_wrist',
        },
        // Upper arm against gravity: 0 deg hanging at the side. Swinging it
        // forward or back to help is the "excessive shoulder movement" fault.
        upperArmTilt: {
          type: 'vertical',
          upper: '{side}_shoulder',
          lower: '{side}_elbow',
        },
        trunkLean: { type: 'vertical', upper: '{side}_shoulder', lower: '{side}_hip' },
        _otherElbow: {
          type: 'joint',
          a: '{other}_shoulder',
          b: '{other}_elbow',
          c: '{other}_wrist',
        },
        ...sideViewMeasures(),
      },
      movementStateConfig: {
        primaryAngle: 'elbow',
        direction: 'INCREASING',
        personalRange: { floor: 20, ceiling: 75, limit: 95, reference: 90 },
        // Bent start below 95 deg; straight past 155 deg.
        restAngle: 95,
        peakAngle: 155,
        hysteresisDeg: 8,
        minStateFrames: 2,
        cooldownMs: 500,
        minRepDurationMs: 700,
        maxRepDurationMs: 15000,
        cues: {
          IDLE: 'Bend your {side} elbow, upper arm by your side, to begin.',
          UP: 'Straighten your {side} elbow - push your hand down.',
          GOING_DOWN: 'Keep straightening your elbow.',
          DOWN: 'Movement completed - now bend your elbow back up slowly.',
          GOING_UP: 'Return to the bent-elbow starting position.',
          REP: 'Repetition complete.',
        },
      },
      postureRules: [
        {
          code: 'INCOMPLETE_ROM',
          angle: 'elbow',
          when: 'at_peak',
          min: 165,
          joint: 'elbow',
          message: 'Straighten your elbow fully.',
        },
        {
          code: 'EXCESSIVE_MOVEMENT',
          angle: 'upperArmTilt',
          when: 'always',
          max: 30,
          joint: 'shoulder',
          message:
            'Excessive shoulder movement - keep your upper arm still by your side and move only your forearm.',
        },
        {
          code: 'TRUNK_LEAN',
          angle: 'trunkLean',
          when: 'always',
          max: 15,
          joint: 'trunk',
          message: "Stand tall - don't lean your body to help the arm.",
        },
        {
          code: 'WRONG_SIDE_MOVEMENT',
          angle: '_otherElbow',
          when: 'always',
          min: 110,
          joint: 'elbow',
          message:
            'Movement detected on the wrong side - your {other} arm is bending. Keep it relaxed and use your {side} arm.',
        },
        ...sideViewGates('{side} arm'),
      ],
      minVisibility: 0.5,
      repCorrectnessThreshold: 70,
    },
  },

  // =======================================================================
  // Neck, waist, shoulder and mobility exercises
  // =======================================================================
  //
  // As above, every threshold is a PROTOTYPE DEMONSTRATION VALUE that needs
  // physiotherapist review.

  // -----------------------------------------------------------------------
  // Neck Flexion - side view
  // -----------------------------------------------------------------------
  {
    slug: 'neck-flexion',
    name: 'Neck Flexion',
    description:
      'Lowering the chin towards the chest to restore forward neck mobility and ease stiffness in the back of the neck.',
    instructions:
      'Sit or stand tall with your shoulders relaxed, looking straight ahead. Slowly lower your chin towards your chest until you feel a gentle stretch at the back of your neck. Pause, then bring your head back up to look straight ahead. Keep your back upright and move only your head.',
    category: 'Neck',
    difficulty: Difficulty.EASY,
    targetBodyArea: 'Neck',
    // Nodding is a sagittal-plane movement, visible only from the side.
    recommendedView: CameraView.SIDE,
    framingInstructions:
      'Position yourself SIDEWAYS to the camera, about 1 metre away, with your head and shoulders clearly visible. Your legs do not need to be in frame. The side you select is the side that faces the camera - keep hair and collars clear of that ear.',
    defaultSets: 2,
    defaultReps: 10,
    sideMode: ExerciseSideMode.FACING,
    isActive: true,
    ruleConfig: {
      version: 1,
      requiredLandmarks: ['nose', '{side}_ear', '{side}_shoulder'],
      angleDefinitions: neckSideMeasures(),
      movementStateConfig: {
        primaryAngle: 'neckAngle',
        direction: 'INCREASING',
        personalRange: { floor: 10, ceiling: 40, limit: 75, neutral: [78, 115] },
        // Looking straight ahead read 89-106 deg for the people in five real
        // photos through YOLOv8n, so the rest band is set outside that spread
        // and the peak is within reach from either end of it.
        restAngle: 112,
        peakAngle: 124,
        hysteresisDeg: 4,
        minStateFrames: 2,
        cooldownMs: 700,
        minRepDurationMs: 1000,
        maxRepDurationMs: 15000,
        positioning:
          'Position yourself sideways, {side} side to the camera, and ensure your head and shoulders are visible.',
        cues: {
          IDLE: 'Turn your {side} side to the camera and look straight ahead to begin.',
          UP: 'Slowly lower your chin towards your chest.',
          GOING_DOWN: 'Keep lowering your chin - a little further.',
          DOWN: 'Movement completed - now slowly lift your head.',
          GOING_UP: 'Return to looking straight ahead.',
          REP: 'Repetition complete - look straight ahead before the next one.',
        },
      },
      postureRules: [
        {
          code: 'INCOMPLETE_ROM',
          angle: 'neckAngle',
          when: 'at_peak',
          min: 128,
          joint: 'neck',
          message: 'Move further - bring your chin a little closer to your chest.',
        },
        {
          code: 'EXCESSIVE_MOVEMENT',
          angle: 'neckAngle',
          when: 'always',
          min: 78,
          joint: 'neck',
          message:
            'Your head is tipping backwards - lower your chin forwards, and return only to looking straight ahead.',
        },
        ...neckSideGates(),
      ],
      minVisibility: 0.5,
      repCorrectnessThreshold: 70,
    },
  },

  // -----------------------------------------------------------------------
  // Neck Extension - side view
  // -----------------------------------------------------------------------
  {
    slug: 'neck-extension',
    name: 'Neck Extension',
    description:
      'Gently tilting the head back to look upwards, to restore backward neck mobility and counter a forward head posture.',
    instructions:
      'Sit or stand tall with your shoulders relaxed, looking straight ahead. Slowly tilt your head back to look up towards the ceiling, only as far as is comfortable. Pause, then bring your head back to look straight ahead. Do not lean your body backwards. Stop if you feel dizzy.',
    category: 'Neck',
    difficulty: Difficulty.EASY,
    targetBodyArea: 'Neck',
    recommendedView: CameraView.SIDE,
    framingInstructions:
      'Position yourself SIDEWAYS to the camera, about 1 metre away, with your head and shoulders clearly visible and some space above your head. Your legs do not need to be in frame. The side you select is the side that faces the camera - keep hair and collars clear of that ear.',
    defaultSets: 2,
    defaultReps: 10,
    sideMode: ExerciseSideMode.FACING,
    isActive: true,
    ruleConfig: {
      version: 1,
      requiredLandmarks: ['nose', '{side}_ear', '{side}_shoulder'],
      angleDefinitions: neckSideMeasures(),
      movementStateConfig: {
        primaryAngle: 'neckAngle',
        direction: 'DECREASING',
        personalRange: { floor: 10, ceiling: 40, limit: 75, neutral: [78, 115] },
        // Outside the 89-106 deg spread of a neutral head, as for flexion.
        restAngle: 86,
        peakAngle: 70,
        hysteresisDeg: 4,
        minStateFrames: 2,
        cooldownMs: 700,
        minRepDurationMs: 1000,
        maxRepDurationMs: 15000,
        positioning:
          'Position yourself sideways, {side} side to the camera, and ensure your head and shoulders are visible.',
        cues: {
          IDLE: 'Turn your {side} side to the camera and look straight ahead to begin.',
          UP: 'Slowly tilt your head back and look up.',
          GOING_DOWN: 'Keep looking up - a little further, if comfortable.',
          DOWN: 'Movement completed - now slowly bring your head forward.',
          GOING_UP: 'Return to looking straight ahead.',
          REP: 'Repetition complete - look straight ahead before the next one.',
        },
      },
      postureRules: [
        {
          code: 'INCOMPLETE_ROM',
          angle: 'neckAngle',
          when: 'at_peak',
          max: 66,
          joint: 'neck',
          message: 'Move further - look up a little more, if it is comfortable.',
        },
        {
          code: 'EXCESSIVE_MOVEMENT',
          angle: 'neckAngle',
          when: 'always',
          min: 35,
          max: 125,
          joint: 'neck',
          message:
            'Stay in a comfortable range - do not tip your head too far back, and return only to looking straight ahead.',
        },
        ...neckSideGates(),
      ],
      minVisibility: 0.5,
      repCorrectnessThreshold: 70,
    },
  },

  // -----------------------------------------------------------------------
  // Seated Trunk Rotation - front view
  // -----------------------------------------------------------------------
  {
    slug: 'seated-trunk-rotation',
    name: 'Seated Trunk Rotation',
    description:
      'Turning the upper body to one side while seated, to restore rotation in the waist and mid-back.',
    instructions:
      'Sit tall on a chair with your feet flat and your arms crossed over your chest. Keeping your hips still, slowly turn your shoulders and head together towards the side you selected. Pause, then return to face the front. Turn your whole upper body, not just your head, and do not lean.',
    category: 'Spine',
    difficulty: Difficulty.EASY,
    targetBodyArea: 'Waist, mid-back',
    recommendedView: CameraView.FRONT,
    framingInstructions:
      'Sit FACING the camera, about 1.5 metres away, with your head, both shoulders and your hips visible. Your legs and feet do not need to be in frame. Sit square to the camera for a moment before you start, so your starting position can be measured.',
    defaultSets: 2,
    defaultReps: 10,
    sideMode: ExerciseSideMode.DIRECTION,
    isActive: true,
    ruleConfig: {
      version: 1,
      requiredLandmarks: [
        'nose',
        'left_shoulder', 'right_shoulder',
        'left_hip', 'right_hip',
      ],
      angleDefinitions: {
        // Rotation is around the vertical axis, which a 2-D image cannot see
        // directly. Two things it CAN see must agree before it counts:
        //
        //  1. the shoulders look narrower than the patient's own square-on
        //     width (this has a size but no direction);
        _shoulderTurn: {
          type: 'projected_angle',
          a: 'right_shoulder',
          b: 'left_shoulder',
          direction: ['right_shoulder', 'left_shoulder'],
          over: ['mid_shoulder', 'mid_hip'],
          measure: 'along',
          minLength: 0.45,
        },
        //  2. the nose has moved off the trunk's centre line towards the
        //     selected side (this has a direction, but turning only the head
        //     produces it too).
        _headTurn: {
          type: 'signed_tilt',
          pivot: 'mid_shoulder',
          end: 'nose',
          reference: ['mid_hip', 'mid_shoulder'],
          facing: ['{other}_shoulder', '{side}_shoulder'],
        },
        // The smaller of the two, so neither can count a repetition alone.
        trunkRotation: {
          type: 'min',
          of: ['_shoulderTurn', '_headTurn'],
          requireAll: true,
        },
        _trunkTilt: { type: 'vertical', upper: 'mid_shoulder', lower: 'mid_hip' },
        ...frontViewMeasures(),
      },
      movementStateConfig: {
        primaryAngle: 'trunkRotation',
        direction: 'INCREASING',
        personalRange: { floor: 12, ceiling: 35, limit: 85, reference: 0 },
        restAngle: 8,
        peakAngle: 18,
        hysteresisDeg: 3,
        minStateFrames: 2,
        cooldownMs: 700,
        minRepDurationMs: 1200,
        maxRepDurationMs: 12000,
        positioning:
          'Face the camera and ensure your head, upper body and hips are visible.',
        cues: {
          IDLE: 'Sit tall and square to the camera to begin.',
          UP: 'Slowly turn your shoulders and head to your {side}.',
          GOING_DOWN: 'Keep turning to your {side} - shoulders as well as head.',
          DOWN: 'Movement completed - now slowly return to the centre.',
          GOING_UP: 'Return to face the camera.',
          REP: 'Repetition complete - face the front before the next one.',
        },
      },
      postureRules: [
        {
          code: 'INCOMPLETE_ROM',
          angle: 'trunkRotation',
          when: 'at_peak',
          min: 21,
          joint: 'trunk',
          message: 'Move further - turn your shoulders a little more to your {side}.',
        },
        {
          code: 'WRONG_SIDE_MOVEMENT',
          angle: '_headTurn',
          when: 'always',
          min: -12,
          joint: 'trunk',
          message:
            'Movement detected on the wrong side - you are turning to your {other}. This session is for the {side} side.',
        },
        {
          code: 'TRUNK_LEAN',
          angle: '_trunkTilt',
          when: 'always',
          max: 12,
          joint: 'trunk',
          message: 'Sit tall - turn without leaning to the side.',
        },
        // Deliberately low: turning narrows the shoulders, and that is the
        // exercise. This only catches sitting side-on.
        frontViewGate(0.25),
      ],
      minVisibility: 0.5,
      repCorrectnessThreshold: 70,
    },
  },

  // -----------------------------------------------------------------------
  // Seated Side Bending - front view
  // -----------------------------------------------------------------------
  {
    slug: 'seated-side-bending',
    name: 'Seated Side Bending',
    description:
      'Bending the upper body sideways while seated, to stretch the side of the waist with the hips supported.',
    instructions:
      'Sit tall on a chair with your feet flat and your arms relaxed by your sides. Slowly bend your upper body sideways towards the side you selected, letting that hand reach towards the floor. Pause, then return to sitting tall. Keep both hips on the chair and your chest facing forward.',
    category: 'Spine',
    difficulty: Difficulty.EASY,
    targetBodyArea: 'Waist, side of trunk',
    recommendedView: CameraView.FRONT,
    framingInstructions:
      'Sit FACING the camera, about 1.5 metres away, with your shoulders, upper body and hips visible and some space on both sides. Your legs and feet do not need to be in frame.',
    defaultSets: 2,
    defaultReps: 10,
    sideMode: ExerciseSideMode.DIRECTION,
    isActive: true,
    ruleConfig: {
      version: 1,
      requiredLandmarks: [
        'left_shoulder', 'right_shoulder',
        'left_hip', 'right_hip',
      ],
      angleDefinitions: sideBendMeasures(),
      movementStateConfig: {
        primaryAngle: 'sideBend',
        direction: 'INCREASING',
        personalRange: { floor: 8, ceiling: 30, limit: 60, neutral: [-10, 10] },
        // Seated, the pelvis is fixed, so the reachable bend is smaller than
        // standing.
        restAngle: 5,
        peakAngle: 14,
        hysteresisDeg: 3,
        minStateFrames: 2,
        cooldownMs: 700,
        minRepDurationMs: 1000,
        maxRepDurationMs: 15000,
        positioning:
          'Face the camera and ensure your upper body and hips are visible.',
        cues: {
          IDLE: 'Sit tall facing the camera to begin.',
          UP: 'Slowly bend sideways to your {side}.',
          GOING_DOWN: 'Keep bending to your {side} - a little further.',
          DOWN: 'Movement completed - now slowly return to sitting tall.',
          GOING_UP: 'Return to sitting upright.',
          REP: 'Repetition complete - sit tall before the next one.',
        },
      },
      postureRules: [
        {
          code: 'INCOMPLETE_ROM',
          angle: 'sideBend',
          when: 'at_peak',
          min: 17,
          joint: 'trunk',
          message: 'Move further - bend a little more to your {side}.',
        },
        {
          code: 'EXCESSIVE_MOVEMENT',
          angle: 'sideBend',
          when: 'always',
          max: 40,
          joint: 'trunk',
          message: 'That is further than needed - ease up a little.',
        },
        {
          code: 'WRONG_SIDE_MOVEMENT',
          relative: true,
          angle: 'sideBend',
          when: 'always',
          min: -8,
          joint: 'trunk',
          message:
            'Movement detected on the wrong side - you are bending to your {other}. This session is for the {side} side.',
        },
        {
          code: 'HIP_ALIGNMENT',
          angle: '_hipLevel',
          when: 'always',
          max: 0.3,
          joint: 'hip',
          message: 'Keep both hips on the chair - bend from your waist.',
        },
        frontViewGate(0.4),
      ],
      minVisibility: 0.5,
      repCorrectnessThreshold: 70,
    },
  },

  // -----------------------------------------------------------------------
  // Standing Side Bends - front view
  // -----------------------------------------------------------------------
  {
    slug: 'standing-side-bends',
    name: 'Standing Side Bends',
    description:
      'Bending the upper body sideways while standing, to improve waist mobility and control of the side trunk muscles.',
    instructions:
      'Stand tall with your feet hip-width apart and your arms by your sides. Slowly bend sideways towards the side you selected, sliding that hand down the outside of your thigh. Pause, then return to standing tall. Keep your hips still and do not lean forwards or backwards.',
    category: 'Spine',
    difficulty: Difficulty.EASY,
    targetBodyArea: 'Waist, side of trunk',
    recommendedView: CameraView.FRONT,
    framingInstructions:
      'Stand FACING the camera, about 1.5-2 metres away, with your shoulders, upper body and hips visible and some space on both sides. Your lower legs and feet do not need to be in frame.',
    defaultSets: 2,
    defaultReps: 10,
    sideMode: ExerciseSideMode.DIRECTION,
    isActive: true,
    ruleConfig: {
      version: 1,
      requiredLandmarks: [
        'left_shoulder', 'right_shoulder',
        'left_hip', 'right_hip',
      ],
      angleDefinitions: sideBendMeasures(),
      movementStateConfig: {
        primaryAngle: 'sideBend',
        direction: 'INCREASING',
        personalRange: { floor: 10, ceiling: 35, limit: 70, neutral: [-10, 10] },
        restAngle: 6,
        peakAngle: 18,
        hysteresisDeg: 4,
        minStateFrames: 2,
        cooldownMs: 700,
        minRepDurationMs: 1000,
        maxRepDurationMs: 15000,
        positioning:
          'Face the camera and ensure your upper body and hips are visible.',
        cues: {
          IDLE: 'Stand tall facing the camera to begin.',
          UP: 'Slowly bend to your {side}, sliding your hand down your thigh.',
          GOING_DOWN: 'Keep bending to your {side} - a little further.',
          DOWN: 'Movement completed - now slowly return to standing tall.',
          GOING_UP: 'Return to standing upright.',
          REP: 'Repetition complete - stand tall before the next one.',
        },
      },
      postureRules: [
        {
          code: 'INCOMPLETE_ROM',
          angle: 'sideBend',
          when: 'at_peak',
          min: 22,
          joint: 'trunk',
          message: 'Move further - slide your {side} hand a little lower.',
        },
        {
          code: 'EXCESSIVE_MOVEMENT',
          angle: 'sideBend',
          when: 'always',
          max: 50,
          joint: 'trunk',
          message: 'That is further than needed - ease up a little.',
        },
        {
          code: 'WRONG_SIDE_MOVEMENT',
          relative: true,
          angle: 'sideBend',
          when: 'always',
          min: -10,
          joint: 'trunk',
          message:
            'Movement detected on the wrong side - you are bending to your {other}. This session is for the {side} side.',
        },
        {
          code: 'HIP_ALIGNMENT',
          angle: '_hipLevel',
          when: 'always',
          max: 0.35,
          joint: 'hip',
          message: 'Keep your hips level and still - bend from your waist.',
        },
        frontViewGate(0.4),
      ],
      minVisibility: 0.5,
      repCorrectnessThreshold: 70,
    },
  },

  // -----------------------------------------------------------------------
  // Front Arm Raise - front view
  // -----------------------------------------------------------------------
  {
    slug: 'front-arm-raise',
    name: 'Front Arm Raise',
    description:
      'Raising a straight arm forwards to shoulder height, to rebuild shoulder flexion strength and control.',
    instructions:
      'Stand or sit tall with your arms hanging by your sides and your elbows straight. Slowly raise your arm forwards, towards the camera, until your hand reaches shoulder height. Pause, then lower it with control. You may raise both arms together. Do not swing or lean back.',
    category: 'Upper Body',
    difficulty: Difficulty.EASY,
    targetBodyArea: 'Shoulders',
    recommendedView: CameraView.FRONT,
    framingInstructions:
      'FACE the camera, about 1.5-2 metres away, with your shoulders, elbows, hands and hips visible when your arms hang by your sides. Your legs do not need to be in frame. Start with your arms down for a moment, so your starting position can be measured.',
    defaultSets: 3,
    defaultReps: 10,
    isActive: true,
    ruleConfig: {
      version: 1,
      requiredLandmarks: [
        'left_shoulder', 'right_shoulder',
        'left_elbow', 'right_elbow',
        'left_wrist', 'right_wrist',
        'left_hip', 'right_hip',
      ],
      angleDefinitions: {
        // From the front the arm rises TOWARDS the camera, so the usual
        // hip-shoulder-elbow angle does not open. What is visible is how far
        // the hand still hangs below the shoulder, against the same arm's own
        // hanging length: all of it = 0 deg, none of it = 90 deg.
        leftWristRaise: {
          type: 'projected_angle',
          a: 'left_shoulder',
          b: 'left_wrist',
          direction: 'down',
          over: ['mid_shoulder', 'mid_hip'],
          measure: 'along',
          minLength: 0.65,
        },
        rightWristRaise: {
          type: 'projected_angle',
          a: 'right_shoulder',
          b: 'right_wrist',
          direction: 'down',
          over: ['mid_shoulder', 'mid_hip'],
          measure: 'along',
          minLength: 0.65,
        },
        leftElbowRaise: {
          type: 'projected_angle',
          a: 'left_shoulder',
          b: 'left_elbow',
          direction: 'down',
          over: ['mid_shoulder', 'mid_hip'],
          measure: 'along',
          minLength: 0.35,
        },
        rightElbowRaise: {
          type: 'projected_angle',
          a: 'right_shoulder',
          b: 'right_elbow',
          direction: 'down',
          over: ['mid_shoulder', 'mid_hip'],
          measure: 'along',
          minLength: 0.35,
        },
        // Hand AND elbow must both rise: bending the elbow lifts only the hand.
        leftArmRaise: {
          type: 'min',
          of: ['leftWristRaise', 'leftElbowRaise'],
          requireAll: true,
        },
        rightArmRaise: {
          type: 'min',
          of: ['rightWristRaise', 'rightElbowRaise'],
          requireAll: true,
        },
        // `max`, as in Shoulder Abduction: the arm doing the work counts.
        armRaise: { type: 'max', of: ['leftArmRaise', 'rightArmRaise'] },

        // Hand distance out to the side of its own shoulder. Lifting sideways
        // looks the same in height, but is a different exercise.
        _leftSpread: { type: 'gap_x', a: 'left_shoulder', b: 'left_wrist' },
        _rightSpread: { type: 'gap_x', a: 'right_shoulder', b: 'right_wrist' },
        _spread: { type: 'max', of: ['_leftSpread', '_rightSpread'] },
        _trunkTilt: { type: 'vertical', upper: 'mid_shoulder', lower: 'mid_hip' },
        ...frontViewMeasures(),
        _armSpread: {
          type: 'ratio',
          numerator: '_spread',
          denominator: '_shoulderWidth',
        },
      },
      movementStateConfig: {
        primaryAngle: 'armRaise',
        direction: 'INCREASING',
        personalRange: { floor: 42, ceiling: 75, limit: 180, reference: 0 },
        restAngle: 30,
        peakAngle: 65,
        hysteresisDeg: 8,
        minStateFrames: 2,
        cooldownMs: 600,
        minRepDurationMs: 900,
        maxRepDurationMs: 12000,
        positioning:
          'Please adjust your distance so your shoulders, elbows, hands and hips are clearly visible. Your legs are not needed.',
        cues: {
          IDLE: 'Face the camera with your arms down by your sides to begin.',
          UP: 'Slowly raise your arm forwards to shoulder height.',
          GOING_DOWN: 'Keep raising - up to shoulder height.',
          DOWN: 'Movement completed - now lower your arm slowly.',
          GOING_UP: 'Return your arm to your side.',
          REP: 'Repetition complete - arms down before the next one.',
        },
      },
      postureRules: [
        {
          code: 'INCOMPLETE_ROM',
          angle: 'armRaise',
          when: 'at_peak',
          min: 72,
          joint: 'shoulder',
          message: 'Move further - raise your hand to shoulder height.',
        },
        {
          code: 'EXCESSIVE_MOVEMENT',
          angle: 'armRaise',
          when: 'at_peak',
          max: 125,
          joint: 'shoulder',
          message: 'Shoulder height is enough - stop when your hand is level with your shoulder.',
        },
        {
          code: 'ELBOW_DRIFT',
          angle: '_armSpread',
          when: 'at_peak',
          max: 0.9,
          joint: 'shoulder',
          message: 'Raise your arm straight in front of you, not out to the side.',
        },
        {
          code: 'TRUNK_COMPENSATION',
          angle: '_trunkTilt',
          when: 'always',
          max: 10,
          joint: 'trunk',
          message: "Keep your body still - don't lean to help the arm.",
        },
        frontViewGate(0.45),
      ],
      minVisibility: 0.5,
      repCorrectnessThreshold: 70,
    },
  },

  // -----------------------------------------------------------------------
  // Shoulder External Rotation - front view
  // -----------------------------------------------------------------------
  {
    slug: 'shoulder-external-rotation',
    name: 'Shoulder External Rotation',
    description:
      'Rotating the forearm outwards with the elbow tucked in, to strengthen the rotator cuff and restore shoulder rotation.',
    instructions:
      'Stand or sit tall with your elbows tucked against your sides and bent to 90 degrees, forearms pointing forwards. Keeping your elbow against your body, slowly rotate your forearm outwards, away from your stomach. Pause, then return to pointing forwards. You may move both arms together.',
    category: 'Upper Body',
    difficulty: Difficulty.EASY,
    targetBodyArea: 'Shoulders, rotator cuff',
    recommendedView: CameraView.FRONT,
    framingInstructions:
      'FACE the camera, about 1-1.5 metres away, close enough for your shoulders, elbows and hands to be clearly visible, with space on both sides for your hands. Your hips and legs do not need to be in frame.',
    defaultSets: 3,
    defaultReps: 10,
    isActive: true,
    ruleConfig: {
      version: 1,
      requiredLandmarks: [
        'left_shoulder', 'right_shoulder',
        'left_elbow', 'right_elbow',
        'left_wrist', 'right_wrist',
      ],
      angleDefinitions: {
        // With the elbow at 90 deg the forearm points at the camera at rest
        // and swings out sideways. Its sideways extent is the sine of the
        // rotation. Elbow to wrist is really about 0.85 of the upper arm, but
        // a hand held towards the lens looks larger and further out than it
        // is; 1.0 allows for that, so a small turn is not read as a big one.
        // Outwards is positive; across the body is negative.
        leftRotation: {
          type: 'projected_angle',
          a: 'left_elbow',
          b: 'left_wrist',
          direction: ['right_shoulder', 'left_shoulder'],
          over: ['left_shoulder', 'left_elbow'],
          measure: 'across',
          length: 1.0,
        },
        rightRotation: {
          type: 'projected_angle',
          a: 'right_elbow',
          b: 'right_wrist',
          direction: ['left_shoulder', 'right_shoulder'],
          over: ['right_shoulder', 'right_elbow'],
          measure: 'across',
          length: 1.0,
        },
        externalRotation: { type: 'max', of: ['leftRotation', 'rightRotation'] },

        // Elbow away from the side: upper arm against vertical.
        leftUpperArm: { type: 'vertical', upper: 'left_shoulder', lower: 'left_elbow' },
        rightUpperArm: { type: 'vertical', upper: 'right_shoulder', lower: 'right_elbow' },
        _upperArm: { type: 'max', of: ['leftUpperArm', 'rightUpperArm'] },

        // Forearm level: height of the hand against its elbow.
        _leftDrop: { type: 'gap_y', a: 'left_elbow', b: 'left_wrist' },
        _rightDrop: { type: 'gap_y', a: 'right_elbow', b: 'right_wrist' },
        _drop: { type: 'max', of: ['_leftDrop', '_rightDrop'] },
        _leftArmLength: { type: 'distance', a: 'left_shoulder', b: 'left_elbow' },
        _rightArmLength: { type: 'distance', a: 'right_shoulder', b: 'right_elbow' },
        _armLength: { type: 'max', of: ['_leftArmLength', '_rightArmLength'] },
        _forearmLevel: { type: 'ratio', numerator: '_drop', denominator: '_armLength' },

        // Shoulder width against the upper arm, so no hips are needed to tell
        // that the patient is facing the camera.
        _shoulderWidth: { type: 'gap_x', a: 'left_shoulder', b: 'right_shoulder' },
        _frontalRatio: {
          type: 'ratio',
          numerator: '_shoulderWidth',
          denominator: '_armLength',
        },
      },
      movementStateConfig: {
        primaryAngle: 'externalRotation',
        direction: 'INCREASING',
        personalRange: { floor: 25, ceiling: 50, limit: 95, reference: 0 },
        restAngle: 18,
        peakAngle: 38,
        hysteresisDeg: 5,
        minStateFrames: 2,
        cooldownMs: 600,
        minRepDurationMs: 900,
        maxRepDurationMs: 15000,
        positioning:
          'Please move closer to the camera so your shoulders, elbows and hands are clearly visible.',
        cues: {
          IDLE: 'Tuck your elbows in, forearms pointing at the camera, to begin.',
          UP: 'Slowly rotate your forearm outwards.',
          GOING_DOWN: 'Keep rotating outwards - elbow stays against your side.',
          DOWN: 'Movement completed - now slowly return to the front.',
          GOING_UP: 'Return your forearm to point forwards.',
          REP: 'Repetition complete - forearms forward before the next one.',
        },
      },
      postureRules: [
        {
          code: 'INCOMPLETE_ROM',
          angle: 'externalRotation',
          when: 'at_peak',
          min: 43,
          joint: 'shoulder',
          message: 'Move further - rotate your hand a little further out.',
        },
        {
          code: 'ELBOW_DRIFT',
          angle: '_upperArm',
          when: 'always',
          max: 20,
          joint: 'elbow',
          message: 'Keep your elbow tucked against your side.',
        },
        {
          code: 'EXCESSIVE_MOVEMENT',
          angle: '_forearmLevel',
          when: 'always',
          max: 0.45,
          joint: 'elbow',
          message: 'Keep your elbow bent to 90 degrees with your forearm level.',
        },
        // Lifting the whole arm sideways also carries the hand outwards, so
        // counting stops rather than only marking the repetition down.
        {
          gate: true,
          code: 'ELBOW_DRIFT',
          angle: '_upperArm',
          max: 32,
          joint: 'elbow',
          message:
            'Bring your elbow back against your side - rotate, do not lift. Counting is paused.',
        },
        frontViewGate(0.65),
      ],
      minVisibility: 0.5,
      repCorrectnessThreshold: 70,
    },
  },

  // -----------------------------------------------------------------------
  // Wall Arm Slides - front view
  // -----------------------------------------------------------------------
  {
    slug: 'wall-arm-slides',
    name: 'Wall Arm Slides',
    description:
      'Sliding both arms up and down a wall, to improve overhead shoulder mobility and shoulder-blade control.',
    instructions:
      'Stand with your back against a wall, elbows out at shoulder height and bent so your hands point up, with the backs of your arms on the wall. Slowly slide both arms up overhead as far as is comfortable. Pause, then slide back down until your elbows are at shoulder height. Keep your back on the wall.',
    category: 'Upper Body',
    difficulty: Difficulty.MEDIUM,
    targetBodyArea: 'Shoulders, upper back',
    recommendedView: CameraView.FRONT,
    framingInstructions:
      'Stand with your back to the wall FACING the camera, about 1.5 metres away, with your shoulders, elbows and hands visible and enough space above for your raised hands. Your hips and legs do not need to be in frame.',
    defaultSets: 2,
    defaultReps: 10,
    isActive: true,
    ruleConfig: {
      version: 1,
      requiredLandmarks: [
        'left_shoulder', 'right_shoulder',
        'left_elbow', 'right_elbow',
        'left_wrist', 'right_wrist',
      ],
      angleDefinitions: {
        // Upper arm against vertical: 0 deg hanging, 90 deg at shoulder
        // height, 180 deg straight overhead.
        leftArm: { type: 'vertical', upper: 'left_shoulder', lower: 'left_elbow' },
        rightArm: { type: 'vertical', upper: 'right_shoulder', lower: 'right_elbow' },
        // `min`: both arms slide together, so the lower arm has to arrive.
        armSlide: { type: 'min', of: ['leftArm', 'rightArm'], requireAll: true },
        _higherArm: { type: 'max', of: ['leftArm', 'rightArm'] },

        // Forearm against vertical: 0 deg = hand directly above the elbow.
        leftForearm: { type: 'vertical', upper: 'left_wrist', lower: 'left_elbow' },
        rightForearm: { type: 'vertical', upper: 'right_wrist', lower: 'right_elbow' },
        _forearm: { type: 'max', of: ['leftForearm', 'rightForearm'] },

        _handGap: { type: 'gap_y', a: 'left_wrist', b: 'right_wrist' },
        _shoulderWidth: { type: 'gap_x', a: 'left_shoulder', b: 'right_shoulder' },
        _handLevel: {
          type: 'ratio',
          numerator: '_handGap',
          denominator: '_shoulderWidth',
        },
        _trunkTilt: { type: 'vertical', upper: 'mid_shoulder', lower: 'mid_hip' },
        _leftArmLength: { type: 'distance', a: 'left_shoulder', b: 'left_elbow' },
        _rightArmLength: { type: 'distance', a: 'right_shoulder', b: 'right_elbow' },
        _armLength: { type: 'max', of: ['_leftArmLength', '_rightArmLength'] },
        _frontalRatio: {
          type: 'ratio',
          numerator: '_shoulderWidth',
          denominator: '_armLength',
        },
      },
      movementStateConfig: {
        primaryAngle: 'armSlide',
        direction: 'INCREASING',
        personalRange: { floor: 22, ceiling: 60, limit: 90, reference: 90 },
        restAngle: 100,
        peakAngle: 135,
        hysteresisDeg: 8,
        minStateFrames: 2,
        cooldownMs: 700,
        minRepDurationMs: 1200,
        maxRepDurationMs: 20000,
        positioning:
          'Please adjust your position so your shoulders, elbows and hands stay clearly visible, including when your arms are raised.',
        cues: {
          IDLE: 'Back against the wall, elbows at shoulder height, hands up, to begin.',
          UP: 'Slowly slide both arms up the wall.',
          GOING_DOWN: 'Keep sliding up - reach overhead.',
          DOWN: 'Movement completed - now slide your arms back down.',
          GOING_UP: 'Return your elbows to shoulder height.',
          REP: 'Repetition complete - elbows at shoulder height before the next one.',
        },
      },
      postureRules: [
        {
          code: 'INCOMPLETE_ROM',
          angle: 'armSlide',
          when: 'at_peak',
          min: 142,
          joint: 'shoulder',
          message: 'Move further - slide your arms a little higher.',
        },
        {
          code: 'ELBOW_DRIFT',
          angle: '_forearm',
          when: 'always',
          max: 45,
          joint: 'elbow',
          message: 'Keep your hands above your elbows, forearms pointing up.',
        },
        {
          code: 'EXCESSIVE_MOVEMENT',
          angle: 'armSlide',
          when: 'at_rest',
          min: 55,
          joint: 'elbow',
          message: 'Do not drop your elbows - stop at about shoulder height.',
        },
        {
          code: 'ASYMMETRIC_LOAD',
          angle: '_handLevel',
          when: 'always',
          max: 0.4,
          joint: 'shoulder',
          message: 'Slide both arms evenly - one hand is higher than the other.',
        },
        {
          code: 'TRUNK_COMPENSATION',
          angle: '_trunkTilt',
          when: 'always',
          max: 10,
          joint: 'trunk',
          message: 'Keep your back flat on the wall - do not lean to one side.',
        },
        // Hands pointing down is raising the arms sideways, not a wall slide.
        {
          gate: true,
          code: 'ELBOW_DRIFT',
          angle: '_forearm',
          max: 80,
          joint: 'elbow',
          message:
            'Bend your elbows so your hands point up, above your elbows. Counting is paused.',
        },
        frontViewGate(0.65),
      ],
      minVisibility: 0.5,
      repCorrectnessThreshold: 70,
    },
  },

  // -----------------------------------------------------------------------
  // Sit-to-Stand - side view
  // -----------------------------------------------------------------------
  {
    slug: 'sit-to-stand',
    name: 'Sit-to-Stand',
    description:
      'Standing up from a chair and sitting back down, to rebuild leg strength, balance and everyday independence.',
    instructions:
      'Sit towards the front of a sturdy chair with your feet flat and hip-width apart. Lean slightly forward and stand up fully, without using your hands if you can. Pause, then slowly sit back down with control. Place the chair against a wall so it cannot slide.',
    category: 'Balance and Mobility',
    difficulty: Difficulty.MEDIUM,
    targetBodyArea: 'Thighs, hips, balance',
    recommendedView: CameraView.SIDE,
    framingInstructions:
      'Place the chair SIDE-ON to the camera, about 2.5-3 metres away, so your entire body from head to feet and the whole chair stay in frame both sitting and standing. The side you select is the side that faces the camera - nothing should block its hip, knee or ankle.',
    defaultSets: 3,
    defaultReps: 8,
    sideMode: ExerciseSideMode.FACING,
    isActive: true,
    ruleConfig: {
      version: 1,
      requiredLandmarks: [
        '{side}_shoulder', '{side}_hip', '{side}_knee', '{side}_ankle',
      ],
      angleDefinitions: {
        knee: { type: 'joint', a: '{side}_hip', b: '{side}_knee', c: '{side}_ankle' },
        hip: { type: 'joint', a: '{side}_shoulder', b: '{side}_hip', c: '{side}_knee' },
        trunkLean: { type: 'vertical', upper: '{side}_shoulder', lower: '{side}_hip' },
        // Standing means the knee AND the hip are both open. Straightening
        // the leg while seated opens only the knee; leaning back in the chair
        // opens only the hip.
        _standing: { type: 'min', of: ['knee', 'hip'], requireAll: true },
        ...sideViewMeasures(),
      },
      movementStateConfig: {
        primaryAngle: '_standing',
        // Rest is SITTING and the peak is standing, so one repetition is
        // up and back down.
        direction: 'INCREASING',
        restAngle: 115,
        peakAngle: 150,
        hysteresisDeg: 8,
        minStateFrames: 2,
        cooldownMs: 800,
        minRepDurationMs: 1200,
        maxRepDurationMs: 20000,
        positioning:
          'Please move slightly away from the camera so your entire body and the chair are visible.',
        cues: {
          IDLE: 'Sit on the chair, {side} side towards the camera, to begin.',
          UP: 'Lean slightly forward and stand up.',
          GOING_DOWN: 'Keep rising - stand up fully.',
          DOWN: 'Movement completed - now slowly sit back down.',
          GOING_UP: 'Lower yourself slowly onto the chair.',
          REP: 'Repetition complete - sit fully before the next one.',
        },
      },
      postureRules: [
        {
          code: 'INCOMPLETE_ROM',
          angle: '_standing',
          when: 'at_peak',
          min: 158,
          joint: 'hip',
          message: 'Stand up fully - straighten your hips and knees.',
        },
        {
          code: 'TRUNK_LEAN',
          angle: 'trunkLean',
          when: 'always',
          max: 55,
          joint: 'trunk',
          message: 'Do not bend so far forward - push up through your legs.',
        },
        ...sideViewGates('sit-to-stand'),
      ],
      minVisibility: 0.5,
      repCorrectnessThreshold: 70,
    },
  },

  // -----------------------------------------------------------------------
  // Heel-to-Toe Raises - side view
  // -----------------------------------------------------------------------
  {
    slug: 'heel-to-toe-raises',
    name: 'Heel-to-Toe Raises',
    description:
      'Rising onto the toes, then rocking back to lift the toes, to strengthen the lower legs and improve ankle control and balance.',
    instructions:
      'Stand tall beside a wall or sturdy chair and hold it lightly for balance. Keeping your knees straight, slowly lift both heels and rise onto your toes. Pause, lower your heels with control, then lift your toes briefly before placing your feet flat. That is one repetition.',
    category: 'Balance and Mobility',
    difficulty: Difficulty.EASY,
    targetBodyArea: 'Calves, ankles, balance',
    recommendedView: CameraView.SIDE,
    framingInstructions:
      'Stand SIDE-ON to the camera, about 1.5-2 metres away, with your hips, knees, ankles and feet clearly visible. Your upper body does not need to be in frame. Keep the camera still, and stand with your feet flat for a moment before you start, so your starting height can be measured.',
    defaultSets: 3,
    defaultReps: 10,
    sideMode: ExerciseSideMode.FACING,
    isActive: true,
    ruleConfig: {
      version: 1,
      // YOLOv8 pose has no heel or toe landmarks; the ankle is the lowest
      // point it can see.
      requiredLandmarks: ['{side}_hip', '{side}_knee', '{side}_ankle'],
      angleDefinitions: {
        knee: { type: 'joint', a: '{side}_hip', b: '{side}_knee', c: '{side}_ankle' },
        // Lifting the heels raises the ankle AND the whole leg above it by
        // the same amount - typically 6-8% of leg length. Requiring both
        // rules out lifting one foot or bending the knee. The toe-lift phase
        // barely moves the ankle and is NOT measured: it is prompted by the
        // REP cue only.
        _ankleRise: {
          type: 'rise',
          point: '{side}_ankle',
          over: ['{side}_hip', '{side}_ankle'],
          resetAbove: 0.16,
        },
        _hipRise: {
          type: 'rise',
          point: '{side}_hip',
          over: ['{side}_hip', '{side}_ankle'],
          resetAbove: 0.16,
        },
        _heelRaise: {
          type: 'min',
          of: ['_ankleRise', '_hipRise'],
          requireAll: true,
        },
        // Side-on check from the hips, so no shoulders are needed.
        _hipWidth: { type: 'gap_x', a: 'left_hip', b: 'right_hip' },
        _thighLength: { type: 'distance', a: '{side}_hip', b: '{side}_knee' },
        _frontalRatio: {
          type: 'ratio',
          numerator: '_hipWidth',
          denominator: '_thighLength',
        },
        _facingGap: {
          type: 'confidence_gap',
          subject: ['{side}_hip', '{side}_knee', '{side}_ankle'],
          other: ['{other}_hip', '{other}_knee', '{other}_ankle'],
        },
        // Checked only when the shoulders happen to be in frame.
        _trunkLean: { type: 'vertical', upper: '{side}_shoulder', lower: '{side}_hip' },
      },
      movementStateConfig: {
        primaryAngle: '_heelRaise',
        direction: 'INCREASING',
        // Fractions of leg length, not degrees.
        restAngle: 0.015,
        peakAngle: 0.035,
        hysteresisDeg: 0.006,
        minStateFrames: 2,
        cooldownMs: 800,
        minRepDurationMs: 900,
        maxRepDurationMs: 10000,
        positioning:
          'Please position yourself so your hips, knees and ankles are visible.',
        cues: {
          IDLE: 'Stand still with your feet flat, {side} side towards the camera.',
          UP: 'Slowly lift your heels and rise onto your toes.',
          GOING_DOWN: 'Keep rising - lift your heels higher.',
          DOWN: 'Movement completed - now slowly lower your heels.',
          GOING_UP: 'Lower your heels with control.',
          REP: 'Repetition complete - lift your toes briefly, then place your feet flat.',
        },
      },
      postureRules: [
        {
          code: 'INCOMPLETE_ROM',
          angle: '_heelRaise',
          when: 'at_peak',
          min: 0.042,
          joint: 'ankle',
          message: 'Move further - lift your heels a little higher.',
        },
        {
          code: 'KNEE_FLEXED',
          angle: 'knee',
          when: 'always',
          min: 155,
          joint: 'knee',
          message: 'Keep your knees straight - lift with your ankles.',
        },
        {
          code: 'LOSS_OF_BALANCE',
          angle: '_trunkLean',
          when: 'always',
          max: 15,
          joint: 'trunk',
          message: 'Stay upright - hold a wall or chair for balance.',
        },
        {
          gate: true,
          code: 'WRONG_CAMERA_VIEW',
          angle: '_frontalRatio',
          max: 0.42,
          message:
            'Incorrect camera position - stand side-on, with your {side} hip pointing at the camera. Counting is paused.',
        },
        {
          gate: true,
          code: 'WRONG_SIDE_FACING',
          angle: '_facingGap',
          max: 0.2,
          message:
            'Turn around - your {side} side must face the camera for the heel raise. Counting is paused.',
        },
      ],
      minVisibility: 0.5,
      repCorrectnessThreshold: 70,
    },
  },
];
