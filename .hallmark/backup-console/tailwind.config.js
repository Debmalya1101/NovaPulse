/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./src/renderer/index.html', './src/renderer/app.js'],
  // Colours are the Console tokens in src/renderer/tokens.css; no stock palette is available on purpose.
  theme: {
    colors: {
      transparent: 'transparent',
      current: 'currentColor',
      paper: { DEFAULT: 'var(--color-paper)', 2: 'var(--color-paper-2)', 3: 'var(--color-paper-3)' },
      ink: { DEFAULT: 'var(--color-ink)', 2: 'var(--color-ink-2)' },
      muted: 'var(--color-muted)',
      gray: { 400: 'var(--color-muted)' }, // preflight reads gray-400 for placeholders
      rule: { DEFAULT: 'var(--color-rule)', 2: 'var(--color-rule-2)' },
      accent: { DEFAULT: 'var(--color-accent)', soft: 'var(--color-accent-soft)', ink: 'var(--color-accent-ink)' },
      cool: { DEFAULT: 'var(--color-cool)', soft: 'var(--color-cool-soft)' },
      ok: { DEFAULT: 'var(--color-ok)', soft: 'var(--color-ok-soft)' },
      bad: { DEFAULT: 'var(--color-bad)', soft: 'var(--color-bad-soft)' }
    },
    extend: {
      // Padding, margin and gap resolve to the spacing tokens; widths and heights keep the default scale.
      spacing: {
        1: 'var(--space-2xs)', 2: 'var(--space-xs)', 3: 'var(--space-sm)', 4: 'var(--space-md)', 6: 'var(--space-lg)', 10: 'var(--space-xl)'
      },
      fontFamily: {
        sans: ['var(--font-body)'],
        mono: ['var(--font-outlier)']
      }
    }
  },
  plugins: [],
  // The ring utilities are unused; their defaults would add stock literals to the generated CSS.
  corePlugins: { ringWidth: false, ringColor: false, ringOffsetWidth: false, ringOffsetColor: false, ringOpacity: false }
};
