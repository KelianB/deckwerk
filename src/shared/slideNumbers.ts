import type { Slide } from './deck.js';

/**
 * Slide numbers in text: `{{slide}}` is the slide's number and `{{slides}}`
 * the deck's count, filled in only where a slide is drawn. Nothing about them
 * is stored, so a DeckWerk without this shows the tokens as typed.
 *
 * Hidden slides do not count. A hidden slide shows the number of the visible
 * slide after it (or the last one, when none follows), as it would read if
 * shown in its place.
 */
export interface SlideNumber {
  number: number;
  total: number;
}

const TOKEN = /\{\{(slide|slides)\}\}/g;

export function slideNumbers(slides: readonly Pick<Slide, 'id' | 'skipped'>[]): Map<string, SlideNumber> {
  const total = slides.filter((slide) => !slide.skipped).length;
  const numbers = new Map<string, SlideNumber>();
  let count = 0;
  for (const slide of slides) {
    if (!slide.skipped) count += 1;
    numbers.set(slide.id, { number: slide.skipped ? Math.min(count + 1, total) : count, total });
  }
  return numbers;
}

/**
 * Whether a slide shows a number. A surface that keeps a slide drawn while
 * others change (the rail, the editor canvas) redraws only such a slide, and
 * only when its number changed.
 */
export function usesSlideNumbers(slide: Pick<Slide, 'elements'>): boolean {
  return slide.elements.some((element) => element.type === 'text' && element.html.includes('{{slide'));
}

/** The text with its tokens filled in; unchanged without a number to fill in. */
export function fillSlideNumbers(html: string, numbering: SlideNumber | undefined): string {
  // Most text has no token: a substring test spares it the replace.
  if (!numbering || !html.includes('{{slide')) return html;
  return html.replace(TOKEN, (_, token: string) => String(token === 'slide' ? numbering.number : numbering.total));
}
