// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it, vi } from 'vitest';
import { followBackButton } from './back-button';
import {
  settingsBack,
  topLibraryLayer,
  type LibraryLayerId,
  type LibraryLayers,
  type SettingsBack,
  type SettingsBackState,
} from './back-stack';

const ORDER = ['confirmation', 'settings', 'exportSheet', 'metadataForm', 'bookActions', 'review', 'viewSheet', 'seriesFolder', 'syncPanel'] as const;
const CLOSED: LibraryLayers = {
  settings: false,
  exportSheet: false,
  metadataForm: false,
  confirmation: false,
  bookActions: false,
  review: false,
  viewSheet: false,
  seriesFolder: false,
  syncPanel: false,
};

function port() {
  const unregister = vi.fn(async () => {});
  let press = () => {};
  const listen = vi.fn(async (handler: () => void) => { press = handler; return { unregister }; });
  return { listen, unregister, press: () => press() };
}

type Step = SettingsBack | LibraryLayerId | null;

interface DriverState {
  layers: LibraryLayers;
  settings: SettingsBackState;
}

/** The one Back decision for the whole library, matching the application's routing. */
function next(state: DriverState): Step {
  const layer = topLibraryLayer(state.layers);
  return layer === 'settings' ? settingsBack(state.settings) : layer;
}

/** Applies one decision and closes only the layer it names. */
function close(state: DriverState, step: Step): DriverState {
  if (step === 'hold' || step === null) return state;
  if (step === 'leave') return { ...state, layers: { ...state.layers, settings: false } };
  if (step === 'close-confirmation') return { ...state, settings: { ...state.settings, confirming: null } };
  if (step === 'up') {
    return { ...state, settings: { ...state.settings, nested: false } };
  }
  switch (step) {
    case 'settings': return { ...state, layers: { ...state.layers, settings: false } };
    case 'export': return { ...state, layers: { ...state.layers, exportSheet: false } };
    case 'metadata-form': return { ...state, layers: { ...state.layers, metadataForm: false } };
    case 'confirmation': return { ...state, layers: { ...state.layers, confirmation: false } };
    case 'book-actions': return { ...state, layers: { ...state.layers, bookActions: false } };
    case 'review': return { ...state, layers: { ...state.layers, review: false } };
    case 'view-sheet': return { ...state, layers: { ...state.layers, viewSheet: false } };
    case 'series-folder': return { ...state, layers: { ...state.layers, seriesFolder: false } };
    case 'sync-panel': return { ...state, layers: { ...state.layers, syncPanel: false } };
  }
}

function openLayerCount(open: LibraryLayers): number {
  return ORDER.filter((name) => open[name]).length;
}

interface DriveResult {
  steps: Step[];
  topAfter: (LibraryLayerId | null)[];
  layersClosed: number[];
  unregistered: boolean;
}

/**
 * Drives one Back path with the application's registration rule: the listener exists only while
 * an explicit layer is open. `escape` calls the same `next`/`close` step the Android listener does.
 */
async function drive(via: 'android' | 'escape'): Promise<DriveResult> {
  const p = port();
  let state: DriverState = {
    layers: { ...CLOSED, settings: true },
    settings: { nested: true, confirming: null, transition: false, restoring: true },
  };
  const steps: Step[] = [];
  const topAfter: (LibraryLayerId | null)[] = [];
  const layersClosed: number[] = [];
  let stop: (() => void) | null = null;

  const sync = () => {
    const needed = topLibraryLayer(state.layers) !== null;
    if (needed && !stop) stop = followBackButton(p.listen, () => { press(); }, vi.fn());
    if (!needed && stop) { stop(); stop = null; }
  };
  const press = () => {
    const before = openLayerCount(state.layers);
    const action = next(state);
    if (action !== 'hold' && action !== null) state = close(state, action);
    steps.push(action);
    topAfter.push(topLibraryLayer(state.layers));
    layersClosed.push(before - openLayerCount(state.layers));
    sync();
  };
  const fire = () => {
    if (via === 'android') p.press();
    else if (topLibraryLayer(state.layers) !== null) press();
  };

  sync();
  // Restore is pending: the first press holds every layer open.
  fire();
  // Restore settles; the next press returns from removed-books to the page, not out of Settings.
  state = { ...state, settings: { ...state.settings, restoring: false } };
  fire();
  // The page press leaves Settings altogether.
  fire();
  // Nothing is open any more: neither Android Back (unregistered) nor Escape closes anything.
  fire();
  await new Promise(resolve => setTimeout(resolve));

  return { steps, topAfter, layersClosed, unregistered: p.unregister.mock.calls.length === 1 };
}

describe('followBackButton (bible §2)', () => {
  it('passes presses on until it is stopped, then removes the listener once', async () => {
    const p = port(); const handler = vi.fn();
    const stop = followBackButton(p.listen, handler, vi.fn());
    await Promise.resolve();
    p.press();
    expect(handler).toHaveBeenCalledTimes(1);
    stop(); stop();
    p.press();
    await Promise.resolve(); await Promise.resolve();
    expect(handler).toHaveBeenCalledTimes(1);
    expect(p.unregister).toHaveBeenCalledTimes(1);
  });
  it('removes a listener that arrives after it was stopped', async () => {
    const p = port();
    followBackButton(p.listen, vi.fn(), vi.fn())();
    await new Promise(resolve => setTimeout(resolve));
    expect(p.unregister).toHaveBeenCalledTimes(1);
  });
  it('reports a listener that cannot be added', async () => {
    const onError = vi.fn(); const failure = new Error('denied');
    followBackButton(async () => { throw failure; }, vi.fn(), onError);
    await new Promise(resolve => setTimeout(resolve));
    expect(onError).toHaveBeenCalledWith(failure);
  });

  it.each(ORDER)('registers the driver while only %s is open and removes it with the last layer', async (field) => {
    const p = port();
    let stop: (() => void) | null = null;
    const sync = (open: LibraryLayers) => {
      const backNeeded = topLibraryLayer(open) !== null;
      if (backNeeded && !stop) stop = followBackButton(p.listen, vi.fn(), vi.fn());
      if (!backNeeded && stop) { stop(); stop = null; }
    };
    sync(CLOSED);
    expect(p.listen).not.toHaveBeenCalled();
    sync({ ...CLOSED, [field]: true });
    sync({ ...CLOSED, [field]: true });
    expect(p.listen).toHaveBeenCalledTimes(1);
    sync(CLOSED);
    await new Promise(resolve => setTimeout(resolve));
    expect(p.unregister).toHaveBeenCalledTimes(1);
  });

  it('is registered once across layer changes and removed with the last layer', async () => {
    const p = port();
    let stop: (() => void) | null = null;
    const sync = (open: LibraryLayers, current = false) => {
      const backNeeded = current || topLibraryLayer(open) !== null;
      if (backNeeded && !stop) stop = followBackButton(p.listen, vi.fn(), vi.fn());
      if (!backNeeded && stop) { stop(); stop = null; }
    };
    sync(CLOSED);
    expect(p.listen).not.toHaveBeenCalled();
    sync({ ...CLOSED, settings: true });
    sync({ ...CLOSED, settings: true, syncPanel: true });
    sync({ ...CLOSED, settings: true });
    expect(p.listen).toHaveBeenCalledTimes(1);
    sync(CLOSED);
    await new Promise(resolve => setTimeout(resolve));
    expect(p.unregister).toHaveBeenCalledTimes(1);
  });

  it('takes the same held-then-one-layer step for Android Back and Escape', async () => {
    const android = await drive('android');
    const escape = await drive('escape');
    expect(android).toEqual(escape);
    expect(android.steps).toEqual(['hold', 'up', 'leave']);
    expect(android.layersClosed).toEqual([0, 0, 1]);
    expect(android.topAfter).toEqual(['settings', 'settings', null]);
    expect(android.topAfter.slice(0, -1)).not.toContain(null);
    expect(android.unregistered).toBe(true);
  });
});
