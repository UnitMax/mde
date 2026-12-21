import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'

const execFileAsync = promisify(execFile)
const require = createRequire(import.meta.url)
const builderRequire = createRequire(require.resolve('app-builder-lib'))
const downloaderPath = builderRequire.resolve('@electron/get/dist/cjs/GotDownloader')
const proxyPath = builderRequire.resolve('@electron/get/dist/cjs/proxy')

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing server address')
  return address.port
}

async function close(server: Server): Promise<void> {
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
}

describe('Electron builder downloader compatibility', () => {
  it.each([false, true])('downloads with NO_PROXY bypass=%s', async (bypass) => {
    const directory = await mkdtemp(join(tmpdir(), 'mde-proxy-test-'))
    const artifact = join(directory, 'artifact')
    const proxyRequests: string[] = []
    let originRequests = 0
    const origin = createServer((_request, response) => {
      originRequests++
      response.end('direct artifact')
    })
    const proxy = createServer((request, response) => {
      proxyRequests.push(request.url ?? '')
      response.end('proxied artifact')
    })
    try {
      const originPort = await listen(origin)
      const proxyPort = await listen(proxy)
      const url = `http://127.0.0.1:${originPort}/artifact.zip`
      const env = { ...process.env }
      for (const key of Object.keys(env)) {
        if (/proxy/i.test(key) || key.startsWith('GLOBAL_AGENT_')) delete env[key]
      }
      await execFileAsync(process.execPath, ['-e', `
        const { initializeProxy } = require(${JSON.stringify(proxyPath)})
        const { GotDownloader } = require(${JSON.stringify(downloaderPath)})
        initializeProxy()
        new GotDownloader().download(process.argv[1], process.argv[2], { quiet: true })
          .catch(error => { console.error(error); process.exitCode = 1 })
      `, url, artifact], {
        env: {
          ...env,
          GLOBAL_AGENT_HTTP_PROXY: `http://127.0.0.1:${proxyPort}`,
          GLOBAL_AGENT_NO_PROXY: bypass ? '127.0.0.1' : '',
          ELECTRON_GET_NO_PROGRESS: '1',
        },
        timeout: 10_000,
      })
      expect(await readFile(artifact, 'utf8')).toBe(bypass ? 'direct artifact' : 'proxied artifact')
      expect(proxyRequests).toEqual(bypass ? [] : [url])
      expect(originRequests).toBe(bypass ? 1 : 0)
    } finally {
      await Promise.all([close(origin), close(proxy)])
      await rm(directory, { recursive: true, force: true })
    }
  }, 15_000)
})

describe('patched plist compatibility with the macOS packaging tools', () => {
  const signRequire = createRequire(builderRequire.resolve('@electron/osx-sign'))
  const universalRequire = createRequire(builderRequire.resolve('@electron/universal'))
  const info = {
    CFBundleIdentifier: 'dev.mde.test',
    CFBundleName: 'Fixture & <friends> é',
    CFBundleDocumentTypes: [{ CFBundleTypeName: 'Folder', LSHandlerRank: 'None' }],
    LSMinimumSystemVersion: '12.0',
    NSHighResolutionCapable: true,
    Count: 3,
    Ratio: 1.5,
  }

  it('round-trips an Info.plist through the builder and every packager copy of plist', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'mde-plist-test-'))
    try {
      const file = join(directory, 'Info.plist')
      const { savePlistFile, parsePlistFile } = builderRequire('app-builder-lib/out/util/plist')
      await savePlistFile(file, info)
      expect(await parsePlistFile(file)).toEqual(info)
      const text = await readFile(file, 'utf8')
      for (const load of [signRequire, universalRequire]) {
        const plist = load('plist')
        expect(plist.parse(text)).toEqual(info)
        expect(plist.build(plist.parse(text))).toBe(text)
      }
      expect(universalRequire('@electron/universal').makeUniversalApp).toBeTypeOf('function')
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('updates entitlements with the signing tool', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'mde-entitlements-test-'))
    let updated: string | undefined
    try {
      const app = join(directory, 'Fixture.app')
      const entitlements = join(directory, 'entitlements.plist')
      const plist = signRequire('plist')
      await mkdir(join(app, 'Contents'), { recursive: true })
      await writeFile(join(app, 'Contents', 'Info.plist'), plist.build(info))
      await writeFile(entitlements, plist.build({ 'com.apple.security.app-sandbox': true }))
      const { preAutoEntitlements } = signRequire('./util-entitlements.js')
      updated = await preAutoEntitlements(
        { app, platform: 'mas' },
        { entitlements },
        { identity: { name: 'Fixture (TEAM123456)' } },
      )
      expect(plist.parse(await readFile(updated!, 'utf8'))).toEqual({
        'com.apple.security.app-sandbox': true,
        'com.apple.application-identifier': 'TEAM123456.dev.mde.test',
        'com.apple.developer.team-identifier': 'TEAM123456',
        'com.apple.security.application-groups': ['TEAM123456.dev.mde.test'],
      })
      expect(plist.parse(await readFile(join(app, 'Contents', 'Info.plist'), 'utf8')))
        .toEqual({ ...info, ElectronTeamID: 'TEAM123456' })
    } finally {
      if (updated) await rm(dirname(updated), { recursive: true, force: true })
      await rm(directory, { recursive: true, force: true })
    }
  })
})

describe('patched parse5 in jsdom', () => {
  it('parses consecutive low surrogates', () => {
    const { JSDOM } = require('jsdom')
    const text = '\udc00\udc00'
    expect(new JSDOM(`<p>${text}</p>`).window.document.querySelector('p')?.textContent).toBe(text)
  })
})
