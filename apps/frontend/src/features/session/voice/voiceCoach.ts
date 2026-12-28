import type {
  PoseError,
  PoseUpdateData,
  RepCompletedData,
} from '../../../types/api';
import { isFraming, phraseFor, type PhraseContext } from './phrases';

/**
 * When the voice speaks.
 *
 * Feedback arrives about seven times a second. A screen can show all of it; a
 * voice that tried would never stop talking, and a patient learns to ignore a
 * voice that nags. So a problem has to LAST before it is mentioned, only one
 * thing is said at a time, and the same thing is not said again straight away.
 *
 * No browser API is used here - the clock and the speaker are passed in - so
 * the rules can be tested without audio, and recorded clips can replace the
 * browser's voice later without touching them.
 */

export type VoiceMode = 'all' | 'corrections' | 'off';

export interface Speaker {
  /** Says one line. `onEnd` must be called exactly once unless cancelled. */
  speak(text: string, onEnd: () => void): void;
  cancel(): void;
}

/** Higher interrupts lower. Equal never interrupts equal. */
const PRIORITY = { CHATTER: 0, CORRECTION: 1, FRAMING: 2, FINAL: 3 } as const;

/** How long a problem must last before it is worth saying out loud. */
const PERSIST_MS = 1000;
const NOT_VISIBLE_PERSIST_MS = 2000;
/** A problem that flickers off for less than this is still the same problem. */
const DROPOUT_MS = 400;
/** Before repeating the same line. */
const REPEAT_MS = 6000;
/** Room lighting will not change in the next six seconds. */
const SLOW_REPEAT_MS = 30_000;
const SLOW_CODES = new Set(['LOW_CONFIDENCE', 'MULTIPLE_PEOPLE']);
/** Silence between two corrections, so the patient has time to act on one. */
const GAP_MS = 1500;
/** Part-way through the movement for this long means they have stopped short. */
const STALLED_MS = 3000;
const NOT_STARTED_MS = 3000;
const START_CUE_REPEAT_MS = 12_000;
const BACK_ON_TRACK_MS = 1000;
/** Less of the way to the target than this was a sway, not a try. */
const TRY_SHARE = 0.5;
/** Advice about a try is no use once the next one is well under way. */
const AFTER_TRY_MS = 4000;

const NUMBERS = [
  'Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight',
  'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen',
  'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen', 'Twenty',
];
const spokenNumber = (n: number) => NUMBERS[n] ?? String(n);

interface Sighting {
  since: number;
  last: number;
}

interface Candidate {
  key: string;
  text: string;
  priority: number;
  repeatMs: number;
}

export type CoachContext = Omit<PhraseContext, 'missingLandmarks'> & {
  repsPerSet: number;
};

export class VoiceCoach {
  private mode: VoiceMode = 'all';
  private context: CoachContext = {
    slug: '',
    side: null,
    sideMode: 'NONE',
    repsPerSet: 0,
  };

  private sightings = new Map<string, Sighting>();
  private lastSaid = new Map<string, number>();
  private speaking: number | null = null;
  /** Distinguishes the current line's onEnd from an interrupted one's. */
  private lineId = 0;
  private quietUntil = 0;
  private finished = false;

  /** A framing problem was announced and has not been seen to clear yet. */
  private awaitingAllClear = false;
  private trackingGoodSince: number | null = null;

  /** This repetition: did it get past "a little further"? */
  private shortfall: PoseError | null = null;
  private reachedFullRange = false;

  /** Personal targets. */
  private saidComfortable = false;
  private lastTarget: number | null = null;
  private tryFurthest = 0;
  private tryReached = false;
  private afterTry: { eased: boolean; at: number } | null = null;

  private holdActive = false;
  private saidHalfway = false;
  private saidTenSeconds = false;

  constructor(
    private readonly speaker: Speaker,
    private readonly now: () => number = () => performance.now(),
  ) {}

  setMode(mode: VoiceMode): void {
    this.mode = mode;
    if (mode === 'off') this.silence();
  }

  setContext(context: CoachContext): void {
    this.context = context;
  }

  /** Forget everything about the previous attempt; called at session start. */
  reset(): void {
    this.sightings.clear();
    this.lastSaid.clear();
    this.quietUntil = 0;
    this.finished = false;
    this.awaitingAllClear = false;
    this.trackingGoodSince = null;
    this.shortfall = null;
    this.reachedFullRange = false;
    this.saidComfortable = false;
    this.lastTarget = null;
    this.tryFurthest = 0;
    this.tryReached = false;
    this.afterTry = null;
    this.holdActive = false;
    this.saidHalfway = false;
    this.saidTenSeconds = false;
  }

  silence(): void {
    this.lineId += 1;
    this.speaking = null;
    this.speaker.cancel();
  }

  /**
   * The page is going away. The closing "Exercise complete" is left to finish
   * over the report screen; anything else is about an exercise that is over.
   */
  dispose(): void {
    if (!this.finished) this.silence();
  }

  /** Says a line now, whatever else is going on (session start, voice test). */
  announce(text: string): void {
    if (this.mode === 'off') return;
    this.say(text, PRIORITY.FINAL);
  }

  // --- the three things that happen in a session --------------------------

  observe(pose: PoseUpdateData): void {
    if (this.mode === 'off' || this.finished) return;
    const now = this.now();

    this.trackRange(pose);
    this.watchTry(pose, now);
    const best = [
      ...this.candidates(pose, now),
      ...this.afterTryLine(now),
    ].sort(
      (a, b) =>
        b.priority - a.priority ||
        // Between equals, whatever has gone unsaid longest - otherwise two
        // simultaneous faults would mean only ever hearing about the first.
        (this.lastSaid.get(a.key) ?? -Infinity) -
          (this.lastSaid.get(b.key) ?? -Infinity),
    )[0];

    if (best) {
      if (this.trySay(best, now) && best.priority === PRIORITY.FRAMING) {
        this.awaitingAllClear = true;
        this.trackingGoodSince = null;
      }
      return;
    }
    if (this.allClear(pose, now)) return;
    this.observeHold(pose, now);
  }

  repCompleted(rep: RepCompletedData): void {
    this.afterTry = null;
    const shortfall = this.reachedFullRange ? null : this.shortfall;
    this.shortfall = null;
    this.reachedFullRange = false;
    if (this.mode === 'off' || this.finished) return;

    const now = this.now();
    const hint = shortfall && this.phrase(shortfall, []);
    const hintDue =
      hint && this.due(shortfall.code, REPEAT_MS, now) ? hint : null;

    const { repsPerSet } = this.context;
    const endOfSet =
      repsPerSet > 0 &&
      rep.repNumber % repsPerSet === 0 &&
      rep.repNumber < rep.targetTotalReps;

    const count =
      this.mode === 'all'
        ? spokenNumber(rep.repNumber) +
          (endOfSet
            ? `. Set ${spokenNumber(rep.repNumber / repsPerSet).toLowerCase()} complete`
            : '') +
          (rep.newBest ? '. New best' : '')
        : null;

    const line = [count, hintDue].filter(Boolean).join('. ');
    if (!line) return;
    // A count that has to wait is a wrong count by the time it is heard.
    if (this.speaking !== null && this.speaking >= PRIORITY.CORRECTION) return;
    if (hintDue && shortfall) this.lastSaid.set(shortfall.code, now);
    this.say(line, hintDue ? PRIORITY.CORRECTION : PRIORITY.CHATTER);
  }

  /** The prescription is done. The last thing this session says. */
  sessionComplete(): void {
    if (this.mode === 'off' || this.finished) return;
    this.finished = true;
    this.say('Well done. Exercise complete', PRIORITY.FINAL);
  }

  connectionLost(): void {
    if (this.mode === 'off' || this.finished) return;
    this.say('Connection lost. Please check the screen', PRIORITY.FRAMING);
  }

  // --- choosing what to say ----------------------------------------------

  private candidates(pose: PoseUpdateData, now: number): Candidate[] {
    const found: Candidate[] = [];

    for (const error of pose.errors) {
      const text = this.phrase(error, pose.missingLandmarks);
      if (!text) continue;
      const framing = isFraming(error);
      // Someone still walking into position is not a problem yet.
      const persist =
        error.code === 'NO_PERSON_DETECTED' ||
        error.code === 'PARTIAL_BODY_VISIBLE'
          ? NOT_VISIBLE_PERSIST_MS
          : PERSIST_MS;
      if (this.lastedFor(error.code, now) < persist) continue;
      found.push({
        key: error.code,
        text,
        priority: framing ? PRIORITY.FRAMING : PRIORITY.CORRECTION,
        repeatMs: SLOW_CODES.has(error.code) ? SLOW_REPEAT_MS : REPEAT_MS,
      });
    }
    if (found.length > 0 || !pose.trackingValid || pose.goalType !== 'REPS') {
      return found;
    }

    if (
      pose.range?.calibrating &&
      pose.movementState === 'UP' &&
      !this.saidComfortable
    ) {
      return [
        {
          key: '~comfortable',
          text: 'Go as far as is comfortable',
          priority: PRIORITY.CORRECTION,
          repeatMs: Infinity,
        },
      ];
    }

    // Nothing is wrong, but nothing is happening either.
    if (
      pose.movementState === 'GOING_DOWN' &&
      this.lastedFor('~stalled', now) >= STALLED_MS
    ) {
      const text = this.phrase(
        { code: 'INCOMPLETE_ROM', severity: 'warning', message: '' },
        [],
      );
      if (text) {
        found.push({
          // Shares its key with the real error: it is the same sentence.
          key: 'INCOMPLETE_ROM',
          text,
          priority: PRIORITY.CORRECTION,
          repeatMs: REPEAT_MS,
        });
      }
    }
    if (
      pose.movementState === 'IDLE' &&
      pose.guidance &&
      this.lastedFor('~notStarted', now) >= NOT_STARTED_MS
    ) {
      found.push({
        key: '~notStarted',
        text: pose.guidance,
        priority: PRIORITY.CORRECTION,
        repeatMs: START_CUE_REPEAT_MS,
      });
    }
    return found;
  }

  private phrase(error: PoseError, missingLandmarks: string[]): string | null {
    return phraseFor(error, { ...this.context, missingLandmarks });
  }

  /** Records a sighting and returns how long it has been going on. */
  private lastedFor(key: string, now: number): number {
    const seen = this.sightings.get(key);
    if (!seen || now - seen.last > DROPOUT_MS) {
      this.sightings.set(key, { since: now, last: now });
      return 0;
    }
    seen.last = now;
    return now - seen.since;
  }

  /**
   * A shallow repetition is over in a fraction of a second, far too quickly
   * to outlast PERSIST_MS, so it is judged when the repetition ends instead.
   * Every repetition passes through "a little further" on its way to full
   * range; only one that never got beyond it fell short.
   */
  private trackRange(pose: PoseUpdateData): void {
    if (!pose.trackingValid || pose.movementState !== 'DOWN') return;
    const short = pose.errors.find((e) => e.code === 'INCOMPLETE_ROM');
    if (short) this.shortfall = short;
    else this.reachedFullRange = true;
  }

  /**
   * Feedback on a try that did not reach the patient's own target.
   *
   * It is over before any fault could outlast PERSIST_MS, and no repetition
   * event will follow to hang a hint on, so it is noted when they return to
   * the start and kept for a moment in case something else is being said.
   */
  private watchTry(pose: PoseUpdateData, now: number): void {
    const { range } = pose;
    if (!range || !pose.trackingValid) return;

    if (pose.movementState === 'DOWN') this.tryReached = true;
    if (pose.movementState === 'UP') {
      if (!this.tryReached && this.tryFurthest >= range.target * TRY_SHARE) {
        this.afterTry = { eased: false, at: now };
      }
      this.tryFurthest = 0;
      this.tryReached = false;
    } else {
      this.tryFurthest = Math.max(this.tryFurthest, range.current);
    }

    // Two short tries bring the target down. Said out loud, because they have
    // just been asked for more and may well be straining.
    if (this.lastTarget !== null && range.target < this.lastTarget - 1) {
      this.afterTry = { eased: true, at: now };
    }
    this.lastTarget = range.target;
  }

  private afterTryLine(now: number): Candidate[] {
    if (!this.afterTry) return [];
    if (now - this.afterTry.at > AFTER_TRY_MS) {
      this.afterTry = null;
      return [];
    }
    const text = this.afterTry.eased
      ? "That's fine. Only go as far as is comfortable"
      : this.phrase(
          { code: 'INCOMPLETE_ROM', severity: 'warning', message: '' },
          [],
        );
    if (!text) return [];
    return [
      {
        key: this.afterTry.eased ? '~eased' : 'INCOMPLETE_ROM',
        text,
        priority: PRIORITY.CORRECTION,
        repeatMs: this.afterTry.eased ? 0 : REPEAT_MS,
      },
    ];
  }

  /** The patient cannot see that they fixed it, so they are told. */
  private allClear(pose: PoseUpdateData, now: number): boolean {
    if (!this.awaitingAllClear) return false;
    if (!pose.trackingValid) {
      this.trackingGoodSince = null;
      return false;
    }
    this.trackingGoodSince ??= now;
    if (now - this.trackingGoodSince < BACK_ON_TRACK_MS) return false;
    if (this.speaking !== null) return false;
    this.awaitingAllClear = false;
    this.say('Good. Carry on', PRIORITY.CORRECTION);
    return true;
  }

  private observeHold(pose: PoseUpdateData, now: number): void {
    const { hold } = pose;
    if (this.mode !== 'all' || !hold || hold.targetSeconds <= 0) return;
    const started = hold.active && !this.holdActive;
    this.holdActive = hold.active;
    if (this.speaking !== null) return;

    if (started && this.due('~hold', REPEAT_MS, now)) {
      this.lastSaid.set('~hold', now);
      this.say('Good. Hold it there', PRIORITY.CHATTER);
    } else if (!this.saidTenSeconds && hold.remainingSeconds <= 10) {
      this.saidTenSeconds = true;
      this.saidHalfway = true;
      if (hold.targetSeconds > 15 && hold.remainingSeconds > 5) {
        this.say('Ten seconds left', PRIORITY.CHATTER);
      }
    } else if (
      !this.saidHalfway &&
      hold.targetSeconds >= 40 &&
      hold.heldSeconds >= hold.targetSeconds / 2
    ) {
      this.saidHalfway = true;
      this.say('Halfway there', PRIORITY.CHATTER);
    }
  }

  // --- saying it -----------------------------------------------------------

  private due(key: string, repeatMs: number, now: number): boolean {
    const last = this.lastSaid.get(key);
    return last === undefined || now - last >= repeatMs;
  }

  private trySay(line: Candidate, now: number): boolean {
    if (!this.due(line.key, line.repeatMs, now)) return false;
    if (this.speaking !== null) {
      if (line.priority <= this.speaking) return false;
    } else if (line.priority < PRIORITY.FRAMING && now < this.quietUntil) {
      return false;
    }
    this.lastSaid.set(line.key, now);
    if (line.key === '~comfortable') this.saidComfortable = true;
    if (line.key === '~eased' || line.key === 'INCOMPLETE_ROM') {
      this.afterTry = null;
    }
    this.say(line.text, line.priority);
    return true;
  }

  private say(text: string, priority: number): void {
    if (this.speaking !== null) this.speaker.cancel();
    this.lineId += 1;
    const id = this.lineId;
    this.speaking = priority;
    this.speaker.speak(text, () => {
      if (id !== this.lineId) return; // this line was interrupted
      this.speaking = null;
      if (priority >= PRIORITY.CORRECTION) {
        this.quietUntil = this.now() + GAP_MS;
      }
    });
  }
}
