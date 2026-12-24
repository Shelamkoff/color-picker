import test from 'node:test'
import assert from 'node:assert/strict'
import { parseColorInput } from '../exports.js'

test('vivid OKLCH colors keep their alpha and wrap identically over a complete hue sweep', () => {
  for (const lightness of [25, 50, 75]) {
    for (let hue = 0; hue < 360; hue++) {
      const color = parseColorInput(`oklch(${lightness}% 0.4 ${hue}deg / 35%)`)
      assert.equal(color.a, 0.35)
      assert.ok(color.h >= 0 && color.h < 360)
      assert.ok(color.s >= 0 && color.s <= 1)
      assert.ok(color.v >= 0 && color.v <= 1)
      const wrapped = parseColorInput(`oklch(${lightness}% 100% ${hue - 360} / .35)`)
      assert.deepEqual(color, wrapped, `hue ${hue}, lightness ${lightness}%`)
    }
  }
})
