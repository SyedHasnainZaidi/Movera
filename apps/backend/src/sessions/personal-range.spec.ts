import { RANGE_ANGLE, rangeOf, rangesOf, startingRange } from './personal-range';

const rep = (max: unknown) => ({
  angleSummary: { [RANGE_ANGLE]: { min: 0, max, mean: 5 } } as never,
});

describe('personal range', () => {
  it('reads the furthest point of a repetition', () => {
    expect(rangeOf(rep(42.5).angleSummary)).toBe(42.5);
  });

  it('ignores repetitions stored before ranges were, and nonsense', () => {
    expect(
      rangesOf([
        { angleSummary: { knee: { min: 1, max: 2, mean: 1 } } },
        { angleSummary: null },
        { angleSummary: [] },
        rep('40'),
        rep(0),
        rep(31),
      ]),
    ).toEqual([31]);
  });

  it('knows nothing the first time', () => {
    expect(startingRange([], [])).toEqual({ recent: null, best: null });
    expect(startingRange([], [[], []])).toEqual({ recent: null, best: null });
  });

  it('starts from what they usually managed last time, not their best', () => {
    expect(startingRange([], [[40, 42, 55], [60]])).toEqual({
      recent: 42,
      best: 60,
    });
  });

  it('skips a newer session that recorded no range', () => {
    expect(startingRange([], [[], [30, 32]]).recent).toBe(31);
  });

  it('carries on with this session after a dropped connection', () => {
    expect(startingRange([50, 45], [[30]])).toEqual({ recent: 50, best: 50 });
  });
});
