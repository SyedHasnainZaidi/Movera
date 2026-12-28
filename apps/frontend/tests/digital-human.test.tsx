import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  BONE_COUNT,
  FLOATS_PER_VERTEX,
  loadBodyMesh,
} from '../src/components/digital-human/body';
import { DigitalHuman } from '../src/components/digital-human/DigitalHuman';
import { Rig, type Attention } from '../src/components/digital-human/rig';

const DEGREES = 180 / Math.PI;
const away: Attention = { active: false, x: 0, y: 0 };
const near: Attention = { active: true, x: 0, y: 0 };

function run(rig: Rig, seconds: number, attention: Attention) {
  for (let t = 0; t < seconds; t += 1 / 60) rig.step(1 / 60, attention);
  return rig.pose.abduction.map((angle) => angle * DEGREES);
}

describe('digital human', () => {
  it('builds a complete, human-sized, symmetrical body', async () => {
    const { vertices, indices } = await loadBodyMesh();
    const count = vertices.length / FLOATS_PER_VERTEX;
    expect(vertices.every(Number.isFinite)).toBe(true);
    expect(Math.max(...indices)).toBeLessThan(count);

    let low = Infinity;
    let high = -Infinity;
    let left = 0;
    let right = 0;
    let bone = 0;
    for (let i = 0; i < count; i++) {
      const at = i * FLOATS_PER_VERTEX;
      const x = vertices[at] as number;
      const y = vertices[at + 1] as number;
      low = Math.min(low, y);
      high = Math.max(high, y);
      left = Math.max(left, x);
      right = Math.min(right, x);
      bone = Math.max(bone, vertices[at + 9] as number);
    }
    expect(bone).toBeLessThan(BONE_COUNT);
    expect(high - low).toBeGreaterThan(1.7);
    expect(high - low).toBeLessThan(1.9);
    expect(left + right).toBeCloseTo(0, 3);
  }, 20_000);

  it('raises both arms for a pointer and lowers them when it leaves', () => {
    const rig = new Rig();
    expect(Math.max(...run(rig, 1, away))).toBeLessThan(20);
    expect(Math.min(...run(rig, 4, near))).toBeGreaterThan(110);
    // Ends between two of its own exercises, at rest.
    expect(Math.max(...run(rig, 7, away))).toBeLessThan(20);
  });

  it('exercises by itself, and never jumps between frames', () => {
    const rig = new Rig();
    let previous = run(rig, 0.02, away);
    let highest = 0;
    let largestStep = 0;
    for (let i = 0; i < 60 * 65; i++) {
      // The pointer comes and goes half way through a movement.
      const now = run(rig, 0.01, i > 300 && i < 360 ? near : away);
      now.forEach((angle, side) => {
        highest = Math.max(highest, angle);
        largestStep = Math.max(
          largestStep,
          Math.abs(angle - (previous[side] as number)),
        );
      });
      previous = now;
    }
    expect(highest).toBeGreaterThan(80);
    expect(largestStep).toBeLessThan(3);
    // Over a minute of movement, which a busy machine needs longer to step.
  }, 20_000);

  it('still renders, described, where it cannot be drawn', () => {
    render(<DigitalHuman />);
    expect(
      screen.getByRole('img', { name: /wireframe figure/i }),
    ).toBeInTheDocument();
  });
});
