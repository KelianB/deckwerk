import { type ChildProcess } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { saveDeck } from '../src/main/deckStore.js';
import { emptyDeck, type Deck } from '../src/shared/deck.js';
import { Cdp, electronBinary, eventually, findTarget, stopBrowser } from './support/browserSession.js';
import { isEditorTarget, launchDesktopApp, materializeDesktopApp } from './support/desktopApp.js';

/**
 * Present in a window: presenting in ordinary windows rather than fullscreen,
 * for instance from one screen in a video call, with the slides shared as a
 * window and Speaker View beside them.
 *
 * The slides open in an ordinary 16:9 window named after the deck (what a
 * call app lists when sharing a window, say), Speaker View in another, which
 * drives the slides; Swap windows trades the two windows' places and sizes,
 * each keeping its page; ending the show from Speaker View closes both. That a covered slides window keeps drawing is
 * its `backgroundThrottling: false`, checked in test/speakerWindow.test.ts:
 * these windows are never on screen in a test run.
 */

const SLIDES = ['ALPHA SLIDE', 'BRAVO SLIDE', 'CHARLIE SLIDE'];

function deck(): Deck {
  const value = emptyDeck('Windowed talk');
  value.slides = SLIDES.map((text, index) => ({
    ...structuredClone(value.slides[0]),
    id: `s${index + 1}`,
    name: text,
    elements: [{
      id: `t${index + 1}`, type: 'text' as const, x: 160, y: 400, w: 1600, h: 200,
      rot: 0, z: 1, opacity: 1, class: [], style: {},
      html: text, align: 'center' as const, valign: 'middle' as const,
    }],
  }));
  return value;
}

/** Ids of the slide text the slides window shows; one id once a move settles. */
const SHOWN = `[...document.getElementById('root')?.querySelectorAll('[data-element-id^="t"]') ?? []]
  .map((node) => node.getAttribute('data-element-id'))`;

let workDir = '';

afterEach(async () => {
  if (workDir) await rm(workDir, { recursive: true, force: true, maxRetries: 5 });
  workDir = '';
});

describe.skipIf(!electronBinary || process.platform === 'win32')('Present in a window, in the desktop app', () => {
  let appProcess: ChildProcess | null = null;
  const pages: Cdp[] = [];

  afterEach(async () => {
    for (const page of pages.splice(0)) page.close();
    await stopBrowser(appProcess);
    appProcess = null;
  }, 30_000);

  it('opens the slides and Speaker View as ordinary windows on one screen', async () => {
    workDir = await mkdtemp(join(tmpdir(), 'present-windowed-'));
    const appDir = join(workDir, 'app');
    const profileDir = join(workDir, 'electron-profile');
    const deckDir = join(workDir, 'talk');
    await mkdir(appDir, { recursive: true });
    await mkdir(profileDir, { recursive: true });
    await mkdir(deckDir, { recursive: true });
    await materializeDesktopApp(appDir, 'deckwerk-present-windowed-test');
    await saveDeck(deckDir, deck());
    await writeFile(join(deckDir, 'theme.css'), '.slide { background: #fff; color: #111; }\n', 'utf8');

    const app = await launchDesktopApp(appDir, [deckDir], { profileDir, cwd: appDir });
    appProcess = app.process;
    const connect = async (match: (url: string) => boolean): Promise<Cdp> => {
      const target = await findTarget(app.debugPort, (candidate) => match(candidate.url), app.log, 30_000);
      const page = await Cdp.connect(target.webSocketDebuggerUrl!);
      pages.push(page);
      return page;
    };
    const editor = await connect((url) => isEditorTarget({ url, title: '' }));
    await eventually(
      async () => editor.evaluate<boolean>(`document.querySelectorAll('[data-index][data-slide-id]').length === ${SLIDES.length}`),
      'the editor did not open the deck',
    );

    await editor.evaluate(`window.api.present(0, { windowed: true })`);
    const slides = await connect((url) => url.includes('/present/index.html'));
    const speaker = await connect((url) => url.includes('/presenter/index.html'));
    await eventually(async () => slides.evaluate<string[]>(SHOWN), 'the slides window did not paint its first slide',
      (ids) => ids.length === 1 && ids[0] === 't1');

    // The slides: an ordinary 16:9 window smaller than the screen, named after the deck.
    const geometry = await slides.evaluate<{ title: string; width: number; height: number; screen: number }>(
      `({ title: document.title, width: innerWidth, height: innerHeight, screen: screen.width })`,
    );
    expect(geometry.title).toBe('Windowed talk — Presentation');
    expect(geometry.width).toBeLessThanOrEqual(1280);
    expect(geometry.width).toBeLessThan(geometry.screen);
    expect(Math.abs(geometry.height / geometry.width - 9 / 16)).toBeLessThan(0.01);

    // Speaker View: told it is windowed; it drives the slides.
    expect(await speaker.evaluate<string>('location.search')).toBe('?windowed=1');
    await eventually(async () => speaker.evaluate<boolean>(`Boolean(document.querySelector('.speaker-next-button'))`),
      'Speaker View did not start');
    await speaker.click('.speaker-next-button', 'Next');
    await eventually(async () => slides.evaluate<string[]>(SHOWN), 'Speaker View did not advance the slides window',
      (ids) => ids.length === 1 && ids[0] === 't2');

    // Swap windows: the two windows trade sizes (and places); each keeps its
    // page, so the slides window still shows the slide, without reloading.
    expect(await speaker.evaluate<string>(`document.querySelector('.speaker-swap').textContent`)).toBe('Swap windows');
    const size = (page: Cdp) => page.evaluate<{ width: number; height: number }>('({ width: outerWidth, height: outerHeight })');
    const [slidesBefore, speakerBefore] = [await size(slides), await size(speaker)];
    await speaker.evaluate(`window.__notReloaded = true`);
    await speaker.click('.speaker-swap', 'Swap windows');
    await eventually(async () => size(slides), 'Swap windows did not give the slides window Speaker View\'s size',
      (now) => now.width === speakerBefore.width && now.height === speakerBefore.height);
    expect(await size(speaker)).toEqual(slidesBefore);
    expect(await slides.evaluate<string[]>(SHOWN)).toEqual(['t2']);
    expect(await speaker.evaluate<boolean>('window.__notReloaded === true')).toBe(true);
    expect(await speaker.evaluate<string>(`document.querySelector('.speaker-swap').textContent`)).toBe('Swap windows');

    // Ending the show from Speaker View closes both windows.
    await speaker.click('.speaker-end', 'End show').catch((error: Error) => {
      if (!error.message.includes('connection closed')) throw error;
    });
    await eventually(async () => {
      const targets = await (await fetch(`http://127.0.0.1:${app.debugPort}/json/list`)).json() as Array<{ url: string }>;
      return !targets.some((target) => target.url.includes('/present/index.html') || target.url.includes('/presenter/index.html'));
    }, 'ending the show left a presentation window open');
  }, 120_000);
});
