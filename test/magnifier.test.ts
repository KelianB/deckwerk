// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createMagnifierFrame,
  createStageMagnifier,
  magnifiedArea,
  validMagnifierView,
} from '../src/renderer/player/magnifier.js';
import { createLaserPointer } from '../src/renderer/player/laserPointer.js';

/**
 * The magnifier (src/renderer/player/magnifier.ts): which area of the slide a
 * view shows, which views a page accepts from another window, how the
 * audience's stage is zoomed so that area fills the slide's box, and where
 * Speaker View frames it.
 */

const rect = (left: number, top: number, width: number, height: number) =>
  ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;

/** A player's stage as jsdom cannot lay it out: canvas-sized, inside a container of a given box. */
function playerStage(canvas: { w: number; h: number }, container: () => DOMRect): HTMLElement {
  const root = document.createElement('div');
  Object.defineProperty(root, 'getBoundingClientRect', { configurable: true, value: container });
  const stage = document.createElement('div');
  stage.className = 'stage';
  Object.defineProperty(stage, 'offsetWidth', { configurable: true, get: () => canvas.w });
  Object.defineProperty(stage, 'offsetHeight', { configurable: true, get: () => canvas.h });
  root.append(stage);
  document.body.append(root);
  return stage;
}

const translateOf = (stage: HTMLElement) => stage.style.translate.split(' ').map((part) => Number.parseFloat(part));

describe('magnifier', () => {
  afterEach(() => document.body.replaceChildren());

  it('shows an area 1/zoom of the slide, centred on the point and kept on the slide', () => {
    expect(magnifiedArea({ x: 0.5, y: 0.5, zoom: 2 })).toEqual({ left: 0.25, top: 0.25, width: 0.5, height: 0.5 });
    expect(magnifiedArea({ x: 0.3, y: 0.6, zoom: 4 })).toEqual({ left: 0.175, top: 0.475, width: 0.25, height: 0.25 });
    // At an edge the area stops at the slide's edge rather than showing past it.
    expect(magnifiedArea({ x: 0, y: 1, zoom: 2 })).toEqual({ left: 0, top: 0.5, width: 0.5, height: 0.5 });
    expect(magnifiedArea({ x: 0.95, y: 0.05, zoom: 4 })).toEqual({ left: 0.75, top: 0, width: 0.25, height: 0.25 });
  });

  it('accepts only views on the slide, at a real magnification, from another window', () => {
    expect(validMagnifierView({ x: 0.2, y: 0.9, zoom: 3 })).toEqual({ x: 0.2, y: 0.9, zoom: 3 });
    for (const bad of [null, undefined, 7, 'x', {}, { x: 0.5, y: 0.5 }, { x: 0.5, y: 0.5, zoom: 1 },
      { x: 0.5, y: 0.5, zoom: 0.5 }, { x: 0.5, y: 0.5, zoom: 13 }, { x: 0.5, y: 0.5, zoom: Number.NaN },
      { x: 1.2, y: 0.5, zoom: 2 }, { x: 0.5, y: -0.1, zoom: 2 }, { x: '0.5', y: 0.5, zoom: 2 }]) {
      expect(validMagnifierView(bad), JSON.stringify(bad)).toBeNull();
    }
  });

  it('zooms the stage so the area fills the slide box, clipped to it, and follows a resize', () => {
    // A 1920×1080 canvas in a 960×600 window: the player fits it at 0.5.
    let container = rect(0, 0, 960, 600);
    const stage = playerStage({ w: 1920, h: 1080 }, () => container);
    const magnifier = createStageMagnifier(() => stage);

    magnifier.show({ x: 0.25, y: 0.5, zoom: 2 });
    expect(stage.style.scale).toBe('2');
    // The area's centre (480, 540 in canvas pixels) lands on the stage's centre (960, 540).
    const [tx, ty] = translateOf(stage);
    expect(0.5 * (2 * 480) + tx).toBeCloseTo(0.5 * 960, 6);
    expect(0.5 * (2 * 540) + ty).toBeCloseTo(0.5 * 540, 6);
    // Only the area is drawn: x 0–960, y 270–810 of the canvas.
    expect(stage.style.clipPath).toBe('inset(270px 960px 270px 0px)');

    // The window doubles: the player fits at 1, and the zoom is placed again.
    container = rect(0, 0, 1920, 1200);
    window.dispatchEvent(new Event('resize'));
    const [tx2] = translateOf(stage);
    expect(1 * (2 * 480) + tx2).toBeCloseTo(1 * 960, 6);

    // Anything that is not a view shows the slide whole again.
    magnifier.show({ x: 0.5, y: 0.5, zoom: 99 });
    expect(stage.style.scale).toBe('');
    expect(stage.style.translate).toBe('');
    expect(stage.style.clipPath).toBe('');
    magnifier.destroy();
  });

  it('glides to a new position or zoom rather than jumping, but turns on and off at once', () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
    try {
      // A 1920×1080 canvas fitted at 0.5.
      const stage = playerStage({ w: 1920, h: 1080 }, () => rect(0, 0, 960, 540));
      const magnifier = createStageMagnifier(() => stage);
      const zoom = () => Number(stage.style.scale);
      /** The x the view is centred on, as a fraction of the slide. */
      const centreX = () => (960 - translateOf(stage)[0] / 0.5) / zoom() / 1920;

      magnifier.show({ x: 0.3, y: 0.5, zoom: 2 });
      expect(centreX()).toBeCloseTo(0.3, 6);

      magnifier.show({ x: 0.6, y: 0.5, zoom: 2 });
      expect(centreX()).toBeCloseTo(0.3, 6);
      vi.advanceTimersByTime(16);
      expect(centreX()).toBeGreaterThan(0.3);
      expect(centreX()).toBeLessThan(0.6);
      vi.advanceTimersByTime(2000);
      expect(centreX()).toBe(0.6);

      magnifier.show({ x: 0.6, y: 0.5, zoom: 4 });
      vi.advanceTimersByTime(16);
      expect(zoom()).toBeGreaterThan(2);
      expect(zoom()).toBeLessThan(4);
      vi.advanceTimersByTime(2000);
      expect(zoom()).toBe(4);

      magnifier.show(null);
      expect(stage.style.scale).toBe('');
      magnifier.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves a stage the player replaced as it was, and clears its zoom when destroyed', () => {
    const container = () => rect(0, 0, 960, 540);
    let current = playerStage({ w: 1920, h: 1080 }, container);
    const first = current;
    const magnifier = createStageMagnifier(() => current);
    magnifier.show({ x: 0.5, y: 0.5, zoom: 3 });
    expect(first.style.scale).toBe('3');

    // A role swap builds a new player: the old stage loses its zoom, the new one gets it.
    current = playerStage({ w: 1920, h: 1080 }, container);
    magnifier.show({ x: 0.5, y: 0.5, zoom: 3 });
    expect(first.style.scale).toBe('');
    expect(current.style.scale).toBe('3');

    magnifier.destroy();
    expect(current.style.scale).toBe('');
  });

  it('keeps the laser\'s dot on its point of the zoomed slide, at its own size, whichever command came first', () => {
    // A 1920×1080 canvas fitted at 0.5; the stage's box follows the zoom as a browser's would.
    const stage = playerStage({ w: 1920, h: 1080 }, () => rect(0, 0, 960, 540));
    Object.defineProperty(stage, 'getBoundingClientRect', {
      configurable: true,
      value: () => {
        const zoom = Number.parseFloat(stage.style.scale) || 1;
        const [tx = 0, ty = 0] = stage.style.translate ? translateOf(stage) : [];
        return rect(tx, ty, 960 * zoom, 540 * zoom);
      },
    });
    const laser = createLaserPointer(() => stage);
    const magnifier = createStageMagnifier(() => stage, () => laser.refresh());
    const dot = document.querySelector<HTMLElement>('.laser-pointer')!;
    const centre = () => [
      Number.parseFloat(dot.style.left) + Number.parseFloat(dot.style.width) / 2,
      Number.parseFloat(dot.style.top) + Number.parseFloat(dot.style.height) / 2,
    ];

    laser.show({ x: 0.25, y: 0.25 });
    const size = dot.style.width;
    expect(centre()).toEqual([240, 135]);
    // The magnify arrives after the laser's point: the area x/y 0–0.5 fills the
    // screen, so the point is at its centre, and the dot does not grow with it.
    magnifier.show({ x: 0.25, y: 0.25, zoom: 2 });
    expect(centre()[0]).toBeCloseTo(480, 6);
    expect(centre()[1]).toBeCloseTo(270, 6);
    expect(dot.style.width).toBe(size);
    magnifier.show(null);
    expect(centre()).toEqual([240, 135]);
    magnifier.destroy();
    laser.destroy();
  });

  it('frames the area on Speaker View\'s preview, and goes away', () => {
    const preview = document.createElement('div');
    Object.defineProperty(preview, 'getBoundingClientRect', { configurable: true, value: () => rect(100, 50, 800, 450) });
    const frame = createMagnifierFrame(() => preview);
    const node = document.querySelector<HTMLElement>('.magnifier-frame')!;
    expect(node.hidden).toBe(true);

    frame.show({ x: 0.5, y: 0.5, zoom: 4 });
    expect(node.hidden).toBe(false);
    expect([node.style.left, node.style.top, node.style.width, node.style.height]).toEqual(['400px', '218.75px', '200px', '112.5px']);
    frame.show(null);
    expect(node.hidden).toBe(true);
    frame.destroy();
    expect(document.querySelector('.magnifier-frame')).toBeNull();
  });
});
