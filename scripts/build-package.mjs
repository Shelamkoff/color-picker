import { cp, mkdir, rm } from 'node:fs/promises'
import { resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = new URL('../', import.meta.url)
const staged = process.argv[2] === '--output'
const dist = staged ? pathToFileURL(resolve(process.argv[3]) + sep) : new URL('../dist/', import.meta.url)
const files = [
  'index.js', 'index.d.ts', 'exports.js', 'development.js',
  'ColorPicker.js', 'ColorPicker.d.ts',
  'colorMath.js', 'colorMath.d.ts',
  'namedColors.js', 'oklch.js',
  'colorPicker.css', 'styles.d.ts',
]

// An explicit output must be new. Only the standard dist can be cleared.
if (!staged) await rm(dist, { recursive: true, force: true })
await mkdir(dist)
for (const file of files) await cp(new URL(file, root), new URL(file, dist))
