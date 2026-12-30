import type { Theme } from '../shared/types.ts'

export const DEFAULT_ACCENT = '#f2b33d'
export const COLOURS = [
  { name: 'Marigold', colour: DEFAULT_ACCENT },
  { name: 'Lime', colour: '#c3d94e' },
  { name: 'Sky', colour: '#7cc4f0' },
  { name: 'Violet', colour: '#b9a1f5' },
  { name: 'Rose', colour: '#f293b4' },
]

const HEX = /^#[0-9a-f]{6}$/i
const ORIGINAL = { ground: '#12201c', raised: '#1b2e28' } // As in styles.css.

const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
const toHex = (rgb: number[]) =>
  `#${rgb.map((c) => Math.round(Math.min(1, Math.max(0, c)) * 255).toString(16).padStart(2, '0')).join('')}`
const linear = (hex: string) => channels(hex).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))

const luminance = (hex: string) => {
  const [r, g, b] = linear(hex)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
export const contrast = (a: string, b: string) => {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y)
  return (high + 0.05) / (low + 0.05)
}

/**
 * The accent is used both as text on dark backgrounds and behind dark text, so lightening a dark
 * choice until it stands out keeps both readable. `behind` is the lightest background it's used on.
 */
export function readable(hex: string, behind = ORIGINAL.raised): string {
  let result = hex
  for (let white = 0.05; contrast(result, behind) < 4.5; white += 0.05) {
    result = toHex(channels(hex).map((c) => c + (1 - c) * white))
  }
  return result
}

// OKLCH, because equal lightness there looks equally light whatever the hue. That's what lets one set
// of shades work for every colour. The numbers are from https://bottosson.github.io/posts/oklab/.
function hueAndChroma(hex: string): { hue: number; chroma: number } {
  const [r, g, b] = linear(hex)
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  const x = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s
  const y = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  return { hue: Math.atan2(y, x), chroma: Math.hypot(x, y) }
}
function fromOklch(lightness: number, chroma: number, hue: number): string {
  const [x, y] = [chroma * Math.cos(hue), chroma * Math.sin(hue)]
  const l = (lightness + 0.3963377774 * x + 0.2158037573 * y) ** 3
  const m = (lightness - 0.1055613458 * x - 0.0638541728 * y) ** 3
  const s = (lightness - 0.0894841775 * x - 1.291485548 * y) ** 3
  const rgb = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ]
  return toHex(rgb.map((v) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)))
}

/** Every CSS variable that `theme` changes. */
export function palette({ colour, accent }: Theme): Record<string, string> {
  if (!colour) return { accent: readable(accent ?? DEFAULT_ACCENT) }
  const { hue, chroma } = hueAndChroma(colour)
  const strength = Math.min(1, chroma / 0.1) // A grey choice gives a grey app.
  const shade = (lightness: number, tint: number, turn = 0) =>
    fromOklch(lightness, tint * strength, hue + (turn * Math.PI) / 180)
  const raised = shade(0.285, 0.037)
  return {
    ground: shade(0.225, 0.028),
    raised,
    line: shade(0.385, 0.048),
    text: shade(0.945, 0.018),
    muted: shade(0.77, 0.032),
    // Behind missing covers. Neighbouring hues, so they vary but still belong.
    'tone-0': shade(0.42, 0.06),
    'tone-1': shade(0.42, 0.06, 45),
    'tone-2': shade(0.42, 0.06, -45),
    'tone-3': shade(0.36, 0.05, 90),
    accent: readable(accent ?? colour, raised),
  }
}

const read = (key: string) => {
  try {
    const saved = localStorage.getItem(key)
    if (saved && HEX.test(saved)) return saved
  } catch {} // Storage is blocked.
}
/** This device's copy. The account has the real one, but this is there before the server answers. */
export const savedTheme = (): Theme => ({ colour: read('colour'), accent: read('accent') })

let current: Theme = {}
export const currentTheme = () => current

let applied: string[] = []
export function applyTheme(theme: Theme) {
  current = theme
  const { style } = document.documentElement
  const values = palette(theme)
  for (const name of applied) style.removeProperty(name)
  for (const [name, value] of Object.entries(values)) style.setProperty(`--${name}`, value)
  applied = Object.keys(values).map((name) => `--${name}`)
  const ground = values.ground ?? ORIGINAL.ground
  style.background = ground
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', ground)
}

export function keepTheme(theme: Theme) {
  applyTheme(theme)
  try {
    // index.html uses `ground`, so the app doesn't open in the original colour for a moment.
    for (const [key, value] of Object.entries({ colour: theme.colour, accent: theme.accent, ground: palette(theme).ground })) {
      if (value) localStorage.setItem(key, value)
      else localStorage.removeItem(key)
    }
  } catch {} // It still applies until the page is closed.
}
