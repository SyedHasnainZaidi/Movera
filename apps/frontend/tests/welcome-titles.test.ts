import { expect, it } from 'vitest';
import {
  pickWelcomeTitle,
  WELCOME_TITLES,
} from '../src/layouts/welcomeTitles';

it('changes the title every time, and gets round to all of them', () => {
  const seen = new Set<string>();
  let previous = '';
  for (let i = 0; i < 300; i++) {
    const title = pickWelcomeTitle();
    expect(title).not.toBe(previous);
    seen.add(title);
    previous = title;
  }
  expect(seen.size).toBe(WELCOME_TITLES.length);
});
