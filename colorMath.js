/**
 * Color math utilities — pure functions for color space conversions.
 * No DOM dependencies.
 */

import { NAMED_COLORS } from './namedColors.js'
import { oklchToRgb } from './oklch.js'

/** Available color format names */
export const COLOR_FORMATS = Object.freeze(['HEX', 'RGB', 'HSL'])

const clamp = (value, min, max) => Math.min(max, Math.max(min, value))
const asciiLowercase = (value) => value.replace(/[A-Z]/g, character => character.toLowerCase())

function normalizeHue(value) {
  const hue = value % 360
  if (hue < 0) return (hue + 360) % 360
  return hue === 0 ? 0 : hue
}

function toRgbByte(channel) {
  const value = channel * 255
  const half = Math.floor(value) + 0.5
  // RGB -> HSV -> RGB arithmetic can move an exact half-byte by a few
  // floating-point ulps. Correct only that final quantization boundary;
  // retain the full channel precision everywhere else.
  const roundedValue = Math.abs(value - half) <= 4 * Number.EPSILON * 255 ? half : value
  return Math.round(roundedValue)
}

/**
 * Convert HSV to hex string.
 * @param {number} h - Hue (0-360)
 * @param {number} s - Saturation (0-1)
 * @param {number} v - Value (0-1)
 * @returns {string}
 */
export function hsvToHex(h, s, v) {
  const { r, g, b } = hsvToRgb(h, s, v)
  const hex = (/** @type {number} */ n) => n.toString(16).padStart(2, '0')
  return '#' + hex(r) + hex(g) + hex(b)
}

/**
 * Convert normalized RGB (0-1) to HSV.
 * @param {number} r
 * @param {number} g
 * @param {number} b
 * @returns {{ h: number, s: number, v: number }}
 */
export function rgbToHsv(r, g, b) {
  r = clamp(Number.isFinite(r) ? r : 0, 0, 1)
  g = clamp(Number.isFinite(g) ? g : 0, 0, 1)
  b = clamp(Number.isFinite(b) ? b : 0, 0, 1)
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const d = max - min
  let h = 0
  const s = max === 0 ? 0 : d / max
  const v = max
  if (d !== 0) {
    // Scale the local hue first, before adding a sector's angle. Adding a
    // large offset before multiplication loses precision at RGB byte ties.
    if (max === r) h = normalizeHue(60 * ((g - b) / d))
    else if (max === g) h = 120 + 60 * ((b - r) / d)
    else h = 240 + 60 * ((r - g) / d)

    // Exact 8-bit RGB inputs have rational hue coordinates. Normalizing the
    // channels to floats can move an exact half-degree below its rounding
    // boundary. Recover those ties with integer arithmetic only when each
    // channel is exactly on the byte lattice, not merely close to it.
    const redByte = Math.round(r * 255)
    const greenByte = Math.round(g * 255)
    const blueByte = Math.round(b * 255)
    if (r === redByte / 255 && g === greenByte / 255 && b === blueByte / 255) {
      const chroma = Math.max(redByte, greenByte, blueByte) - Math.min(redByte, greenByte, blueByte)
      const numerator = max === r ? 60 * (greenByte - blueByte)
        : max === g ? 120 * chroma + 60 * (blueByte - redByte)
          : 240 * chroma + 60 * (redByte - greenByte)
      const hue = normalizeHue(numerator / chroma)
      if (hue % 1 === 0.5) h = hue
    }
  }
  return { h, s, v }
}

/**
 * Convert hex string to HSV.
 * @param {string} hex
 * @returns {{ h: number, s: number, v: number }}
 */
export function hexToHsv(hex) {
  const match = typeof hex === 'string' ? hex.trim().match(/^#?([0-9a-f]{6})$/i) : null
  if (!match) throw new TypeError(`Invalid six-digit hex color: ${hex}`)
  const value = match[1]
  return rgbToHsv(
    parseInt(value.slice(0, 2), 16) / 255,
    parseInt(value.slice(2, 4), 16) / 255,
    parseInt(value.slice(4, 6), 16) / 255,
  )
}

/**
 * Convert HSV to RGB (0-255).
 * @param {number} h
 * @param {number} s
 * @param {number} v
 * @returns {{ r: number, g: number, b: number }}
 */
export function hsvToRgb(h, s, v) {
  h = normalizeHue(Number.isFinite(h) ? h : 0)
  s = clamp(Number.isFinite(s) ? s : 0, 0, 1)
  v = clamp(Number.isFinite(v) ? v : 0, 0, 1)
  const c = v * s
  // Interpolate within the selected sector, instead of dividing the full
  // hue and then subtracting its integer part. Keep the existing final
  // byte-rounding tolerance, while avoiding extra intermediate rounding.
  const sector = Math.floor(h / 60)
  const fraction = (h - sector * 60) / 60
  const x = c * (sector % 2 === 0 ? fraction : 1 - fraction)
  const m = v - c
  let r, g, b
  if (h < 60) { r = c; g = x; b = 0 }
  else if (h < 120) { r = x; g = c; b = 0 }
  else if (h < 180) { r = 0; g = c; b = x }
  else if (h < 240) { r = 0; g = x; b = c }
  else if (h < 300) { r = x; g = 0; b = c }
  else { r = c; g = 0; b = x }
  return {
    r: toRgbByte(r + m),
    g: toRgbByte(g + m),
    b: toRgbByte(b + m),
  }
}

/**
 * Convert HSV to HSL.
 * @param {number} h
 * @param {number} s
 * @param {number} v
 * @returns {{ h: number, s: number, l: number }}
 */
export function hsvToHsl(h, s, v) {
  h = normalizeHue(Number.isFinite(h) ? h : 0)
  s = clamp(Number.isFinite(s) ? s : 0, 0, 1)
  v = clamp(Number.isFinite(v) ? v : 0, 0, 1)
  const halfChroma = v * s / 2
  const l = v - halfChroma
  // Near white, subtracting two nearly equal values loses saturation.
  const scale = l <= 0.5 ? l : (1 - v) + halfChroma
  const sl = scale === 0 ? 0 : halfChroma / scale
  // Conversion can move an exact half percent a few float steps below
  // its boundary. Only compensate derived values, never a supplied alpha.
  const tolerance = 2 * Number.EPSILON
  // Above mid-gray, rounding v can move 1 - v by at most half an
  // ulp (EPSILON / 4). Bound the resulting error in the ratio.
  const saturationTolerance = 4 * Number.EPSILON +
    (l > 0.5 ? Math.min(1e-10, Number.EPSILON / (4 * scale)) : 0)
  return { h: Math.round(h), s: roundPercent(sl + saturationTolerance), l: roundPercent(l + tolerance) }
}

/**
 * Format HSVA as a CSS color string in the given format.
 * @param {number} h
 * @param {number} s
 * @param {number} v
 * @param {number} a
 * @param {string} fmt - 'HEX', 'RGB', or 'HSL'
 * @returns {string}
 */
export function formatColor(h, s, v, a, fmt) {
  if (!COLOR_FORMATS.includes(fmt)) throw new TypeError(`Unsupported color format: ${fmt}`)
  a = clamp(Number.isFinite(a) ? a : 1, 0, 1)
  const hasAlpha = a < 1
  if (fmt === 'RGB') {
    const { r, g, b } = hsvToRgb(h, s, v)
    return hasAlpha ? `rgba(${r}, ${g}, ${b}, ${roundAlpha(a)})` : `rgb(${r}, ${g}, ${b})`
  }
  if (fmt === 'HSL') {
    const hsl = hsvToHsl(h, s, v)
    return hasAlpha
      ? `hsla(${hsl.h}, ${hsl.s}%, ${hsl.l}%, ${roundAlpha(a)})`
      : `hsl(${hsl.h}, ${hsl.s}%, ${hsl.l}%)`
  }
  // HEX
  const hex = hsvToHex(h, s, v)
  if (hasAlpha) {
    const aa = Math.round(a * 255).toString(16).padStart(2, '0')
    return hex + aa
  }
  return hex
}

/**
 * Round alpha to 2 decimal places.
 * @param {number} a
 * @returns {number}
 */
export function roundAlpha(a) {
  const alpha = clamp(Number.isFinite(a) ? a : 1, 0, 1)
  return roundPercent(alpha) / 100
}

/** @param {number} value */
function roundPercent(value) {
  const lower = Math.floor(value * 100)
  // Compare in the original scale: 0.145 * 100 falls just below 14.5.
  return value >= (lower + 0.5) / 100 ? lower + 1 : lower
}

// Validate complete CSS number tokens. The decimal alternatives cannot both
// consume a decimal point, avoiding ambiguous runs of digit quantifiers.
const NUMBER_TOKEN = /^[+-]?(?:\d*\.\d+|\d+)(?:e[+-]?\d+)?$/
const HUE_TOKEN = /^([+-]?(?:\d*\.\d+|\d+)(?:e[+-]?\d+)?)(deg|grad|rad|turn)?$/

/** @param {number} code */
function isCssWhitespace(code) {
  return code === 32 || code === 9 || code === 10 || code === 12 || code === 13
}

/** @param {string} value */
function trimCssWhitespace(value) {
  // JavaScript trim() also removes non-CSS spaces such as NBSP. Keep
  // broad trimming at the outer API only, and use CSS whitespace inside
  // functional syntax. Scan only the ends of the token.
  let start = 0
  let end = value.length
  while (start < end && isCssWhitespace(value.charCodeAt(start))) start++
  while (end > start && isCssWhitespace(value.charCodeAt(end - 1))) end--
  return value.slice(start, end)
}

function parseFunction(value) {
  const match = value.match(/^(rgba?|hsla?|oklch)\(([\s\S]*)\)$/)
  if (!match) return null
  const [, name, body] = match
  const legacy = body.includes(',')
  if (legacy) {
    if (name === 'oklch' || body.includes('/')) return null
    const tokens = body.split(',', 5).map(trimCssWhitespace)
    if (tokens.length !== 3 && tokens.length !== 4) return null
    return { name, components: tokens.slice(0, 3), alpha: tokens[3], legacy }
  }
  const parts = body.split('/', 3)
  if (parts.length > 2) return null
  const components = trimCssWhitespace(parts[0]).split(/[\t\n\f\r ]+/, 4)
  if (components.length !== 3) return null
  return { name, components, alpha: parts[1] === undefined ? undefined : trimCssWhitespace(parts[1]), legacy }
}

function parseComponent(token, numberScale, percentScale, allowNone) {
  if (allowNone && token === 'none') return 0
  const percentage = token.endsWith('%')
  const number = percentage ? token.slice(0, -1) : token
  if (!NUMBER_TOKEN.test(number)) return null
  return Number(number) / (percentage ? percentScale : numberScale)
}

function parseAlpha(token, allowNone) {
  return token === undefined ? 1 : parseComponent(token, 1, 100, allowNone)
}

function parseHue(token, allowNone) {
  if (allowNone && token === 'none') return 0
  const match = token.match(HUE_TOKEN)
  if (!match) return null
  const value = Number(match[1])
  if (!Number.isFinite(value)) return null
  const unit = match[2] ?? 'deg'
  const period = unit === 'turn' ? 1 : unit === 'grad' ? 400 : unit === 'rad' ? 2 * Math.PI : 360
  // Reduce in the source unit before converting to degrees so large finite
  // turns/radians cannot overflow during multiplication.
  return normalizeHue((value % period) * (360 / period))
}

function inUnitRange(value) {
  return value !== null && Number.isFinite(value) && value >= 0 && value <= 1
}

function parseRgbFunction(parsed, strict) {
  if (!parsed || (parsed.name !== 'rgb' && parsed.name !== 'rgba')) return null
  const { components, alpha, legacy } = parsed
  // Comma syntax must use either three percentages or three numbers.
  if (legacy && components.some(token => token.endsWith('%') !== components[0].endsWith('%'))) return null
  const [r, g, b] = components.map(token => parseComponent(token, 255, 100, !legacy))
  const a = parseAlpha(alpha, !legacy)
  const values = [r, g, b, a]
  if (values.some(value => value === null) || (strict && !values.every(inUnitRange))) return null
  return { r: clamp(r, 0, 1), g: clamp(g, 0, 1), b: clamp(b, 0, 1), a: clamp(a, 0, 1) }
}

/**
 * Parse rgb/rgba(...) CSS string to hex + alpha.
 * Accepts modern and comma syntax, numeric/percentage channels and alpha.
 * Channels are clamped; malformed input returns opaque white.
 * @param {string} css
 * @returns {{ hex: string, alpha: number }}
 */
export function parseRgbCss(css) {
  if (typeof css !== 'string') return { hex: '#ffffff', alpha: 1 }
  const rgb = parseRgbFunction(parseFunction(asciiLowercase(css.trim())), false)
  if (!rgb) return { hex: '#ffffff', alpha: 1 }
  const hex = '#' + [rgb.r, rgb.g, rgb.b].map(channel => Math.round(channel * 255).toString(16).padStart(2, '0')).join('')
  return { hex, alpha: rgb.a }
}

/**
 * Parse HEX, named colors, RGB(A), HSL(A), or OKLCH to sRGB HSVA.
 * Supports modern space/slash and legacy comma syntax where applicable.
 * Malformed or out-of-range input returns null; modern `none` resolves to zero.
 * OKLCH chroma is nonnegative and unbounded; colors are gamut-mapped to sRGB.
 * Contextual values such as currentColor, var(), and calc() are not resolved.
 * @param {string} str
 * @returns {{ h: number, s: number, v: number, a: number } | null}
 */
export function parseColorInput(str) {
  if (typeof str !== 'string') return null
  str = asciiLowercase(str.trim())

  if (str.startsWith('#')) {
    if (!/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.test(str)) return null
    let hex = str.slice(1)
    if (hex.length <= 4) hex = [...hex].map(digit => digit + digit).join('')
    return { ...hexToHsv(hex.slice(0, 6)), a: hex.length === 8 ? parseInt(hex.slice(6), 16) / 255 : 1 }
  }
  if (str === 'transparent') return { h: 0, s: 0, v: 0, a: 0 }
  if (Object.prototype.hasOwnProperty.call(NAMED_COLORS, str)) return { ...hexToHsv(NAMED_COLORS[str]), a: 1 }

  const parsed = parseFunction(str)
  if (!parsed) return null
  if (parsed.name === 'rgb' || parsed.name === 'rgba') {
    const rgb = parseRgbFunction(parsed, true)
    return rgb ? { ...rgbToHsv(rgb.r, rgb.g, rgb.b), a: rgb.a } : null
  }

  const { name, components, alpha, legacy } = parsed
  const a = parseAlpha(alpha, !legacy)
  if (!inUnitRange(a)) return null
  if (name === 'hsl' || name === 'hsla') {
    if (legacy && (!components[1].endsWith('%') || !components[2].endsWith('%'))) return null
    const h = parseHue(components[0], !legacy)
    const sl = parseComponent(components[1], 100, 100, !legacy)
    const l = parseComponent(components[2], 100, 100, !legacy)
    if (h === null || !inUnitRange(sl) || !inUnitRange(l)) return null
    const halfChroma = sl * Math.min(l, 1 - l)
    const v = l + halfChroma
    const s = v === 0 ? 0 : 2 * halfChroma / v
    return { h, s, v, a }
  }

  const l = parseComponent(components[0], 1, 100, true)
  const c = parseComponent(components[1], 1, 250, true)
  const h = parseHue(components[2], true)
  if (!inUnitRange(l) || c === null || !Number.isFinite(c) || c < 0 || h === null) return null
  const rgb = oklchToRgb(l, c, h)
  return { ...rgbToHsv(rgb.r, rgb.g, rgb.b), a }
}
