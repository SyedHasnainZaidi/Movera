import type { Prisma } from '@prisma/client';

/**
 * How far a patient moved, read back out of stored repetitions.
 *
 * The pose service reports it beside the measured angles under this name
 * (RANGE_ANGLE in services/pose-service/app/exercises/base.py), so it needed
 * no new column: every repetition's angleSummary already has room for it.
 */
export const RANGE_ANGLE = 'movementRange';

/** Degrees moved in one repetition or session, or null if not recorded. */
export function rangeOf(angles: Prisma.JsonValue | undefined): number | null {
  if (!angles || typeof angles !== 'object' || Array.isArray(angles)) {
    return null;
  }
  const stat = (angles as Record<string, unknown>)[RANGE_ANGLE];
  const max = (stat as { max?: unknown } | null | undefined)?.max;
  return typeof max === 'number' && Number.isFinite(max) && max > 0
    ? max
    : null;
}

export function rangesOf(
  reps: { angleSummary: Prisma.JsonValue }[],
): number[] {
  return reps
    .map((rep) => rangeOf(rep.angleSummary))
    .filter((value): value is number => value !== null);
}

/**
 * What the next session should start from.
 *
 * `current` is this session's own repetitions: a patient whose connection
 * dropped carries on with the target they had. Otherwise it is what they
 * USUALLY managed last time - the median, not the maximum, because opening
 * with their best-ever is asking a stiff joint for too much on day two.
 *
 * `previous` is newest first.
 */
export function startingRange(
  current: number[],
  previous: number[][],
): { recent: number | null; best: number | null } {
  const all = [...current, ...previous.flat()];
  if (all.length === 0) return { recent: null, best: null };
  const last = previous.find((ranges) => ranges.length > 0) ?? [];
  return {
    recent: current.length > 0 ? Math.max(...current) : median(last),
    best: Math.max(...all),
  };
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}
