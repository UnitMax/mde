import type { IpcMainEvent } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TOAST_SETTINGS_LOAD } from '../src/shared/desktop-toasts'
import { THEME_SETTING, WINDOW_SETTINGS, WINDOW_SETTINGS_LOAD } from '../src/shared/window-settings'
import { memoryDatabase, refuseWrites } from './helpers/database'
import { trustedIpcSender } from './helpers/ipc-sender'

const electron = vi.hoisted(() => ({ listeners: new Map<string, (event: unknown) => void>() }))
vi.mock('electron', () => ({ ipcMain: { on: (channel: string, listener: (event: unknown) => void) => electron.listeners.set(channel, listener) } }))

import { registerWindowSettingsLoad, WindowSettingsStore } from '../src/main/window-settings'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.resetModules()
})

describe('the settings of the window in the database', () => {
  it('keeps each by itself, takes one back, and leaves out names it does not know', () => {
    const db = memoryDatabase()
    const settings = new WindowSettingsStore(db)
    expect(settings.all()).toEqual({})
    settings.save('mde.inbox-previews', 'on')
    settings.save('mde.inbox-previews', 'off')
    settings.save('mde.inbox-sidebar-width', '300')
    settings.save('mde.inbox-sidebar-width', null)
    db.run('INSERT INTO window_setting VALUES (?, ?)', 'mde.from-a-later-version', 'x')
    expect(settings.all()).toEqual({ 'mde.inbox-previews': 'off' })
    expect(settings.get('mde.inbox-previews')).toBe('off')
    expect(settings.get('mde.voice')).toBeNull()
  })

  it('does not fail the window when one cannot be saved', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const db = memoryDatabase()
    refuseWrites(db)
    expect(() => new WindowSettingsStore(db).save('mde.inbox-previews', 'on')).not.toThrow()
    expect(warn).toHaveBeenCalledOnce()
  })

  it('answers each window its own question, and anyone else with nothing instead of leaving them waiting', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const settings = new WindowSettingsStore(memoryDatabase())
    settings.save(THEME_SETTING, '{"theme":"nord"}')
    settings.save('mde.shortcuts', '{}')
    const main = trustedIpcSender()
    const toasts = trustedIpcSender('app://mde/toasts.html')
    registerWindowSettingsLoad(settings, main.security, toasts.security)
    const ask = (channel: string, from: { event: unknown }): unknown => {
      const event = { ...(from.event as object), returnValue: undefined } as unknown as IpcMainEvent
      electron.listeners.get(channel)!(event)
      return event.returnValue
    }
    expect(ask(WINDOW_SETTINGS_LOAD, main)).toEqual({ [THEME_SETTING]: '{"theme":"nord"}', 'mde.shortcuts': '{}' })
    expect(ask(TOAST_SETTINGS_LOAD, toasts)).toBe('{"theme":"nord"}')
    expect(warn).not.toHaveBeenCalled()
    expect(ask(WINDOW_SETTINGS_LOAD, toasts)).toBeNull()
    expect(ask(TOAST_SETTINGS_LOAD, main)).toBeNull()
    expect(ask(WINDOW_SETTINGS_LOAD, trustedIpcSender('https://example.test/'))).toBeNull()
  })

  it('has every name once', () => {
    expect(new Set(WINDOW_SETTINGS).size).toBe(WINDOW_SETTINGS.length)
  })
})

describe('the settings in the page', () => {
  async function page(initial: Record<string, string>, save = vi.fn(async () => undefined)) {
    vi.stubGlobal('window', { api: { windowSettings: { initial, save } } })
    const { windowSettings } = await import('../src/renderer/lib/window-settings')
    return { windowSettings, save }
  }

  it('come from the preload and are read back at once, and only a change is sent', async () => {
    const { windowSettings, save } = await page({ 'mde.inbox-previews': 'on' })
    expect(windowSettings.getItem('mde.inbox-previews')).toBe('on')
    expect(windowSettings.getItem('mde.voice')).toBeNull()
    windowSettings.setItem('mde.inbox-previews', 'on')
    windowSettings.removeItem('mde.voice')
    expect(save).not.toHaveBeenCalled()
    windowSettings.setItem('mde.inbox-previews', 'off')
    expect(windowSettings.getItem('mde.inbox-previews')).toBe('off')
    windowSettings.removeItem('mde.inbox-previews')
    expect(windowSettings.getItem('mde.inbox-previews')).toBeNull()
    expect(save.mock.calls).toEqual([['mde.inbox-previews', 'off'], ['mde.inbox-previews', null]])
  })

  it('keep a change for the session when it cannot be sent', async () => {
    const { windowSettings } = await page({}, vi.fn(async () => { throw new Error('gone') }))
    windowSettings.setItem('mde.inbox-previews', 'on')
    await Promise.resolve()
    expect(windowSettings.getItem('mde.inbox-previews')).toBe('on')
  })
})
