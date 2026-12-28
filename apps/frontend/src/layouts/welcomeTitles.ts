/** Titles for the signed-out screens. Each has to fit on one line at 32px. */
export const WELCOME_TITLES = [
  'Move better, every day.',
  'Small steps. Real progress.',
  'Every rep brings you closer.',
  'Strength returns with practice.',
  'Your recovery, your pace.',
  'Show up. Move. Repeat.',
] as const;

const STORAGE_KEY = 'movera.welcome';

/** Any title but the one shown last time, so a refresh always changes it. */
export function pickWelcomeTitle(): string {
  let last: string | null = null;
  try {
    last = localStorage.getItem(STORAGE_KEY);
  } catch {
    // Storage can be blocked. The title is then simply random.
  }
  const choices = WELCOME_TITLES.filter((title) => title !== last);
  const title =
    choices[Math.floor(Math.random() * choices.length)] ?? WELCOME_TITLES[0];
  try {
    localStorage.setItem(STORAGE_KEY, title);
  } catch {
    /* see above */
  }
  return title;
}
