/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./src/renderer/index.html', './src/renderer/app.js'],
  theme: {
    extend: {
      colors: {
        nova: { 300: '#c4b5fd', 400: '#a78bfa', 500: '#8b5cf6', 600: '#7c3aed', 700: '#6d28d9' },
        surface: { DEFAULT: '#110d1f', 100: '#1a1430', 200: '#1e1533', 300: '#261e3d', 400: '#3b2d5e' }
      }
    }
  },
  plugins: []
};
