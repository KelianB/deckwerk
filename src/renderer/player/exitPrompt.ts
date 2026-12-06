/**
 * The slides' own ask before Escape ends the show, when no Speaker View can ask
 * out of the audience's sight: a small prompt in a corner, discreet on a
 * projector or a shared screen. Like Speaker View's dialog, it is modal: Enter
 * or Space presses the focused button (End show at first), arrows and Tab move
 * between its buttons, Escape cancels, and no other key reaches the slides.
 */
export interface ExitPrompt {
  open(): void;
}

export function createExitPrompt(onExit: () => void): ExitPrompt {
  const prompt = document.createElement('div');
  prompt.className = 'exit-prompt';
  prompt.setAttribute('role', 'alertdialog');
  prompt.setAttribute('aria-label', 'End the presentation?');
  prompt.hidden = true;
  const text = document.createElement('span');
  text.textContent = 'End the show? Esc to continue';
  const keep = document.createElement('button');
  keep.textContent = 'Continue';
  const end = document.createElement('button');
  end.textContent = 'End show';
  prompt.append(text, keep, end);
  document.body.append(prompt);

  const close = (): void => {
    prompt.hidden = true;
  };
  keep.addEventListener('click', close);
  end.addEventListener('click', onExit);
  // A click on the prompt is not a click on the slide, which would advance it.
  for (const type of ['click', 'mousedown', 'pointerdown'] as const) {
    prompt.addEventListener(type, (event) => event.stopPropagation());
  }
  // Ahead of the slides' own key map, which sees nothing while the prompt is open.
  window.addEventListener('keydown', (event) => {
    if (prompt.hidden) return;
    event.stopImmediatePropagation();
    event.preventDefault();
    if (event.key === 'Escape') close();
    else if (event.key === 'Enter' || event.key === ' ') (document.activeElement === keep ? close : onExit)();
    else if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Tab'].includes(event.key)) {
      (document.activeElement === end ? keep : end).focus();
    }
  }, true);

  return {
    open() {
      prompt.hidden = false;
      end.focus();
    },
  };
}
