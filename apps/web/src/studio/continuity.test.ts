// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { compilePlan } from '../architecture/compile.js';
import { templateById } from '../architecture/templates.js';
import { forgetLocalBuild, registerPlanBuild } from '../editor/builds.js';
import { lastMapId, openMap, placeOnMap } from './handoff.js';

afterEach(() => sessionStorage.clear());

describe('Studio handoffs', () => {
  it('reopens unchanged floorplans without duplicating documents or merging distinct plans', () => {
    const plan = templateById('office')!.build();
    const first = registerPlanBuild(plan.id, compilePlan(plan).program);
    expect(registerPlanBuild(plan.id, compilePlan(plan).program)).toBe(first);
    expect(registerPlanBuild('other-plan', compilePlan(plan).program)).not.toBe(first);
    const changed = registerPlanBuild(plan.id, compilePlan({ ...plan, storeyHeight: 8 }).program);
    expect(changed).not.toBe(first);
    forgetLocalBuild(changed);
    const fresh = registerPlanBuild(plan.id, compilePlan({ ...plan, storeyHeight: 8 }).program);
    expect(fresh).not.toBe(first);
  });

  it('targets the named map and does not replay the previous placement', () => {
    const remember = (world: string) => sessionStorage.setItem('craftmagic.studio.openDocuments', JSON.stringify({ world }));
    remember(placeOnMap('old', 'My map'));
    expect(placeOnMap('new', lastMapId())).toBe('/studio?mode=world&world=My+map&place=new');
    remember(openMap('next'));
    expect(lastMapId()).toBe('next');
    remember('https://other.invalid/studio?mode=world&world=bad');
    expect(lastMapId()).toBeNull();
    remember('/studio?build=other&world=bad');
    expect(lastMapId()).toBeNull();
  });
});
