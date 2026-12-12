/**
 * The library, as a parts bin for Architecture mode.
 *
 * A saved build stops being an archived thing you reopen one at a time and becomes a
 * *component*: place it, place it again, turn one of them. Architecture mode already draws rooms
 * and drops furniture from a catalogue; this is the same idea with the catalogue coming from
 * the user's own work.
 *
 * Two shapes of the same data, because two different things need it:
 *
 *   * The **shelf** needs every saved build's name and size — a list, from `/api/builds`,
 *     which is small and arrives in one request.
 *   * The **compiler** needs the blocks of the builds a plan actually places — fetched one at
 *     a time from `/api/builds/:id`, because a grid is megabytes and a plan places three of
 *     forty.
 *
 * So the shelf is loaded eagerly and the blocks lazily, and a placement carries its own copy
 * of the name and footprint (see `PlaceItem`) so the canvas has something to draw in the gap.
 *
 * Fetches are deduped through an in-flight promise map and nothing is cancelled. The obvious
 * alternative — cancel on cleanup — deadlocks precisely on the path that matters most: marking
 * an id as loading re-renders, the re-render's effect cancels the request it just started, and
 * the next pass skips the id because it is already marked loading. A restored plan then sits
 * there with placements and no blocks, compiling to a building with holes where its saved
 * parts should be.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { encodePrefab, type Prefab } from '@craftmagic/core';
import { useAuth } from './auth.js';
import { getBuild, gridOf, listBuilds, type BuildKind, type LibraryBuild } from './library.js';
import type { LayoutPlan, PlaceItem } from '../architecture/plan.js';
import { onLibraryRow } from '../studio/libraryEvents.js';

/** What the shelf shows: enough to pick a build without fetching its blocks. */
export interface ShelfEntry {
  id: string;
  name: string;
  w: number;
  h: number;
  d: number;
  blockCount: number;
  /** True when only its voxels describe it — worth saying, since it cannot be re-generated. */
  detached: boolean;
  /** Which tier made it. The shelves filter on this. */
  kind: BuildKind;
}

/** A build whose blocks have arrived, ready for the compiler. */
export interface LoadedComponent {
  id: string;
  name: string;
  size: { x: number; y: number; z: number };
  prefab: Prefab;
}

export type Catalogue = ReadonlyMap<string, LoadedComponent>;

export interface ComponentLibrary {
  /** Every saved build, for the shelf. Empty while signed out. */
  shelf: ShelfEntry[];
  status: 'loading' | 'ready' | 'error' | 'signedOut';
  /** Builds whose blocks are loaded, keyed by build id. */
  catalogue: Catalogue;
  /** Ids currently being fetched. */
  loading: ReadonlySet<string>;
  /** Ids whose fetch failed — deleted from the library, most likely. */
  failed: ReadonlySet<string>;
  /** Fetch a build's blocks, or hand back the fetch already in flight for it. */
  load: (id: string) => Promise<LoadedComponent | null>;
  /** Drop a cached build and fetch it again — used when Build writes that row. */
  reload: (id: string) => Promise<LoadedComponent | null>;
}

function entryOf(build: LibraryBuild): ShelfEntry {
  return {
    id: build.id,
    name: build.name,
    w: build.sizeX,
    h: build.sizeY,
    d: build.sizeZ,
    blockCount: build.blockCount,
    detached: build.detached,
    kind: build.kind,
  };
}

export function useComponentLibrary(plan: LayoutPlan): ComponentLibrary {
  // Every build the plan places. Deduping and ordering happen inside `useComponents`, so this
  // stays a plain gather rather than two places that both have an opinion about the key.
  const referenced = useMemo(() => {
    const ids: string[] = [];
    for (const floor of plan.floors) {
      for (const item of floor.items) {
        if (item.kind === 'place' && item.buildId) ids.push(item.buildId);
      }
    }
    return ids;
  }, [plan]);
  return useComponents(referenced);
}

/**
 * The parts bin, driven by whichever build ids a document happens to reference.
 *
 * Architecture names those from a plan's `place` items and World from its placements, and
 * neither difference reaches this far: what a caller owes is a list of build ids, and what it
 * gets back is a shelf plus the blocks of the ones it named. Keeping the tiers out of here is
 * what lets a world place an interior that Architecture drew without either tier importing the
 * other, which is the whole point of a component being just a saved build.
 */
export function useComponents(referencedIds: readonly string[]): ComponentLibrary {
  const auth = useAuth();
  const [shelfRevision, setShelfRevision] = useState(0);
  const [shelf, setShelf] = useState<ShelfEntry[]>([]);
  const [status, setStatus] = useState<ComponentLibrary['status']>('loading');
  const [catalogue, setCatalogue] = useState<Map<string, LoadedComponent>>(new Map());
  const [loading, setLoading] = useState<Set<string>>(new Set());
  const [failed, setFailed] = useState<Set<string>>(new Set());

  // Read by `load`, which must not change identity every time a build arrives — it is a
  // dependency of the effect below and of every caller's click handler.
  const known = useRef(catalogue);
  known.current = catalogue;
  const inFlight = useRef(new Map<string, Promise<LoadedComponent | null>>());
  /**
   * Bumped on `reload` so an in-flight fetch that loses the race cannot write pre-edit blocks
   * back into the catalogue after a library writeback, or clear the newer request's slot.
   */
  const fetchGen = useRef(new Map<string, number>());

  useEffect(() => {
    if (auth.status === 'loading') return;
    if (auth.status === 'anonymous') {
      setStatus('signedOut');
      setShelf([]);
      return;
    }

    let cancelled = false;
    setStatus('loading');
    listBuilds()
      .then((builds) => {
        if (cancelled) return;
        setShelf(builds.map(entryOf));
        setStatus('ready');
      })
      .catch(() => {
        if (!cancelled) setStatus('error');
      });

    return () => {
      cancelled = true;
    };
  }, [auth.status, shelfRevision]);

  const load = useCallback((id: string): Promise<LoadedComponent | null> => {
    const already = known.current.get(id);
    if (already) return Promise.resolve(already);

    const pending = inFlight.current.get(id);
    if (pending) return pending;

    const gen = fetchGen.current.get(id) ?? 0;
    setLoading((prev) => new Set(prev).add(id));
    setFailed((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });

    const request = getBuild(id)
      .then((detail): LoadedComponent | null => {
        // A reload bumped the generation while we were in flight — drop this result.
        if ((fetchGen.current.get(id) ?? 0) !== gen) {
          return known.current.get(id) ?? null;
        }
        const component: LoadedComponent = {
          id,
          name: detail.name,
          size: detail.grid.size,
          // Encoded once, here. The compiler runs on every keystroke that changes the plan and
          // must not re-pack a saved building each time.
          prefab: encodePrefab(gridOf(detail)),
        };
        setCatalogue((prev) => new Map(prev).set(id, component));
        return component;
      })
      .catch(() => {
        if ((fetchGen.current.get(id) ?? 0) !== gen) {
          return known.current.get(id) ?? null;
        }
        setFailed((prev) => new Set(prev).add(id));
        return null;
      })
      .finally(() => {
        // Only the request that still owns the slot may clear it — otherwise a superseded
        // fetch would delete the newer reload's in-flight entry.
        if (inFlight.current.get(id) === request) {
          inFlight.current.delete(id);
          setLoading((prev) => {
            const next = new Set(prev);
            next.delete(id);
            return next;
          });
        }
      });

    inFlight.current.set(id, request);
    return request;
  }, []);

  const reload = useCallback(
    (id: string): Promise<LoadedComponent | null> => {
      // Invalidate any in-flight fetch before clearing the cache so its late resolve is a no-op.
      fetchGen.current.set(id, (fetchGen.current.get(id) ?? 0) + 1);
      inFlight.current.delete(id);
      // A new map, assigned to the ref *before* `load` runs, so the cache miss is visible in
      // this turn — `known.current = catalogue` only runs again on the next render.
      const next = new Map(known.current);
      next.delete(id);
      known.current = next;
      setCatalogue(next);
      return load(id);
    },
    [load],
  );

  // Build (and linked Architecture) write the same library row a placement points at.
  // Drop the cached blocks so the map shows the edit without a full page reload.
  useEffect(() => onLibraryRow((id) => {
    setShelfRevision((revision) => revision + 1);
    if (known.current.has(id) || inFlight.current.has(id) || referencedIds.includes(id)) void reload(id);
  }), [reload, referencedIds]);

  /**
   * The referenced ids as one stable key.
   *
   * Distinct and sorted, so a re-render that merely reordered them — or added a second copy of
   * a build already placed — does not re-run the fetch effect. During a drag there are a great
   * many of those and none of them mean new blocks are needed.
   */
  const referenced = useMemo(
    () => [...new Set(referencedIds)].sort().join(','),
    [referencedIds],
  );

  useEffect(() => {
    if (!referenced) return;
    for (const id of referenced.split(',')) void load(id);
  }, [referenced, load]);

  return { shelf, status, catalogue, loading, failed, load, reload };
}

/** The footprint to draw for a placement: the library's if it has arrived, else the plan's. */
export function placeSize(
  item: PlaceItem,
  catalogue: Catalogue,
): { w: number; d: number; h: number; name: string; loaded: boolean } {
  const component = catalogue.get(item.buildId);
  if (!component) return { w: item.w, d: item.d, h: item.h, name: item.name, loaded: false };
  return {
    w: component.size.x,
    d: component.size.z,
    h: component.size.y,
    name: component.name,
    loaded: true,
  };
}
