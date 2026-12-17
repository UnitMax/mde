import { createReadStream, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)

describe('patched packaging glob compatibility', () => {
  it('preserves the builder matcher and universal merger named API', () => {
    const builder = createRequire(require.resolve('app-builder-lib'))
    const universal = createRequire(builder.resolve('@electron/universal'))
    const { FileMatcher } = require('app-builder-lib/out/fileMatcher')
    const matcher = new FileMatcher('/fixture/from', '/fixture/to', (value: string) => value, ['**/*.js'])
    const patterns: { match(path: string): boolean }[] = []
    matcher.computeParsedPatterns(patterns)
    expect(patterns.some((pattern) => pattern.match('out/main.js'))).toBe(true)
    expect(patterns.some((pattern) => pattern.match('out/secret.txt'))).toBe(false)
    expect(universal('minimatch').minimatch('Contents/Resources/app.asar', '**/*.asar')).toBe(true)
    expect(builder('minimatch/package.json').version).toBe('11.0.12')
    expect(universal('minimatch/package.json').version).toBe('11.0.12')
  })

  it('packages and reads files with the builder and universal archive APIs', async () => {
    const builder = createRequire(require.resolve('app-builder-lib'))
    const universal = createRequire(builder.resolve('@electron/universal'))
    const dir = mkdtempSync(join(tmpdir(), 'mde-archive-'))
    try {
      const source = join(dir, 'source')
      const archive = join(dir, 'app.asar')
      mkdirSync(source)
      writeFileSync(join(source, 'index.js'), 'fixture')
      const asar = builder('@electron/asar')
      expect(asar.createPackageFromStreams).toBeTypeOf('function')
      await asar.createPackage(source, archive)
      expect(universal('@electron/asar').extractFile(archive, 'index.js').toString()).toBe('fixture')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('round-trips an archive through the builder and native rebuild tar APIs', async () => {
    const builder = createRequire(require.resolve('app-builder-lib'))
    const rebuild = createRequire(require.resolve('@electron/rebuild'))
    const gyp = createRequire(rebuild.resolve('node-gyp'))
    const dir = mkdtempSync(join(tmpdir(), 'mde-tar-'))
    try {
      const file = join(dir, 'test.tar.gz')
      const cwd = join(dir, 'unpacked')
      mkdirSync(cwd)
      writeFileSync(join(dir, 'fixture.txt'), 'fixture')
      await builder('tar').create({ cwd: dir, file, gzip: true }, ['fixture.txt'])
      // Header downloads use streaming extraction on a cold CI runner.
      expect(gyp('node-gyp/package.json').version).toBe('13.2.0')
      await gyp('tar').extract({ cwd, input: createReadStream(file) })
      expect(readFileSync(join(cwd, 'fixture.txt'), 'utf8')).toBe('fixture')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
