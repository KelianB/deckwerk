import { describe, expect, it } from 'vitest';
import { formatElapsed, formatWallClock, presentationLabel, presentationWindowTitle } from '../src/renderer/presenter/model.js';

describe('presenter view model', () => {
  it('formats an elapsed presentation timer beyond one hour', () => {
    expect(formatElapsed(3_725_000, 0)).toBe('62:05');
  });

  it('reports slide and build progress', () => {
    expect(presentationLabel({
      cursor: { slide: 4, step: 1 }, steps: 3, startedAt: 0, slideStartedAt: 1_000,
    }, 12)).toBe('Slide 5 / 12 · Build 2 / 3');
  });

  it('formats local wall-clock time without seconds', () => {
    expect(formatWallClock(new Date('2026-08-18T13:07:00Z'), 'en-US')).toContain(':07');
  });

  it('names the slides window after the deck, so it can be told apart, in a window list or a share picker', () => {
    expect(presentationWindowTitle('Visual effects')).toBe('Visual effects — Presentation');
    expect(presentationWindowTitle('  Spaced  ')).toBe('Spaced — Presentation');
    expect(presentationWindowTitle('')).toBe('Presentation');
  });
});
