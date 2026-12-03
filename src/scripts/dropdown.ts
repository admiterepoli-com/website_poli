/**
 * Expandable cards on `informatii`, `subiecte` and `simulari`: the info
 * cards, the year cards and the simulation archive (the legacy
 * `SimpleDropdown` class and `initInfoCards` from main.js, now one
 * mechanism).
 *
 * A trigger is any element with the attributes from `dropdownTriggerAttrs`
 * (`data-set`, `role="button"`, `tabindex="0"`, `aria-expanded`,
 * `aria-controls`); the panel it opens is the element whose id is
 * `dropdownPanelId(set)`. The trigger and panel can sit anywhere in the
 * markup: <Dropdown> puts them side by side, an info card nests both in the
 * card.
 *
 * Click, Enter or Space on a trigger toggles its panel and closes any other
 * open panel; Escape closes every panel. While open, the trigger has the
 * class `active` and `aria-expanded="true"`, the panel the class `show`. The
 * open/close look is pure CSS on those classes (the chevron turns on
 * `[aria-expanded="true"]`).
 *
 * The page loads it once, as a module script:
 *
 *   import { initDropdowns } from '../scripts/dropdown';
 *   initDropdowns();
 */
const PANEL_ID_PREFIX = 'dropdown-';
const TRIGGER_SELECTOR = '[data-set][aria-controls]';
const TRIGGER_OPEN_CLASS = 'active';
const PANEL_OPEN_CLASS = 'show';

/** Id of the panel opened by the trigger with `data-set={set}`. */
export function dropdownPanelId(set: string): string {
  return `${PANEL_ID_PREFIX}${set}`;
}

/** Attributes that make an element the (closed) trigger of `dropdownPanelId(set)`. */
export function dropdownTriggerAttrs(set: string): Record<string, string> {
  return {
    'data-set': set,
    role: 'button',
    tabindex: '0',
    'aria-expanded': 'false',
    'aria-controls': dropdownPanelId(set),
  };
}

function panelOf(trigger: HTMLElement): HTMLElement | null {
  const id = trigger.getAttribute('aria-controls');
  return id ? document.getElementById(id) : null;
}

function setOpen(trigger: HTMLElement, open: boolean): void {
  trigger.classList.toggle(TRIGGER_OPEN_CLASS, open);
  trigger.setAttribute('aria-expanded', String(open));
  panelOf(trigger)?.classList.toggle(PANEL_OPEN_CLASS, open);
}

function triggers(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(TRIGGER_SELECTOR)];
}

function toggle(trigger: HTMLElement): void {
  const open = trigger.getAttribute('aria-expanded') !== 'true';
  // Un singur card deschis odată.
  for (const other of triggers()) {
    if (other !== trigger && other.getAttribute('aria-expanded') === 'true') setOpen(other, false);
  }
  setOpen(trigger, open);
}

let initialised = false;

export function initDropdowns(): void {
  // Legăm handler-ele o singură dată, chiar dacă funcția e apelată de mai multe ori.
  if (initialised) return;
  initialised = true;

  for (const trigger of triggers()) {
    trigger.addEventListener('click', (event) => {
      // Un link din antet funcționează fără să comute cardul.
      if (event.target instanceof Element && event.target.closest('a')) return;
      toggle(trigger);
    });
    trigger.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      // Space nu mai derulează pagina.
      event.preventDefault();
      toggle(trigger);
    });
  }

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    for (const trigger of triggers()) setOpen(trigger, false);
  });
}
