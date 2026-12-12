/**
 * Tool palette.
 *
 * Presentation only — it holds no editing state and reaches for no grid. The page owns the
 * active tool and hands the result of a canvas click to the matching pure tool, which is
 * what keeps the tools testable without a DOM and the palette re-orderable without touching
 * any of them.
 *
 * The controls under the tool row are per-tool on purpose. A brush size beside the box tool
 * or a clipboard beside the fill tool would be four more things to read past every time,
 * and the panel is already the tallest thing on screen.
 */

import type { BlockRef } from '@craftmagic/core';
import { TOOL_IMPL } from './tools/registry.js';
import { BlockPicker } from './BlockPicker.js';
import { RegionPanel, type RegionAction } from './RegionPanel.js';
import type { BoxCorner } from './tools/boxSelect.js';
import { MAX_BRUSH_RADIUS, type BrushShape } from './tools/brush.js';
import type { Clip, StampMode } from './tools/clipboard.js';
import { ToolIcon } from './ToolIcons.js';
import { TOOL_BY_ID, TOOL_GROUPS, TOOLS, toolsInGroup, type ToolId } from './toolset.js';

export type { ToolId } from './toolset.js';
export type { RegionAction } from './RegionPanel.js';


const STAMP_MODES: readonly { id: StampMode; label: string; title: string }[] = [
  { id: 'merge', label: 'Merge', title: 'Empty cells in the clipboard leave the build alone' },
  { id: 'replace', label: 'Replace', title: 'Paste the region exactly, holes and all' },
];

export interface ToolPaletteProps {
  tool: ToolId;
  onTool: (tool: ToolId) => void;
  block: BlockRef;
  onBlock: (block: BlockRef) => void;

  /** The box that is standing, once both corners are down. */
  region: { min: BoxCorner; max: BoxCorner } | null;
  regionFilled: number;
  onRegionAction: (action: RegionAction) => void;
  onRegionNudge: (dx: number, dy: number, dz: number) => void;
  onRegionResize: (by: number) => void;
  onDeselectRegion: () => void;
  /** First corner of a box or line in progress, if any. */
  anchor: BoxCorner | null;
  onClearAnchor: () => void;

  familyMode: boolean;
  onFamilyMode: (on: boolean) => void;

  brushRadius: number;
  brushShape: BrushShape;
  symmetry: boolean;
  onSymmetry: (value: boolean) => void;
  onBrushRadius: (radius: number) => void;
  onBrushShape: (shape: BrushShape) => void;

  clip: Clip | null;
  stampMode: StampMode;
  onStampMode: (mode: StampMode) => void;
  onRotateClip: () => void;
  onMirrorClip: (axis: 'x' | 'z') => void;
  onForgetClip: () => void;

  edits: number;
  detached: boolean;
  /** Edits whose coordinates fall outside the current size — invisible until it grows back. */
  outside: number;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onDiscard: () => void;

  /** Result of the last tool run — cell counts, cap warnings. */
  notice: string | null;
  onShowHelp: () => void;
}

export function ToolPalette(props: ToolPaletteProps) {
  const spec = TOOL_BY_ID[props.tool] ?? TOOLS[0]!;
  const brushSpan = props.brushRadius * 2 + 1;
  const hasShapeControls =
    (props.tool === 'select' && Boolean(props.region)) ||
    props.tool === 'stamp' ||
    (props.tool === 'line' && Boolean(props.anchor)) ||
    props.tool === 'swap';

  return (
    <div className="tools">
      {/* 1. Primary Toolset Section */}
      <div className="tools__section tools__section--primary">
        <div className="tools__section-header">
          <span className="tools__section-title">Tools</span>
          <button
            type="button"
            className="tools__inline tools__help-trigger"
            onClick={props.onShowHelp}
            title="Keyboard shortcuts (?)"
          >
            shortcuts (?)
          </button>
        </div>

        {TOOL_GROUPS.map((group) => (
          <div className="tools__group" key={group.id}>
            <p className="tools__grouplabel" title={group.hint}>
              {group.label}
            </p>
            <div className="tools__grid">
              {toolsInGroup(group.id).map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  className="tools__tool"
                  data-tool={entry.id}
                  aria-pressed={props.tool === entry.id}
                  title={`${entry.hint}  (${entry.key})`}
                  onClick={() => props.onTool(entry.id)}
                >
                  <ToolIcon tool={entry.id} />
                  {entry.label}
                  <span className="tools__key" aria-hidden="true">
                    {entry.key}
                  </span>
                </button>
              ))}
            </div>
          </div>
        ))}

        <p className="tools__hint">{spec.hint}</p>
      </div>

      {/* 2. Brushes & Precision Section */}
      {TOOL_IMPL[props.tool].mirrorable && (
        <div className="tools__section tools__section--brush-controls">
          <div className="tools__section-header">
            <span className="tools__section-title">{spec.usesBrush ? 'Brush & Modifiers' : 'Modifiers'}</span>
          </div>

          {spec.usesBrush && (
            <div className="tools__row tools__row--brush">
              <span className="tools__label">Brush</span>
              <button
                type="button"
                className="tools__step"
                title="Smaller brush  (−)"
                aria-label="Smaller brush"
                disabled={props.brushRadius === 0}
                onClick={() => props.onBrushRadius(props.brushRadius - 1)}
              >
                −
              </button>
              <span
                className="tools__brush-size"
                aria-label={`Brush size ${brushSpan} by ${brushSpan}`}
              >
                {brushSpan}×{brushSpan}
              </span>
              <button
                type="button"
                className="tools__step"
                title="Larger brush  (+)"
                aria-label="Larger brush"
                disabled={props.brushRadius >= MAX_BRUSH_RADIUS}
                onClick={() => props.onBrushRadius(props.brushRadius + 1)}
              >
                +
              </button>
              <button
                type="button"
                className="tools__shape"
                title="Round or square brush  (B)"
                onClick={() => props.onBrushShape(props.brushShape === 'ball' ? 'cube' : 'ball')}
              >
                {props.brushShape === 'ball' ? '● Round' : '■ Square'}
              </button>
            </div>
          )}

          <div className="tools__row tools__row--modifiers">
            <button
              type="button"
              className="tools__toggle"
              aria-pressed={props.symmetry}
              title="Draw both halves at once — every place, erase, fill and line is mirrored across the build's middle."
              onClick={() => props.onSymmetry(!props.symmetry)}
            >
              ⇋ Symmetry {props.symmetry ? 'on' : 'off'}
            </button>
          </div>
        </div>
      )}

      {/* 3. Shapes & Selection Section */}
      {hasShapeControls && (
        <div className="tools__section tools__section--shapes">
          <div className="tools__section-header">
            <span className="tools__section-title">Shapes & Selection</span>
          </div>

          {props.tool === 'select' && (
            <RegionPanel
              region={props.region}
              anchor={props.anchor}
              onCancelAnchor={props.onClearAnchor}
              onAction={props.onRegionAction}
              onNudge={props.onRegionNudge}
              onResize={props.onRegionResize}
              onDeselect={props.onDeselectRegion}
              filled={props.regionFilled}
            />
          )}

          {props.tool === 'line' && props.anchor && (
            <p className="tools__hint">
              Start at {props.anchor.x}, {props.anchor.y}, {props.anchor.z} —{' '}
              <button type="button" className="tools__inline" onClick={props.onClearAnchor}>
                cancel
              </button>
            </p>
          )}

          {props.tool === 'stamp' && (
            <div className="clip">
              {props.clip ? (
                <>
                  <p className="clip__what">
                    {props.clip.size.x}×{props.clip.size.y}×{props.clip.size.z} ·{' '}
                    {props.clip.blocks.toLocaleString()} block{props.clip.blocks === 1 ? '' : 's'}
                  </p>
                  <div className="tools__row tools__row--modes">
                    {STAMP_MODES.map((mode) => (
                      <button
                        key={mode.id}
                        type="button"
                        className="tools__mode"
                        aria-pressed={props.stampMode === mode.id}
                        title={mode.title}
                        onClick={() => props.onStampMode(mode.id)}
                      >
                        {mode.label}
                      </button>
                    ))}
                  </div>
                  <div className="tools__row tools__row--clip">
                    <button type="button" onClick={props.onRotateClip} title="Rotate 90°  (R)">
                      ⟳ Rotate
                    </button>
                    <button
                      type="button"
                      onClick={() => props.onMirrorClip('x')}
                      title="Mirror east–west  (M)"
                    >
                      ⇄ Mirror X
                    </button>
                    <button
                      type="button"
                      onClick={() => props.onMirrorClip('z')}
                      title="Mirror north–south  (Shift+M)"
                    >
                      ⇅ Mirror Z
                    </button>
                    <button type="button" onClick={props.onForgetClip} title="Empty the clipboard">
                      Forget
                    </button>
                  </div>
                </>
              ) : (
                <p className="clip__what clip__what--empty">
                  Drag a box around the blocks, then choose Copy.{' '}
                  <button type="button" className="tools__inline" onClick={() => props.onTool('select')}>
                    Select with Box
                  </button>
                </p>
              )}
            </div>
          )}

          {props.tool === 'swap' && (
            <label className="tools__check">
              <input
                type="checkbox"
                checked={props.familyMode}
                onChange={(event) => props.onFamilyMode(event.target.checked)}
              />
              <span>Re-skin the whole family (every oak block → the chosen block&apos;s wood)</span>
            </label>
          )}
        </div>
      )}

      {/* 4. Material Selection Section */}
      {spec.needsBlock && (
        <div className="tools__section tools__section--material">
          <div className="tools__section-header">
            <span className="tools__section-title">Material Selection</span>
          </div>
          <BlockPicker value={props.block} onChange={props.onBlock} />
        </div>
      )}

      {/* 5. History & Edits Section */}
      <div className="tools__section tools__section--history">
        <div className="tools__section-header">
          <span className="tools__section-title">History & Edits</span>
        </div>
        <div className="tools__row tools__row--history">
          <button type="button" onClick={props.onUndo} disabled={!props.canUndo} title="Ctrl+Z">
            ↶ Undo
          </button>
          <button
            type="button"
            onClick={props.onRedo}
            disabled={!props.canRedo}
            title="Ctrl+Shift+Z"
          >
            ↷ Redo
          </button>
          <span className="tools__count" data-modified={props.detached}>
            {props.edits} edit{props.edits === 1 ? '' : 's'}
          </span>
        </div>

        {props.detached && (
          <p className="tools__detached">
            Hand edits ride over the program — sliders, resize and refine keep them.
            {props.outside > 0 &&
              ` ${props.outside} sit${props.outside === 1 ? 's' : ''} outside the current size.`}{' '}
            <button type="button" className="tools__inline" onClick={props.onDiscard}>
              clear edits
            </button>
          </p>
        )}

        {props.notice && <p className="tools__notice">{props.notice}</p>}
      </div>
    </div>
  );
}
