import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { pickVoice } from '../src/features/session/voice/browserSpeaker';
import { phraseFor } from '../src/features/session/voice/phrases';
import {
  VoiceCoach,
  type CoachContext,
  type Speaker,
} from '../src/features/session/voice/voiceCoach';
import type {
  PoseError,
  PoseUpdateData,
  RepCompletedData,
} from '../src/types/api';

/**
 * The voice is useful only if it is quiet most of the time. Nearly every test
 * here is about what it must NOT say.
 */

/** A clock and a speaker that take as long to talk as a real one. */
class FakeSpeaker implements Speaker {
  now = 0;
  said: { at: number; text: string }[] = [];
  private pending: { until: number; onEnd: () => void } | null = null;
  speak(text: string, onEnd: () => void) {
    this.said.push({ at: this.now, text });
    this.pending = { until: this.now + 400 + text.length * 60, onEnd };
  }
  cancel() {
    this.pending = null;
  }
  advance(ms: number) {
    this.now += ms;
    if (this.pending && this.now >= this.pending.until) {
      const { onEnd } = this.pending;
      this.pending = null;
      onEnd();
    }
  }
  get texts() {
    return this.said.map((line) => line.text);
  }
}

const FRAME_MS = 140; // ~7 fps, as in production

const err = (
  code: string,
  severity: PoseError['severity'] = 'warning',
  message = 'x',
): PoseError => ({ code, severity, message });

function frame(over: Partial<PoseUpdateData> = {}): PoseUpdateData {
  return {
    sessionId: 's',
    exercise: 'e',
    frameIndex: 0,
    personDetected: true,
    peopleDetected: 1,
    trackingValid: true,
    confidence: 0.9,
    landmarks: [],
    missingLandmarks: [],
    angles: {},
    movementState: 'UP',
    stateHeldMs: 0,
    goalType: 'REPS',
    rep: { completed: false, count: 0, targetCount: 20, currentSet: 1, targetSets: 2 },
    hold: null,
    posture: { correct: true, score: 100 },
    errors: [],
    guidance: null,
    latencyMs: { decode: 0, inference: 0, analysis: 0, total: 0 },
    timestamp: '',
    ...over,
  };
}

const rep = (n: number, target = 20): RepCompletedData => ({
  sessionId: 's',
  repNumber: n,
  setNumber: 1,
  correct: true,
  score: 90,
  trackingConfidence: 0.9,
  totalReps: n,
  targetTotalReps: target,
  angleSummary: {},
  persisted: true,
});

let speaker: FakeSpeaker;
let coach: VoiceCoach;

function start(over: Partial<CoachContext> = {}) {
  speaker = new FakeSpeaker();
  coach = new VoiceCoach(speaker, () => speaker.now);
  coach.setContext({
    slug: 'knee-extension',
    side: 'LEFT',
    sideMode: 'LIMB',
    repsPerSet: 10,
    ...over,
  });
}

function run(ms: number, over: Partial<PoseUpdateData> = {}) {
  for (let t = 0; t < ms; t += FRAME_MS) {
    speaker.advance(FRAME_MS);
    coach.observe(frame(over));
  }
}

beforeEach(() => start());

describe('corrections', () => {
  it('says nothing while the exercise is going well', () => {
    run(20_000);
    expect(speaker.texts).toEqual([]);
  });

  it('ignores a fault that lasts less than a second', () => {
    run(700, { errors: [err('TRUNK_LEAN')] });
    run(3000);
    expect(speaker.texts).toEqual([]);
  });

  it('speaks once a fault has lasted, using the short wording', () => {
    run(1500, { errors: [err('TRUNK_LEAN')] });
    expect(speaker.texts).toEqual(['Sit upright']);
  });

  it('treats a one-frame dropout as the same fault', () => {
    run(700, { errors: [err('TRUNK_LEAN')] });
    run(FRAME_MS);
    run(700, { errors: [err('TRUNK_LEAN')] });
    expect(speaker.texts).toEqual(['Sit upright']);
  });

  it('does not nag: the same fault is repeated only every six seconds', () => {
    run(14_000, { errors: [err('TRUNK_LEAN')] });
    expect(speaker.said).toHaveLength(3);
    const gaps = speaker.said.slice(1).map((s, i) => s.at - speaker.said[i].at);
    gaps.forEach((gap) => expect(gap).toBeGreaterThanOrEqual(6000));
  });

  it('takes turns between two faults, with time to act on each', () => {
    run(10_000, { errors: [err('TRUNK_LEAN'), err('EXCESSIVE_MOVEMENT')] });
    expect(speaker.texts.slice(0, 2)).toEqual([
      'Sit upright',
      'Keep your thigh down',
    ]);
    const spoken = 400 + 'Sit upright'.length * 60;
    expect(speaker.said[1].at - speaker.said[0].at).toBeGreaterThanOrEqual(
      spoken + 1500,
    );
  });

  it('names the side to use when the wrong one moves', () => {
    run(1500, { errors: [err('WRONG_SIDE_MOVEMENT')] });
    expect(speaker.texts).toEqual(['Use your left leg']);
  });
});

describe('position problems', () => {
  const wrongView = err(
    'WRONG_CAMERA_VIEW',
    'critical',
    'Incorrect camera position - stand side-on. Counting is paused.',
  );

  it('interrupts a correction, because nothing is being counted', () => {
    run(1200, { errors: [err('TRUNK_LEAN')] });
    run(1300, { trackingValid: false, errors: [wrongView, err('TRUNK_LEAN')] });
    expect(speaker.texts).toEqual(['Sit upright', 'Turn sideways to the camera']);
  });

  it('says when the problem is fixed, once', () => {
    run(1500, { trackingValid: false, errors: [wrongView] });
    run(12_000);
    expect(speaker.texts).toEqual(['Turn sideways to the camera', 'Good. Carry on']);
  });

  it('names the one part that is out of frame', () => {
    run(2500, {
      trackingValid: false,
      missingLandmarks: ['left_ankle'],
      errors: [err('PARTIAL_BODY_VISIBLE', 'critical')],
    });
    expect(speaker.texts).toEqual(["I can't see your feet"]);
  });
});

describe('repetitions', () => {
  it('counts, and announces the end of a set but not of the last one', () => {
    for (const n of [1, 2, 10, 20]) {
      coach.repCompleted(rep(n));
      speaker.advance(5000);
    }
    expect(speaker.texts).toEqual([
      'One',
      'Two',
      'Ten. Set one complete',
      'Twenty',
    ]);
  });

  it('adds a hint when a repetition stopped short', () => {
    run(300, { movementState: 'DOWN', errors: [err('INCOMPLETE_ROM')] });
    coach.repCompleted(rep(3));
    expect(speaker.texts).toEqual(['Three. Straighten your knee']);
  });

  it('does not, when it only passed through on the way to full range', () => {
    run(300, { movementState: 'DOWN', errors: [err('INCOMPLETE_ROM')] });
    run(300, { movementState: 'DOWN' });
    run(300, { movementState: 'DOWN', errors: [err('INCOMPLETE_ROM')] });
    coach.repCompleted(rep(3));
    expect(speaker.texts).toEqual(['Three']);
  });

  it('judges each repetition on its own', () => {
    run(300, { movementState: 'DOWN', errors: [err('INCOMPLETE_ROM')] });
    coach.repCompleted(rep(1));
    speaker.advance(10_000);
    run(300, { movementState: 'DOWN' });
    coach.repCompleted(rep(2));
    expect(speaker.texts[1]).toBe('Two');
  });

  it('drops a count rather than say it late over a correction', () => {
    run(1200, { errors: [err('TRUNK_LEAN')] });
    coach.repCompleted(rep(4));
    speaker.advance(5000);
    expect(speaker.texts).toEqual(['Sit upright']);
  });

  it('encourages someone stuck part-way through', () => {
    run(3500, { movementState: 'GOING_DOWN' });
    expect(speaker.texts).toEqual(['Straighten your knee']);
  });

  it('explains the starting position if they never reach it', () => {
    run(4000, { movementState: 'IDLE', guidance: 'Sit with your left knee bent.' });
    expect(speaker.texts).toEqual(['Sit with your left knee bent.']);
  });
});

it('tells someone sitting up to lie down for a leg raise', () => {
  start({ slug: 'straight-leg-raise', side: null, sideMode: 'NONE' });
  run(1500, {
    trackingValid: false,
    errors: [
      err('TRUNK_LEAN', 'warning', 'Lie flat on your back. Counting is paused.'),
    ],
  });
  expect(speaker.texts).toEqual(['Lie flat on your back']);
});

describe("the patient's own target", () => {
  const range = (current: number, target = 40, calibrating = false) => ({
    range: { current, target, best: 50, calibrating },
  });
  const attempt = (furthest: number, target = 40) => {
    run(300, { movementState: 'GOING_DOWN', ...range(furthest, target) });
    run(300, { movementState: 'UP', ...range(0, target) });
  };

  it('asks for a comfortable first repetition, once', () => {
    run(15_000, { movementState: 'UP', ...range(0, 8, true) });
    expect(speaker.texts).toEqual(['Go as far as is comfortable']);
  });

  it('asks for a little more after a try that fell short', () => {
    attempt(30);
    expect(speaker.texts).toEqual(['Straighten your knee']);
  });

  it('says nothing about a sway', () => {
    attempt(12);
    expect(speaker.texts).toEqual([]);
  });

  it('says nothing about a try that got there', () => {
    run(300, { movementState: 'GOING_DOWN', ...range(30) });
    run(300, { movementState: 'DOWN', ...range(41) });
    run(300, { movementState: 'GOING_UP', ...range(30) });
    run(300, { movementState: 'UP', ...range(0) });
    expect(speaker.texts).toEqual([]);
  });

  it('reassures when the target comes down, even if it has to wait', () => {
    attempt(30);
    run(1000, { movementState: 'GOING_DOWN', ...range(30) });
    run(3000, { movementState: 'UP', ...range(0, 24) });
    expect(speaker.texts).toEqual([
      'Straighten your knee',
      "That's fine. Only go as far as is comfortable",
    ]);
  });

  it('announces a new best with the count', () => {
    coach.repCompleted({ ...rep(3), newBest: true });
    expect(speaker.texts).toEqual(['Three. New best']);
  });
});

describe('held positions', () => {
  const hold = (held: number, active = true) => ({
    heldSeconds: held,
    targetSeconds: 60,
    remainingSeconds: 60 - held,
    progress: held / 60,
    active,
    streakSeconds: held,
    bestStreakSeconds: held,
  });

  it('marks the start, halfway and the last ten seconds', () => {
    for (let s = 0; s < 60; s += FRAME_MS / 1000) {
      speaker.advance(FRAME_MS);
      coach.observe(
        frame({ goalType: 'HOLD', movementState: 'HOLDING', hold: hold(s) }),
      );
    }
    expect(speaker.texts).toEqual([
      'Good. Hold it there',
      'Halfway there',
      'Ten seconds left',
    ]);
  });
});

describe('modes and endings', () => {
  it('"corrections only" does not count but still corrects', () => {
    coach.setMode('corrections');
    coach.repCompleted(rep(1));
    run(300, { movementState: 'DOWN', errors: [err('INCOMPLETE_ROM')] });
    coach.repCompleted(rep(2));
    expect(speaker.texts).toEqual(['Straighten your knee']);
  });

  it('"off" says nothing at all', () => {
    coach.setMode('off');
    run(5000, { errors: [err('TRUNK_LEAN')] });
    coach.repCompleted(rep(1));
    coach.announce('Get into position');
    coach.sessionComplete();
    expect(speaker.texts).toEqual([]);
  });

  it('says nothing after the exercise is complete', () => {
    coach.sessionComplete();
    speaker.advance(5000);
    run(5000, { errors: [err('TRUNK_LEAN')] });
    coach.repCompleted(rep(20));
    coach.connectionLost();
    expect(speaker.texts).toEqual(['Well done. Exercise complete']);
  });

  it('works again in the next session', () => {
    coach.sessionComplete();
    speaker.advance(5000);
    coach.reset();
    coach.repCompleted(rep(1));
    expect(speaker.texts.at(-1)).toBe('One');
  });
});

describe('choosing a voice', () => {
  const voice = (name: string, lang: string, localService: boolean) =>
    ({ name, lang, localService, default: false }) as SpeechSynthesisVoice;
  const online = voice('William Online (Natural)', 'en-AU', false);

  it('prefers one on the device, because online ones start too late', () => {
    const zira = voice('Microsoft Zira', 'en-US', true);
    expect(pickVoice([online, zira])).toBe(zira);
  });
  it('uses an online one rather than nothing, and never another language', () => {
    const french = voice('Hortense', 'fr-FR', true);
    expect(pickVoice([french, online])).toBe(online);
    expect(pickVoice([french])).toBeNull();
  });
});

/**
 * Against the real rules, for every exercise. The fixtures are the exact
 * configs the backend seeds; a backend test keeps them in step.
 */
describe('every real correction has a short spoken form', () => {
  const fixtures = resolve(
    process.cwd(),
    '../../services/pose-service/tests/fixtures',
  );
  const configs = Object.assign(
    {},
    ...['side', 'extended'].map((name) =>
      JSON.parse(
        readFileSync(resolve(fixtures, `${name}_exercise_rule_configs.json`), 'utf8'),
      ),
    ),
  ) as Record<
    string,
    {
      sideMode?: CoachContext['sideMode'];
      ruleConfig: { postureRules: { code: string; message?: string }[] };
    }
  >;

  it('covers all fifteen newer exercises', () => {
    expect(Object.keys(configs)).toHaveLength(15);
  });

  it.each(Object.keys(configs))('%s', (slug) => {
    const { sideMode = 'NONE', ruleConfig } = configs[slug];
    for (const rule of ruleConfig.postureRules) {
      const text = phraseFor(
        { code: rule.code, severity: 'warning', message: rule.message ?? '' },
        { slug, sideMode, side: sideMode === 'NONE' ? null : 'LEFT', missingLandmarks: [] },
      );
      expect(text, rule.code).toBeTruthy();
      expect(text).not.toContain('{');
      expect(text!.split(' ').length, text!).toBeLessThanOrEqual(8);
    }
  });
});
