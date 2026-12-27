import { cp, mkdir, rm } from 'node:fs/promises'

const root = new URL('../', import.meta.url)
const dist = new URL('../dist/', import.meta.url)
const files = [
  'index.js', 'index.d.ts', 'exports.js', 'development.js',
  'ColorPicker.js', 'ColorPicker.d.ts',
  'colorMath.js', 'colorMath.d.ts',
  'namedColors.js', 'oklch.js',
  'colorPicker.css', 'styles.d.ts',
]

await rm(dist, { recursive: true, force: true })
await mkdir(dist, { recursive: true })
for (const file of files) await cp(new URL(file, root), new URL(file, dist))
