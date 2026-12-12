import { describe, expect, it } from 'vitest';
import { expand } from '@craftmagic/core';
import { compilePlan } from './compile.js';
import { addStarterRoom, TEMPLATES } from './templates.js';
import { createPlan } from './plan.js';
import { validatePlan } from './validate.js';

describe('templates', () => {
  for (const template of TEMPLATES) {
    describe(template.name, () => {
      it('compiles and expands without an error', () => {
        const { program, warnings } = compilePlan(template.build());
        const result = expand(program);

        expect(warnings).toEqual([]);
        expect(result.errors).toEqual([]);
        // The empty site is the one that is meant to build nothing.
        if (template.id !== 'blank') expect(result.blockCount).toBeGreaterThan(0);
      });

      it('is a building someone can actually walk around', () => {
        // A starting point that opens with problems teaches the wrong lesson about what the
        // checks mean, so every template has to pass the same ones a hand-drawn plan does.
        const blocking = validatePlan(template.build()).issues.filter(
          (issue) => issue.level !== 'info',
        );

        expect(blocking.map((issue) => `${issue.code}: ${issue.message}`)).toEqual([]);
      });
    });
  }
});

describe('first room', () => {
  it.each([1, 2])('centres an accessible room on a custom site with %i-block walls', wallThickness => {
    const draft = createPlan({ name: 'My draft', wallThickness, site: { x: 32, z: 24 } });
    const { plan, room } = addStarterRoom(draft);
    expect(draft.floors[0]?.items).toHaveLength(0);
    expect(plan.id).toBe(draft.id);
    expect(plan.name).toBe(draft.name);
    expect(room.rect).toEqual({ x: 11, z: 8, w: 10, d: 8 });
    expect(validatePlan(plan).issues.filter(issue => issue.level !== 'info')).toEqual([]);
    expect(expand(compilePlan(plan).program).blockCount).toBeGreaterThan(0);
  });
});
