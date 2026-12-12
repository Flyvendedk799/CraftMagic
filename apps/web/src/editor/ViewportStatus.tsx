import { colorOf, displayName, type BlockRef } from '@craftmagic/core';
import { useRevealDock } from '../studio/workspace/Docks.js';
import { ToolIcon } from './ToolIcons.js';
import { BrushSize, CanvasTool } from '../studio/workspace/CanvasTools.js';
import { MAX_BRUSH_RADIUS } from './tools/brush.js';
import { TOOLS, TOOL_BY_ID, type ToolId } from './toolset.js';
import type { BrushShape } from './tools/brush.js';

export interface ViewportStatusProps {
  tool: ToolId;
  block: BlockRef;
  brushRadius: number;
  brushShape: BrushShape;
  symmetry: boolean;
  layer: number | null;
  isolate: boolean;
  topLayer: number;
  onTool?: (tool: ToolId) => void;
  onStep?: (step: number) => void;
  onShape?: () => void;
  recent?: string[];
  onMaterial?: (block: string) => void;
}

export function ViewportStatus({
  tool,
  block,
  brushRadius,
  brushShape,
  symmetry,
  layer,
  isolate,
  topLayer, onTool, onStep, onShape, recent, onMaterial,
}: ViewportStatusProps) {
  const toolSpec = TOOL_BY_ID[tool];
  const reveal = useRevealDock();
  const Control = reveal ? 'button' : 'div';
  function openPanel(tab: 'tools' | 'assets') {
    reveal?.('left', tab);
    requestAnimationFrame(() => {
      const panel = document.getElementById(`dock-left-${tab}`);
      panel?.querySelector('#studio-section-tools')?.dispatchEvent(new Event('studio:open-section'));
      requestAnimationFrame(() => {
        const target = panel?.querySelector<HTMLElement>(
          tab === 'assets' ? '.material-browser input' : '.tools__tool[aria-pressed="true"]',
        );
        target?.focus({ preventScroll: true });
        target?.scrollIntoView({ block: 'nearest' });
      });
    });
  }

  return (
    <div
      className="hud hud--viewport-status"
      role="status"
      aria-label="Active tool and layer feedback"
    >
      {onTool ? <CanvasTool tools={TOOLS} value={tool} onChange={onTool} /> : <Control
        onClick={reveal ? () => openPanel('tools') : undefined}
        aria-label={reveal ? `Open tools · ${toolSpec.label}` : undefined}
        className="viewport-status__item viewport-status__item--tool"
        title={reveal ? 'Open editing tools' : toolSpec.hint}
      >
        <ToolIcon tool={tool} />
        <span className="viewport-status__label">{toolSpec?.label ?? tool}</span>
        <kbd className="viewport-status__key">{toolSpec?.key}</kbd>
      </Control>}

      {toolSpec?.needsBlock && (
        <Control
          onClick={reveal ? () => openPanel('assets') : undefined}
          aria-label={reveal ? `Choose material · ${displayName(block)}` : undefined}
          className="viewport-status__item viewport-status__item--block"
          title={reveal ? 'Open block library' : displayName(block)}
        >
          <span
            className="viewport-status__swatch"
            style={{ backgroundColor: `rgb(${colorOf(block).join(' ')})` }}
            aria-hidden="true"
            data-testid="block-swatch"
          />
          <span className="viewport-status__block-name">{displayName(block)}</span>
          {reveal && <span aria-hidden="true">▾</span>}
        </Control>
      )}

      {toolSpec.needsBlock && onMaterial && recent && recent.length > 1 && (
        <div className="build-swatches" role="group" aria-label="Recent materials">
          {recent.filter(id => id !== block).map(id => (
            <button type="button" key={id} title={displayName(id)}
              aria-label={`Switch to ${displayName(id)}`} onClick={() => onMaterial(id)}>
              <span style={{ backgroundColor: `rgb(${colorOf(id).join(' ')})` }} />
            </button>
          ))}
        </div>
      )}
      {toolSpec.usesBrush && onStep && (
        <BrushSize diameter radius={brushRadius} max={MAX_BRUSH_RADIUS} onStep={onStep} />
      )}
      {toolSpec.usesBrush && onShape && brushRadius > 0 && (
        <button type="button" className="build-brush-shape" onClick={onShape}
          aria-label={`Switch to ${brushShape === 'ball' ? 'square' : 'round'} brush`}
          title="Change brush shape">{brushShape === 'ball' ? '●' : '■'}</button>
      )}
      {toolSpec?.usesBrush && !onStep && (
        <div
          className="viewport-status__item viewport-status__item--brush"
          title={`Brush size: ${brushRadius * 2 + 1}×${brushRadius * 2 + 1}, shape: ${brushShape}`}
        >
          <span className="viewport-status__badge">
            {brushRadius * 2 + 1}×{brushRadius * 2 + 1} {brushShape === 'ball' ? '●' : '■'}
          </span>
        </div>
      )}

      {symmetry && (
        <div
          className="viewport-status__item viewport-status__item--symmetry"
          title="Midplane symmetry is enabled"
        >
          <span className="viewport-status__badge">⇋ Symmetry</span>
        </div>
      )}

      <div className="viewport-status__item viewport-status__item--layer" title="Current layer visibility">
        <span className="viewport-status__layer-pill" data-isolated={isolate}>
          {layer === null
            ? `All layers (y 0–${topLayer})`
            : isolate
              ? `Layer y ${layer} (isolated)`
              : `Layers y 0–${layer}`}
        </span>
      </div>
    </div>
  );
}
