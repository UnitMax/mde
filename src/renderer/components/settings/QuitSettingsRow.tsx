import { useEffect, useState } from 'react'
import { isQuitOpenCode, QUIT_OPENCODE_CHOICES, type QuitOpenCode } from '@shared/quit'
import { SettingRow } from '@/components/settings/settings-ui'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ipcErrorMessage } from '@/lib/ipc-error'

const LABELS: Record<QuitOpenCode, string> = {
  ask: 'Ask every time',
  keep: 'Keep OpenCode running',
  quit: 'Quit OpenCode too',
}

/** Settings → OpenCode, on macOS: the choice the quit dialog's "Don't ask again" saves. */
export function QuitSettingsRow(): JSX.Element {
  const [choice, setChoice] = useState<QuitOpenCode | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let current = true
    window.api.quit.settings().then(
      (settings) => { if (current) setChoice(settings.openCode) },
      (failure) => { if (current) setError(ipcErrorMessage(failure, 'MDE could not read this setting.')) },
    )
    return () => { current = false }
  }, [])

  const change = async (openCode: QuitOpenCode): Promise<void> => {
    setError(null)
    try {
      setChoice((await window.api.quit.save({ openCode })).openCode)
    } catch (failure) {
      setError(ipcErrorMessage(failure, 'MDE could not save this setting.'))
    }
  }

  return (
    <SettingRow
      title="When quitting MDE"
      description="OpenCode can keep running so agents continue in the background; macOS then shows MDE as running in the background. Quitting it stops all agents, including those in other terminals."
      keywords="quit close exit opencode service background stop agents ask dialog dock indicator"
      testId="quit-opencode"
      control={
        <Select value={choice ?? ''} disabled={choice === null} onValueChange={(value) => { if (isQuitOpenCode(value)) void change(value) }}>
          <SelectTrigger className="w-56" data-testid="quit-opencode-choice" aria-label="When quitting MDE">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {QUIT_OPENCODE_CHOICES.map((item) => <SelectItem key={item} value={item}>{LABELS[item]}</SelectItem>)}
          </SelectContent>
        </Select>
      }
    >
      {error && <p className="mt-1 text-[12px] text-danger" data-testid="quit-opencode-error">{error}</p>}
    </SettingRow>
  )
}
