import { useEffect, useState } from 'react'
import { SettingRow, SettingsGroup } from '@/components/settings/settings-ui'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { useInboxTerminal } from '@/store/inbox-terminal'
import { useWorkspace } from '@/store/workspace'

const DEFAULT_DISTRO = '@default'

/** The Inbox sidebar's WSL choice in the main Settings dialog's Terminal section. */
export function InboxTerminalSettings(): JSX.Element {
  const savedDistro = useInboxTerminal((state) => state.distro)
  const configuring = useInboxTerminal((state) => state.configuring)
  const error = useInboxTerminal((state) => state.error)
  const configureDistro = useInboxTerminal((state) => state.configureDistro)
  const distros = useWorkspace((state) => state.distros)
  const refreshDistros = useWorkspace((state) => state.refreshDistros)
  const [distro, setDistro] = useState(savedDistro ?? DEFAULT_DISTRO)
  const [loadError, setLoadError] = useState<string | null>(null)
  const unavailable = distro !== DEFAULT_DISTRO && !distros.some((item) => item.name === distro)

  useEffect(() => {
    let cancelled = false
    void refreshDistros().catch((error: unknown) => {
      if (!cancelled) setLoadError(ipcErrorMessage(error, 'Could not list WSL distributions.'))
    })
    return () => { cancelled = true }
  }, [refreshDistros])

  return (
    <SettingsGroup title="Inbox sidebar terminal">
      <form
        data-testid="inbox-terminal-settings"
        onSubmit={(event) => {
          event.preventDefault()
          void configureDistro(distro === DEFAULT_DISTRO ? null : distro)
        }}
      >
        <SettingRow
          title="WSL distribution"
          description="The distribution the Inbox sidebar terminal runs in. Changing it restarts all sidebar terminal panes in that distribution’s home directory."
          keywords="wsl distro distribution inbox sidebar terminal shell linux"
          control={
            <span className="flex items-center gap-2">
              <Select value={distro} onValueChange={setDistro} disabled={configuring}>
                <SelectTrigger id="inbox-terminal-distro" className="w-56" data-testid="inbox-terminal-distro" aria-label="WSL distribution">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={DEFAULT_DISTRO}>Default WSL distribution</SelectItem>
                  {unavailable && <SelectItem value={distro} disabled>{distro} (unavailable)</SelectItem>}
                  {distros.map((item) => <SelectItem key={item.name} value={item.name}>{item.name}</SelectItem>)}
                </SelectContent>
              </Select>
              <Button type="submit" variant="secondary" size="sm" disabled={configuring || unavailable}>
                {configuring ? 'Applying…' : 'Apply'}
              </Button>
            </span>
          }
        >
          {(loadError || error) && <p role="alert" className="mt-1 text-xs text-danger">{loadError || error}</p>}
        </SettingRow>
      </form>
    </SettingsGroup>
  )
}
