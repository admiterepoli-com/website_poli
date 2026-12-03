import { describe, expect, it } from 'vitest';

import { dropdownPanelId, dropdownTriggerAttrs } from './dropdown';

describe('dropdownPanelId', () => {
  it('keeps the legacy `dropdown-<set>` id the archive lock relies on', () => {
    expect(dropdownPanelId('arhiva-sim-4')).toBe('dropdown-arhiva-sim-4');
  });
});

describe('dropdownTriggerAttrs', () => {
  it('makes a closed, focusable button that controls its panel', () => {
    expect(dropdownTriggerAttrs('2025')).toEqual({
      'data-set': '2025',
      role: 'button',
      tabindex: '0',
      'aria-expanded': 'false',
      'aria-controls': 'dropdown-2025',
    });
  });
});
