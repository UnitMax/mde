import { useEffect, useRef, useState, type ReactNode } from 'react'
import { VoiceSettings } from '@/voice/VoiceSettings'
import { Mic, Bell, Bot, Box, Database, Globe, Inbox, Info, Keyboard, Palette, Plug, Search, SquareTerminal, X } from 'lucide-react'
import { MdeMcpSettings } from '@/components/inbox/MdeMcpSettings'
import { StoredDataFolderButton, StoredDataSettings } from '@/components/settings/StoredDataSettings'
import { ToolReviewerSettings } from '@/components/inbox/ToolReviewerSettings'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { AboutSettingsPanel } from '@/components/AboutSettingsPanel'
import { BrowserSettings } from '@/components/BrowserSettings'
import { SandboxSettingsPanel } from '@/components/inbox/SandboxSettings'
import { KeyboardShortcutsSettings, ResetShortcuts, ShortcutNotice } from '@/components/KeyboardShortcutsSettings'
import { QuitSettingsRow } from '@/components/settings/QuitSettingsRow'
import { NotificationSettings } from '@/components/NotificationSettings'
import { InboxTerminalSettings } from '@/components/inbox/InboxTerminalSettings'
import { ThemePicker } from '@/components/settings/ThemePicker'
import { StepTransitionPicker } from '@/components/settings/StepTransitionPicker'
import { WorkStylePicker } from '@/components/settings/WorkStylePicker'
import { SettingRow, SettingsBlock, SettingsGroup, SettingsPage, SettingsQueryContext } from '@/components/settings/settings-ui'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { SwitchRow } from '@/components/ui/switch'
import { cn } from '@/lib/utils'
import { useInboxChanges } from '@/store/inbox-changes'
import { useInboxView } from '@/store/inbox-view'
import { isShortcut } from '@/store/shortcuts'
import { useShortcutEditor } from '@/store/shortcut-editor'
import { useWorkspace, type SettingsSection } from '@/store/workspace'
import { isOsc52Policy, OSC52_POLICIES, type Osc52Policy } from '@/terminal/osc52'
import {
  getTerminalSettings,
  listTerminalFonts,
  subscribeTerminalSettings,
  TERMINAL_LINE_HEIGHTS,
  TERMINAL_FONT_SIZES,
  type TerminalSettings
} from '@/terminal/terminal-settings'
import { applySettings } from '@/lib/apply-settings'

const OSC52_POLICY_LABELS: Record<Osc52Policy, string> = {
  notify: 'Allow and notify me',
  ask: 'Ask the first time in each terminal',
  never: 'Never allow'
}

interface SectionInfo {
  id: SettingsSection
  label: string
  Icon: typeof Palette
}

/** The sections in the order of the sidebar, in its groups; About sits apart at the bottom. */
const SECTION_GROUPS: Array<{ label: string; sections: SectionInfo[] }> = [
  {
    label: 'General',
    sections: [
      { id: 'appearance', label: 'Appearance', Icon: Palette },
      { id: 'notifications', label: 'Notifications', Icon: Bell },
      { id: 'voice', label: 'Voice', Icon: Mic },
      { id: 'shortcuts', label: 'Keyboard shortcuts', Icon: Keyboard },
      { id: 'stored-data', label: 'Stored data', Icon: Database },
    ],
  },
  {
    label: 'Workspace',
    sections: [
      { id: 'inbox', label: 'Inbox', Icon: Inbox },
      { id: 'terminal', label: 'Terminal', Icon: SquareTerminal },
      { id: 'browser', label: 'Browser', Icon: Globe },
    ],
  },
  {
    label: 'Agents',
    sections: [
      { id: 'opencode', label: 'OpenCode', Icon: Bot },
      { id: 'mcp', label: 'MDE MCP', Icon: Plug },
      { id: 'sandboxes', label: 'Sandboxes', Icon: Box },
    ],
  },
]
const ABOUT: SectionInfo = { id: 'about', label: 'About MDE', Icon: Info }

/** The sections that only make sense where the Inbox's OpenCode runs: macOS, and Windows through WSL. */
const OPENCODE_SECTIONS: readonly SettingsSection[] = ['opencode', 'mcp']

/** How long a setting that was asked for by name is marked; as long as its animation in index.css. */
const SETTING_MARK_MS = 1800

/** Why the OpenCode command cannot be used, or null. */
function openCodeExecutableError(value: string): string | null {
  const executable = value.trim()
  if (!executable) return 'Enter an executable name.'
  if (/[\u0000-\u001f\u007f]/.test(executable)) return 'The executable contains a control character.'
  return null
}

/** A select of a settings row: one width for all of them, so the controls line up down a card. */
function RowSelect({ value, onChange, children, testId }: { value: string; onChange: (value: string) => void; children: ReactNode; testId?: string }): JSX.Element {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className="w-56" data-testid={testId}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>{children}</SelectContent>
    </Select>
  )
}

/**
 * The single application Settings dialog, opened through the workspace store from anywhere. A sidebar of sections in
 * three groups with a search above them; each section is a page of cards. Searching shows the matching settings of
 * every page at once, still editable where they are.
 */
export function SettingsDialog(): JSX.Element {
  const open = useWorkspace((state) => state.settingsDialog.open)
  const requestedSection = useWorkspace((state) => state.settingsDialog.section)
  const requestedSetting = useWorkspace((state) => state.settingsDialog.setting)
  const openSettings = useWorkspace((state) => state.openSettings)
  const closeSettings = useWorkspace((state) => state.closeSettings)
  const openOpenCodeConfig = useWorkspace((state) => state.openOpenCodeConfig)
  const setOpen = (value: boolean): void => {
    if (value) openSettings()
    else closeSettings()
  }
  const [activeSection, setActiveSection] = useState<SettingsSection>('appearance')
  const [search, setSearch] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const sectionButtonRefs = useRef<Map<SettingsSection, HTMLButtonElement | null>>(new Map())
  const [settings, setSettings] = useState<TerminalSettings>(() => getTerminalSettings())
  const [availableFonts] = useState(() => listTerminalFonts())
  // The theme can be changed from Go anywhere too.
  useEffect(() => subscribeTerminalSettings(() => {
    const { theme } = getTerminalSettings()
    setSettings((current) => (current.theme === theme ? current : { ...current, theme }))
  }), [])
  const executableError = openCodeExecutableError(settings.openCodeExecutable)
  const platform = useWorkspace((state) => state.platform)
  // OpenCode, and so its settings, is only used on macOS and (inside WSL) on Windows.
  const openCodeAvailable = platform?.platform === 'darwin' || platform?.platform === 'win32'
  const groups = SECTION_GROUPS.map((group) => ({
    ...group,
    sections: group.sections.filter((section) => openCodeAvailable || !OPENCODE_SECTIONS.includes(section.id)),
  }))
  const sections = [...groups.flatMap((group) => group.sections), ABOUT]
  const sidebarChanges = useInboxChanges((state) => state.sidebarChanges)
  const setSidebarChanges = useInboxChanges((state) => state.setSidebarChanges)
  const inboxView = useInboxView()

  useEffect(() => {
    if (!open) return
    setActiveSection(requestedSection)
    setSearch('')
  }, [open, requestedSection])
  // A section that is not offered here (OpenCode's where OpenCode is not used) leaves the first one shown.
  const shownSection = sections.some((section) => section.id === activeSection) ? activeSection : 'appearance'
  const query = search.trim().toLowerCase()
  const searching = query !== ''
  // A setting that was asked for by name is brought into view and marked for a moment.
  useEffect(() => {
    if (!open || requestedSetting === undefined || shownSection !== requestedSection) return
    const panel = panelRef.current
    if (!panel) return
    let row: HTMLElement | undefined
    const mark = (): void => {
      row = Array.from(panel.querySelectorAll<HTMLElement>('[data-setting]')).find((element) => element.dataset.setting === requestedSetting)
      if (!row) return
      late.disconnect()
      row.scrollIntoView({ block: 'center' })
      row.dataset.settingAsked = ''
    }
    // Some pages read their data first, so the row can come a little later.
    const late = new MutationObserver(mark)
    late.observe(panel, { childList: true, subtree: true })
    mark()
    const timer = window.setTimeout(() => {
      late.disconnect()
      if (row) delete row.dataset.settingAsked
    }, SETTING_MARK_MS)
    return () => {
      window.clearTimeout(timer)
      late.disconnect()
      if (row) delete row.dataset.settingAsked
    }
  }, [open, requestedSection, requestedSetting, shownSection])

  const selectSection = (section: SettingsSection): void => {
    setActiveSection(section)
    setSearch('')
    panelRef.current?.scrollTo({ top: 0 })
  }

  const moveSection = (currentIndex: number, delta: number): void => {
    const next = sections[(currentIndex + delta + sections.length) % sections.length]
    if (!next) return
    selectSection(next.id)
    sectionButtonRefs.current.get(next.id)?.focus()
  }

  const handleSectionKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number): void => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
      event.preventDefault()
      moveSection(index, 1)
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
      event.preventDefault()
      moveSection(index, -1)
    } else if (event.key === 'Home') {
      event.preventDefault()
      moveSection(0, 0)
    } else if (event.key === 'End') {
      event.preventDefault()
      moveSection(sections.length - 1, 0)
    }
  }

  const updateSettings = (patch: Partial<TerminalSettings>): void => {
    const next = { ...settings, ...patch }
    setSettings(next)
    applySettings(next, patch.theme !== undefined)
  }

  const fontItems = availableFonts.map((font) => (
    <SelectItem key={font.family} value={font.family}>{font.label}</SelectItem>
  ))

  const pages: Record<SettingsSection, () => JSX.Element> = {
    appearance: () => (
      <SettingsPage title="Appearance" description="How MDE looks. Changes apply at once." searching={searching} icon={<Palette aria-hidden className="h-3.5 w-3.5" />}>
        <SettingsGroup title="Theme">
          <SettingsBlock title="Application theme" keywords="theme light dark colours colors mode neutral classic vs code cloud github solarized catppuccin gruvbox steel blue nord violet dracula tokyo night one slate ember frost moss meadow blossom green pink purple high contrast">
            <div className="p-4"><ThemePicker value={settings.theme} onChange={(theme) => updateSettings({ theme })} /></div>
          </SettingsBlock>
        </SettingsGroup>
        <SettingsGroup title="Window">
          <SwitchRow
            checked={settings.terminalCards}
            label="Card terminals"
            description="Show each terminal as a rounded card with space around it, and highlight the active one. Applies to every terminal layout, including the Inbox sidebar."
            testId="terminal-cards"
            onClick={() => updateSettings({ terminalCards: !settings.terminalCards })}
          />
          {platform?.isWindows && (
            <SwitchRow
              checked={settings.wslResourceMeter}
              label="WSL resource meter"
              description="Show the CPU and memory use of WSL under the thread list. Click it for each processor and a graph. While it is shown, WSL does not shut down for being idle."
              testId="wsl-resource-meter-setting"
              onClick={() => updateSettings({ wslResourceMeter: !settings.wslResourceMeter })}
            />
          )}
          <SettingRow title="Code font" description="The font of code previews and file views." keywords="code preview font family monospace" control={
            <RowSelect value={settings.codeFamily} onChange={(codeFamily) => updateSettings({ codeFamily })} testId="code-font-family">{fontItems}</RowSelect>
          } />
        </SettingsGroup>
      </SettingsPage>
    ),
    voice: () => <VoiceSettings searching={searching} />,
    notifications: () => (
      <SettingsPage
        title="Notifications"
        description="How MDE tells you that an Inbox thread is done, needs input or has failed. Nothing is sent anywhere: the toasts and sounds are made by MDE itself and the taskbar changes are drawn by your system."
        searching={searching}
        icon={<Bell aria-hidden className="h-3.5 w-3.5" />}
      >
        <NotificationSettings />
      </SettingsPage>
    ),
    shortcuts: () => (
      <SettingsPage
        title="Keyboard shortcuts"
        description={`Click a shortcut, then press the new keys.${platform?.platform === 'darwin' ? ' For an F-key, hold Fn unless your Mac uses them as standard function keys.' : ''}`}
        searching={searching}
        icon={<Keyboard aria-hidden className="h-3.5 w-3.5" />}
        action={<ResetShortcuts />}
      >
        <KeyboardShortcutsSettings escapeExitsFullscreen={settings.escapeExitsFullscreen} />
      </SettingsPage>
    ),
    'stored-data': () => (
      <SettingsPage
        title="Stored data"
        description="What is kept on this computer, and how to remove it."
        searching={searching}
        icon={<Database aria-hidden className="h-3.5 w-3.5" />}
        action={<StoredDataFolderButton />}
      >
        <StoredDataSettings onSection={selectSection} />
      </SettingsPage>
    ),
    inbox: () => (
      <SettingsPage title="Inbox" description="The thread list and the message box. The … menu in the Inbox's toolbar has the same switches." searching={searching} icon={<Inbox aria-hidden className="h-3.5 w-3.5" />}>
        <SettingsGroup title="Thread list">
          <SwitchRow
            checked={inboxView.workingGroup}
            label="Working section"
            description="Threads at work, or waiting for your answer, in a group above the others. They return to the list when they finish."
            keywords="running active busy group sort order threads top"
            testId="settings-inbox-working"
            onClick={() => inboxView.setWorkingGroup(!inboxView.workingGroup)}
          />
          <SwitchRow
            checked={inboxView.previews}
            label="Preview line"
            description="The start of the last reply under each thread of the last week and each pinned one."
            keywords="last message reply snippet two lines thread row"
            testId="settings-inbox-previews"
            onClick={() => inboxView.setPreviews(!inboxView.previews)}
          />
          <SwitchRow
            checked={sidebarChanges}
            label="Git changes"
            description="Each thread’s uncommitted changes, with the files on hover. Reads Git for the threads in view."
            testId="settings-inbox-changes"
            onClick={() => setSidebarChanges(!sidebarChanges)}
          />
        </SettingsGroup>
        <SettingsGroup title="Replies">
          <SwitchRow
            checked={inboxView.fullFilePaths}
            label="Full file paths"
            description="Show the folders of the files a reply names, such as src/render/mandelbrot.py. Off, each shows by its name, and hovering it shows where it is."
            keywords="file chip link path folder directory name short long"
            testId="settings-inbox-full-file-paths"
            onClick={() => inboxView.setFullFilePaths(!inboxView.fullFilePaths)}
          />
          <SettingRow
            title="Working animation"
            description="What moves beside a step while the agent is at it. Each kind of work moves its own way: thinking, running, reading and writing."
            keywords="spinner loading busy progress pixel letter m dots matrix stroke morph icon activity"
            testId="settings-inbox-work-style"
            stacked
            control={<WorkStylePicker value={inboxView.workStyle} onChange={inboxView.setWorkStyle} />}
          />
          <SettingRow
            title="Step transition"
            description="How the line of a working agent goes from one step to the next."
            keywords="animation smooth change words text sweep wave roll dissolve fade blur activity"
            testId="settings-inbox-step-transition"
            stacked
            control={<StepTransitionPicker value={inboxView.stepTransition} onChange={inboxView.setStepTransition} />}
          />
        </SettingsGroup>
        <SettingsGroup title="Message box">
          <SwitchRow
            checked={inboxView.nextSuggestion}
            label="Suggest next message"
            description="Five seconds after a turn ends, the thread’s model guesses your next message and shows it in the empty box. Tab takes it. Costs one model call per turn."
            testId="settings-inbox-next-suggestion"
            onClick={() => inboxView.setNextSuggestion(!inboxView.nextSuggestion)}
          />
        </SettingsGroup>
        <SettingsGroup title="Search">
          <SwitchRow
            checked={settings.searchParkedThreads}
            label="Search parked threads"
            description="Also find parked threads, by their title and by what was written in them. They are left out by default, which keeps the search quicker and lighter on memory."
            keywords="archived conversations messages find sidebar"
            testId="inbox-search-parked-setting"
            onClick={() => updateSettings({ searchParkedThreads: !settings.searchParkedThreads })}
          />
        </SettingsGroup>
      </SettingsPage>
    ),
    terminal: () => (
      <SettingsPage title="Terminal" description="How the terminal looks and behaves." searching={searching} icon={<SquareTerminal aria-hidden className="h-3.5 w-3.5" />}>
        <SettingsGroup title="Font">
          <SettingRow title="Font family" keywords="terminal font typeface" control={
            <RowSelect value={settings.family} onChange={(family) => updateSettings({ family })} testId="terminal-font-family">{fontItems}</RowSelect>
          } />
          <SettingRow title="Font size" keywords="terminal font size pixels" control={
            <RowSelect
              value={String(settings.size)}
              onChange={(value) => {
                const size = TERMINAL_FONT_SIZES.find((candidate) => String(candidate) === value)
                if (size !== undefined) updateSettings({ size })
              }}
              testId="terminal-font-size"
            >
              {TERMINAL_FONT_SIZES.map((size) => <SelectItem key={size} value={String(size)}>{size}px</SelectItem>)}
            </RowSelect>
          } />
          <SettingRow title="Line height" keywords="terminal line height spacing" control={
            <RowSelect
              value={String(settings.lineHeight)}
              onChange={(value) => {
                const lineHeight = TERMINAL_LINE_HEIGHTS.find((candidate) => String(candidate) === value)
                if (lineHeight !== undefined) updateSettings({ lineHeight })
              }}
              testId="terminal-line-height"
            >
              {TERMINAL_LINE_HEIGHTS.map((lineHeight) => <SelectItem key={lineHeight} value={String(lineHeight)}>{lineHeight.toFixed(1)}×</SelectItem>)}
            </RowSelect>
          } />
        </SettingsGroup>
        <SettingsGroup title="Behaviour">
          <SwitchRow
            checked={settings.escapeExitsFullscreen}
            label="Exit fullscreen with Escape"
            description="Press Escape to leave the temporary fullscreen terminal view."
            testId="terminal-escape-fullscreen"
            onClick={() => updateSettings({ escapeExitsFullscreen: !settings.escapeExitsFullscreen })}
          />
          <SettingRow
            title="Clipboard access from terminal programs"
            description="Programs can ask to set the clipboard with an escape sequence, which editors use for yank over SSH. Whatever you choose here, a terminal that is hidden, unfocused, or that you have not just typed in is always refused."
            keywords="osc 52 osc52 clipboard copy yank ssh"
            control={
              <RowSelect value={settings.osc52Policy} onChange={(value) => { if (isOsc52Policy(value)) updateSettings({ osc52Policy: value }) }} testId="terminal-osc52-policy">
                {OSC52_POLICIES.map((policy) => <SelectItem key={policy} value={policy}>{OSC52_POLICY_LABELS[policy]}</SelectItem>)}
              </RowSelect>
            }
          />
        </SettingsGroup>
        {platform?.isWindows && <InboxTerminalSettings />}
      </SettingsPage>
    ),
    browser: () => (
      <SettingsPage
        title="Browser"
        description="The MDE browser is the Browser tab of the Inbox sidebar, for the web apps you are building. It opens localhost, 127.0.0.1 and the hosts listed here. The host list covers web requests and WebSockets, and WebRTC is off."
        searching={searching}
        icon={<Globe aria-hidden className="h-3.5 w-3.5" />}
      >
        <BrowserSettings />
      </SettingsPage>
    ),
    opencode: () => (
      <SettingsPage title="OpenCode" description="How the Inbox starts OpenCode, and OpenCode’s own configuration." searching={searching} icon={<Bot aria-hidden className="h-3.5 w-3.5" />}>
        <SettingsGroup title="Service">
          <SettingRow
            title="Executable"
            description="The command that starts OpenCode’s background service for the Inbox. A missing program is reported by the Inbox, not here."
            keywords="opencode command path binary"
            control={
              <Input
                value={settings.openCodeExecutable}
                onChange={(event) => updateSettings({ openCodeExecutable: event.target.value })}
                className="w-56"
                data-testid="opencode-executable"
                spellCheck={false}
                aria-label="Executable"
              />
            }
          >
            {executableError && (
              <p className="mt-1 text-[12px] text-danger" data-testid="opencode-executable-error">
                {executableError} The Inbox keeps using the previous command.
              </p>
            )}
          </SettingRow>
          {platform?.platform === 'darwin' && <QuitSettingsRow />}
          <SettingRow
            testId="opencode-config-entry"
            title="OpenCode configuration"
            description="Permission rules, custom OpenAI-compatible providers and disabled providers, in OpenCode’s global configuration file."
            keywords="permissions providers config json"
            control={
              <Button
                type="button"
                variant="secondary"
                size="sm"
                data-testid="opencode-config-open"
                onClick={() => {
                  closeSettings()
                  // Closing the editor comes back here.
                  openOpenCodeConfig('opencode')
                }}
              >
                Edit configuration…
              </Button>
            }
          />
        </SettingsGroup>
        <ToolReviewerSettings />
      </SettingsPage>
    ),
    mcp: () => (
      <SettingsPage
        title="MDE MCP"
        description="Lets agents start new Inbox threads, for example to hand off independent work, and open panes in the Inbox terminal, for example to run a dev server."
        searching={searching}
        icon={<Plug aria-hidden className="h-3.5 w-3.5" />}
      >
        <MdeMcpSettings />
      </SettingsPage>
    ),
    sandboxes: () => (
      <SettingsPage
        title="Sandboxes"
        description="A sandbox thread runs OpenCode in a Docker container with a copy of one branch. It has no network of its own: a proxy MDE starts beside it is the only way out, and it reaches the model endpoints below and nothing else until you allow it. Its work comes back to the project as a branch when you ask for it. Keep MDE open for network access: if the proxy loses contact with MDE for 30 seconds, it closes outbound connections until MDE reconnects."
        searching={searching}
        icon={<Box aria-hidden className="h-3.5 w-3.5" />}
      >
        <SandboxSettingsPanel />
      </SettingsPage>
    ),
    about: () => (
      <SettingsPage title="About MDE" searching={searching} icon={<Info aria-hidden className="h-3.5 w-3.5" />}>
        <SettingsBlock title="About MDE" keywords="about version licence license notices third party">
          <AboutSettingsPanel />
        </SettingsBlock>
      </SettingsPage>
    ),
  }

  const tab = (section: SectionInfo, index: number): JSX.Element => {
    const active = !searching && shownSection === section.id
    const { Icon } = section
    return (
      <button
        key={section.id}
        ref={(element) => { sectionButtonRefs.current.set(section.id, element) }}
        type="button"
        id={`terminal-settings-tab-${section.id}`}
        role="tab"
        aria-selected={active}
        aria-controls="terminal-settings-panel"
        tabIndex={shownSection === section.id ? 0 : -1}
        onClick={() => selectSection(section.id)}
        onKeyDown={(event) => handleSectionKeyDown(event, index)}
        className={cn(
          // The keyboard's focus mark is drawn inside the row, so the list's scrolling edge cannot cut it off.
          'flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] transition-colors focus-visible:outline-accent/50 focus-visible:-outline-offset-2',
          active ? 'bg-elevated font-medium text-fg shadow-sm ring-1 ring-line' : 'text-fg-muted hover:bg-hover hover:text-fg',
        )}
      >
        <Icon aria-hidden className="h-4 w-4 shrink-0" />
        {section.label}
      </button>
    )
  }

  let index = 0
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        className="flex h-[min(46rem,var(--dialog-room))] w-[calc(100vw-3rem)] max-w-[72rem] overflow-hidden rounded-2xl border-line p-0"
        onEscapeKeyDown={(event) => {
          // Escape first leaves what the shortcuts are in the middle of, then clears a search; the next one closes Settings.
          if (useShortcutEditor.getState().escape()) {
            event.preventDefault()
            return
          }
          if (!search) return
          event.preventDefault()
          setSearch('')
        }}
        onKeyDown={(event) => {
          // Ctrl+F (Cmd+F) goes to the search, wherever the focus is in Settings.
          if (isShortcut(event.nativeEvent, 'find')) {
            event.preventDefault()
            searchRef.current?.focus()
            searchRef.current?.select()
          }
        }}
      >
        <DialogTitle className="sr-only">Settings</DialogTitle>
        <DialogDescription className="sr-only">Changes apply at once. Search finds a setting in any section.</DialogDescription>
        <nav aria-label="Settings" className="flex w-60 shrink-0 flex-col border-r border-line bg-panel p-3">
          <label className="relative mb-1 block">
            <Search aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-fg-subtle" />
            <input
              ref={searchRef}
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search settings"
              aria-label="Search settings"
              data-testid="settings-search"
              className="h-8 w-full rounded-lg border border-line bg-elevated pl-8 pr-7 text-[13px] text-fg outline-none placeholder:text-fg-subtle focus:border-accent/60 [&::-webkit-search-cancel-button]:hidden"
            />
            {search && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => { setSearch(''); searchRef.current?.focus() }}
                className="absolute right-1.5 top-1/2 flex h-5 w-5 -translate-y-1/2 cursor-pointer items-center justify-center rounded text-fg-subtle hover:text-fg"
              >
                <X aria-hidden className="h-3.5 w-3.5" />
              </button>
            )}
          </label>
          <div role="tablist" aria-label="Settings sections" aria-orientation="vertical" className="-mx-1.5 flex min-h-0 flex-1 flex-col overflow-y-auto px-1.5 pb-1">
            {groups.map((group) => (
              <div key={group.label} role="presentation">
                <div role="presentation" className="px-2.5 pb-1.5 pt-4 text-[11px] font-medium text-fg-subtle">{group.label}</div>
                <div role="presentation" className="flex flex-col gap-0.5">
                  {group.sections.map((section) => tab(section, index++))}
                </div>
              </div>
            ))}
            <div role="presentation" className="mt-auto pt-4">{tab(ABOUT, index++)}</div>
          </div>
        </nav>

        <div
          ref={panelRef}
          id="terminal-settings-panel"
          role="tabpanel"
          aria-labelledby={searching ? undefined : `terminal-settings-tab-${shownSection}`}
          aria-label={searching ? 'Search results' : undefined}
          tabIndex={0}
          className="min-w-0 flex-1 overflow-y-auto focus:outline-none"
        >
          <div className="mx-auto max-w-[52rem] px-10 pb-10 pt-8">
            <SettingsQueryContext.Provider value={query}>
              {searching ? (
                <div className="space-y-10 [&:not(:has([data-setting-match]))>[data-settings-empty]]:block" data-testid="settings-results">
                  <h2 className="text-[20px] font-semibold tracking-tight text-fg">Results for “{search.trim()}”</h2>
                  {sections.map((section) => <div key={section.id}>{pages[section.id]()}</div>)}
                  <p data-settings-empty="" className="hidden text-[13px] text-fg-muted">
                    No setting matches. Try another word, or pick a section on the left.
                  </p>
                </div>
              ) : (
                pages[shownSection]()
              )}
            </SettingsQueryContext.Provider>
          </div>
        </div>
        <ShortcutNotice />
      </DialogContent>
    </Dialog>
  )
}
