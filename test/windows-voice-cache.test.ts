import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'

const { cachedWindowsVoice } = require('../scripts/build-voice.cjs') as {
  cachedWindowsVoice(options: {
    source: string
    build: string
    destination: string
    mode: string
    executable: string
    env: NodeJS.ProcessEnv
  }, compile: () => void): void
}

it('restores only intact voice helpers built from the same sources and configuration', () => {
  const root = mkdtempSync(join(tmpdir(), 'voice-cache-'))
  try {
    const source = join(root, 'source')
    const destination = join(root, 'installed')
    const build = join(root, 'build')
    const executable = join(root, 'cmake.exe')
    const output = join(destination, 'voice.exe')
    const options = { source, destination, build, executable, mode: 'cpu', env: { CL: '' } }
    mkdirSync(source)
    mkdirSync(build)
    writeFileSync(executable, '')
    writeFileSync(join(source, 'main.cpp'), 'one')
    const compile = vi.fn(() => {
      mkdirSync(destination, { recursive: true })
      writeFileSync(output, readFileSync(join(source, 'main.cpp')))
    })
    const run = () => cachedWindowsVoice(options, compile)
    run()
    rmSync(destination, { recursive: true })
    run()
    expect(compile).toHaveBeenCalledTimes(1)
    expect(readFileSync(output, 'utf8')).toBe('one')

    writeFileSync(join(source, 'main.cpp'), 'two')
    run()
    expect(readFileSync(output, 'utf8')).toBe('two')
    writeFileSync(join(source, 'CMakeLists.txt'), 'new pin')
    run()
    writeFileSync(join(build, 'local-voice.exe'), 'damaged')
    run()
    expect(compile).toHaveBeenCalledTimes(4)

    options.env.CL = '/O2'
    compile.mockImplementationOnce(() => { throw new Error('failed') })
    expect(run).toThrow('failed')
    run()
    expect(compile).toHaveBeenCalledTimes(6)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
