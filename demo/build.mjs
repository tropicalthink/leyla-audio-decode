// Builds the demo into dist/ (a static site), or serves it while editing:
//   node build.mjs           build once
//   node build.mjs --serve   rebuild on change and serve on http://localhost:8000
import { copyFile, mkdir } from 'node:fs/promises'
import * as esbuild from 'esbuild'

const here = new URL('.', import.meta.url).pathname
const out = here + 'dist/'
await mkdir(out, { recursive: true })
await mkdir(out + 'brand', { recursive: true })
await Promise.all(
  [
    'index.html',
    'style.css',
    'brand/SchibstedGrotesk-Variable-latin.woff2',
    'brand/InstrumentSerif-Regular-latin.woff2',
    'brand/InstrumentSerif-Italic-latin.woff2',
    'brand/OFL.txt',
    'brand/leyla-ar-marigold.svg',
    'brand/leyla-ar-deep-madder.svg',
  ].map((f) => copyFile(here + f, out + f)),
)

const options = {
  entryPoints: ['main.js', 'worker.js', 'worklet.js'].map((f) => here + f),
  outdir: out,
  bundle: true,
  format: 'esm',
  target: ['chrome120', 'firefox121', 'safari17'],
  minify: true,
  sourcemap: true,
  legalComments: 'linked',
  // dist/ is a symlink inside Leyla's own repository; resolve from the link
  // so the package's "browser" field (no Node `module` in a page) applies.
  preserveSymlinks: true,
  logLevel: 'info',
}

if (process.argv.includes('--serve')) {
  const context = await esbuild.context(options)
  await context.watch()
  const { port } = await context.serve({ servedir: out, port: 8000 })
  console.log('http://localhost:' + port + '/')
} else {
  await esbuild.build(options)
}
