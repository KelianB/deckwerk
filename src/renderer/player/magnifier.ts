import type { MagnifierView } from '@shared/ipc.js';
import { fitScale } from '@shared/geometry.js';

/**
 * The presenter's magnifier: an area of the slide, under the pointer in
 * Speaker View, shown filling the audience's screen.
 *
 * The audience's slide is zoomed in place: its stage gets the CSS `scale`,
 * `translate` and `clip-path` properties, which the player never sets (it
 * scales the stage with `transform`), so the two compose and the slide keeps
 * playing — builds, video, Morph — while it is magnified. Speaker View
 * instead keeps the whole slide and draws a frame round the magnified area.
 */

/** Magnifications −/+ step through; the area is 1/zoom of the slide each way, down to a tenth. */
export const MAGNIFIER_ZOOMS = [1.5, 2, 2.5, 3, 4, 5, 6, 8, 10] as const;
export const DEFAULT_MAGNIFIER_ZOOM = 2;
/** The most a view from another window may ask for: the largest step, with room to grow. */
const MAX_ZOOM = 12;

export interface Area {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The part of the slide a view shows, as fractions of it: centred on the point, kept on the slide. */
export function magnifiedArea(view: MagnifierView): Area {
  const size = 1 / view.zoom;
  const centre = (at: number): number => Math.min(1 - size / 2, Math.max(size / 2, at));
  return { left: centre(view.x) - size / 2, top: centre(view.y) - size / 2, width: size, height: size };
}

const fraction = (value: unknown): value is number => typeof value === 'number' && value >= 0 && value <= 1;

/** A view on the slide, or `null`: commands cross windows, so they are checked rather than trusted. */
export function validMagnifierView(view: unknown): MagnifierView | null {
  const { x, y, zoom } = (view ?? {}) as Partial<Record<keyof MagnifierView, unknown>>;
  return fraction(x) && fraction(y) && typeof zoom === 'number' && zoom > 1 && zoom <= MAX_ZOOM
    ? { x, y, zoom }
    : null;
}

export interface Magnifier {
  /** Magnify the slide to a view, or show it whole again. Anything that is not a view shows it whole. */
  show(view: unknown): void;
  /** Place it again: what it is drawn against moved without the window resizing. */
  refresh(): void;
  destroy(): void;
}

function unzoom(stage: HTMLElement): void {
  stage.style.removeProperty('translate');
  stage.style.removeProperty('scale');
  stage.style.removeProperty('clip-path');
}

/**
 * The audience's side: zoom the player's stage so the view's area fills the
 * slide's box. The stage is laid out at the deck's canvas size and scaled by
 * the player to fit its container (`fitScale`, origin top-left); the zoom is
 * worked out from the same two sizes, so it holds at any window size and is
 * placed again when the window resizes.
 *
 * `onPlaced` runs after every placing: the laser's dot is placed against the
 * stage as drawn, so it must follow the zoom, whichever command came first.
 */
export function createStageMagnifier(stage: () => HTMLElement | null, onPlaced?: () => void): Magnifier {
  /** The view last received, and the one drawn, which eases toward it. */
  let target: MagnifierView | null = null;
  let shown: MagnifierView | null = null;
  let frame = 0;
  let lastFrameAt = 0;
  let zoomed: HTMLElement | null = null;

  const place = (): void => {
    zoomStage();
    onPlaced?.();
  };
  const zoomStage = (): void => {
    const current = stage();
    // The player may have rebuilt its stage (a role swap): leave the old one as it was.
    if (zoomed && zoomed !== current) unzoom(zoomed);
    zoomed = null;
    const container = current?.parentElement?.getBoundingClientRect();
    const canvas = current ? { w: current.offsetWidth, h: current.offsetHeight } : null;
    if (!shown || !current || !container || !canvas || canvas.w === 0 || canvas.h === 0
      || container.width === 0 || container.height === 0) {
      if (current) unzoom(current);
      return;
    }
    const fit = fitScale(canvas, { w: container.width, h: container.height });
    const area = magnifiedArea(shown);
    const zoom = shown.zoom;
    // The area's centre, in the stage's own canvas pixels, lands on the stage's centre.
    const centre = { x: (area.left + area.width / 2) * canvas.w, y: (area.top + area.height / 2) * canvas.h };
    current.style.scale = String(zoom);
    current.style.translate = `${fit * (canvas.w / 2 - zoom * centre.x)}px ${fit * (canvas.h / 2 - zoom * centre.y)}px`;
    // Only the area is drawn: nothing of the slide around it spills past the slide's box.
    const px = (value: number): string => `${value}px`;
    current.style.clipPath = `inset(${px(area.top * canvas.h)} ${px((1 - area.left - area.width) * canvas.w)} ${
      px((1 - area.top - area.height) * canvas.h)} ${px(area.left * canvas.w)})`;
    zoomed = current;
  };
  window.addEventListener('resize', place);

  // A low-pass filter on the view: one pixel of the presenter's mouse is many
  // on a magnified slide, so the view glides toward each position instead of
  // jumping. Each frame closes 1 − e^(−dt/τ) of the gap, the same feel at any
  // frame rate; τ grows with the zoom, as the jumps do.
  const step = (now: number): void => {
    if (!shown || !target) return;
    // A frame's timestamp is when it began, which can precede the show() that asked for it.
    const elapsed = Math.max(0, now - lastFrameAt);
    const eased = 1 - Math.exp(-elapsed / smoothingTime(shown.zoom));
    lastFrameAt = now;
    const toward = (from: number, to: number): number => from + (to - from) * eased;
    const next = { x: toward(shown.x, target.x), y: toward(shown.y, target.y), zoom: toward(shown.zoom, target.zoom) };
    const settled = Math.abs(next.x - target.x) < 1e-4 && Math.abs(next.y - target.y) < 1e-4
      && Math.abs(next.zoom - target.zoom) < 1e-3;
    shown = settled ? target : next;
    frame = settled ? 0 : requestAnimationFrame(step);
    place();
  };
  const stopEasing = (): void => {
    cancelAnimationFrame(frame);
    frame = 0;
  };

  return {
    show(view) {
      target = validMagnifierView(view);
      if (!target || !shown) {
        // Turning on starts at the pointer, and turning off is at once: only moves glide.
        stopEasing();
        shown = target;
      } else if (!frame) {
        lastFrameAt = performance.now();
        frame = requestAnimationFrame(step);
      }
      place();
    },
    refresh: place,
    destroy() {
      window.removeEventListener('resize', place);
      stopEasing();
      shown = null;
      place();
    },
  };
}

/** The filter's time constant at a zoom: ~62 ms at ×2, ~150 ms at ×10. */
function smoothingTime(zoom: number): number {
  return 40 + 11 * zoom;
}

/** Speaker View's side: a frame over its preview round the area the audience sees. */
export function createMagnifierFrame(stage: () => HTMLElement | null): Magnifier {
  const frame = document.createElement('div');
  frame.className = 'magnifier-frame';
  frame.setAttribute('aria-hidden', 'true');
  frame.hidden = true;
  document.body.append(frame);
  let shown: MagnifierView | null = null;

  const place = (): void => {
    const box = shown ? stage()?.getBoundingClientRect() : null;
    if (!shown || !box || box.width === 0) {
      frame.hidden = true;
      return;
    }
    const area = magnifiedArea(shown);
    frame.style.left = `${box.left + area.left * box.width}px`;
    frame.style.top = `${box.top + area.top * box.height}px`;
    frame.style.width = `${area.width * box.width}px`;
    frame.style.height = `${area.height * box.height}px`;
    frame.hidden = false;
  };
  window.addEventListener('resize', place);

  return {
    show(view) {
      shown = validMagnifierView(view);
      place();
    },
    refresh: place,
    destroy() {
      window.removeEventListener('resize', place);
      frame.remove();
    },
  };
}
