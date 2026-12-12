// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createWorld, type WorldPlacement } from '@craftmagic/core';
import type { ComponentLibrary } from '../library/components.js';
import { PlacementsPanel, StructureShelf } from './PlacementsPanel.js';
import { offerPlot, plotFromView, readPlot } from './plotContext.js';

afterEach(cleanup);

const placement: WorldPlacement = {
  id: 'one', buildId: 'row', x: 8, y: 1, z: 8, anchor: 'surface', turns: 0,
  name: 'Tower', w: 4, h: 12, d: 4,
};

function library(): ComponentLibrary {
  return {
    shelf: [{ id: 'row', name: 'Tower', w: 4, h: 12, d: 4, blockCount: 30, kind: 'structure', detached: false }],
    catalogue: new Map(), status: 'ready', loading: new Set(), failed: new Set(),
    load: vi.fn(), reload: vi.fn(),
  };
}

it('recovers from a filter with no matches without suggesting the library is empty', () => {
  const onAdd = vi.fn();
  render(<StructureShelf library={library()} onAdd={onAdd} />);
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'bridge' } });
  fireEvent.click(screen.getByRole('button', { name: 'Show all components' }));
  fireEvent.click(screen.getByRole('button', { name: /Tower/ }));
  expect(onAdd).toHaveBeenCalledWith(expect.objectContaining({ id: 'row' }));
});

it('explains shared changes and opens the selected copy in either editor', () => {
  const doc = createWorld();
  doc.placements = [placement, { ...placement, id: 'two', x: 30 }];
  const onOpenBuild = vi.fn(), onDrawPlan = vi.fn();
  render(<PlacementsPanel doc={doc} library={library()} selected="two"
    onOpenBuild={onOpenBuild} onDrawPlan={onDrawPlan} onSelect={vi.fn()} onAdd={vi.fn()}
    onUpdate={vi.fn()} onDuplicate={vi.fn()} onRemove={vi.fn()} onFrame={vi.fn()} />);
  expect(screen.getByText(/updates all 2 copies/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Edit blocks' }));
  fireEvent.click(screen.getByRole('button', { name: 'Open plan' }));
  expect(onOpenBuild).toHaveBeenCalledWith(doc.placements[1]);
  expect(onDrawPlan).toHaveBeenCalledWith(doc.placements[1]);
});

it('keeps terrain attached only to the source build', () => {
  const plot = plotFromView({
    size: { x: 1, y: 1, z: 1 }, palette: ['minecraft:air'], voxels: new Uint16Array(1),
  }, { rx0: 0, rz0: 0, rx1: 0, rz1: 0 }, 64, placement);
  offerPlot(plot);
  expect(readPlot('row')).toBe(plot);
  expect(readPlot('another')).toBeNull();
  expect(readPlot(null)).toBeNull();
});
