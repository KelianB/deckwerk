// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { emptyDeck, type SlideElement } from '../src/shared/deck.js';
import { fillSlideNumbers, slideNumbers } from '../src/shared/slideNumbers.js';
import { EditorCanvas } from '../src/renderer/editor/canvas.js';
import { SlideRail } from '../src/renderer/editor/slideRail.js';
import { EditorStore } from '../src/renderer/editor/store.js';
import { installCanvasDomShims } from './support/canvasHarness.js';

/**
 * Slide numbers in text (src/shared/slideNumbers.ts): how slides are
 * numbered around hidden ones, how the tokens are filled in, and that the
 * editor shows the number while the deck keeps the token.
 */
describe('slide numbers', () => {
  const deck = (hidden: string) => [...hidden].map((mark, index) => ({ id: `s${index + 1}`, skipped: mark === 'h' }));
  const numbered = (hidden: string) => [...slideNumbers(deck(hidden)).values()].map(({ number }) => number);

  it('counts only visible slides, a hidden one taking the number of the visible one after it', () => {
    expect(numbered('vvv')).toEqual([1, 2, 3]);
    expect(numbered('vhvv')).toEqual([1, 2, 2, 3]);
    // Hidden first, or several in a row.
    expect(numbered('hvhhv')).toEqual([1, 1, 2, 2, 2]);
    // None follows: the last number.
    expect(numbered('vvh')).toEqual([1, 2, 2]);
    expect(slideNumbers(deck('vhvh')).get('s1')!.total).toBe(2);
  });

  it('fills in both tokens, every time they appear, and nothing else', () => {
    const at = { number: 3, total: 12 };
    expect(fillSlideNumbers('<p>{{slide}} / {{slides}}</p>', at)).toBe('<p>3 / 12</p>');
    expect(fillSlideNumbers('{{slide}}{{slide}}', at)).toBe('33');
    expect(fillSlideNumbers('<b>{{slide}}</b> {{slidez}} {slide} {{ slide }}', at)).toBe('<b>3</b> {{slidez}} {slide} {{ slide }}');
  });

  it('leaves text as written where nothing is numbered: masters, the agent format, editing', () => {
    expect(fillSlideNumbers('<p>{{slide}}</p>', undefined)).toBe('<p>{{slide}}</p>');
  });
});

describe('slide numbers in the editor', () => {
  const footer: SlideElement = {
    id: 'footer',
    type: 'text',
    x: 100, y: 900, w: 600, h: 100,
    rot: 0, z: 1, opacity: 1,
    class: [], style: {},
    html: '<p>{{slide}} / {{slides}}</p>',
    align: 'left',
    valign: 'middle',
  };

  function setup() {
    installCanvasDomShims();
    (globalThis as unknown as { window: Window }).window.api = { assetUrl: (src: string) => src } as never;
    HTMLElement.prototype.scrollIntoView ??= () => {};
    const deck = emptyDeck('Numbers');
    for (const id of ['s2', 's3']) {
      deck.slides.push({ id, name: id, background: { color: null, image: null }, notes: '', elements: [], timeline: [] });
    }
    deck.slides[2].elements = [footer];
    const store = new EditorStore(deck, '/tmp/deck');
    const canvasHost = document.createElement('div');
    const railHost = document.createElement('div');
    document.body.replaceChildren(canvasHost, railHost);
    const canvas = new EditorCanvas(canvasHost, store);
    new SlideRail(railHost, store);
    store.selectSlide(2);
    canvas.render();
    const shown = () => canvasHost.querySelector('[data-element-id="footer"] .text-content')!.textContent;
    const thumb = () => railHost.querySelectorAll('.rail-thumb')[2].querySelector('.text-content')!.textContent;
    return { store, canvas, shown, thumb };
  }

  it('shows the number, renumbers when an earlier slide is hidden, and edits and saves the token', () => {
    const { store, canvas, shown, thumb } = setup();
    expect(shown()).toBe('3 / 3');
    expect(thumb()).toBe('3 / 3');

    // The numbered slide itself does not change.
    store.commit((deck) => { deck.slides[0].skipped = true; }, { label: 'hide' });
    canvas.render();
    expect(shown()).toBe('2 / 2');
    expect(thumb()).toBe('2 / 2');

    canvas.beginTextEdit('footer');
    expect(shown()).toBe('{{slide}} / {{slides}}');
    canvas.endTextEditing(true);
    expect(shown()).toBe('2 / 2');
    expect((store.get().deck.slides[2].elements[0] as typeof footer).html).toContain('{{slide}} / {{slides}}');
  });

  it('renumbers the other boxes when the renumber ends an edit with unsaved text', () => {
    const { store, canvas, shown } = setup();
    store.commit((deck) => { deck.slides[2].elements.push({ ...footer, id: 'note', y: 100, html: '<p>Note</p>' }); }, { label: 'add' });
    canvas.render();
    canvas.beginTextEdit('note');
    document.querySelector('[data-element-id="note"] .text-content')!.innerHTML = '<p>Note, edited</p>';

    store.commit((deck) => { deck.slides[0].skipped = true; }, { label: 'hide' });
    canvas.render();
    expect(shown()).toBe('2 / 2');
    expect((store.get().deck.slides[2].elements[1] as typeof footer).html).toContain('Note, edited');
  });
});
