/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx,js,jsx}'],
  theme: {
    extend: {
      colors: {
        brand: {
          primary: '#e60023',
          accent: '#ff6f00',
          purple: {
            900: '#1a0b2e',
            800: '#241141',
            700: '#2b1055',
          },
        },
      },
      fontFamily: {
        sans: ['Inter', 'ui-sans-serif', 'system-ui', 'sans-serif'],
      },
      boxShadow: {
        card: '0 4px 24px rgba(15, 23, 42, 0.06)',
        glow: '0 0 24px rgba(230, 0, 35, 0.35)',
      },
      keyframes: {
        pulseGlow: {
          '0%, 100%': { boxShadow: '0 0 0 0 rgba(230,0,35,0.5)' },
          '50%': { boxShadow: '0 0 0 8px rgba(230,0,35,0)' },
        },
        floatUp: {
          '0%': { opacity: '0', transform: 'translateY(6px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
        countBlink: {
          '0%, 100%': { opacity: '1' },
          '50%': { opacity: '0.1' },
        },
      },
      animation: {
        countBlink: 'countBlink 0.9s ease-in-out infinite',
        pulseGlow: 'pulseGlow 2.4s ease-in-out infinite',
        floatUp: 'floatUp 0.4s ease-out both',
      },
    },
  },
  plugins: [],
};
