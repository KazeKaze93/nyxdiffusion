/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        border: 'hsl(var(--border))',
        input: 'hsl(var(--input))',
        ring: 'hsl(var(--ring))',
        background: 'hsl(var(--background))',
        foreground: 'hsl(var(--foreground))',
        canvas: 'hsl(var(--canvas))',
        primary: { DEFAULT: 'hsl(var(--primary))', foreground: 'hsl(var(--primary-foreground))' },
        secondary: { DEFAULT: 'hsl(var(--secondary))', foreground: 'hsl(var(--secondary-foreground))' },
        muted: { DEFAULT: 'hsl(var(--muted))', foreground: 'hsl(var(--muted-foreground))' },
        accent: { DEFAULT: 'hsl(var(--accent))', foreground: 'hsl(var(--accent-foreground))' },
        destructive: { DEFAULT: 'hsl(var(--destructive))', foreground: 'hsl(var(--destructive-foreground))' },
        popover: { DEFAULT: 'hsl(var(--popover))', foreground: 'hsl(var(--popover-foreground))' },
        card: { DEFAULT: 'hsl(var(--card))', foreground: 'hsl(var(--card-foreground))' },
        found: 'hsl(var(--found))',
        chosen: 'hsl(var(--chosen))',
        warning: 'hsl(var(--warning))',
        // One color for each part of a split frame (regions).
        'region-1': 'hsl(var(--region-1) / <alpha-value>)',
        'region-2': 'hsl(var(--region-2) / <alpha-value>)',
        'region-3': 'hsl(var(--region-3) / <alpha-value>)',
        'region-4': 'hsl(var(--region-4) / <alpha-value>)',
        // The color names of the Letter station's editor (sd-comic-lettering), given the
        // colors of NyxxWorks so that the station looks like the rest of the page.
        'cl-bg': 'hsl(var(--background) / <alpha-value>)',
        'cl-surface': 'hsl(var(--card) / <alpha-value>)',
        'cl-raised': 'hsl(var(--secondary) / <alpha-value>)',
        'cl-border': 'hsl(var(--input) / <alpha-value>)',
        'cl-text': 'hsl(var(--foreground) / <alpha-value>)',
        'cl-muted': 'hsl(var(--muted-foreground) / <alpha-value>)',
        'cl-accent': 'hsl(var(--primary) / <alpha-value>)',
        'cl-accent-text': 'hsl(var(--primary-text) / <alpha-value>)',
        'cl-on-accent': 'hsl(var(--primary-foreground) / <alpha-value>)',
        'cl-hand': 'hsl(var(--hand) / <alpha-value>)',
        'cl-warning': 'hsl(var(--warning) / <alpha-value>)',
        'cl-danger': 'hsl(var(--destructive) / <alpha-value>)',
      },
      borderRadius: { lg: 'var(--radius)', md: 'calc(var(--radius) - 2px)', sm: 'calc(var(--radius) - 4px)' },
      fontFamily: { sans: ['Segoe UI', 'Roboto', 'Helvetica Neue', 'Arial', 'Noto Sans', 'sans-serif'] },
    },
  },
  plugins: [],
}
