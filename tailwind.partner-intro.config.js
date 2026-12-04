/** @type {import('tailwindcss').Config} */
// Mirrors the Play CDN config on partner-intro.html (cdn.tailwindcss.com -> 3.4.17).
module.exports = {
  content: ['./partner-intro.html'],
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
        inkMuted: '#B8C4BC',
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
