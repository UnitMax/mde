import { useEffect, useState, type FormEvent } from 'react'
import { AlertTriangle, Trash2, X } from 'lucide-react'
import { isBrowserLinkClick, normalizeAllowedHost, type BrowserLinkClick } from '@shared/browser'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { SwitchRow } from '@/components/ui/switch'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { mdeBrowserAvailable } from '@/lib/web-links'
import { SettingRow, SettingsGroup, useSettingVisible } from '@/components/settings/settings-ui'
import { useInboxBrowser } from '@/store/inbox-browser'
import { getTerminalSettings, saveTerminalSettings, subscribeTerminalSettings } from '@/terminal/terminal-settings'

const LINK_CLICK_LABELS: Record<BrowserLinkClick, string> = {
  system: 'System browser',
  mde: 'MDE browser, for local and allowed hosts',
}

const WEBRTC_LABEL = 'Allow WebRTC'
const WEBRTC_DESCRIPTION = "For pages that make video or voice calls or connect peer to peer. Most apps don't need it; leave it off unless yours does. Open pages are closed and opened again."

/** Settings → Browser: where clicked links open, and the hosts the MDE browser may open besides local ones. */
export function BrowserSettings(): JSX.Element {
  const [linkClick, setLinkClick] = useState<BrowserLinkClick>(() => getTerminalSettings().linkClick)
  useEffect(() => subscribeTerminalSettings(() => setLinkClick(getTerminalSettings().linkClick)), [])
  const store = useInboxBrowser()
  useEffect(() => useInboxBrowser.getState().init(), [])
  const [host, setHost] = useState('')
  const [cleared, setCleared] = useState(false)
  const [switching, setSwitching] = useState(false)
  const [switchingWebRTC, setSwitchingWebRTC] = useState(false)
  const [webrtcError, setWebRTCError] = useState<string | null>(null)
  // A removal that could not be saved is shown with its host below, so its error is not repeated here.
  const unsavedRemovalError = store.state.unsavedRemovals.some((entry) => store.error?.startsWith(`${entry} is refused now`))
  const typed = host.trim() ? normalizeAllowedHost(host) : null
  const add = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (!typed) return
    if (await store.allowHost(typed)) setHost('')
  }
  const available = mdeBrowserAvailable()
  // The warnings under WebRTC go with its switch when Settings is searched.
  const webrtcShown = useSettingVisible([WEBRTC_LABEL, WEBRTC_DESCRIPTION])
  const linkNote = available && !store.state.enabled ? 'Links open in the system browser while the MDE browser is off.' : available
    ? 'With the MDE browser chosen, links to any other host still open in the system browser. Right-click a link to choose either browser.'
    : 'The MDE browser is part of the Inbox, which is not available here, so links open in the system browser.'
  return (
    <>
      <SettingsGroup title="MDE browser">
        <SwitchRow
          checked={store.state.enabled}
          label="Enable the MDE browser"
          description="Adds the Browser tab to the Inbox sidebar. Turning it off closes its tabs and keeps the allowed hosts and browsing data."
          testId="browser-enabled"
          disabled={!available || !store.loaded || switching}
          onClick={() => {
            setSwitching(true)
            void store.setEnabled(!store.state.enabled).finally(() => setSwitching(false))
          }}
        />
        <SettingRow
          title="Clicking a web link opens it in"
          description={linkNote}
          keywords="link click open system browser external"
          control={
            <Select
              value={linkClick}
              disabled={!available || !store.state.enabled}
              onValueChange={(value) => {
                if (!isBrowserLinkClick(value)) return
                setLinkClick(value)
                saveTerminalSettings({ ...getTerminalSettings(), linkClick: value })
              }}
            >
              <SelectTrigger className="w-64" data-testid="browser-link-click">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(Object.keys(LINK_CLICK_LABELS) as BrowserLinkClick[]).map((value) => (
                  <SelectItem key={value} value={value}>
                    {LINK_CLICK_LABELS[value]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />
      </SettingsGroup>

      <SettingsGroup title="Access">
        <SettingRow
          testId="browser-allowed-hosts"
          title="Allowed hosts"
          description="Hosts besides local ones that the MDE browser may open and load from, on any port. Add only hosts you trust, such as your own staging servers."
          keywords="host domain staging allow list server"
          stacked
        >
          <div className="mt-3 space-y-2">
            {store.state.allowedHosts.length === 0 ? (
              <p className="text-[12px] text-fg-subtle">None. Only local addresses open.</p>
            ) : (
              <ul className="space-y-1">
                {store.state.allowedHosts.map((entry) => (
                  <li key={entry} className="flex items-center gap-2 rounded-md bg-bg px-2 py-1">
                    <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-fg">{entry}</span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      title={`Stop allowing ${entry}`}
                      aria-label={`Remove ${entry}`}
                      data-testid="browser-host-remove"
                      onClick={() => void store.removeHost(entry)}
                    >
                      <X className="h-3.5 w-3.5" />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            {store.state.unsavedRemovals.map((entry) => (
              <div key={entry} data-testid="browser-host-unsaved" className="flex items-start gap-2 px-1 text-[11px] text-warn">
                <AlertTriangle aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span className="min-w-0 flex-1">
                  <span className="font-mono">{entry}</span> is refused now, but that could not be saved, so MDE will allow it
                  again next time.
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  data-testid="browser-host-save-again"
                  onClick={() => void store.removeHost(entry)}
                >
                  Save again
                </Button>
              </div>
            ))}
            <form className="flex items-center gap-2" onSubmit={(event) => void add(event)}>
              <Input
                value={host}
                onChange={(event) => setHost(event.target.value)}
                placeholder="staging.example.internal"
                spellCheck={false}
                aria-label="Host to allow"
                data-testid="browser-host-input"
                className="font-mono"
              />
              <Button type="submit" size="sm" variant="secondary" disabled={!typed} data-testid="browser-host-add">
                Allow
              </Button>
            </form>
            {host.trim() && !typed && <p className="text-[11px] text-danger">Enter a host name or an IP address, without wildcards.</p>}
            {store.error && store.error !== webrtcError && !unsavedRemovalError && <p role="alert" className="text-[11px] text-danger">{store.error}</p>}
          </div>
        </SettingRow>
        <SwitchRow
          checked={store.state.webrtc}
          label={WEBRTC_LABEL}
          description={WEBRTC_DESCRIPTION}
          testId="browser-webrtc"
          disabled={!available || !store.loaded || !store.state.enabled || switchingWebRTC}
          onClick={() => {
            setSwitchingWebRTC(true)
            setWebRTCError(null)
            void store.setWebRTC(!store.state.webrtc).then((done) => {
              if (!done) setWebRTCError(useInboxBrowser.getState().error)
              setSwitchingWebRTC(false)
            })
          }}
        />
        {webrtcShown && (store.state.webrtc || store.state.webrtcUnsaved || (webrtcError && !store.state.webrtcUnsaved)) && (
          <div className="space-y-2 px-4 py-3">
            {store.state.webrtc && (
              <p data-testid="browser-webrtc-warning" className="flex items-start gap-1.5 text-[11px] text-warn">
                <AlertTriangle aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                WebRTC connections don't go through the host list. A page can use them to reach hosts you haven't allowed,
                over TCP or through a TURN relay, and so send data out without asking. Only plain UDP to other hosts is
                stopped. Pages can also use service workers again.
              </p>
            )}
            {store.state.webrtcUnsaved && (
              <div data-testid="browser-webrtc-unsaved" className="flex items-start gap-2 text-[11px] text-warn">
                <AlertTriangle aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span className="flex-1">
                  WebRTC is off, but that could not be saved, so MDE will start with it on next time.
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={switchingWebRTC}
                  data-testid="browser-webrtc-save-again"
                  onClick={() => {
                    setSwitchingWebRTC(true)
                    setWebRTCError(null)
                    void store.setWebRTC(false).then((done) => {
                      if (!done) setWebRTCError(useInboxBrowser.getState().error)
                      setSwitchingWebRTC(false)
                    })
                  }}
                >
                  Save again
                </Button>
              </div>
            )}
            {webrtcError && !store.state.webrtcUnsaved && <p role="alert" className="text-[11px] text-danger">{webrtcError}</p>}
          </div>
        )}
      </SettingsGroup>

      <SettingsGroup title="Data">
        <SettingRow
          title="Browsing data"
          description="Cookies, storage, the cache and the history of the MDE browser, kept apart from MDE itself. Clearing them signs you out of the apps opened in it and forgets the pages opened."
          keywords="clear cookies cache history storage sign out"
          control={
            <Button
              type="button"
              size="sm"
              variant="secondary"
              data-testid="browser-clear-data"
              onClick={() => void store.clearData().then(setCleared)}
            >
              <Trash2 aria-hidden className="h-3.5 w-3.5" />
              {cleared ? 'Cleared' : 'Clear browsing data'}
            </Button>
          }
        />
      </SettingsGroup>
    </>
  )
}
