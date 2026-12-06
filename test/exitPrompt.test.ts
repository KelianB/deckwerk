// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createExitPrompt } from '../src/renderer/player/exitPrompt.js';

/**
 * Escape's ask on the slides themselves (src/renderer/player/exitPrompt.ts),
 * when no Speaker View is open to ask: modal, with End show focused, Enter
 * pressing the focused button, arrows moving between them, Escape cancelling,
 * and nothing reaching the slides window's own handlers, which stand in here.
 */
describe('exit prompt', () => {
  afterEach(() => document.body.replaceChildren());

  const setup = () => {
    const onExit = vi.fn();
    const prompt = createExitPrompt(onExit);
    const node = document.querySelector<HTMLElement>('.exit-prompt')!;
    const button = (label: string) => [...node.querySelectorAll('button')].find((b) => b.textContent === label)!;
    // The slides window's key map and click-to-advance, as they listen.
    const keys: string[] = [];
    const clicks: EventTarget[] = [];
    const onKey = (event: KeyboardEvent) => keys.push(event.key);
    const onClick = (event: MouseEvent) => clicks.push(event.target!);
    window.addEventListener('keydown', onKey);
    window.addEventListener('click', onClick);
    const press = (key: string) =>
      (document.activeElement ?? window).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    const cleanup = () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('click', onClick);
    };
    return { onExit, prompt, node, button, keys, clicks, press, cleanup };
  };

  it('ends the show on Enter, End show being focused, and says Esc continues', () => {
    const { onExit, prompt, node, button, keys, press, cleanup } = setup();
    expect(node.hidden).toBe(true);
    prompt.open();
    expect(node.hidden).toBe(false);
    expect(node.textContent).toContain('End the show? Esc to continue');
    expect(document.activeElement).toBe(button('End show'));
    press('Enter');
    expect(onExit).toHaveBeenCalledOnce();
    // Modal: the slides' key map never saw it, as "next slide" or otherwise.
    expect(keys).toEqual([]);
    // Each window has one prompt; a test closes its own, whose key listener outlives it.
    press('Escape');
    cleanup();
  });

  it('moves between its buttons with the arrows, presses the focused one, and cancels on Escape', () => {
    const { onExit, prompt, node, button, keys, press, cleanup } = setup();
    prompt.open();
    press('ArrowLeft');
    expect(document.activeElement).toBe(button('Continue'));
    press('ArrowRight');
    expect(document.activeElement).toBe(button('End show'));
    press('Tab');
    press(' ');
    expect(node.hidden).toBe(true);
    expect(onExit).not.toHaveBeenCalled();

    prompt.open();
    // Every other key does nothing while it is open, and reaches nothing.
    press('PageDown');
    press('b');
    expect(node.hidden).toBe(false);
    press('Escape');
    expect(node.hidden).toBe(true);
    expect(onExit).not.toHaveBeenCalled();
    expect(keys).toEqual([]);

    // Closed, keys reach the slides again.
    press('ArrowRight');
    expect(keys).toEqual(['ArrowRight']);
    cleanup();
  });

  it('works with the mouse, without the clicks reaching the slide', () => {
    const { onExit, prompt, node, button, clicks, cleanup } = setup();
    prompt.open();
    button('Continue').click();
    expect(node.hidden).toBe(true);
    prompt.open();
    button('End show').click();
    expect(onExit).toHaveBeenCalledOnce();
    expect(clicks).toEqual([]);
    button('Continue').click();
    cleanup();
  });
});
