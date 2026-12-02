import forms from '@tailwindcss/forms';

/** @type {import('tailwindcss').Config} */
export default {
  content: ['./Views/**/*.cshtml', './wwwroot/app/react/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        brand: {
          dark: '#14152D',
          // Follows the tenant's Branding primary (set by TailwindBridge); DFRNT cyan until it loads.
          cyan: 'rgb(var(--c-primary, 67 199 244) / <alpha-value>)',
          purple: '#606DB4',
          orange: '#F2994A',
        },
        surface: {
          white: '#ffffff',
          light: '#f6f8fa',
          cream: '#fafbfc',
        },
        border: {
          DEFAULT: '#e8ecf1',
          light: '#f1f5f9',
        },
        text: {
          primary: '#0d0c2c',
          secondary: '#374151',
          muted: '#4b5563',
        },
        // DFRNT brand palette as used by the Routed Operations home page mock
        // (deliver-different-testing.github.io/routed-ops-home-mock).
        dfrnt: {
          ink: '#0d0c2c',
          'ink-2': '#141233', // sidebar
          cyan: 'rgb(var(--c-primary, 59 199 244) / <alpha-value>)',
          grey: '#f4f2f1',
          line: '#e6e3e1',
          'cyan-text': 'rgb(var(--c-primary-text, 21 144 192) / <alpha-value>)',
          'cyan-20': 'rgb(var(--c-primary-tint, 216 244 253) / <alpha-value>)',
          green: '#13b964',
          orange: '#fe811a',
          red: '#dc3246',
        },
        success: { DEFAULT: '#10b981', bg: '#d1fae5' },
        warning: { DEFAULT: '#f59e0b', bg: '#fef3c7' },
        error: { DEFAULT: '#ef4444', bg: '#fee2e2' },
      },
      fontFamily: {
        sans: ["'Plus Jakarta Sans'", '-apple-system', 'BlinkMacSystemFont', "'Segoe UI'", 'Roboto', 'sans-serif'],
      },
      boxShadow: {
        sm: '0 1px 2px rgba(0, 14, 37, 0.05)',
        md: '0 2px 8px rgba(0, 14, 37, 0.08)',
        lg: '0 4px 12px rgba(0, 14, 37, 0.12)',
        'cyan-glow': '0 4px 12px rgba(67, 199, 244, 0.3)',
      },
    },
  },
  plugins: [forms],
};
