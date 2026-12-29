import { describe, expect, it, vi } from 'vitest'
import { assertWindowsExecutablePath, createWindowsExecutableResolver } from '../src/main/windows-executable'

const systemRoot = 'D:\\Windows installation'
const wsl = `${systemRoot}\\System32\\wsl.exe`
const powershell = `${systemRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`

function dependencies() {
  return {
    environment: { sYsTeMrOoT: systemRoot, PATH: 'C:\\Projects\\Hostile' },
    canonicalize: vi.fn((path: string) => path),
    readStats: vi.fn((_path: string): { isFile(): boolean } => ({ isFile: () => true })),
  }
}

describe('Windows executable resolution', () => {
  it('pins WSL and PowerShell to an unusual Windows installation without PATH lookup', () => {
    const deps = dependencies()
    const resolver = createWindowsExecutableResolver(deps)

    expect(resolver.wsl()).toEqual({ file: wsl, cwd: `${systemRoot}\\System32` })
    expect(resolver.powershell()).toBe(powershell)
    expect(deps.readStats.mock.calls.flat()).not.toContain('C:\\Projects\\Hostile\\wsl.exe')
  })

  it('takes netsh from the Windows installation too', () => {
    expect(createWindowsExecutableResolver(dependencies()).netsh()).toBe(`${systemRoot}\\System32\\netsh.exe`)
  })

  it('only checks requested executables and caches successful resolutions', () => {
    const deps = dependencies()
    const resolver = createWindowsExecutableResolver(deps)
    expect(deps.canonicalize).not.toHaveBeenCalled()
    resolver.powershell()
    resolver.powershell()
    expect(deps.readStats).toHaveBeenCalledExactlyOnceWith(powershell)
    expect(deps.readStats).not.toHaveBeenCalledWith(wsl)
  })

  it('a missing WSL does not disable PowerShell and is never replaced through PATH', () => {
    const deps = dependencies()
    deps.readStats.mockImplementation((path?: string) => {
      if (path === wsl) throw new Error('ENOENT')
      return { isFile: () => true }
    })
    const resolver = createWindowsExecutableResolver(deps)
    expect(() => resolver.wsl()).toThrow('Windows WSL executable is unavailable')
    expect(resolver.powershell()).toBe(powershell)
    expect(deps.readStats.mock.calls.flat()).not.toContain('C:\\Projects\\Hostile\\wsl.exe')
  })

  it.each([undefined, '', 'Windows', 'D:Windows', '\\Windows', '\\\\server\\Windows', 'D:\\Windows\\..\\Hostile', 'D:\\Windows:stream', 'D:\\Windows\n'])('rejects unsafe SystemRoot %j before filesystem access', (value) => {
    const deps = { ...dependencies(), environment: { SystemRoot: value } }
    const resolver = createWindowsExecutableResolver(deps)
    expect(() => resolver.wsl()).toThrow()
    expect(deps.canonicalize).not.toHaveBeenCalled()
    expect(deps.readStats).not.toHaveBeenCalled()
  })

  it('rejects a system executable redirected outside the Windows tree', () => {
    const deps = dependencies()
    deps.canonicalize.mockImplementation((path) => path === wsl ? 'C:\\Projects\\Hostile\\wsl.exe' : path)
    expect(() => createWindowsExecutableResolver(deps).wsl()).toThrow('outside the Windows installation')
  })

  it('rejects a directory or missing executable without falling back', () => {
    const deps = dependencies()
    deps.readStats.mockReturnValue({ isFile: () => false })
    expect(() => createWindowsExecutableResolver(deps).powershell()).toThrow('Windows PowerShell is unavailable')
    deps.readStats.mockImplementation(() => { throw new Error('ENOENT') })
    expect(() => createWindowsExecutableResolver(deps).powershell()).toThrow('Windows PowerShell is unavailable')
  })

  it('rejects root-relative paths even though win32.isAbsolute accepts them', () => {
    expect(() => assertWindowsExecutablePath('\\System32\\wsl.exe')).toThrow('full Windows drive path')
  })
})
