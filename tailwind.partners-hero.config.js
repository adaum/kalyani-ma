/** @type {import('tailwindcss').Config} */
// Scoped copy of the partner-intro theme. Preflight stays off so /partners
// keeps its own layout. Utilities only apply inside #opsBriefing.
module.exports = {
  important: '#opsBriefing',
  corePlugins: { preflight: false },
  content: ['./partners.html'],
  theme: {
    extend: {
      colors: {
        emeraldDeep: '#070C08',
        emeraldCard: '#0B140E',
        emeraldElevated: '#0F1A12',
        parchment: '#FAF7F0',
        parchmentWarm: '#F3ECE0',
        goldAntique: '#CBB279',
        goldLuminous: '#F2CA76',
        inkMuted: '#E8E6DF',
      },
      fontFamily: {
        display: ['Cinzel', 'Georgia', 'serif'],
        serif: ['Newsreader', 'Georgia', 'serif'],
        sans: ['Plus Jakarta Sans', 'system-ui', 'sans-serif'],
        mono: ['JetBrains Mono', 'monospace'],
      },
    },
  },
  plugins: [],
};
