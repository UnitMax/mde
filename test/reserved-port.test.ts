import { describe, expect, it, vi } from 'vitest'
import { explainReservedPort, parseReservedPorts, reservedPortMessage } from '../src/main/opencode/service/reserved-port'

const wsl = { kind: 'wsl' as const, distro: 'Ubuntu' }
const url = 'http://127.0.0.1:49374'
const table = [
  '', 'Protocol tcp Port Exclusion Ranges', '', 'Start Port    End Port      ', '----------    --------      ',
  '      5357        5357      ', '     49353       49452      ', '     50000       50059     *', '', '* - Administered port exclusions.', '',
].join('\r\n')

describe('a service port that Windows reserved', () => {
  it('reads the ranges by their numbers, whatever the language of the table', () => {
    const ranges = [{ start: 5357, end: 5357 }, { start: 49353, end: 49452 }, { start: 50000, end: 50059 }]
    expect(parseReservedPorts(table)).toEqual(ranges)
    expect(parseReservedPorts(table.replace('Start Port    End Port', 'Startport    Endport'))).toEqual(ranges)
    expect(parseReservedPorts('100 50\n1 99999\n1 2 3\nnothing')).toEqual([])
  })

  it('names the port, the distro and a command with a port that is free', () => {
    const ranges = parseReservedPorts(table)
    const message = reservedPortMessage(ranges, url, 'Ubuntu', 'opencode')
    expect(message).toContain('Windows has reserved port 49374')
    expect(message).toContain('in a Ubuntu terminal')
    expect(message).toContain('opencode service set port 39124 && opencode service restart')
    expect(reservedPortMessage([...ranges, { start: 39000, end: 39200 }], url, 'Ubuntu', '/home/me/bin/opencode'))
      .toContain('/home/me/bin/opencode service set port 39201 && /home/me/bin/opencode service restart')
    expect(reservedPortMessage(ranges, url, 'Ubuntu', '/home/me/my tools/opencode; x')).toContain(': opencode service set')
    expect(reservedPortMessage(ranges, 'http://127.0.0.1:39124', 'Ubuntu', 'opencode')).toBeUndefined()
  })

  it('asks Windows only about a WSL service, and says nothing when it cannot tell', async () => {
    const read = vi.fn(async () => table)
    expect(await explainReservedPort({ kind: 'native' }, url, 'opencode', read, 'win32')).toBeUndefined()
    expect(await explainReservedPort(wsl, url, 'opencode', read, 'darwin')).toBeUndefined()
    expect(read).not.toHaveBeenCalled()
    expect(await explainReservedPort(wsl, url, 'opencode', read, 'win32')).toContain('49374')
    expect(await explainReservedPort(wsl, url, 'opencode', async () => { throw new Error('no netsh') }, 'win32')).toBeUndefined()
  })
})
