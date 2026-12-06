import type { Deck } from '@shared/deck.js';
import type { LaserPoint, MagnifierView, PresentationCommand, PresentationState } from '@shared/ipc.js';
import { resolveState } from '@shared/timeline.js';
import { revealImagesWhenDecoded } from '../player/imageDecode.js';
import { freezePreviewVideos, releasePreviewVideos } from '../player/previewPoster.js';
import { applyStageScale, renderSlide, rewriteCssAssetUrls } from '../player/render.js';
import { prepareCodeBlocks } from '../player/codeRender.js';
import { slideNumbers, type SlideNumber } from '@shared/slideNumbers.js';
import { applyStaticSlideState } from '../player/staticState.js';
import { formatElapsed, formatWallClock, presentationLabel } from './model.js';
import { videoRateChangeForKey } from '../player/videoRate.js';
import { createLaserPointer, laserPointAt } from '../player/laserPointer.js';
import { createMagnifierFrame, DEFAULT_MAGNIFIER_ZOOM, MAGNIFIER_ZOOMS } from '../player/magnifier.js';

/**
 * Speaker View: current and next slide, speaker notes, build position, presentation and slide
 * timers, wall clock, and the presenter's controls.
 *
 * One component, two shells. The desktop opens it in its own Electron window
 * on the presenter's display and talks to the audience window over IPC; the
 * browser opens it in a second tab and talks to the audience tab over the
 * presentation bus. Everything above the transport — markup, previews, clocks,
 * key map — lives here so a control added for one client is never missing from
 * the other.
 */

export interface SpeakerViewOptions {
  host: HTMLElement;
  resolveSrc: (src: string) => string;
  onCommand: (command: PresentationCommand) => void;
  onNotesChange?: (slideId: string, notes: string) => void;
  /**
   * Whether to offer the audience/presenter role swap. Both the desktop and
   * the browser swap the roles of the two surfaces in place: each window keeps
   * its display and loads the other's page. A shell with only
   * one surface passes false and the control is absent rather than inert.
   */
  canSwapDisplays?: boolean;
  /** Label for the swap control, which differs between window and tab shells. */
  swapLabel?: string;
  swapTitle?: string;
  /** Label for the button that sends `exit`; a remote leaves rather than ending the show. */
  endLabel?: string;
  /** What Escape asks before sending `exit`; "End the presentation?" unless the shell's exit does less. */
  exitQuestion?: string;
  /** Further buttons for the footer, placed before End show (the browser's Remote…). */
  extraActions?: HTMLElement[];
  /**
   * Whether to offer the laser pointer. A shell whose commands cannot carry
   * it (the phone remote, relayed through the server) passes false and the
   * control is absent rather than inert.
   */
  laser?: boolean;
  /** Whether to offer the magnifier (M); absent, like the laser, where commands cannot carry it. */
  magnifier?: boolean;
  /** Injectable clock, so timer formatting is testable without waiting. */
  now?: () => number;
}

export interface SpeakerView {
  setDeck(deck: Deck | null): void;
  setTheme(css: string): void;
  setState(state: PresentationState): void;
  /** Re-scale the previews; call on resize. */
  refresh(): void;
  /** Advance the clocks. Called on a timer internally; exposed for tests. */
  tick(): void;
  toggleOverview(): void;
  toggleGrid(): void;
  closeOverview(): boolean;
  isOverviewOpen(): boolean;
  isGridOpen(): boolean;
  /** Turn the laser pointer on or off (L); a no-op where it is not offered. */
  toggleLaser(): void;
  isLaserOn(): boolean;
  /** Turn the magnifier on or off (M); a no-op where it is not offered. */
  toggleMagnifier(): void;
  isMagnifierOn(): boolean;
  /** Zoom in (+1: a smaller area) or out (−1: a larger one), while the magnifier is on (+/−). */
  resizeMagnifier(step: 1 | -1): void;
  /** Ask whether to end the show (Escape); the dialog's End button, or asking again, sends `exit`. */
  confirmExit(): void;
  isExitConfirmOpen(): boolean;
  closeExitConfirm(): void;
  destroy(): void;
}

const MARKUP = `
  <section class="speaker-layout">
    <div class="preview-panel current-panel">
      <div class="panel-heading"><h2>Current slide</h2><div class="speaker-position">Slide 1</div></div>
      <div class="speaker-current preview"></div>
      <div class="speaker-current-tools">
        <button class="speaker-laser" aria-pressed="false" aria-keyshortcuts="L" title="Point at the current slide for the audience (L)">Laser pointer</button>
        <button class="speaker-magnifier" aria-pressed="false" aria-keyshortcuts="M" title="Magnify the area of the current slide under the pointer for the audience (M; + and − zoom in and out)">Magnifier</button>
      </div>
    </div>
    <div class="speaker-bar speaker-splitter" role="separator" aria-orientation="vertical" aria-label="Resize the current slide and the notes side" title="Drag to resize · double-click to reset"></div>
    <aside class="speaker-sidebar">
      <div class="preview-panel next-panel">
        <h2>Next slide</h2>
        <div class="speaker-next-frame"><div class="speaker-next preview"></div></div>
      </div>
      <div class="speaker-bar speaker-next-splitter" role="separator" aria-orientation="horizontal" aria-label="Resize the next slide and the notes" title="Drag to resize · double-click to reset"></div>
      <section class="timers" aria-label="Presentation timing">
        <div class="presenter-clock presentation-clock">
          <div class="presenter-clock-heading">
            <span>Presentation elapsed</span>
            <div class="presenter-clock-actions">
              <button class="speaker-reset-timer" title="Restart the presentation and slide timers from 00:00">Reset</button>
              <button class="speaker-compact-timers" aria-pressed="false" title="Show only the presentation time, smaller, leaving more room for the notes">Compact</button>
            </div>
          </div>
          <strong class="speaker-presentation-timer">00:00</strong>
        </div>
        <div class="presenter-clock slide-clock">
          <div class="presenter-clock-heading"><span>Current slide</span><button class="speaker-slide-timer-toggle" title="Hide the time spent on the current slide">Hide</button></div>
          <strong class="speaker-slide-timer">00:00</strong>
        </div>
        <div class="presenter-clock wall-clock"><span>Local time</span><strong class="speaker-wall-clock">--:--</strong></div>
      </section>
      <section class="notes-panel" aria-label="Speaker notes">
        <div class="panel-heading">
          <h2>Notes</h2>
          <div class="speaker-notes-size" role="group" aria-label="Notes text size">
            <button class="speaker-notes-smaller" title="Smaller notes text" aria-label="Smaller notes text">−</button>
            <button class="speaker-notes-larger" title="Larger notes text" aria-label="Larger notes text">+</button>
          </div>
        </div>
        <textarea class="speaker-notes" aria-label="Speaker notes for the current slide" placeholder="Notes for this slide…" spellcheck="true"></textarea>
      </section>
    </aside>
  </section>
  <section class="speaker-overview" role="region" aria-label="Slides" hidden>
    <div class="speaker-overview-heading"><h2>Slides</h2><button class="speaker-overview-close">Close</button></div>
    <div class="speaker-overview-list"></div>
  </section>
  <footer>
    <button class="speaker-prev">← Previous</button>
    <button class="speaker-slides" aria-expanded="false" aria-keyshortcuts="O">Slides</button>
    <button class="speaker-grid" aria-expanded="false" aria-keyshortcuts="G">All slides</button>
    <button class="speaker-blank">Blank</button>
    <button class="speaker-next-button primary">Next →</button>
    <button class="speaker-swap">Switch displays</button>
    <button class="speaker-end danger">End show</button>
  </footer>
`;

/*
 * The presenter's own layout choices — notes size, how wide the notes side
 * is, whether the slide timer shows — belong to their eyesight and screen,
 * not to the deck, so they are kept per machine (like the UI theme) and
 * shared by every Speaker View shell.
 */

/** Sizes the notes text steps through, as multiples of its default. */
export const NOTES_SCALES = [0.5, 0.6, 0.75, 0.9, 1, 1.15, 1.35, 1.6, 1.9, 2.25] as const;
export const NOTES_SCALE_KEY = 'deckwerk.speakerNotesScale';
export const SLIDE_TIMER_HIDDEN_KEY = 'deckwerk.speakerSlideTimerHidden';
/** Compact timers: the presentation time alone, smaller. */
export const TIMERS_COMPACT_KEY = 'deckwerk.speakerTimersCompact';
/** The magnifier's zoom, which −/+ step through (MAGNIFIER_ZOOMS). */
export const MAGNIFIER_ZOOM_KEY = 'deckwerk.speakerMagnifierZoom';

function readPreference(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** `null` forgets the choice, so the default can change under people who never made one. */
function writePreference(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // A locked-down profile (or a file:// export) still applies it to this window.
  }
}

function storedNotesScale(): number {
  const value = Number(readPreference(NOTES_SCALE_KEY));
  return (NOTES_SCALES as readonly number[]).includes(value) ? value : 1;
}

/** Where a drag bar's choice is kept, where it starts, and how far it may go. */
export interface SplitLimits {
  key: string;
  defaultShare: number;
  min: number;
  max: number;
}

/** The notes side's share of the width beside the current slide; the default is the original 1.8fr / 0.8fr. */
export const SIDEBAR_SPLIT: SplitLimits = {
  key: 'deckwerk.speakerSidebarShare', defaultShare: 0.8 / 2.6, min: 0.2, max: 0.75,
};
/**
 * In the notes side, the next slide's share of the height it and the notes
 * divide between them. The timers between the two keep their own height, so
 * a large next slide can squeeze the notes but never run over the clocks.
 * The share includes the "Next slide" heading, so the minimum leaves a
 * preview worth looking at.
 */
export const NEXT_SPLIT: SplitLimits = {
  key: 'deckwerk.speakerNextShare', defaultShare: 0.5, min: 0.25, max: 0.85,
};

/** Not a number (nothing stored, or garbled) is the default. */
function clampShare(share: number, limits: SplitLimits): number {
  if (!Number.isFinite(share)) return limits.defaultShare;
  return Math.min(limits.max, Math.max(limits.min, share));
}

const storedShare = (limits: SplitLimits): number =>
  clampShare(Number.parseFloat(readPreference(limits.key) ?? ''), limits);

/**
 * A drag bar between two panes: pointer drags, double-click for the default,
 * and the result kept per machine. `share` is the fraction of the space the
 * bar divides that goes to one of its two panes.
 */
function bindSplitter(options: {
  element: HTMLElement;
  host: HTMLElement;
  limits: SplitLimits;
  /** The share the pointer is asking for; NaN when there is no layout to read it from. */
  shareAt: (event: PointerEvent) => number;
  /** Paint a share; it is already clamped. */
  apply: (share: number) => void;
}): void {
  const { element, host, limits } = options;
  let share = storedShare(limits);
  const set = (next: number, persist: boolean): void => {
    share = clampShare(next, limits);
    options.apply(share);
    if (persist) {
      writePreference(limits.key,
        Math.abs(share - limits.defaultShare) < 0.001 ? null : share.toFixed(4));
    }
  };
  let dragging: number | null = null;
  element.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    dragging = event.pointerId;
    element.setPointerCapture?.(event.pointerId);
    // The view stops selecting text; the bar itself shows that it is the one moving.
    host.classList.add('resizing-split');
    element.classList.add('dragging');
  });
  element.addEventListener('pointermove', (event) => {
    if (dragging !== event.pointerId) return;
    const next = options.shareAt(event);
    // Nothing laid out to measure against: leave the bar where it is.
    if (Number.isFinite(next)) set(next, false);
  });
  const endDrag = (event: PointerEvent): void => {
    if (dragging !== event.pointerId) return;
    dragging = null;
    host.classList.remove('resizing-split');
    element.classList.remove('dragging');
    set(share, true);
  };
  // However the drag ends — released, cancelled, or the capture taken away
  // by the browser — the bar lets go; repeats are ignored.
  element.addEventListener('pointerup', endDrag);
  element.addEventListener('pointercancel', endDrag);
  element.addEventListener('lostpointercapture', endDrag);
  element.addEventListener('dblclick', () => set(limits.defaultShare, true));
  set(share, false);
}

export function createSpeakerView(options: SpeakerViewOptions): SpeakerView {
  const { host, resolveSrc, onCommand, now = () => Date.now() } = options;
  const openedAt = now();
  host.classList.add('speaker-view');
  host.innerHTML = MARKUP;

  const pick = <T extends HTMLElement>(selector: string): T => {
    const node = host.querySelector<T>(selector);
    if (!node) throw new Error(`speaker view: missing ${selector}`);
    return node;
  };

  const currentHost = pick('.speaker-current');
  const nextHost = pick('.speaker-next');
  const position = pick('.speaker-position');
  const presentationTimer = pick('.speaker-presentation-timer');
  const slideTimer = pick('.speaker-slide-timer');
  const wallClock = pick('.speaker-wall-clock');
  const notes = pick<HTMLTextAreaElement>('.speaker-notes');
  const swap = pick<HTMLButtonElement>('.speaker-swap');
  const end = pick<HTMLButtonElement>('.speaker-end');
  const overview = pick('.speaker-overview');
  const overviewList = pick('.speaker-overview-list');
  const slidesButton = pick<HTMLButtonElement>('.speaker-slides');
  const gridButton = pick<HTMLButtonElement>('.speaker-grid');
  const layout = pick('.speaker-layout');
  const footer = pick('footer');
  if (options.endLabel) end.textContent = options.endLabel;
  for (const action of options.extraActions ?? []) end.before(action);

  if (options.canSwapDisplays === false) {
    swap.remove();
  } else {
    if (options.swapLabel) swap.textContent = options.swapLabel;
    swap.title = options.swapTitle ?? 'Swap the audience and speaker displays';
  }

  let deck: Deck | null = null;
  let numbering = new Map<string, SlideNumber>();
  let theme: HTMLStyleElement | null = null;
  let state: PresentationState = {
    cursor: { slide: 0, step: 0 },
    steps: 1,
    startedAt: openedAt,
    slideStartedAt: openedAt,
  };
  let overviewObserver: IntersectionObserver | null = null;
  let overviewDeck: Deck | null = null;
  let overviewRange = '';
  let overviewMode: 'closed' | 'rail' | 'grid' = 'closed';
  let returnToRail = false;
  let shownNotesSlideId: string | null = null;
  let committingNotes = false;

  function commitNotes(): void {
    if (committingNotes) return;
    const slide = deck?.slides.find((item) => item.id === shownNotesSlideId);
    if (!slide || notes.value === slide.notes) return;
    const value = notes.value;
    committingNotes = true;
    try {
      options.onNotesChange?.(slide.id, value);
      slide.notes = value;
    } finally {
      committingNotes = false;
    }
  }

  notes.disabled = !options.onNotesChange;
  notes.addEventListener('change', commitNotes);
  notes.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      notes.blur();
    }
    event.stopPropagation();
  });

  function preview(target: HTMLElement, slideIndex: number, step = 0): void {
    // Every advance throws this preview away and builds another. A video still
    // waiting for its poster frame is held by the module's global capture map,
    // which would keep the whole discarded subtree alive — one leaked stage per
    // step, for the length of the talk. Hand them back before dropping them.
    releasePreviewVideos(target);
    target.replaceChildren();
    const slide = deck?.slides[slideIndex];
    if (!slide) return;
    const stage = document.createElement('div');
    stage.className = 'stage';
    stage.appendChild(renderSlide(slide, {
      resolveSrc,
      mediaPreload: 'metadata',
      deferVideoSrc: true,
      slideNumber: numbering.get(slide.id),
    }));
    target.appendChild(stage);
    applyStaticSlideState(stage, slide, resolveState(slide, step));
    const bounds = target.getBoundingClientRect();
    applyStageScale(stage, deck!, { w: bounds.width, h: bounds.height });
    for (const video of stage.querySelectorAll('video')) video.pause();
    // Large JPEGs otherwise paint their first decoded scanlines as a thin strip
    // before the complete bitmap is ready. Keep both current and next previews
    // atomic just like the audience Player.
    revealImagesWhenDecoded(stage);
    // Speaker View is a pair of still previews, not a playback surface. Capture
    // one decoded frame per source/in-point and reuse it across re-renders. In
    // particular, the next slide is warm before it becomes current, so moving
    // through a video-heavy deck never opens on an undecoded black frame.
    freezePreviewVideos(stage);
  }

  function render(): void {
    if (!deck) return;
    preview(currentHost, state.cursor.slide, state.cursor.step);
    const lastSlide = state.range?.end ?? deck.slides.length - 1;
    let nextSlide = state.cursor.slide + 1;
    while (nextSlide <= lastSlide && deck.slides[nextSlide]?.skipped) nextSlide += 1;
    preview(nextHost, nextSlide <= lastSlide ? nextSlide : -1);
    position.textContent = presentationLabel(state, deck.slides.length);
    const slide = deck.slides[state.cursor.slide];
    if (shownNotesSlideId !== slide?.id) commitNotes();
    if (shownNotesSlideId !== slide?.id || document.activeElement !== notes) {
      notes.value = slide?.notes ?? '';
    }
    shownNotesSlideId = slide?.id ?? null;
    if (!overview.hidden) {
      const range = `${state.range?.start ?? 0}:${state.range?.end ?? deck.slides.length - 1}`;
      if (deck !== overviewDeck || range !== overviewRange) buildOverview();
      for (const button of overviewList.querySelectorAll<HTMLButtonElement>('button[data-slide]')) {
        if (Number(button.dataset.slide) === state.cursor.slide) button.setAttribute('aria-current', 'true');
        else button.removeAttribute('aria-current');
      }
    }
  }

  function clearOverview(): void {
    overviewObserver?.disconnect();
    overviewObserver = null;
    releasePreviewVideos(overviewList);
    overviewList.replaceChildren();
    overviewDeck = null;
  }

  function buildOverview(): void {
    clearOverview();
    if (!deck) return;
    const start = state.range?.start ?? 0;
    const end = state.range?.end ?? deck.slides.length - 1;
    overviewDeck = deck;
    overviewRange = `${start}:${end}`;
    if (typeof IntersectionObserver !== 'undefined') {
      overviewObserver = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          const target = entry.target as HTMLElement;
          if (entry.isIntersecting) preview(target, Number(target.dataset.slide));
          else {
            releasePreviewVideos(target);
            target.replaceChildren();
          }
        }
      }, { root: overviewList, rootMargin: '300px' });
    }
    for (let index = start; index <= end; index++) {
      const slide = deck.slides[index];
      if (!slide) continue;
      const button = document.createElement('button');
      button.className = `speaker-overview-slide${slide.skipped ? ' skipped' : ''}`;
      button.dataset.slide = String(index);
      button.setAttribute('aria-label', `Slide ${index + 1}: ${slide.name || 'Untitled'}${slide.skipped ? ', hidden' : ''}`);
      const thumbnail = document.createElement('div');
      thumbnail.className = 'preview';
      thumbnail.dataset.slide = String(index);
      const label = document.createElement('span');
      label.className = 'speaker-overview-label';
      label.textContent = `${index + 1}  ${slide.name || 'Untitled'}`;
      button.append(thumbnail, label);
      if (slide.skipped) {
        const badge = document.createElement('span');
        badge.className = 'speaker-overview-hidden';
        badge.textContent = 'Hidden';
        button.appendChild(badge);
      }
      button.addEventListener('click', () => {
        onCommand({ type: 'goTo', slide: index });
        if (overviewMode === 'grid') closeOverview();
      });
      overviewList.appendChild(button);
      if (overviewObserver) overviewObserver.observe(thumbnail);
      else preview(thumbnail, index);
    }
  }

  function showOverview(mode: 'closed' | 'rail' | 'grid'): void {
    overviewMode = mode;
    overview.hidden = mode === 'closed';
    host.classList.toggle('overview-open', mode === 'rail');
    host.classList.toggle('overview-grid', mode === 'grid');
    layout.inert = mode === 'grid';
    footer.inert = mode === 'grid';
    slidesButton.setAttribute('aria-expanded', String(mode === 'rail'));
    gridButton.setAttribute('aria-expanded', String(mode === 'grid'));
    overview.setAttribute('role', mode === 'grid' ? 'dialog' : 'region');
    if (mode === 'grid') overview.setAttribute('aria-modal', 'true');
    else overview.removeAttribute('aria-modal');
    if (mode === 'closed') {
      clearOverview();
      slidesButton.focus();
      return;
    }
    if (!overviewDeck) buildOverview();
    render();
    for (const thumbnail of overviewList.querySelectorAll<HTMLElement>('.preview')) {
      const stage = thumbnail.querySelector<HTMLElement>('.stage');
      if (!stage || !deck) continue;
      const bounds = thumbnail.getBoundingClientRect();
      applyStageScale(stage, deck, { w: bounds.width, h: bounds.height });
    }
    const current = overviewList.querySelector<HTMLElement>('[aria-current="true"]');
    current?.scrollIntoView?.({ block: 'nearest' });
    (current ?? pick('.speaker-overview-close')).focus();
  }

  function closeOverview(): boolean {
    if (overviewMode === 'closed') return false;
    showOverview(overviewMode === 'grid' && returnToRail ? 'rail' : 'closed');
    return true;
  }

  function toggleOverview(): void {
    showOverview(overviewMode === 'rail' ? 'closed' : 'rail');
  }

  function toggleGrid(): void {
    if (overviewMode === 'grid') closeOverview();
    else {
      returnToRail = overviewMode === 'rail';
      showOverview('grid');
    }
  }

  function tick(): void {
    const stamp = now();
    presentationTimer.textContent = formatElapsed(stamp, state.startedAt);
    slideTimer.textContent = formatElapsed(stamp, state.slideStartedAt);
    wallClock.textContent = formatWallClock(new Date(stamp));
  }

  const send = (command: PresentationCommand) => () => onCommand(command);
  pick('.speaker-prev').addEventListener('click', send({ type: 'prev' }));
  pick('.speaker-next-button').addEventListener('click', send({ type: 'next' }));
  pick('.speaker-blank').addEventListener('click', send({ type: 'toggleBlank' }));
  pick('.speaker-reset-timer').addEventListener('click', send({ type: 'resetTimer' }));

  const smaller = pick<HTMLButtonElement>('.speaker-notes-smaller');
  const larger = pick<HTMLButtonElement>('.speaker-notes-larger');
  let notesScale = storedNotesScale();
  const applyNotesScale = (): void => {
    host.style.setProperty('--speaker-notes-scale', String(notesScale));
    const index = (NOTES_SCALES as readonly number[]).indexOf(notesScale);
    smaller.disabled = index <= 0;
    larger.disabled = index >= NOTES_SCALES.length - 1;
  };
  const stepNotesScale = (by: number): void => {
    const index = (NOTES_SCALES as readonly number[]).indexOf(notesScale);
    const next = NOTES_SCALES[Math.min(NOTES_SCALES.length - 1, Math.max(0, index + by))];
    if (next === notesScale) return;
    notesScale = next;
    writePreference(NOTES_SCALE_KEY, next === 1 ? null : String(next));
    applyNotesScale();
  };
  smaller.addEventListener('click', () => stepNotesScale(-1));
  larger.addEventListener('click', () => stepNotesScale(1));
  applyNotesScale();

  // Whatever resizes a preview box — a drag bar, the timers changing height
  // when the slide timer is hidden, a late font — the slide inside it is
  // rescaled, not rebuilt: rebuilding on every pointer move would re-decode
  // its videos dozens of times a second.
  const splitter = pick('.speaker-splitter');
  const nextSplitter = pick('.speaker-next-splitter');
  const nextPanel = pick('.next-panel');
  const notesPanel = pick('.notes-panel');
  let rescaleFrame = 0;
  const rescalePreviews = (): void => {
    rescaleFrame = 0;
    if (!deck) return;
    for (const target of [currentHost, nextHost]) {
      const stage = target.querySelector<HTMLElement>('.stage');
      if (!stage) continue;
      const bounds = target.getBoundingClientRect();
      applyStageScale(stage, deck, { w: bounds.width, h: bounds.height });
    }
    // The laser's dot and the magnifier's frame are placed against the
    // current slide, which moved without the window resizing.
    laser.refresh();
    magnifierFrame.refresh();
  };
  const scheduleRescale = (): void => {
    if (!rescaleFrame && typeof requestAnimationFrame === 'function') {
      rescaleFrame = requestAnimationFrame(rescalePreviews);
    }
  };
  const previewResizes = typeof ResizeObserver === 'function' ? new ResizeObserver(scheduleRescale) : null;
  for (const target of [currentHost, nextHost]) previewResizes?.observe(target);

  // Left/right: the share is the notes side's part of the width beside the bar
  // (presenter.css sizes that column from it; the current slide takes the rest),
  // and the bar's centre follows the pointer, so a drag starts without a jump.
  bindSplitter({
    element: splitter,
    host,
    limits: SIDEBAR_SPLIT,
    shareAt: (event) => {
      const bounds = layout.getBoundingClientRect();
      const bar = splitter.getBoundingClientRect().width;
      const divided = bounds.width - bar;
      return divided > 0 ? (bounds.right - event.clientX - bar / 2) / divided : Number.NaN;
    },
    apply: (share) => host.style.setProperty('--speaker-side-share', String(share)),
  });

  // Up/down: the share is the next slide's part of the height it divides
  // with the notes; the bar's center follows the pointer.
  bindSplitter({
    element: nextSplitter,
    host,
    limits: NEXT_SPLIT,
    shareAt: (event) => {
      const next = nextPanel.getBoundingClientRect();
      const divided = next.height + notesPanel.getBoundingClientRect().height;
      const half = nextSplitter.getBoundingClientRect().height / 2;
      return divided > 0 ? (event.clientY - half - next.top) / divided : Number.NaN;
    },
    apply: (share) => {
      host.style.setProperty('--speaker-next-track', `${share}fr`);
      host.style.setProperty('--speaker-notes-track', `${1 - share}fr`);
    },
  });

  // The time on the current slide can be hidden: some speakers find a
  // counting clock per slide more distracting than useful.
  const slideClock = pick('.slide-clock');
  const slideTimerToggle = pick<HTMLButtonElement>('.speaker-slide-timer-toggle');
  let slideTimerHidden = readPreference(SLIDE_TIMER_HIDDEN_KEY) === '1';
  const applySlideTimerHidden = (): void => {
    slideClock.classList.toggle('timer-hidden', slideTimerHidden);
    slideTimer.hidden = slideTimerHidden;
    slideTimerToggle.textContent = slideTimerHidden ? 'Show' : 'Hide';
    slideTimerToggle.title = slideTimerHidden
      ? 'Show the time spent on the current slide'
      : 'Hide the time spent on the current slide';
  };
  slideTimerToggle.addEventListener('click', () => {
    slideTimerHidden = !slideTimerHidden;
    writePreference(SLIDE_TIMER_HIDDEN_KEY, slideTimerHidden ? '1' : null);
    applySlideTimerHidden();
  });
  applySlideTimerHidden();

  // Compact timers: only the presentation time, smaller. The timers row
  // shrinks, and the next slide and the notes share what it gives back.
  const compactButton = pick<HTMLButtonElement>('.speaker-compact-timers');
  let timersCompact = readPreference(TIMERS_COMPACT_KEY) === '1';
  const applyTimersCompact = (): void => {
    host.classList.toggle('timers-compact', timersCompact);
    compactButton.setAttribute('aria-pressed', String(timersCompact));
  };
  compactButton.addEventListener('click', () => {
    timersCompact = !timersCompact;
    writePreference(TIMERS_COMPACT_KEY, timersCompact ? '1' : null);
    applyTimersCompact();
  });
  applyTimersCompact();

  // The laser pointer: while it is on, the pointer over the current slide's
  // preview is a red dot on the audience's slide, at the same spot of it.
  // A position goes out only when it changes; browsers already deliver
  // pointer moves at most once a frame.
  const laserOffered = options.laser !== false;
  const laserButton = pick<HTMLButtonElement>('.speaker-laser');
  const laser = createLaserPointer(() => currentHost.querySelector<HTMLElement>('.stage'));
  let laserOn = false;
  let laserSent: LaserPoint | null = null;
  /**
   * Where the pointer last was over the current slide's preview, laser on or
   * not: turning it on (L, with the pointer already there) hides the cursor,
   * and the dot must take its place at once rather than on the next move.
   */
  let pointerOverSlide: { clientX: number; clientY: number } | null = null;
  const sendLaser = (at: LaserPoint | null): void => {
    laser.show(at);
    if (at?.x === laserSent?.x && at?.y === laserSent?.y) return;
    laserSent = at;
    onCommand({ type: 'laser', at });
  };
  const aimLaser = (): void => {
    const stage = currentHost.querySelector<HTMLElement>('.stage');
    sendLaser(laserOn && pointerOverSlide && stage
      ? laserPointAt(stage.getBoundingClientRect(), pointerOverSlide.clientX, pointerOverSlide.clientY)
      : null);
  };
  const toggleLaser = (): void => {
    if (!laserOffered) return;
    laserOn = !laserOn;
    laserButton.setAttribute('aria-pressed', String(laserOn));
    host.classList.toggle('laser-on', laserOn);
    aimLaser();
  };
  if (!laserOffered) laserButton.remove();
  else laserButton.addEventListener('click', toggleLaser);

  // The magnifier: while it is on, the area of the current slide under the
  // pointer fills the audience's screen, and Speaker View frames that area on
  // its whole-slide preview. + zooms in on a smaller area, − out to a larger one.
  const magnifierOffered = options.magnifier !== false;
  const magnifierButton = pick<HTMLButtonElement>('.speaker-magnifier');
  const magnifierFrame = createMagnifierFrame(() => currentHost.querySelector<HTMLElement>('.stage'));
  let magnifierOn = false;
  let magnifierSent: MagnifierView | null = null;
  const storedZoom = Number(readPreference(MAGNIFIER_ZOOM_KEY));
  let magnifierZoom: number = (MAGNIFIER_ZOOMS as readonly number[]).includes(storedZoom) ? storedZoom : DEFAULT_MAGNIFIER_ZOOM;
  const sendMagnifier = (view: MagnifierView | null): void => {
    magnifierFrame.show(view);
    if (view?.x === magnifierSent?.x && view?.y === magnifierSent?.y && view?.zoom === magnifierSent?.zoom) return;
    magnifierSent = view;
    onCommand({ type: 'magnify', view });
  };
  const aimMagnifier = (): void => {
    const stage = currentHost.querySelector<HTMLElement>('.stage');
    const at = magnifierOn && pointerOverSlide && stage
      ? laserPointAt(stage.getBoundingClientRect(), pointerOverSlide.clientX, pointerOverSlide.clientY)
      : null;
    sendMagnifier(at ? { ...at, zoom: magnifierZoom } : null);
  };
  const toggleMagnifier = (): void => {
    if (!magnifierOffered) return;
    magnifierOn = !magnifierOn;
    magnifierButton.setAttribute('aria-pressed', String(magnifierOn));
    host.classList.toggle('magnifier-on', magnifierOn);
    aimMagnifier();
  };
  const resizeMagnifier = (step: 1 | -1): void => {
    if (!magnifierOn) return;
    // Zooming in is a stronger magnification: a smaller area.
    const zooms = MAGNIFIER_ZOOMS as readonly number[];
    const next = zooms[Math.min(zooms.length - 1, Math.max(0, zooms.indexOf(magnifierZoom) + step))];
    if (next === magnifierZoom) return;
    magnifierZoom = next;
    writePreference(MAGNIFIER_ZOOM_KEY, next === DEFAULT_MAGNIFIER_ZOOM ? null : String(next));
    aimMagnifier();
  };

  if (!magnifierOffered) magnifierButton.remove();
  else magnifierButton.addEventListener('click', toggleMagnifier);
  // A shell that offers neither tool has no row of them under the slide.
  if (!laserOffered && !magnifierOffered) pick('.speaker-current-tools').remove();

  if (laserOffered || magnifierOffered) {
    currentHost.addEventListener('pointermove', (event) => {
      pointerOverSlide = { clientX: event.clientX, clientY: event.clientY };
      if (laserOn) aimLaser();
      if (magnifierOn) aimMagnifier();
    });
    currentHost.addEventListener('pointerleave', () => {
      pointerOverSlide = null;
      if (laserOn) aimLaser();
      if (magnifierOn) aimMagnifier();
    });
  }

  slidesButton.addEventListener('click', toggleOverview);
  gridButton.addEventListener('click', toggleGrid);
  pick('.speaker-overview-close').addEventListener('click', closeOverview);
  end.addEventListener('click', send({ type: 'exit' }));

  // Escape asks before ending the show; the End button and closing a window
  // do not. On the page body rather than in the view, like the app's dialogs.
  let exitConfirm: HTMLElement | null = null;
  const closeExitConfirm = (): void => {
    exitConfirm?.remove();
    exitConfirm = null;
  };
  const confirmExit = (): void => {
    // Asked again while open: Escape pressed again in the slides window cancels,
    // as it does here.
    if (exitConfirm) {
      closeExitConfirm();
      return;
    }
    const overlay = document.createElement('div');
    overlay.className = 'workflow-overlay speaker-exit-confirm';
    const dialog = document.createElement('div');
    dialog.className = 'workflow-dialog';
    dialog.setAttribute('role', 'alertdialog');
    dialog.setAttribute('aria-modal', 'true');
    const question = document.createElement('h2');
    question.textContent = options.exitQuestion ?? 'End the presentation?';
    dialog.setAttribute('aria-label', question.textContent);
    const actions = document.createElement('div');
    actions.className = 'workflow-actions';
    const keep = document.createElement('button');
    keep.textContent = 'Continue';
    keep.addEventListener('click', closeExitConfirm);
    const confirm = document.createElement('button');
    confirm.className = 'danger';
    confirm.textContent = end.textContent;
    confirm.addEventListener('click', () => {
      closeExitConfirm();
      onCommand({ type: 'exit' });
    });
    actions.append(keep, confirm);
    const hint = document.createElement('p');
    hint.className = 'speaker-exit-hint';
    hint.textContent = 'Esc to continue';
    dialog.append(question, hint, actions);
    overlay.append(dialog);
    overlay.addEventListener('pointerdown', (event) => {
      if (event.target === overlay) closeExitConfirm();
    });
    // Its own keys: arrows and Tab move between its two buttons; Enter and Space
    // press the focused one, natively. Escape, and the rest, are bindSpeakerKeys'.
    overlay.addEventListener('keydown', (event) => {
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Tab'].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      (document.activeElement === confirm ? keep : confirm).focus();
    });
    document.body.append(overlay);
    exitConfirm = overlay;
    // End show has focus: Escape showed the wish to leave, Enter confirms it.
    confirm.focus();
  };
  if (swap.isConnected) swap.addEventListener('click', send({ type: 'swapDisplays' }));

  tick();
  const clock = setInterval(tick, 250);

  return {
    setDeck(next) {
      commitNotes();
      deck = next;
      numbering = slideNumbers(next?.slides ?? []);
      if (next) prepareCodeBlocks(next);
      render();
    },
    setTheme(css) {
      if (!theme) {
        theme = document.createElement('style');
        document.head.appendChild(theme);
      }
      theme.textContent = rewriteCssAssetUrls(css, resolveSrc);
    },
    setState(next) {
      state = next;
      render();
      tick();
    },
    refresh() {
      render();
      if (!deck || overview.hidden) return;
      for (const thumbnail of overviewList.querySelectorAll<HTMLElement>('.preview')) {
        const stage = thumbnail.querySelector<HTMLElement>('.stage');
        if (!stage) continue;
        const bounds = thumbnail.getBoundingClientRect();
        applyStageScale(stage, deck, { w: bounds.width, h: bounds.height });
      }
    },
    tick,
    toggleOverview,
    toggleGrid,
    closeOverview,
    isOverviewOpen: () => overviewMode !== 'closed',
    isGridOpen: () => overviewMode === 'grid',
    toggleLaser,
    isLaserOn: () => laserOn,
    toggleMagnifier,
    isMagnifierOn: () => magnifierOn,
    resizeMagnifier,
    confirmExit,
    isExitConfirmOpen: () => exitConfirm !== null,
    closeExitConfirm,
    destroy() {
      closeExitConfirm();
      commitNotes();
      clearInterval(clock);
      // A view going away (the show ending, or a role swap) takes its dot off the audience's slide.
      sendLaser(null);
      laser.destroy();
      sendMagnifier(null);
      magnifierFrame.destroy();
      previewResizes?.disconnect();
      if (rescaleFrame) cancelAnimationFrame(rescaleFrame);
      clearOverview();
      theme?.remove();
      theme = null;
      host.replaceChildren();
      host.classList.remove('speaker-view', 'overview-open', 'overview-grid', 'resizing-split', 'timers-compact', 'laser-on', 'magnifier-on');
      for (const name of [
        '--speaker-notes-scale', '--speaker-side-share',
        '--speaker-next-track', '--speaker-notes-track',
      ]) {
        host.style.removeProperty(name);
      }
    },
  };
}

/**
 * The presenter key map. Deliberately narrower than the audience player's: a
 * speaker surface only ever forwards commands, apart from its local overview.
 */
export function bindSpeakerKeys(
  target: Window | HTMLElement,
  onCommand: (command: PresentationCommand) => void,
  overview?: Pick<SpeakerView, 'toggleOverview' | 'toggleGrid' | 'closeOverview' | 'isOverviewOpen' | 'isGridOpen'>
    & Partial<Pick<SpeakerView, 'toggleLaser' | 'isLaserOn' | 'toggleMagnifier' | 'isMagnifierOn' | 'resizeMagnifier'
      | 'confirmExit' | 'isExitConfirmOpen' | 'closeExitConfirm'>>,
): () => void {
  const onKey = (event: Event) => {
    const { key, ctrlKey, metaKey, altKey } = event as KeyboardEvent;
    if (overview?.isExitConfirmOpen?.()) {
      // Modal: Escape cancels; the dialog handles its own keys (moving between
      // its buttons, pressing one); every other key does nothing until it closes.
      if (key === 'Escape') {
        overview.closeExitConfirm?.();
        event.preventDefault();
      }
      return;
    }
    if (overview?.isGridOpen() && !['Escape', 'o', 'O', 'g', 'G'].includes(key)) return;
    const onControl = (event.target as HTMLElement | null)?.closest?.('button, input, select, textarea, [contenteditable]');
    if (onControl && (key === 'Enter' || key === ' ')) return;
    if (['ArrowRight', 'ArrowDown', ' ', 'PageDown', 'Enter'].includes(key)) {
      onCommand({ type: 'next' });
    } else if (['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace'].includes(key)) {
      onCommand({ type: 'prev' });
    } else if (key === 'b' || key === 'B') {
      onCommand({ type: 'toggleBlank' });
    } else if (key === 'o' || key === 'O') {
      overview?.toggleOverview();
    } else if (key === 'g' || key === 'G') {
      overview?.toggleGrid();
    } else if ((key === 'l' || key === 'L') && !ctrlKey && !metaKey && !altKey) {
      // Not Ctrl/Cmd+L: that is the browser's address bar.
      overview?.toggleLaser?.();
    } else if ((key === 'm' || key === 'M') && !ctrlKey && !metaKey && !altKey) {
      // Not with Ctrl/Cmd/Alt: those are the system's and the browser's.
      overview?.toggleMagnifier?.();
    } else if (overview?.isMagnifierOn?.() && ['-', '+', '='].includes(key) && !ctrlKey && !metaKey) {
      // While the magnifier is on, + zooms in and − out. `=` is +'s unshifted key, so
      // it counts as + here rather than resetting the video speed; Ctrl/Cmd with
      // either is the browser's own zoom.
      overview.resizeMagnifier?.(key === '-' ? -1 : 1);
    } else if (key === 'Escape') {
      // Escape asks to end the show, even with the rail open; the full-screen
      // grid, a dialog over everything, closes first, then the laser pointer
      // and the magnifier turn off. A shell with no view to ask in ends it at once.
      if (overview?.isGridOpen() && overview.closeOverview()) return void event.preventDefault();
      const laserOn = overview?.isLaserOn?.();
      const magnifierOn = overview?.isMagnifierOn?.();
      if (laserOn) overview!.toggleLaser!();
      if (magnifierOn) overview!.toggleMagnifier!();
      if (laserOn || magnifierOn) return void event.preventDefault();
      if (overview?.confirmExit) overview.confirmExit();
      else onCommand({ type: 'exit' });
    } else if (videoRateChangeForKey(key)) {
      onCommand({ type: 'videoRate', change: videoRateChangeForKey(key)! });
    } else {
      return;
    }
    event.preventDefault();
  };
  target.addEventListener('keydown', onKey);
  return () => target.removeEventListener('keydown', onKey);
}
