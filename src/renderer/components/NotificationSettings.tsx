import { useState } from 'react'
import { Play } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { SettingRow, SettingsGroup } from '@/components/settings/settings-ui'
import { SwitchRow } from '@/components/ui/switch'
import {
  ALERT_FLASHES,
  ALERT_SOUND_CHOICES,
  getAlertSettings,
  saveAlertSettings,
  type AlertFlash,
  type AlertSettings,
  type AlertSoundChoice
} from '@/lib/alert-settings'
import { playAlertChoice } from '@/lib/alert-sound'
import { useWorkspace } from '@/store/workspace'
import { ALERT_KINDS, type AlertKind } from '@shared/taskbar-attention'

const KIND_LABELS: Record<AlertKind, { label: string; description: string }> = {
  done: { label: 'Done', description: 'A thread finished its work.' },
  input: { label: 'Needs input', description: 'A thread asks a question or for permission.' },
  failed: { label: 'Failed', description: 'A thread stopped with an error.' }
}

const CHOICE_LABELS: Record<AlertSoundChoice, string> = {
  chime: 'Chime',
  bell: 'Bell',
  pluck: 'Pluck',
  beep: 'System beep',
  off: 'Off'
}

const FLASH_LABELS: Record<AlertFlash, string> = {
  off: 'Off',
  brief: 'A few times',
  'until-focus': 'Until I come back to MDE'
}

function isChoice(value: string): value is AlertSoundChoice {
  return ALERT_SOUND_CHOICES.includes(value as AlertSoundChoice)
}

function isFlash(value: string): value is AlertFlash {
  return ALERT_FLASHES.includes(value as AlertFlash)
}

/** The Settings section for sounds and taskbar attention when a thread is done, needs input or fails. */
export function NotificationSettings(): JSX.Element {
  const [settings, setSettings] = useState<AlertSettings>(() => getAlertSettings())
  const windows = useWorkspace((state) => state.platform?.platform === 'win32')
  const mac = useWorkspace((state) => state.platform?.platform === 'darwin')
  const update = (patch: Partial<AlertSettings>): void => {
    const next = { ...settings, ...patch }
    setSettings(next)
    saveAlertSettings(next)
  }

  return (
    <>
      <SettingsGroup title="In MDE">
        <SwitchRow
          checked={settings.toasts}
          label="Toasts"
          description="Show a small card in the corner of MDE when a thread is done, needs input or fails, when a chat starts in the background, and when an agent uses the MDE MCP. Click one to go there."
          testId="alert-toasts"
          onClick={() => update({ toasts: !settings.toasts })}
        />
        <SwitchRow
          checked={settings.toastDetails}
          label="Details in toasts"
          description="Show the start of a reply, what changed, or why a thread failed, and answer a permission or a short question from its toast. Off, a toast has only its title and what happened."
          keywords="preview reply content buttons allow reject answer permission question compact notification privacy"
          testId="alert-toast-details"
          disabled={!settings.toasts}
          onClick={() => update({ toastDetails: !settings.toastDetails })}
        />
        {(windows || mac) && (
          <SwitchRow
            checked={settings.desktopToasts}
            label="Toasts outside MDE"
            description={`While MDE is in the background or minimized, show its toasts in the corner of the screen, above other windows${mac ? ' and on every desktop (Space)' : ''}. They never take the keyboard; click one to bring MDE forward and go there.`}
            keywords="desktop windows spaces notifications always on top screen corner background minimized popup"
            testId="alert-desktop-toasts"
            disabled={!settings.toasts}
            onClick={() => update({ desktopToasts: !settings.desktopToasts })}
          />
        )}
      </SettingsGroup>

      <SettingsGroup title="Sounds">
        <SwitchRow
          checked={settings.sound}
          label="Sounds"
          description="Play a short sound when a thread changes to one of these states."
          testId="alert-sound"
          onClick={() => update({ sound: !settings.sound })}
        />
        <SettingRow
          title="Volume"
          description="How loud the sounds play."
          keywords="sound loudness"
          control={
            <span className="flex w-56 items-center gap-3">
              <input
                type="range"
                min={0}
                max={100}
                step={5}
                value={Math.round(settings.volume * 100)}
                disabled={!settings.sound}
                aria-label="Volume"
                data-testid="alert-volume"
                aria-valuetext={`${Math.round(settings.volume * 100)}%`}
                onChange={(event) => update({ volume: Number(event.target.value) / 100 })}
                className="min-w-0 flex-1 cursor-pointer accent-accent disabled:opacity-50"
              />
              <span className="w-9 shrink-0 text-right text-[12px] tabular-nums text-fg-subtle">{Math.round(settings.volume * 100)}%</span>
            </span>
          }
        />
        {ALERT_KINDS.map((kind) => (
          <SettingRow
            key={kind}
            title={`${KIND_LABELS[kind].label} sound`}
            description={KIND_LABELS[kind].description}
            keywords="sound chime bell pluck"
            control={
              <span className="flex items-center gap-2">
                <Select
                  value={settings.sounds[kind]}
                  disabled={!settings.sound}
                  onValueChange={(value) => {
                    if (!isChoice(value)) return
                    update({ sounds: { ...settings.sounds, [kind]: value } })
                    // Choosing a sound plays it, as a picker for sounds does.
                    if (value !== 'off') playAlertChoice(kind, value, settings.volume)
                  }}
                >
                  <SelectTrigger className="w-[11.5rem]" data-testid={`alert-sound-${kind}`} aria-label={`${KIND_LABELS[kind].label} sound`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {ALERT_SOUND_CHOICES.map((choice) => (
                      <SelectItem key={choice} value={choice}>
                        {CHOICE_LABELS[choice]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  aria-label={`Play the ${KIND_LABELS[kind].label} sound`}
                  data-testid={`alert-play-${kind}`}
                  disabled={settings.sounds[kind] === 'off'}
                  onClick={() => playAlertChoice(kind, settings.sounds[kind], settings.volume)}
                >
                  <Play className="h-3.5 w-3.5" />
                </Button>
              </span>
            }
          />
        ))}
        <SwitchRow
          checked={settings.onlyWhenAway}
          label="Only when MDE is in the background"
          description="Stay quiet while MDE is the window you are using. A thread you are reading never makes a sound."
          testId="alert-only-away"
          disabled={!settings.sound}
          onClick={() => update({ onlyWhenAway: !settings.onlyWhenAway })}
        />
      </SettingsGroup>

      <SettingsGroup title={mac ? 'Dock and taskbar' : 'Taskbar'}>
        <SettingRow
          title="Flash the taskbar button"
          description="Only while MDE is in the background. “A few times” is the system’s own flashing; the other choice starts it again until you switch to MDE."
          keywords="taskbar flash attention blink"
          control={
            <Select
              value={settings.flash}
              onValueChange={(value) => {
                if (isFlash(value)) update({ flash: value })
              }}
            >
              <SelectTrigger className="w-56" data-testid="alert-flash">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ALERT_FLASHES.map((flash) => (
                  <SelectItem key={flash} value={flash}>
                    {FLASH_LABELS[flash]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />
        {windows && (
          <SwitchRow
            checked={settings.badge}
            label="Taskbar colour and badge"
            description="Colour the taskbar button red for failed, yellow for needs input or green for done, with the number of threads on it, for as long as they are unread or waiting."
            testId="alert-badge"
            onClick={() => update({ badge: !settings.badge })}
          />
        )}
        {mac && (
          <SwitchRow
            checked={settings.badge}
            label="Dock badge"
            description="Show the number of threads that failed, need input or are done on MDE’s Dock icon, for as long as they are unread or waiting."
            testId="alert-badge"
            onClick={() => update({ badge: !settings.badge })}
          />
        )}
      </SettingsGroup>
    </>
  )
}
