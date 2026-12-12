// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ViewportStatus } from '../../editor/ViewportStatus.js';
import { PlanCanvas } from '../../architecture/PlanCanvas.js';
import { createPlan } from '../../architecture/plan.js';
import { turnFurniture } from '../../architecture/furniture.js';
import { readLayout } from './layout.js';
import { BrushSize } from './CanvasTools.js';

afterEach(cleanup);

it('changes tools, brush size, shape and material without a dock', () => {
  const onTool = vi.fn(), onStep = vi.fn(), onShape = vi.fn(), onMaterial = vi.fn();
  render(<ViewportStatus tool="place" block="minecraft:oak_planks" brushRadius={1}
    brushShape="ball" symmetry={false} layer={null} isolate={false} topLayer={15}
    recent={['minecraft:oak_planks','minecraft:stone']} onTool={onTool}
    onStep={onStep} onShape={onShape} onMaterial={onMaterial} />);
  fireEvent.change(screen.getByLabelText('Canvas tool'), { target: { value: 'line' } });
  expect(onTool).toHaveBeenCalledWith('line');
  fireEvent.click(screen.getByLabelText('Increase brush size'));
  expect(onStep).toHaveBeenCalledWith(1);
  fireEvent.click(screen.getByLabelText('Switch to square brush'));
  expect(onShape).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByLabelText('Switch to Stone'));
  expect(onMaterial).toHaveBeenCalledWith('minecraft:stone');
});

it('stops at both terrain brush limits', () => {
  const step = vi.fn();
  const ui = render(<BrushSize radius={0} max={128} onStep={step} />);
  fireEvent.click(screen.getByLabelText('Decrease brush size'));
  ui.rerender(<BrushSize radius={128} max={128} onStep={step} />);
  fireEvent.click(screen.getByLabelText('Increase brush size'));
  expect(step).not.toHaveBeenCalled();
});

it('keeps independent canvas layouts and migrates an older preference', () => {
  const old = { version: 1, split: 'preview' };
  expect(readLayout(JSON.stringify(old)).worldSplit).toBe('preview');
  expect(readLayout(JSON.stringify({ ...old, worldSplit: 'primary' })))
    .toMatchObject({ split: 'preview', worldSplit: 'primary' });
});

it('uses the chosen furniture and its current facing on every drop, and panning adds nothing', () => {
  const props = { plan: createPlan(), floorIndex: 0, selectedIds: [], unreachable: new Set<string>(),
    showBelow: false, onSelect: vi.fn(), onSelectMany: vi.fn(), onBeginGesture: vi.fn(),
    onCreate: vi.fn(), onPreview: vi.fn(), onNotice: vi.fn() };
  const ui = render(<PlanCanvas {...props} tool="furnish" furniture={{ itemId: 'bench', facing: 'south' }} />);
  const svg = screen.getByRole('application');
  Object.defineProperty(svg, 'setPointerCapture', { value: vi.fn() });
  const click = () => {
    fireEvent(svg, new MouseEvent('pointerdown', { bubbles: true, clientX: 70, clientY: 84 }));
    fireEvent(svg, new MouseEvent('pointerup', { bubbles: true, clientX: 70, clientY: 84 }));
  };
  click();
  expect(props.onCreate).toHaveBeenLastCalledWith(expect.objectContaining({ itemId: 'bench', facing: 'south' }));
  ui.rerender(<PlanCanvas {...props} tool="furnish" furniture={{ itemId: 'bed', facing: turnFurniture('south') }} />);
  click();
  expect(props.onCreate).toHaveBeenLastCalledWith(expect.objectContaining({ itemId: 'bed', facing: 'west' }));
  ui.rerender(<PlanCanvas {...props} tool="pan" />);
  click();
  expect(props.onCreate).toHaveBeenCalledTimes(2);
  expect(props.onBeginGesture).not.toHaveBeenCalled();
});
