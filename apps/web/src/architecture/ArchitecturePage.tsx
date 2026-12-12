import { CanvasTool } from '../studio/workspace/CanvasTools.js';
import { DockItem, useCanvasLayout, useRevealDock } from '../studio/workspace/Docks.js';
/**
 * Architecture mode.
 *
 * A second way into the same engine. The editor is a voxel tool — you place blocks, and the
 * building is whatever the blocks add up to. This is the other half of the job: you lay out
 * *rooms*, and the blocks are a consequence. Interiors are where that difference bites, because
 * the thing you are actually deciding — where a wall goes, where a door goes through it,
 * whether you can get from the entrance to the back room — is invisible from outside and
 * miserable to nudge one block at a time.
 *
 * Three things follow from that, and they are the whole design:
 *
 * **The plan is the document.** Not the voxels. Every gesture edits a floorplan, and the
 * building is compiled from it on every change (`compile.ts`) into an ordinary
 * `BuildProgram` — which is why the export controls here are literally the editor's
 * `ExportBar`, not a copy of it. Schematic, program JSON, library, "Send to game" and the
 * printable guide all work because a compiled plan is not a special kind of build.
 *
 * **Two views, one of which you draw in.** The plan on the left is where the work happens; the
 * model on the right is where you check it — and a finished building is opaque, so the model
 * cuts: the whole thing, one storey with its ceiling off, or one room boxed in and framed.
 * Without those, every room you drew is behind a wall and half the building is behind a floor.
 *
 * **The prompt box refines the drawing — it never replaces it.** The page's premise is still
 * direct manipulation: you draw the plan, and the plan stays the document. But a compiled
 * plan is an ordinary `BuildProgram`, and the server's refine pipeline takes any program —
 * so "add window boxes and a chimney" on top of what you drew is a one-call trip through
 * exactly the machinery the editor uses. The result opens in the editor as a generated
 * build; the plan you drew is untouched and still here.
 *
 * The level editor engine from flyvendedk799/firstpgame is reused throughout — its plan
 * viewport, grid and wall-insert snapping, snapshot history, autosave, kit-driven materials
 * and walkability validation, each ported to TypeScript in the module named in its header.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { registerPlanHandoff } from '../studio/handoffBridge.js';
import { useReportPresence } from '../studio/presence.js';
import { useRegisterWorkbench } from '../studio/workbench.js';
import { EditOverlay, expand, paletteColors, paletteFlags, voxelIndex, type BuildPart, type EditLayer, type VoxelGrid } from '@craftmagic/core';
import { EditorCanvas, type ViewKind, type ViewRequest } from '../editor/EditorCanvas.js';
import { readPlot, stampOnPlot } from '../world/plotContext.js';
import type { VoxelHit } from '../editor/raycast.js';
import { ExportBar } from '../editor/ExportBar.js';
import { isTextEntry } from '../studio/undoKeys.js';
import { redoProject, undoProject } from '../studio/journal.js';
import { useJournalFlags, useZoomUndo } from '../studio/useZoomUndo.js';
import { Section } from '../editor/Section.js';
import { registerGeneratedBuild, registerPlanBuild, registerLibraryBuild } from '../editor/builds.js';
import { openGuide, openInBuild, openPlan } from '../studio/handoff.js';
import { notifyLibraryRow } from '../studio/libraryEvents.js';
import { PromptPanel } from '../generate/PromptPanel.js';
import { useGeneration, type GenerationResult } from '../generate/useGeneration.js';
import { AccountPanel } from '../library/AccountPanel.js';
import { useAuth } from '../library/auth.js';
import { saveToLibrary } from '../library/library.js';
import { AppNav } from '../shell/AppNav.js';
import { alignOffsets, distributeOffsets, type Offsets } from './arrange.js';
import { ArrangePanel } from './ArrangePanel.js';
import { compilePlan } from './compile.js';
import { ComponentsPanel } from './ComponentsPanel.js';
import { useComponentLibrary, type Catalogue } from '../library/components.js';
import { FloorStack } from './FloorStack.js';
import { Inspector } from './Inspector.js';
import { IssuesPanel, issueSummary } from './IssuesPanel.js';
import { PlanCanvas, type PlaceChoice } from './PlanCanvas.js';
import { RoomSchedule, scheduleSummary } from './RoomSchedule.js';
import { SitePanel } from './SitePanel.js';
import { getBuild } from '../library/library.js';
import {
  addItem,
  countItems,
  findItem,
  floorHeight,
  normalizePlan,
  planId,
  removeItem,
  replaceItem,
  type LayoutPlan,
  type PlanItem,
} from './plan.js';
import { downloadPlan, listSaved, parsePlanFile, type SavedPlan } from './storage.js';
import { FURNISHINGS, turnFurniture } from './furniture.js';
import type { FurnishItem } from './plan.js';
import { addStarterRoom, TEMPLATES, templateById } from './templates.js';
import { LAYOUT_TOOLS, LAYOUT_TOOL_BY_ID, layoutToolForKey, type LayoutToolId } from './toolset.js';
import { usePlanSession } from './usePlanSession.js';
import { validatePlan } from './validate.js';
import { MODEL_MODES, modelView, type ModelMode } from './modelView.js';
import { ShortcutHelp } from '../editor/ShortcutHelp.js';
import { ARCHITECTURE_SHORTCUTS, ARCHITECTURE_SHORTCUT_FOOT } from './shortcuts.js';
import '../editor/editor.css';
import './architecture.css';

const VIEWS: readonly { kind: ViewKind; label: string }[] = [
  { kind: 'iso', label: 'Iso' },
  { kind: 'top', label: 'Top' },
  { kind: 'front', label: 'Front' },
  { kind: 'side', label: 'Side' },
];

/**
 * How long the model waits behind the plan.
 *
 * Re-expanding is cheap; re-meshing a whole building is not, and a dragged wall would ask for
 * both on every frame. The plan itself never waits — this delays only the 3D view and the
 * export's view of the grid, which is the right trade: the drawing has to be instant, and
 * nobody exports mid-drag.
 */
const PREVIEW_DELAY = 180;

/** An empty grid, so the page has something to hand the canvas before the first compile. */
const EMPTY_GRID: VoxelGrid = {
  size: { x: 1, y: 1, z: 1 },
  palette: ['minecraft:air'],
  voxels: new Uint16Array(1),
};

export function ArchitecturePage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const planParam = searchParams.get('plan');
  const historyId = `/studio?mode=arch${planParam ? `&plan=${encodeURIComponent(planParam)}` : ''}`;
  const session = usePlanSession(() => templateById('blank')!.build(), historyId);
  const { plan } = session;

  const [tool, setTool] = useState<LayoutToolId>('room');
  const [furniture, setFurniture] = useState<Pick<FurnishItem, 'itemId' | 'facing'>>({ itemId: 'chair', facing: 'south' });
  const rotatePiece = useCallback(() => setFurniture(piece => ({ ...piece, facing: turnFurniture(piece.facing) })), []);
  const [floorIndex, setFloorIndex] = useState(0);
  /**
   * The selection, as a list.
   *
   * Most of the page still wants exactly one item — the inspector's fields, the room cutaway,
   * "send to floor" — and reads `selected` below for it. What a list buys is the other half of
   * drafting: moving a wing of a building without dragging four rooms one at a time, and
   * lining rooms up with each other rather than with a coordinate typed twice.
   */
  const [selectedIds, setSelectedIds] = useState<readonly string[]>([]);
  const setSelectedId = useCallback(
    (id: string | null, additive = false) => {
      setSelectedIds((current) => {
        if (id === null) return [];
        if (!additive) return [id];
        return current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id];
      });
    },
    [],
  );
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(timer);
  }, [notice]);
  const [showBelow, setShowBelow] = useState(true);
  const [modelMode, setModelMode] = useState<ModelMode>('storey');
  const [view, setView] = useState<ViewRequest | null>(null);
  const [hover, setHover] = useState<{ x: number; z: number } | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [help, setHelp] = useState(false);

  const journal = useJournalFlags();
  /** The saved build the Place tool will drop. Armed from the Components panel. */
  const [placeChoice, setPlaceChoice] = useState<PlaceChoice | null>(null);
  const showCanvas = useCanvasLayout()?.showCanvas;
  const reveal = useRevealDock();
  const openSection = useCallback((section: 'components' | 'inspector') => {
    if (section === 'components') reveal?.('left', 'assets');
    else reveal?.('right', 'inspect');
    requestAnimationFrame(() => {
      const node = document.getElementById('studio-section-layouter-' + section);
      node?.dispatchEvent(new Event('studio:open-section'));
      node?.scrollIntoView?.({ block: 'start' });
    });
  }, [reveal]);
  const chooseTool = useCallback((next: LayoutToolId) => {
    setTool(next);
    setNotice(null);
    if (next === 'place' && !placeChoice) openSection('components');
    else showCanvas?.();
  }, [openSection, placeChoice, showCanvas]);
  /** Bumped to ask the plan to re-frame; see `PlanCanvas`'s `fitNonce`. */
  const [fitNonce, setFitNonce] = useState(0);
  /**
   * The item on the clipboard.
   *
   * A plain item rather than a serialized string: the clipboard never leaves the page, and a
   * plan item is already JSON. It survives a storey change and a template load on purpose —
   * copying a bathroom to paste onto the floor above is most of what a clipboard is for here.
   */
  const [clip, setClip] = useState<PlanItem[]>([]);

  /**
   * Re-frame the model.
   *
   * Only on a wholesale load — a template, a saved plan, an import. The camera deliberately
   * does *not* follow ordinary edits: a view that jumped every time a room changed the
   * building's bounds would be unusable, and after loading a different building the old
   * framing is simply wrong.
   */
  const frame = useCallback(() => {
    setView((prev) => ({ kind: 'iso', nonce: (prev?.nonce ?? 0) + 1 }));
  }, []);

  const load = useCallback(
    (next: LayoutPlan, saved = false) => {
      session.reset(next, saved);
      setSelectedIds([]);
      setFloorIndex(0);
      setNotice(null);
      // After the deferred compile has produced the new grid, so the framing is of the
      // building that was just loaded rather than of the one leaving the screen.
      setTimeout(frame, PREVIEW_DELAY + 60);
    },
    [session, frame],
  );
  const loadFromUser = useCallback((next: LayoutPlan, saved = false) => {
    const hasDrawing = plan.floors.some((floor) => floor.items.length > 0);
    if (session.dirty && hasDrawing && !window.confirm('Replace this floorplan? Save a draft first if you want to keep these changes.')) return false;
    load(next, saved);
    return true;
  }, [load, plan, session.dirty]);

  // Open a plan saved in the library: `/studio?mode=arch&plan=lib:<row>`. The param stays, so
  // the drawing and the library row are the same structure. Hand edits on that row are an
  // override: a recompile writes new voxels and leaves the layer where it is. A row with no
  // plan yet gets a blank layout still bound to that row — "create a layout for this build"
  // rather than dumping into an untitled disconnected draft.
  const linkedId = planParam?.startsWith('lib:') ? planParam.slice(4) : null;
  const localPlanId = planParam?.startsWith('local:') ? planParam.slice(6) : null;
  const loadedLocal = useRef<string | null>(null);
  const [linkAttempt, setLinkAttempt] = useState(0);
  useEffect(() => {
    if (!localPlanId) { loadedLocal.current = null; return; }
    if (loadedLocal.current === localPlanId) return;
    const entry = listSaved().find((saved) => saved.id === localPlanId);
    if (!entry) { setImportError('That browser floorplan is no longer available.'); return; }
    loadedLocal.current = localPlanId;
    if (!session.recovered) load(entry.plan, true);
    setImportError(null);
  }, [localPlanId, load]);
  const [linkedEdits, setLinkedEdits] = useState<EditLayer | null>(null);
  /** True once the linked library row has been fetched into this session. */
  const [linkReady, setLinkReady] = useState(false);
  useZoomUndo('arch', session.historyId, session.undo, session.redo, !linkedId || linkReady);
  const loadedLink = useRef<string | null>(null);
  /**
   * The plan document id that belongs to the open linked row.
   *
   * Prevent writes while the previous drawing is still on screen during a row change.
   */
  const linkedPlanId = useRef<string | null>(null);
  useEffect(() => {
    if (!linkedId) {
      loadedLink.current = null;
      linkedPlanId.current = null;
      setLinkReady(false);
      return;
    }
    if (loadedLink.current === linkedId) return;
    setLinkReady(false);
    linkedPlanId.current = null;
    let cancelled = false;
    getBuild(linkedId)
      .then((detail) => {
        if (cancelled) return;
        loadedLink.current = linkedId;
        setLinkedEdits(detail.edits);
        if (!detail.plan) {
          const blank = templateById('blank')!.build();
          blank.name = detail.name || blank.name;
          linkedPlanId.current = blank.id;
          if (!session.recovered) load(blank, true);
          setImportError(null);
          setNotice(
            `No floorplan on “${detail.name || 'this build'}” yet — draw one here. Saving keeps it linked to the same blocks.`,
          );
          setLinkReady(true);
          return;
        }
        const next = normalizePlan(detail.plan);
        linkedPlanId.current = next.id;
        if (!session.recovered) load(next, true);
        setImportError(null);
        setLinkReady(true);
      })
      .catch((err: unknown) => {
        if (!cancelled) setImportError((err as Error).message);
      });
    return () => {
      cancelled = true;
    };
  }, [linkedId, load, linkAttempt]);

  // Keep the write-guard in step with any later load (template, import) while linked — otherwise
  // a new drawing would never save because `linkedPlanId` still named the previous one.
  useEffect(() => {
    if (!linkedId || !linkReady) return;
    linkedPlanId.current = plan.id;
  }, [linkedId, linkReady, plan.id]);

  // A plan that lost a storey — an undo, a delete, an import — must not leave the canvas
  // editing a floor that no longer exists.
  const activeFloor = Math.min(floorIndex, plan.floors.length - 1);
  useEffect(() => {
    if (activeFloor !== floorIndex) setFloorIndex(activeFloor);
  }, [activeFloor, floorIndex]);

  // The library, as a parts bin: the shelf eagerly, each placed build's blocks on demand.
  const library = useComponentLibrary(plan);

  /**
   * True footprints for every placement whose blocks have arrived, by item id.
   *
   * Built here rather than in the canvas because the inspector wants the same answer, and two
   * panels disagreeing about how big a placed building is would be a slow, confusing bug.
   */
  const placeSizes = useMemo(() => {
    const sizes = new Map<string, { w: number; d: number; h: number }>();
    for (const floor of plan.floors) {
      for (const item of floor.items) {
        if (item.kind !== 'place') continue;
        const component = library.catalogue.get(item.buildId);
        if (component) {
          sizes.set(item.id, { w: component.size.x, d: component.size.z, h: component.size.y });
        }
      }
    }
    return sizes;
  }, [plan, library.catalogue]);

  /** How many times each saved build is placed, for the shelf's counts. */
  const placeCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const floor of plan.floors) {
      for (const item of floor.items) {
        if (item.kind === 'place') counts.set(item.buildId, (counts.get(item.buildId) ?? 0) + 1);
      }
    }
    return counts;
  }, [plan]);

  const validation = useMemo(() => validatePlan(plan), [plan]);

  const deferred = useDeferred(plan, PREVIEW_DELAY);
  const built = useMemo(() => buildFrom(deferred, library.catalogue), [deferred, library.catalogue]);
  const plot = useMemo(() => readPlot(linkedId), [linkedId]);
  const [includePlot, setIncludePlot] = useState(true);
  const showingPlot = Boolean(plot && includePlot);
  const empty = countItems(plan) === 0;
  // A mode switch can happen before the preview debounce runs. Compile on demand
  // in that small window so the handoff includes the user's last gesture.
  const currentBuild = useCallback(
    () => deferred === plan ? built : buildFrom(plan, library.catalogue),
    [built, deferred, plan, library.catalogue],
  );
  const previewGrid = useMemo(
    () => (plot && showingPlot ? (built.blockCount > 0 ? stampOnPlot(plot, built.grid) : plot.grid) : built.grid),
    [plot, showingPlot, built],
  );
  const previewColors = useMemo(() => paletteColors(previewGrid.palette), [previewGrid.palette]);
  const previewFlags = useMemo(() => paletteFlags(previewGrid.palette), [previewGrid.palette]);

  const selectedId = selectedIds.length === 1 ? selectedIds[0]! : null;
  const selected = useMemo(() => findItem(plan, selectedId ?? ''), [plan, selectedId]);

  /** The selected items on the storey being edited. Alignment is a within-storey idea. */
  const selectedItems = useMemo(() => {
    const wanted = new Set(selectedIds);
    return (plan.floors[activeFloor]?.items ?? []).filter((item) => wanted.has(item.id));
  }, [plan, activeFloor, selectedIds]);

  // --- mutation ----------------------------------------------------------

  const create = useCallback(
    (item: PlanItem) => {
      session.commit((current) => addItem(current, Math.min(floorIndex, current.floors.length - 1), item));
    },
    [session, floorIndex],
  );

  const change = useCallback(
    (item: PlanItem) => session.commit((current) => replaceItem(current, item.id, item)),
    [session],
  );

  const previewChange = useCallback(
    (items: PlanItem[]) =>
      session.preview((current) =>
        items.reduce((plan, item) => replaceItem(plan, item.id, item), current),
      ),
    [session],
  );

  /** Apply a map of per-item moves as one undo entry. The align and distribute buttons' verb. */
  const arrange = useCallback(
    (offsets: Offsets, what: string) => {
      if (offsets.size === 0) {
        setNotice(`Nothing to ${what} — those are already there.`);
        return;
      }
      session.commit((current) =>
        [...offsets].reduce(
          (plan, [id, move]) => {
            const found = findItem(plan, id);
            return found ? replaceItem(plan, id, offset(found.item, move.dx, move.dz)) : plan;
          },
          current,
        ),
      );
      setNotice(null);
    },
    [session],
  );

  const remove = useCallback(() => {
    if (selectedIds.length === 0) return;
    session.commit((current) => selectedIds.reduce((plan, id) => removeItem(plan, id), current));
    setSelectedIds([]);
  }, [session, selectedIds]);

  const duplicate = useCallback(() => {
    if (selectedItems.length === 0) return;
    const copies = selectedItems.map((item) =>
      offset({ ...item, id: planId(item.kind) }, 2, 2),
    );
    session.commit((current) => copies.reduce((plan, copy) => addItem(plan, activeFloor, copy), current));
    setSelectedIds(copies.map((copy) => copy.id));
  }, [session, selectedItems, activeFloor]);

  const sendToFloor = useCallback(
    (target: number) => {
      if (!selected || target === selected.floorIndex) return;
      session.commit((current) => addItem(removeItem(current, selected.item.id), target, selected.item));
      setFloorIndex(target);
    },
    [session, selected],
  );

  const nudge = useCallback(
    (dx: number, dz: number) => {
      if (selectedItems.length === 0) return;
      session.commit((current) =>
        selectedItems.reduce(
          (plan, item) => replaceItem(plan, item.id, offset(item, dx, dz)),
          current,
        ),
      );
    },
    [selectedItems, session],
  );

  const canTurn = selectedItems.some(item => item.kind === 'place' || item.kind === 'furnish');
  const turn = useCallback(() => {
    if (!canTurn) return;
    session.commit(current => selectedItems.reduce((plan, item) => {
      if (item.kind === 'furnish') return replaceItem(plan, item.id, { ...item, facing: turnFurniture(item.facing) });
      if (item.kind === 'place') return replaceItem(plan, item.id, {
        ...item, turns: ((item.turns + 1) % 4) as 0 | 1 | 2 | 3,
      });
      return plan;
    }, current));
  }, [selectedItems, session, canTurn]);

  const copy = useCallback(() => {
    if (selectedItems.length === 0) return;
    setClip(selectedItems);
    const what =
      selectedItems.length === 1 ? `the ${selectedItems[0]!.kind}` : `${selectedItems.length} items`;
    setNotice(`Copied ${what}. Ctrl+V drops a copy on the storey you are on.`);
  }, [selectedItems]);

  /**
   * Paste onto the storey being edited, offset by two blocks.
   *
   * Offset rather than in place, and that is not politeness: pasted exactly on top of its
   * original, a copy is invisible, unselectable except by moving the thing above it, and
   * indistinguishable from a paste that silently failed.
   */
  const paste = useCallback(() => {
    if (clip.length === 0) return;
    const copied = clip.map((item) => offset({ ...item, id: planId(item.kind) }, 2, 2));
    session.commit((current) => copied.reduce((plan, item) => addItem(plan, activeFloor, item), current));
    setSelectedIds(copied.map((item) => item.id));
    setNotice(null);
  }, [clip, session, activeFloor]);

  // --- keyboard ----------------------------------------------------------

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (isTextEntry(event.target)) return;
      // While the sheet is up it is the only thing on screen, so a key that would change the
      // tool behind it is not what anyone meant. Escape is the exception, and the sheet owns it.
      if (help) return;

      if ((event.ctrlKey || event.metaKey) && !event.altKey) {
        const key = event.key.toLowerCase();
        // Undo and redo are bound once for the whole studio; see `useUndoKeys` below.
        if (key === 's') {
          event.preventDefault();
          session.save();
          setNotice('Draft saved in this browser. Use Save to library for access on other devices.');
          return;
        }
        if (key === 'c') {
          event.preventDefault();
          copy();
          return;
        }
        if (key === 'v') {
          event.preventDefault();
          paste();
          return;
        }
        if (key === 'd') {
          event.preventDefault();
          duplicate();
          return;
        }
        if (key === 'a') {
          // The storey, not the building: every other selection verb here is scoped to the
          // floor being edited, and a selection spanning storeys could not be dragged.
          event.preventDefault();
          setSelectedIds((plan.floors[activeFloor]?.items ?? []).map((item) => item.id));
          return;
        }
        return;
      }

      const nextTool = layoutToolForKey(event.key);
      if (nextTool) {
        event.preventDefault();
        chooseTool(nextTool);
        return;
      }

      switch (event.key) {
        case 'Escape':
          setSelectedId(null);
          setNotice(null);
          break;
        case 'f':
        case 'F':
          event.preventDefault();
          setFitNonce((nonce) => nonce + 1);
          break;
        // One key that cycles, not three that select. The three modes are a progression from
        // the whole building to one room, so "again" is the only thing anyone means by it.
        case 'v':
        case 'V': {
          event.preventDefault();
          const order = MODEL_MODES.map((entry) => entry.id);
          setModelMode((current) => order[(order.indexOf(current) + 1) % order.length]!);
          break;
        }
        case '?':
          event.preventDefault();
          setHelp(true);
          break;
        case 'Delete':
        case 'Backspace':
          if (selectedIds.length > 0) {
            event.preventDefault();
            remove();
          }
          break;
        case 'r':
        case 'R':
          if (tool === 'furnish') {
            event.preventDefault();
            rotatePiece();
          } else if (canTurn) {
            event.preventDefault();
            turn();
          }
          break;
        case '[':
          event.preventDefault();
          if (activeFloor > 0) { setSelectedId(null); setFloorIndex(activeFloor - 1); }
          break;
        case ']':
          event.preventDefault();
          if (activeFloor + 1 < plan.floors.length) { setSelectedId(null); setFloorIndex(activeFloor + 1); }
          break;
        case 'ArrowLeft':
          if (selectedIds.length > 0) {
            event.preventDefault();
            nudge(-1, 0);
          }
          break;
        case 'ArrowRight':
          if (selectedIds.length > 0) {
            event.preventDefault();
            nudge(1, 0);
          }
          break;
        case 'ArrowUp':
          if (selectedIds.length > 0) {
            event.preventDefault();
            nudge(0, -1);
          }
          break;
        case 'ArrowDown':
          if (selectedIds.length > 0) {
            event.preventDefault();
            nudge(0, 1);
          }
          break;
        default:
          break;
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    session,
    selectedIds,
    chooseTool,
    tool,
    canTurn,
    rotatePiece,
    remove,
    nudge,
    turn,
    selectedItems,
    copy,
    paste,
    duplicate,
    help,
    plan.floors,
    activeFloor,
    setSelectedId,
  ]);

  // --- hand-off ----------------------------------------------------------

  const auth = useAuth();

  /**
   * Register the compiled program as a build, so the rest of the product can address it.
   *
   * The editor and the guide both take `?build=<id>`, and generated builds are exactly the
   * mechanism for a program that came from somewhere other than the sample list. Registering
   * on demand rather than on every compile matters: the store is capped and persisted, and a
   * plan compiles on every keystroke.
   */
  const writeLinkedRow = useCallback((snapshot?: Built) => {
    if (!linkedId || auth.status !== 'signedIn') return;
    // Never write until the linked row has been loaded — otherwise a shared autosave with
    // another nonempty plan would overwrite the library drawing within the debounce window.
    if (!linkReady || loadedLink.current !== linkedId) return;
    if (plan.id !== linkedPlanId.current) return;
    const latest = snapshot ?? currentBuild();
    if (latest.blockCount === 0) return;
    const overlay = linkedEdits ? EditOverlay.fromJSON(linkedEdits) : null;
    const grid: VoxelGrid = {
      size: latest.grid.size,
      palette: latest.grid.palette.slice(),
      voxels: latest.grid.voxels.slice(),
    };
    if (overlay && overlay.size > 0) overlay.composite(grid);
    // Keep kind: a plan saved as an interior must stay on the Interiors shelf. Keep edits:
    // the override layer is not part of a recompile. Refresh Build's in-memory entry so
    // returning to it in this tab expands the program just written, not the one fetched earlier.
    registerLibraryBuild(linkedId, {
      kind: 'program',
      name: plan.name || 'Structure',
      program: latest.program,
    });
    void saveToLibrary({
      id: linkedId,
      name: plan.name || 'Structure',
      grid,
      program: latest.program,
      detached: false,
      plan,
      keepEdits: true,
      keepKind: true,
    })
      .then(() => notifyLibraryRow(linkedId))
      .catch((error: unknown) => setImportError((error as Error).message));
  }, [linkedId, auth.status, currentBuild, plan, linkedEdits, linkReady]);

  const handOff = useCallback(
    (where: 'editor' | 'guide') => {
      // Flush before leaving — the 800 ms debounce would otherwise be cancelled by unmount,
      // and Build would open the previous library version.
      const latest = currentBuild();
      if (!latest.blockCount) return;
      writeLinkedRow(latest);
      const id = linkedId ? `lib:${linkedId}` : registerPlanBuild(plan.id, latest.program);
      if (where === 'editor') navigate(openInBuild(id));
      else window.open(openGuide(id), '_blank', 'noreferrer');
    },
    [currentBuild, navigate, linkedId, writeLinkedRow, plan.id],
  );

  useEffect(() => {
    return registerPlanHandoff(() => {
      // A linked row stays the open build even when the layout is still empty — otherwise
      // zooming to Build from "Open layout" lands on the default plot and drops the link.
      if (linkedId) {
        writeLinkedRow();
        return `lib:${linkedId}`;
      }
      const latest = currentBuild();
      if (latest.blockCount === 0) return null;
      return registerPlanBuild(plan.id, latest.program);
    });
  }, [currentBuild, linkedId, writeLinkedRow, plan.id]);

  const detachPlan = useCallback(() => {
    const latest = currentBuild();
    if (!latest.blockCount) {
      setNotice('Add a room before detaching the building.');
      return;
    }
    const id = linkedId;
    loadedLink.current = null;
    linkedPlanId.current = null;
    setLinkReady(false);
    setLinkedEdits(null);
    setSearchParams(
      (params) => {
        params.delete('plan');
        return params;
      },
      { replace: true },
    );
    if (id && auth.status === 'signedIn') {
      void saveToLibrary({
        id,
        name: plan.name || 'Structure',
        grid: latest.grid,
        program: latest.program,
        detached: true,
        plan: null,
        kind: 'structure',
        keepEdits: true,
      });
    }
  }, [linkedId, auth.status, currentBuild, plan, setSearchParams]);

  // Recompile into the same library row. The edit layer is composited into the voxels the
  // map reads, and omitted from the body so the server keeps it as the override.
  useEffect(() => {
    if (!linkedId || auth.status !== 'signedIn' || built.blockCount === 0) return;
    if (!linkReady || loadedLink.current !== linkedId) return;
    const timer = setTimeout(writeLinkedRow, 800);
    return () => clearTimeout(timer);
  }, [linkedId, auth.status, built, plan, linkedEdits, linkReady, writeLinkedRow]);

  // Flush the pending library write on the way out — switching to Build cancels the timer.
  // Ref rather than a dep on `writeLinkedRow`: that callback changes every compile, and an
  // effect that cleaned up on each would write on every keystroke instead of on leave.
  const writeLinkedRef = useRef(writeLinkedRow);
  writeLinkedRef.current = writeLinkedRow;
  useEffect(() => () => {
    writeLinkedRef.current();
  }, []);

  useReportPresence({
    mode: 'arch',
    structure: plan.name || 'Structure',
    structureRowId: linkedId,
    hasPlan: Boolean(linkedId),
    plan: true,
    dirty: session.dirty,
    dirtyLabel: 'the floorplan',
  });


  // A finished AI pass lands in Build, exactly like the hand-off button: the result is a
  // generated build, not a plan, and Build is where a generated build lives. The plan here is
  // left untouched — it remains the drawing the refine started from. Deliberately not written
  // back into the plan: a voxel refine cannot say which room it changed, and pretending it
  // rewrote the drawing would be a lossy guess dressed up as a round trip.
  const onGenerated = useCallback(
    (result: GenerationResult) => {
      const id = registerGeneratedBuild(result.program);
      navigate(openInBuild(id));
    },
    [navigate],
  );
  const generation = useGeneration(onGenerated);
  useRegisterWorkbench('arch', {
    commands: [
      ...LAYOUT_TOOLS.map(spec => ({id:`tool-${spec.id}`,label:`Tool: ${spec.label}`,hint:spec.hint,category:'Tools',shortcut:spec.key,checked:tool===spec.id,run:()=>chooseTool(spec.id)})),
      {id:'plan-frame',label:'Fit floorplan to view',category:'View',run:()=>{showCanvas?.(); setFitNonce(n=>n+1);}},
      {id:'tools-help',label:'Keyboard shortcuts',category:'Help',shortcut:'?',run:()=>setHelp(true)},
    ],
    saveError: session.saveError,
    activity: generation.phase.kind !== 'idle' && generation.phase.kind !== 'failed' ? `AI · ${generation.phase.kind}` : null,
    saveLabel: 'Save draft',
    canOpenBuild: built.blockCount > 0 || Boolean(linkedId),
    save: () => {
      if (!session.save()) throw new Error('Could not save the floorplan on this device. Download a copy or free storage and retry.');
      setNotice('Draft saved in this browser. Save to library for access on other devices.');
    },
    canSave: session.dirty && (!linkedId || linkReady) && (!localPlanId || loadedLocal.current === localPlanId),
    saveHint: 'Keep a named floorplan draft in this browser. Use Save to library for account storage.',
    create: () => {
      if (!loadFromUser(templateById('blank')!.build(), true)) return;
      setSearchParams((params) => {
        params.delete('plan');
        return params;
      }, { replace: true });
    },
  });

  const onImport = useCallback(
    async (file: File | undefined) => {
      if (!file) return;
      try {
        loadFromUser(parsePlanFile(await file.text()));
        setImportError(null);
      } catch (error) {
        setImportError((error as Error).message);
      }
    },
    [loadFromUser],
  );

  /**
   * Move a browser draft into the library.
   *
   * Named plans live in localStorage and always have — a plan is the thing you are still
   * working on, and the library stores finished builds. That was right until the library grew
   * a `plan` column and the product grew a second device: a signed-in user with six named
   * plans on a laptop has six drawings that exist nowhere else and a library that looks
   * empty from the phone. This compiles a draft exactly as the Export bar would and saves it
   * with its drawing, one click per plan or all at once, and never silently — an upload
   * somebody did not ask for is how a library fills with things they cannot explain.
   */
  const [uploads, setUploads] = useState<Record<string, 'saving' | 'saved' | 'error'>>({});
  const [uploadNote, setUploadNote] = useState<string | null>(null);

  const saveDraftToLibrary = useCallback(
    async (entry: SavedPlan) => {
      setUploads((prev) => ({ ...prev, [entry.id]: 'saving' }));
      try {
        const compiled = compilePlan(entry.plan, library.catalogue);
        const result = expand(compiled.program);
        if (result.blockCount === 0) throw new Error(`"${entry.plan.name}" compiles to no blocks, so there is nothing to save.`);
        await saveToLibrary({
          name: entry.plan.name,
          grid: result.grid,
          program: compiled.program,
          detached: false,
          plan: entry.plan,
          kind: 'interior',
        });
        setUploads((prev) => ({ ...prev, [entry.id]: 'saved' }));
        setUploadNote(
          compiled.warnings.length > 0
            ? `Saved "${entry.plan.name}" to your library — with ${compiled.warnings.length} compile warning${compiled.warnings.length === 1 ? '' : 's'}; open it to check.`
            : `Saved "${entry.plan.name}" to your library.`,
        );
      } catch (error) {
        setUploads((prev) => ({ ...prev, [entry.id]: 'error' }));
        setUploadNote((error as Error).message);
      }
    },
    [library.catalogue],
  );

  const saveAllDraftsToLibrary = useCallback(async () => {
    for (const entry of session.saved) {
      if (uploads[entry.id] === 'saved') continue;
      // One at a time: each is a compile, an expand and a multi-hundred-kilobyte upload, and
      // firing six at once would only make the failures harder to attribute.
      await saveDraftToLibrary(entry);
    }
  }, [session.saved, uploads, saveDraftToLibrary]);

  /**
   * Click a wall in the model, select the item that drew it on the plan.
   *
   * The chain is the compiler's provenance tag run backwards: voxel → part (the expander's
   * `origin` array) → component path → the component's `id`, whose prefix is the plan item's
   * id. Anything without a tag — the ground, a furnishing detail op — falls through silently;
   * a click that selects nothing reads as a miss, which it is.
   */
  const onModelClick = useCallback(
    (hit: VoxelHit) => {
      if (hit.ground || !built.partOf) return;
      const partId = built.partOf[voxelIndex(built.grid.size, hit.x, hit.y, hit.z)];
      if (!partId) return;
      const part = built.parts.find((entry) => entry.id === partId);
      const match = part?.path.match(/^components\[(\d+)\]$/);
      const componentId = match ? built.program.components[Number(match[1])]?.id : undefined;
      const found = componentId ? findItem(plan, componentId.split('.')[0]!) : null;
      if (!found) return;
      setFloorIndex(found.floorIndex);
      setSelectedId(found.item.id);
      setNotice(null);
    },
    [built, plan, setSelectedId],
  );

  // What the model shows, as a cut and a camera framing. Recomputed from the deferred build
  // rather than the live plan so the cut and the geometry it is cutting are the same age — a
  // clip against a grid one keystroke ahead flickers a slab in and out during a drag.
  const shown = useMemo(
    () =>
      modelView({
        plan,
        mode: modelMode,
        floorIndex: activeFloor,
        selected: selected?.floorIndex === activeFloor ? selected.item : null,
        grid: built.grid.size,
        origin: built.origin,
      }),
    [plan, modelMode, activeFloor, selected, built.grid.size, built.origin],
  );

  // Re-frame whenever the thing being framed changes: switching to Room mode, or picking a
  // different room while in it. Keyed on the box rather than on the selection, so selecting
  // the same room twice does not fight the camera the user has since moved.
  const focusKey = shown.focus ? JSON.stringify(shown.focus) : '';
  useEffect(() => {
    if (!focusKey || showingPlot) { frame(); return; }
    setView((prev) => ({ kind: 'iso', nonce: (prev?.nonce ?? 0) + 1, focus: JSON.parse(focusKey) }));
  }, [focusKey, showingPlot, frame]);

  return (
    <div className="arch" data-plan-id={plan.id} data-dirty={session.dirty}>
      {/* The same bar the editor wears, for the same reason: this is a full-viewport tool, and
          without it the only way back out is whatever links its own panel happens to carry.
          The bar already lists this page as a destination, so arriving here and losing it was
          the one place the chrome contradicted itself. */}
      <AppNav current="architecture" />
      {((linkedId && !linkReady) || (localPlanId && loadedLocal.current !== localPlanId)) && <div className="workspace-document-state" role={importError ? 'alert' : 'status'}>
        <h2>{importError ? 'This floorplan could not be opened' : 'Opening floorplan…'}</h2>
        <p>{importError ?? 'Loading the drawing for this structure.'}</p>
        {importError && <div>{linkedId && <button onClick={() => {setImportError(null);setLinkAttempt(value => value + 1);}}>Retry opening floorplan</button>}<button onClick={() => navigate('/studio?mode=arch')}>Open browser draft</button></div>}
      </div>}

      <section className="hud arch__panel">
        {/* The title stays put while the column scrolls. Nine sections is a long way past a
            heading, and this column and World's look alike enough that losing the name of the
            one you are in is a real cost. */}
        <header className="arch__head">
          <span className="studio__eyebrow">ARCHITECTURE / TOOLS</span>
          <h1 className="ui-dock__title">Architecture</h1>
          <p className="ui-dock__sub">Rooms, storeys and what goes in them</p>
        </header>

        <div className="arch__body">
        {/* Templates. They were a bare row of buttons above the tool rail, which read as five
            more tools — and each one silently replaces everything drawn. The eyebrow says
            what they are, and the hover says what each one contains. */}
        <DockItem id="assets"><div className="workspace-panel-group"><p className="ui-eyebrow">Start from</p>
        <div className="arch__templates">
          {TEMPLATES.map((template) => (
            <div key={template.id} className="arch__template-item">
              <button
                type="button"
                className="ui-btn"
                title={template.description}
                onClick={() => { if (loadFromUser(template.build())) chooseTool(template.id === 'blank' ? 'room' : 'select'); }}
              >
                {template.name}
              </button>
              <span className="arch__template-desc">{template.description}</span>
            </div>
          ))}
        </div>

        </div></DockItem>
        {/* The `layouter-` section ids are deliberately unchanged. `Section` persists each
            one's open state under `craftmagic.section.<id>`, so renaming them would silently
            reset every panel everyone had arranged, to buy nothing a user can see. */}
        <Section id="layouter-tools" title="Draw" summary={LAYOUT_TOOL_BY_ID[tool].label}>
          <div className="tool-rail">
            {LAYOUT_TOOLS.map((spec) => (
              <button
                key={spec.id}
                type="button"
                // The same stable hook the editor gives its tools, and for the reason written
                // there: a driver that matches on the label breaks the moment the label gains a
                // shortcut digit, which is exactly what this button already renders.
                data-tool={spec.id}
                aria-pressed={tool === spec.id}
                title={`${spec.hint}  (${spec.key})`}
                onClick={() => chooseTool(spec.id)}
              >
                <span className="tool-rail__key">{spec.key}</span>
                {spec.label}
              </button>
            ))}
          </div>

          <div className="tool-rail__active-bar">
            <span className="tool-rail__active-badge">Active: {LAYOUT_TOOL_BY_ID[tool].label}</span>
            <span className="tool-rail__active-key" title={`Shortcut key: ${LAYOUT_TOOL_BY_ID[tool].key}`}>[{LAYOUT_TOOL_BY_ID[tool].key}]</span>
          </div>

          {/* The hint and the way to the rest of the keys, on one line. A sheet reachable
              only by pressing `?` is a sheet nobody opens, and `?` is exactly the kind of key
              you have to already know about to try. */}
          <p className="tool-rail__hint">
            {LAYOUT_TOOL_BY_ID[tool].hint}{' '}
            <button type="button" className="tools__inline" onClick={() => setHelp(true)}>
              shortcuts
            </button>
          </p>

          <div className="tool-rail__history">
            <button type="button" className="ui-btn" onClick={undoProject} disabled={!journal.canUndo}>
              Undo
            </button>
            <button type="button" className="ui-btn" onClick={redoProject} disabled={!journal.canRedo}>
              Redo
            </button>
          </div>


        </Section>

        <Section id="layouter-floors" title="Storeys" summary={`${plan.floors.length}`}>
          <FloorStack
            plan={plan}
            active={activeFloor}
            showBelow={showBelow}
            onShowBelow={setShowBelow}
            onSelect={(index) => {
              setFloorIndex(index);
              setSelectedId(null);
            }}
            onChange={(next) => session.commit(next)}
          />
        </Section>

        <Section
          id="layouter-inspector"
          title="Selection"
          summary={
            selectedIds.length > 1
              ? `${selectedIds.length} items`
              : selected?.item.kind ?? 'none'
          }
        >
          {selectedItems.length > 1 ? (
            <ArrangePanel
              count={selectedItems.length}
              onAlign={(mode) =>
                arrange(
                  alignOffsets(selectedItems, selectedIds, plan.wallThickness, floorHeight(plan, activeFloor), mode),
                  'align',
                )
              }
              onDistribute={(axis) =>
                arrange(
                  distributeOffsets(selectedItems, selectedIds, plan.wallThickness, floorHeight(plan, activeFloor), axis),
                  'space out',
                )
              }
              canDistribute={selectedItems.length > 2}
              onDelete={remove}
              onDuplicate={duplicate}
            />
          ) : (
            <Inspector
              shelf={library.shelf}
              placeSize={
                selected?.item.kind === 'place' ? (placeSizes.get(selected.item.id) ?? null) : null
              }
              plan={plan}
              item={selected?.item ?? null}
              floorIndex={selected?.floorIndex ?? activeFloor}
              onChange={change}
              onDelete={remove}
              onDuplicate={duplicate}
              onSendToFloor={sendToFloor}
            />
          )}
        </Section>

        {/* Between the selection and the building settings: it is a reading of what has been
            drawn, so it belongs after the thing that draws it and before the thing that
            re-skins it. */}
        <Section
          id="layouter-schedule"
          title="Rooms"
          summary={scheduleSummary(plan, activeFloor)}
          defaultOpen={false}
        >
          <RoomSchedule
            plan={plan}
            floorIndex={activeFloor}
            selectedId={selectedId}
            onSelect={setSelectedId}
          />
        </Section>

        {/* Between the rooms you drew and the building-wide settings: a placed build is a
            thing on the plan, not a property of the project. */}
        <Section
          id="layouter-components"
          title="Components"
          summary={library.shelf.length > 0 ? `${library.shelf.length}` : undefined}
          defaultOpen={false}
        >
          <ComponentsPanel
            shelf={library.shelf}
            status={library.status}
            chosen={placeChoice?.id ?? null}
            counts={placeCounts}
            loading={library.loading}
            failed={library.failed}
            onChoose={(entry) => {
              setPlaceChoice({ id: entry.id, name: entry.name, w: entry.w, d: entry.d, h: entry.h });
              // Arming the tool as well: picking a component and then having to find the Place
              // button is a step that exists only because the two live in different panels.
              setTool('place');
              showCanvas?.();
              // Fetched now rather than at compile time, so the ghost under the cursor is the
              // building's real footprint before the click rather than after it.
              void library.load(entry.id);
              setNotice(`"${entry.name}" ready — click the plan to place it.`);
            }}
          />
        </Section>

        <Section id="layouter-site" title="Building" summary={`${plan.storeyHeight} high`} defaultOpen={false}>
          <SitePanel plan={plan} onChange={(next) => session.commit(next)} />
        </Section>

        <Section id="layouter-issues" title="Checks" summary={issueSummary(validation.issues)}>
          <IssuesPanel
            issues={validation.issues}
            onGo={(issue) => {
              if (issue.floorIndex !== undefined) setFloorIndex(issue.floorIndex);
              setSelectedId(issue.itemId ?? null);
              chooseTool('select');
              setFitNonce(n => n + 1);
            }}
          />
        </Section>

        <Section
          id="layouter-stats"
          title="Details"
          summary={`${built.grid.size.x}×${built.grid.size.y}×${built.grid.size.z} · ${built.blockCount.toLocaleString()}`}
          defaultOpen={false}
        >
          <dl className="hud__stats">
            <dt>Storeys</dt>
            <dd>{plan.floors.length}</dd>
            <dt>Rooms</dt>
            <dd>{validation.roomCount}</dd>
            <dt>Items</dt>
            <dd>{countItems(plan)}</dd>
            <dt>Size</dt>
            <dd>
              {built.grid.size.x}×{built.grid.size.y}×{built.grid.size.z}
            </dd>
            <dt>Blocks</dt>
            <dd>{built.blockCount.toLocaleString()}</dd>
            <dt>Components</dt>
            <dd>{built.program.components.length}</dd>
          </dl>
          {built.messages.length > 0 && (
            <ul className="hud__issues">
              {built.messages.slice(0, 4).map((message, index) => (
                <li key={index} className="issue--warn">
                  {message}
                </li>
              ))}
            </ul>
          )}
        </Section>

        <ExportBar
          grid={built.grid}
          program={built.program}
          name={plan.name}
          detached={false}
          // The drawing rides beside the building it compiles to, so a library save from
          // here can be reopened *as a plan* — walls still walls — not just as blocks.
          plan={plan}
          // Everything Architecture mode compiles is the inside of a building.
          kind="interior"
          libraryRowId={linkedId}
          onSaved={(id) => {
            if (linkedId !== id) navigate(openPlan(id));
          }}
          // The guide is a verb rather than a link: it needs the compiled program registered
          // under an id first, and doing that on every keystroke would fill the generated-build
          // store with a hundred drafts of the same building. It used to be a button in a
          // separate "Hand off" section, which left the Export section looking complete with
          // the guide missing from it.
          guideHref={null}
          onGuide={() => handOff('guide')}
          blockCount={built.blockCount}
        />

        {/* Titled for what these are. "Plans" with a "Save plan" button looked like account
            storage next to a panel that really is account storage, and the difference —
            this browser only, no sync — was one sentence in the hint. It is in the title now,
            and the way out of a draft is a button on the draft. */}
        <Section
          id="layouter-plans"
          title="Drafts (this browser only)"
          summary={session.dirty ? 'unsaved' : 'draft saved'}
          defaultOpen={false}
        >
          <div className="plans__actions">
            <button type="button" onClick={session.save}>
              Save draft
            </button>
            <button type="button" onClick={() => downloadPlan(plan)}>
              Download .layout.json
            </button>
            <label className="plans__import">
              Open a plan
              <input
                type="file"
                accept="application/json,.json"
                onChange={(event) => {
                  void onImport(event.target.files?.[0]);
                  event.target.value = '';
                }}
              />
            </label>
          </div>
          {importError && (
            <p className="tool-rail__notice" role="alert">
              {importError}
            </p>
          )}
          <p className="site-panel__hint">
            Drafts are kept in this browser only — they do not follow your account to another
            device. To keep a plan for good, use <strong>Save to library</strong> under Save
            above{auth.status === 'signedIn' ? '' : ' (needs an account)'}: it stores the
            drawing beside the compiled building, and the library&rsquo;s “Plan” button reopens
            it here, walls still walls.
          </p>
          {auth.status === 'signedIn' && session.saved.some((entry) => uploads[entry.id] !== 'saved') && (
            <div className="plans__actions">
              <button
                type="button"
                onClick={() => void saveAllDraftsToLibrary()}
                disabled={Object.values(uploads).includes('saving')}
              >
                Save all {session.saved.length} draft{session.saved.length === 1 ? '' : 's'} to library
              </button>
            </div>
          )}
          {uploadNote && <p className="tool-rail__notice">{uploadNote}</p>}
          <ul className="plans__list">
            {session.saved.map((entry) => (
              <li key={entry.id}>
                <button type="button" onClick={() => loadFromUser(entry.plan, true)}>
                  {entry.name}
                </button>
                {auth.status === 'signedIn' && (
                  <button
                    type="button"
                    className="plans__upload"
                    title={
                      uploads[entry.id] === 'saved'
                        ? 'Saved to your library'
                        : 'Compile this draft and save it to your library, drawing included'
                    }
                    disabled={uploads[entry.id] === 'saving' || uploads[entry.id] === 'saved'}
                    onClick={() => void saveDraftToLibrary(entry)}
                  >
                    {uploads[entry.id] === 'saved'
                      ? 'In library'
                      : uploads[entry.id] === 'saving'
                        ? 'Saving…'
                        : '→ Library'}
                  </button>
                )}
                <button type="button" className="plans__delete" onClick={() => session.remove(entry.id)}>
                  ×
                </button>
              </li>
            ))}
            {session.saved.length === 0 && <li className="plans__empty">No drafts yet.</li>}
          </ul>
        </Section>

        <Section id="layouter-ai" title="Refine with AI" defaultOpen={false}>
          <PromptPanel
            phase={generation.phase}
            spend={generation.spend}
            estimate={generation.estimate}
            estimating={generation.estimating}
            onEstimate={generation.requestEstimate}
            onGenerate={(instruction, size) => void generation.generate(instruction, undefined, size)}
            onCancel={generation.cancel}
            // The drawn plan, compiled, is the program the model edits. Zero blocks means an
            // empty plan, and refining nothing would silently become "invent something".
            onRefine={
              built.blockCount > 0
                ? (instruction) => void generation.generate(instruction, built.program)
                : null
            }
          />
          <p className="site-panel__hint">
            Sends the compiled building, not the drawing. The refined result opens in Build as a
            new generated build; your plan stays here exactly as you drew it, and the Architecture
            pill brings you back to it. Save the result from Build if you want to keep it.
          </p>
        </Section>

        <Section id="layouter-handoff" title="Hand off" defaultOpen={false}>
          <div className="plans__actions">
            <button type="button" onClick={() => handOff('editor')} disabled={built.blockCount === 0}>
              Open in Build
            </button>
            {linkedId && (
              <button type="button" onClick={detachPlan}>
                Detach from plan
              </button>
            )}
          </div>
          <p className="site-panel__hint">
            {linkedId
              ? 'Build opens this library structure with your hand edits intact. Detach to keep future plan changes separate.'
              : 'Build opens a copy. Save to your library first to keep the drawing and blocks linked.'}
          </p>
        </Section>

        <DockItem id="delivery-state">{session.saveError && <p role="alert" className="workspace-files__error">{session.saveError}</p>}</DockItem>
        <DockItem id="account"><div className="save"><AccountPanel /></div></DockItem>

        {/* The editor and the dashboard were listed here. Both are one click away in the bar
            above now, and a link that repeats one already on screen is furniture. */}
        </div>
      </section>

      <div className="arch__plan">
        <div className="plan-quick">
          <CanvasTool tools={LAYOUT_TOOLS} value={tool} onChange={chooseTool} />
          {plan.floors.length > 1 && (
            <select aria-label="Active storey" value={activeFloor} onChange={event => {
              setFloorIndex(Number(event.target.value));
              setSelectedId(null);
              event.currentTarget.blur();
            }}>
              {plan.floors.map((floor, index) => <option value={index} key={index}>{floor.name}</option>)}
            </select>
          )}
        </div>
        <PlanCanvas
          plan={plan}
          floorIndex={activeFloor}
          tool={tool}
          furniture={furniture}
          placeChoice={placeChoice}
          placeSizes={placeSizes}
          selectedIds={selectedIds}
          unreachable={validation.unreachable}
          showBelow={showBelow}
          fitNonce={fitNonce}
          onSelect={setSelectedId}
          onSelectMany={setSelectedIds}
          onBeginGesture={session.mark}
          onCreate={create}
          onPreview={previewChange}
          onNotice={setNotice}
          onHover={setHover}
        />

        {empty && (
          <div className="arch__plan-empty">
            <p className="arch__plan-empty__title">
              {tool === 'room' ? 'Drag to draw your first room' : LAYOUT_TOOL_BY_ID[tool].label}
            </p>
            <p className="arch__plan-empty__body">
              {tool === 'room'
                ? <>Start with at least <strong>3 × 3 blocks</strong>. Add a door by pressing <strong>4</strong> and clicking a wall.</>
                : LAYOUT_TOOL_BY_ID[tool].hint}
            </p>
          </div>
        )}
        {notice && <p className="arch__feedback" role="status">{notice}</p>}

        {selectedItems.length > 0 && tool === 'select' ? (
          <div className="plan-selection" role="group" aria-label="Floorplan selection actions">
            <button type="button" onClick={() => openSection('inspector')}>
              {selectedItems.length > 1 ? `Arrange ${selectedItems.length}` : 'Inspect'}
            </button>
            <button type="button" onClick={duplicate} title="Duplicate selection · Ctrl D">Duplicate</button>
            {canTurn &&
              <button type="button" onClick={turn} title="Rotate selection · R">↻ 90°</button>}
            <button type="button" onClick={remove} aria-label="Delete floorplan selection">Delete</button>
            <button type="button" onClick={() => setSelectedId(null)} aria-label="Clear floorplan selection">×</button>
          </div>
        ) : tool === 'furnish' ? (
          <div className="plan-selection plan-furniture" role="group" aria-label="Furniture placement">
            <select aria-label="Furniture piece" value={furniture.itemId} onChange={event => {
              const itemId = event.target.value;
              setFurniture(current => ({ ...current, itemId }));
              event.currentTarget.blur();
            }}>
              {FURNISHINGS.map(piece => <option key={piece.id} value={piece.id}>{piece.label} · {piece.w}×{piece.d}</option>)}
            </select>
            <button type="button" onClick={rotatePiece} title="Rotate next piece · R" aria-label={`Rotate next piece, facing ${furniture.facing}`}>↻ {furniture.facing}</button>
            <button type="button" onClick={() => chooseTool('select')}>Done</button>
          </div>
        ) : tool === 'place' ? (
          <div className="plan-selection">
            <button type="button" onClick={() => openSection('components')}>{placeChoice?.name ?? 'Choose a component'}</button>
            <button type="button" onClick={() => chooseTool('select')}>Done</button>
          </div>
        ) : <aside className="hover-readout arch__readout">
          {hover ? (
            <>
              <strong>
                x {hover.x}, z {hover.z}
              </strong>
              {plan.floors[activeFloor]?.name} · {LAYOUT_TOOL_BY_ID[tool].gesture} to {LAYOUT_TOOL_BY_ID[tool].verb}
            </>
          ) : (
            <>{LAYOUT_TOOL_BY_ID[tool].gesture === 'drag' ? 'Drag' : 'Tap'} to {LAYOUT_TOOL_BY_ID[tool].verb} · H to pan</>
          )}
        </aside>}
      </div>

      <div className="arch__model" aria-busy={deferred !== plan}>
        <div className="studio__surface-tag" aria-hidden="true">{deferred !== plan ? 'UPDATING' : 'LIVE MODEL'} <span>·</span> 3D</div>
        <EditorCanvas
          grid={previewGrid}
          paletteColors={previewColors}
          paletteFlags={previewFlags}
          clip={showingPlot ? null : shown.clip}
          view={view}
          onClick={showingPlot ? undefined : onModelClick}
        />

        {/* Says which storey you are looking at, because every mode but Whole shows one and
            the plan beside it is the only other thing that knows which. */}
        <p className="model-caption">
          {showingPlot && plot ? (
            <>Plot · {plot.label}</>
          ) : modelMode === 'whole' ? (
            <>Whole building · {plan.floors.length} storey{plan.floors.length === 1 ? '' : 's'}</>
          ) : shown.fallback ? (
            <em>{shown.fallback}</em>
          ) : modelMode === 'room' && selected?.item.kind === 'room' ? (
            <>{selected.item.label.trim() || 'Room'} · {plan.floors[activeFloor]?.name}</>
          ) : (
            <>{plan.floors[activeFloor]?.name} · ceiling off</>
          )}
        </p>

        {empty && !showingPlot && plan.site.x >= 10 && plan.site.z >= 8 && (
          <div className="arch__starter">
            <p>Start with a room and a door</p>
            <button type="button" className="ui-btn" onClick={() => {
              const { plan: next, room } = addStarterRoom(plan);
              session.commit(next);
              setFloorIndex(0);
              setSelectedId(room.id);
              chooseTool('select');
              setFitNonce(n => n + 1);
              setNotice('Press 5 and click a wall to add windows. Press 2 to draw another room.');
            }}>Add 10 × 8 room</button>
          </div>
        )}

        <div className="arch__model-bar">
          {/* Three ways to look at the same building, not a checkbox: "cut at this storey"
              only ever answered one of the three questions people actually have, and the two
              it did not answer are the ones a plan with more than one room raises. */}
          <span className="ui-seg model-modes" role="group" aria-label="How much of the building to show">
            {plot && <button type="button" aria-pressed={showingPlot}
              title="Show the building on its plot with nearby terrain"
              onClick={() => setIncludePlot(true)}>Plot</button>}
            {MODEL_MODES.map((entry) => (
              <button
                key={entry.id}
                type="button"
                aria-pressed={!showingPlot && modelMode === entry.id}
                title={entry.hint}
                onClick={() => { setIncludePlot(false); setModelMode(entry.id); }}
              >
                {entry.label}
              </button>
            ))}
          </span>
          <span className="layers__views">
            {VIEWS.map((entry) => (
              <button
                key={entry.kind}
                type="button"
                title={`Look from ${entry.label.toLowerCase()}`}
                onClick={() => setView((prev) => ({ kind: entry.kind, nonce: (prev?.nonce ?? 0) + 1 }))}
              >
                {entry.label}
              </button>
            ))}
          </span>
        </div>
      </div>

      {help && (
        <ShortcutHelp
          groups={ARCHITECTURE_SHORTCUTS}
          foot={ARCHITECTURE_SHORTCUT_FOOT}
          onClose={() => setHelp(false)}
        />
      )}
    </div>
  );
}

interface Built {
  program: ReturnType<typeof compilePlan>['program'];
  /**
   * Plan coordinate of the grid's (0,0).
   *
   * The compiler crops the build to what is drawn plus an eave, so a room at plan x=30 can be
   * at grid x=2. Anything that talks about the model in plan terms — the clip box, the camera
   * focus — has to subtract this first, and forgetting to is silent: you get a clip box over
   * empty air and a viewport that renders nothing.
   */
  origin: { x: number; z: number };
  grid: VoxelGrid;
  paletteColors: Uint8Array;
  paletteFlags: Uint8Array;
  blockCount: number;
  messages: string[];
  /** Per-voxel part id from the provenance expansion, for click-to-select. Null on failure. */
  partOf: Uint16Array | null;
  parts: BuildPart[];
}

/**
 * Compile and expand, never throwing.
 *
 * A half-drawn plan is the normal state of a plan, and the expander is entitled to complain
 * about geometry that does not fit. Turning any of that into a blank page would make the tool
 * feel broken at exactly the moment the user is mid-thought, so problems come back as messages
 * beside a build that is still on screen.
 */
function buildFrom(plan: LayoutPlan, catalogue: Catalogue): Built {
  const compiled = compilePlan(plan, catalogue);
  try {
    // Provenance costs one extra array per compile, and compiles are already deferred behind
    // the drag — it is what lets a click on the model land back on the plan item that drew it.
    const result = expand(compiled.program, { provenance: true });
    return {
      program: compiled.program,
      origin: compiled.origin,
      grid: result.grid,
      paletteColors: paletteColors(result.grid.palette),
      paletteFlags: paletteFlags(result.grid.palette),
      blockCount: result.blockCount,
      messages: [
        ...compiled.warnings,
        ...result.errors.map((issue) => `${issue.path}: ${issue.message}`),
        ...result.warnings.map((issue) => `${issue.path}: ${issue.message}`),
      ],
      partOf: result.origin,
      parts: result.parts,
    };
  } catch (error) {
    return {
      program: compiled.program,
      origin: compiled.origin,
      grid: EMPTY_GRID,
      paletteColors: paletteColors(EMPTY_GRID.palette),
      paletteFlags: paletteFlags(EMPTY_GRID.palette),
      blockCount: 0,
      messages: [...compiled.warnings, (error as Error).message],
      partOf: null,
      parts: [],
    };
  }
}

/** A value that lags behind by `delay`, so expensive work skips the frames of a drag. */
function useDeferred<T>(value: T, delay: number): T {
  const [deferred, setDeferred] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDeferred(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return deferred;
}

function offset(item: PlanItem, dx: number, dz: number): PlanItem {
  if (item.kind === 'room' || item.kind === 'opening' || item.kind === 'platform') {
    return { ...item, rect: { ...item.rect, x: item.rect.x + dx, z: item.rect.z + dz } };
  }
  return { ...item, x: item.x + dx, z: item.z + dz };
}


