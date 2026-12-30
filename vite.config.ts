import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Plugin } from 'vite'
import { defineConfig } from 'vitest/config'
import { viteSingleFile } from 'vite-plugin-singlefile'

/** Added to the licences of the packages: earcut's, because Three.js contains a copy and does not mention it, and the game's own. */
const MORE = [['earcut - 3.0.2, part of three (ISC)', './licenses/earcut.txt'], ['Game Sense itself (MIT)', './LICENSE']]
const licences: Plugin = {
  name: 'more-licences', apply: 'build',
  writeBundle: ({ dir }) => { for (const [title, file] of MORE) appendFileSync(join(dir!, 'licenses.txt'), `\n## ${title}\n\n${readFileSync(new URL(file, import.meta.url), 'utf8')}`) },
}

// One self-contained dist/index.html: it opens from disk and needs no server.
export default defineConfig({
  base: './',
  plugins: [viteSingleFile(), licences],
  // licenses.txt: the full licence of every package that is in the page, taken from node_modules at each build.
  build: { target: 'es2022', assetsInlineLimit: 100_000_000, chunkSizeWarningLimit: 4000, license: { fileName: 'licenses.txt' } },
  test: { include: ['tests/**/*.test.ts'], environment: 'node', testTimeout: 30_000 },
})
