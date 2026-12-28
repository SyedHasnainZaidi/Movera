import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { EXERCISE_SEEDS } from '../../prisma/seed-exercises';
import { KNOWN_ERROR_CODES } from '../internal/internal.service';

/**
 * Keeps the pose service's copy of the neck, waist, shoulder and mobility rule
 * configs identical to the seeds, exactly as side-exercise-configs.spec.ts
 * does for the earlier side-specific exercises.
 *
 * After a deliberate threshold change, refresh the copy with
 *   UPDATE_FIXTURE=1 npx jest extended-exercise-configs
 */
const FIXTURE = resolve(
  __dirname,
  '../../../../services/pose-service/tests/fixtures/extended_exercise_rule_configs.json',
);

const SLUGS = [
  'neck-flexion',
  'neck-extension',
  'seated-trunk-rotation',
  'seated-side-bending',
  'standing-side-bends',
  'front-arm-raise',
  'shoulder-external-rotation',
  'wall-arm-slides',
  'sit-to-stand',
  'heel-to-toe-raises',
];

const seedOf = (slug: string) => EXERCISE_SEEDS.find((e) => e.slug === slug)!;

describe('neck, waist, shoulder and mobility exercises', () => {
  if (process.env.UPDATE_FIXTURE) {
    const copy = Object.fromEntries(
      SLUGS.map((slug) => {
        const seed = seedOf(slug);
        return [
          slug,
          {
            sideMode: seed.sideMode ?? 'NONE',
            recommendedView: seed.recommendedView,
            ruleConfig: seed.ruleConfig,
          },
        ];
      }),
    );
    writeFileSync(FIXTURE, JSON.stringify(copy, null, 2) + '\n');
  }
  const fixture = JSON.parse(readFileSync(FIXTURE, 'utf8')) as Record<
    string,
    unknown
  >;

  it('brings the library to twenty distinct exercises', () => {
    expect(new Set(EXERCISE_SEEDS.map((e) => e.slug)).size).toBe(20);
    expect(EXERCISE_SEEDS).toHaveLength(20);
  });

  it.each(SLUGS)('%s matches the pose-service test fixture', (slug) => {
    const seed = seedOf(slug);
    expect(fixture[slug]).toEqual(
      JSON.parse(
        JSON.stringify({
          sideMode: seed.sideMode ?? 'NONE',
          recommendedView: seed.recommendedView,
          ruleConfig: seed.ruleConfig,
        }),
      ),
    );
  });

  it.each(SLUGS)('%s is complete and uses only accepted codes', (slug) => {
    const seed = seedOf(slug);
    expect(seed.isActive).toBe(true);
    expect(seed.instructions.length).toBeGreaterThan(50);
    expect(seed.framingInstructions.length).toBeGreaterThan(50);
    const movement = seed.ruleConfig!.movementStateConfig!;
    expect(typeof movement.positioning).toBe('string');
    expect(Object.keys(movement.cues as object).sort()).toEqual(
      ['DOWN', 'GOING_DOWN', 'GOING_UP', 'IDLE', 'REP', 'UP'],
    );
    const defined = Object.keys(seed.ruleConfig!.angleDefinitions);
    expect(defined).toContain(movement.primaryAngle);
    for (const rule of seed.ruleConfig!.postureRules) {
      expect(KNOWN_ERROR_CODES.has(String(rule.code))).toBe(true);
      expect(defined).toContain(rule.angle);
    }
  });

  it('has sided configs exactly where the patient is asked for a side', () => {
    for (const slug of SLUGS) {
      const seed = seedOf(slug);
      const templated = JSON.stringify(seed.ruleConfig).includes('{side}');
      expect(templated).toBe((seed.sideMode ?? 'NONE') !== 'NONE');
    }
  });
});
