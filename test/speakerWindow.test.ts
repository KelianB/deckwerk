import type { BrowserWindow } from 'electron';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createPresentWindow,
  createPresenterWindow,
  showSpeakerWindowAboveFullscreen,
  swapWindowPlaces,
  windowedSlidesBounds,
  windowedSpeakerBounds,
} from '../src/main/windows.js';

const electron = vi.hoisted(() => ({
  created: [] as Array<{
    options: Record<string, unknown>;
    ready: () => void;
    window: { show: ReturnType<typeof vi.fn>; setFullScreen: ReturnType<typeof vi.fn> };
  }>,
  display: {
    id: 7,
    bounds: { x: 120, y: 40, width: 1920, height: 1080 },
    workArea: { x: 120, y: 64, width: 1920, height: 1056 },
  },
}));

vi.mock('electron', () => ({
  BrowserWindow: class {
    once = vi.fn((event: string, listener: () => void) => {
      if (event === 'ready-to-show') electron.created.at(-1)!.ready = listener;
    });
    show = vi.fn();
    focus = vi.fn();
    setFullScreen = vi.fn();
    setAlwaysOnTop = vi.fn();
    setVisibleOnAllWorkspaces = vi.fn();
    loadFile = vi.fn();
    loadURL = vi.fn();
    webContents = { setWindowOpenHandler: vi.fn() };

    constructor(options: Record<string, unknown>) {
      electron.created.push({ options, ready: () => {}, window: this });
    }
  },
  screen: {
    getPrimaryDisplay: () => electron.display,
    getAllDisplays: () => [electron.display],
  },
}));

describe('Speaker View window visibility', () => {
  beforeEach(() => electron.created.splice(0));

  it('fills its assigned display like the audience presentation', () => {
    createPresenterWindow(electron.display.id);

    expect(electron.created[0].options).toMatchObject({
      x: electron.display.bounds.x,
      y: electron.display.bounds.y,
      width: electron.display.bounds.width,
      height: electron.display.bounds.height,
      fullscreen: true,
      autoHideMenuBar: true,
    });

    electron.created[0].ready();
    expect(electron.created[0].window.show).toHaveBeenCalledOnce();
    expect(electron.created[0].window.setFullScreen).toHaveBeenCalledWith(true);
  });

  it('opens one-display Speaker View directly without flashing the audience view', () => {
    createPresentWindow(0, electron.display.id, undefined, false);
    createPresenterWindow(electron.display.id);

    const [audience, speaker] = electron.created;
    audience.ready();
    expect(audience.options.fullscreen).toBe(false);
    expect(audience.window.show).not.toHaveBeenCalled();
    expect(audience.window.setFullScreen).not.toHaveBeenCalled();

    speaker.ready();
    expect(speaker.window.show).toHaveBeenCalledOnce();
    expect(speaker.window.setFullScreen).toHaveBeenCalledWith(true);
  });

  it('makes Speaker View visible above a fullscreen audience window', () => {
    const win = {
      setAlwaysOnTop: vi.fn(),
      setVisibleOnAllWorkspaces: vi.fn(),
      show: vi.fn(),
      setFullScreen: vi.fn(),
      focus: vi.fn(),
    } as unknown as BrowserWindow;

    showSpeakerWindowAboveFullscreen(win);

    expect(win.setAlwaysOnTop).toHaveBeenCalledWith(true, 'floating');
    expect(win.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(
      true,
      { visibleOnFullScreen: true },
    );
    expect(win.show).toHaveBeenCalledOnce();
    expect(win.setFullScreen).toHaveBeenCalledWith(true);
    expect(win.focus).toHaveBeenCalledOnce();
  });
});

describe('Present in a window', () => {
  beforeEach(() => electron.created.splice(0));

  it('opens the slides in an ordinary 16:9 window that keeps drawing while covered', () => {
    createPresentWindow(0, electron.display.id, undefined, true, true);
    const [slides] = electron.created;
    // A 1920-wide work area: 60% of it, 16:9, near its top-left corner.
    expect(slides.options).toMatchObject({
      x: 160, y: 104, width: 1152, height: 648, useContentSize: true, fullscreen: false,
      webPreferences: { backgroundThrottling: false },
    });
    slides.ready();
    expect(slides.window.show).toHaveBeenCalledOnce();
    expect(slides.window.setFullScreen).not.toHaveBeenCalled();
  });

  it('opens Speaker View as an ordinary window, never on top, told it is windowed', () => {
    createPresenterWindow(electron.display.id, false, true);
    const [speaker] = electron.created;
    expect(speaker.options).toMatchObject({ ...windowedSpeakerBounds(electron.display.workArea), fullscreen: false });
    speaker.ready();
    expect(speaker.window.show).toHaveBeenCalledOnce();
    expect(speaker.window.setFullScreen).not.toHaveBeenCalled();
    expect((speaker.window as unknown as { setAlwaysOnTop: ReturnType<typeof vi.fn> }).setAlwaysOnTop).not.toHaveBeenCalled();
    // Its page is told it is windowed, so its swap trades the windows' places.
    expect((speaker.window as unknown as { loadFile: ReturnType<typeof vi.fn> }).loadFile)
      .toHaveBeenCalledWith(expect.stringContaining('presenter'), { search: 'windowed=1' });
  });

  it('leaves the fullscreen show as it was', () => {
    createPresentWindow(0, electron.display.id);
    createPresenterWindow(electron.display.id);
    const [slides, speaker] = electron.created;
    expect(slides.options).toMatchObject({ fullscreen: true, webPreferences: { backgroundThrottling: true } });
    expect(speaker.options).toMatchObject({ fullscreen: true });
    expect((speaker.window as unknown as { loadFile: ReturnType<typeof vi.fn> }).loadFile)
      .toHaveBeenCalledWith(expect.stringContaining('presenter'), { search: '' });
  });

  it('swaps the windows\' places and sizes, maximised state included, without touching their pages', () => {
    type Box = { x: number; y: number; width: number; height: number };
    /** A window as the swap sees it: its restored box and whether it is maximised. */
    const fakeWindow = (bounds: Box, maximized: boolean) => {
      const state = { bounds, maximized };
      return {
        state,
        getNormalBounds: () => state.bounds,
        isMaximized: () => state.maximized,
        unmaximize: vi.fn(() => { state.maximized = false; }),
        maximize: vi.fn(() => { state.maximized = true; }),
        setBounds: vi.fn((next: Box) => { state.bounds = next; }),
        loadFile: vi.fn(),
        loadURL: vi.fn(),
      };
    };
    const swap = (a: ReturnType<typeof fakeWindow>, b: ReturnType<typeof fakeWindow>) =>
      swapWindowPlaces(a as unknown as BrowserWindow, b as unknown as BrowserWindow);
    const small = { x: 40, y: 40, width: 1152, height: 648 };
    const large = { x: 500, y: 200, width: 1344, height: 845 };

    const slides = fakeWindow(small, false);
    const speaker = fakeWindow(large, false);
    swap(slides, speaker);
    expect(slides.state).toEqual({ bounds: large, maximized: false });
    expect(speaker.state).toEqual({ bounds: small, maximized: false });

    // A maximised Speaker View: the slides take its place maximised, with its
    // restored size behind; Speaker View takes the slides' place, not maximised.
    const slides2 = fakeWindow(small, false);
    const speaker2 = fakeWindow(large, true);
    swap(slides2, speaker2);
    expect(slides2.state).toEqual({ bounds: large, maximized: true });
    expect(speaker2.state).toEqual({ bounds: small, maximized: false });

    // Each keeps its page: nothing reloads.
    for (const win of [slides, speaker, slides2, speaker2]) {
      expect(win.loadFile).not.toHaveBeenCalled();
      expect(win.loadURL).not.toHaveBeenCalled();
    }
  });

  it('starts both windows inside the work area, the slides at 16:9', () => {
    for (const area of [{ x: 0, y: 0, width: 1366, height: 728 }, { x: -1920, y: 0, width: 3840, height: 2100 }]) {
      const slides = windowedSlidesBounds(area);
      const speaker = windowedSpeakerBounds(area);
      expect(slides.width).toBeLessThanOrEqual(1280);
      expect(slides.height / slides.width).toBeCloseTo(9 / 16, 2);
      for (const box of [slides, speaker]) {
        expect(box.x).toBeGreaterThanOrEqual(area.x);
        expect(box.y).toBeGreaterThanOrEqual(area.y);
        expect(box.x + box.width).toBeLessThanOrEqual(area.x + area.width);
        expect(box.y + box.height).toBeLessThanOrEqual(area.y + area.height);
      }
    }
  });
});
