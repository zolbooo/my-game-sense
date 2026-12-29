import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Plugin } from 'vite'
import { defineConfig } from 'vitest/config'
import { viteSingleFile } from 'vite-plugin-singlefile'

/** Three.js contains a copy of earcut and does not mention its licence, so it is added to the others here. */
const earcut: Plugin = {
  name: 'earcut-license', apply: 'build',
  writeBundle: ({ dir }) => appendFileSync(join(dir!, 'licenses.txt'), `\n## earcut - 3.0.2, part of three (ISC)\n\n${readFileSync(new URL('./licenses/earcut.txt', import.meta.url), 'utf8')}`),
}

// One self-contained dist/index.html: it opens from disk and needs no server.
export default defineConfig({
  base: './',
  plugins: [viteSingleFile(), earcut],
  // licenses.txt: the full licence of every package that is in the page, taken from node_modules at each build.
  build: { target: 'es2022', assetsInlineLimit: 100_000_000, chunkSizeWarningLimit: 4000, license: { fileName: 'licenses.txt' } },
  test: { include: ['tests/**/*.test.ts'], environment: 'node', testTimeout: 30_000 },
})
