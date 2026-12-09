import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { ACCENTS } from './stores/preferences'

// WCAG contrast of primary-foreground on primary for every accent preset in both modes.
const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const twTheme = readFileSync(createRequire(import.meta.url).resolve('tailwindcss/theme.css'), 'utf8')

const palette = new Map([...twTheme.matchAll(/(--color-[\w-]+):\s*([^;]+);/g)].map(([, k, v]) => [k, v.trim()]))

function declarations(selector: string): Map<string, string> {
  for (const [, sel, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    // The text before `{` may start with preceding statements (`@import …;`).
    if (sel.split(';').at(-1)?.trim() === selector) {
      return new Map([...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(([, k, v]) => [k, v.trim()]))
    }
  }
  return new Map()
}

/** Linear sRGB channels of a palette colour (hex or oklch), clipped to the sRGB gamut. */
function linearRgb(value: string): number[] {
  const ref = value.match(/^var\((--color-[\w-]+)\)$/)
  const color = ref ? palette.get(ref[1]) : value
  if (!color) throw new Error(`unresolved colour ${value}`)
  const hex = color.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)
  if (hex) {
    const h = hex[1].length === 3 ? [...hex[1]].map((c) => c + c).join('') : hex[1]
    return [0, 2, 4].map((i) => {
      const c = parseInt(h.slice(i, i + 2), 16) / 255
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
    })
  }
  const ok = color.match(/^oklch\(([\d.]+)%\s+([\d.]+)\s+([\d.]+|none)\)$/)
  if (!ok) throw new Error(`unsupported colour ${color}`)
  const [l, c, h] = [Number(ok[1]) / 100, Number(ok[2]), ok[3] === 'none' ? 0 : (Number(ok[3]) * Math.PI) / 180]
  const [a, b] = [c * Math.cos(h), c * Math.sin(h)]
  const lms = [
    l + 0.3963377774 * a + 0.2158037573 * b,
    l - 0.1055613458 * a - 0.0638541728 * b,
    l - 0.0894841775 * a - 1.291485548 * b,
  ].map((x) => x ** 3)
  return [
    4.0767416621 * lms[0] - 3.3077115913 * lms[1] + 0.2309699292 * lms[2],
    -1.2684380046 * lms[0] + 2.6097574011 * lms[1] - 0.3413193965 * lms[2],
    -0.0041960863 * lms[0] - 0.7034186147 * lms[1] + 1.707614701 * lms[2],
  ].map((x) => Math.min(1, Math.max(0, x)))
}

function contrast(fg: string, bg: string): number {
  const lum = (v: string) => {
    const [r, g, b] = linearRgb(v)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const [hi, lo] = [lum(fg), lum(bg)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

function tokens(accent: string, dark: boolean): Map<string, string> {
  const layers = [':root', ...(dark ? ['.dark'] : []), `[data-accent="${accent}"]`]
  if (dark) layers.push(`[data-accent="${accent}"].dark`)
  return new Map(layers.flatMap((sel) => [...declarations(sel)]))
}

describe('accent presets', () => {
  it('exist for every non-neutral accent in both modes', () => {
    for (const accent of ACCENTS.filter((a) => a !== 'neutral')) {
      expect(declarations(`[data-accent="${accent}"]`).get('--primary'), accent).toBeDefined()
      expect(declarations(`[data-accent="${accent}"].dark`).get('--primary'), accent).toBeDefined()
    }
  })

  it.each(ACCENTS.flatMap((accent) => [false, true].map((dark) => [accent, dark ? 'dark' : 'light'] as const)))(
    '%s (%s): primary-foreground on primary >= 4.5:1',
    (accent, mode) => {
      const t = tokens(accent, mode === 'dark')
      const ratio = contrast(t.get('--primary-foreground') ?? '', t.get('--primary') ?? '')
      console.info(`contrast ${accent} ${mode}: ${ratio.toFixed(2)}:1`)
      expect(ratio).toBeGreaterThanOrEqual(4.5)
    },
  )
})
