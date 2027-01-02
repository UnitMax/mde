import type { SettingsSection } from '@/store/workspace'

/** Where a page or a setting is offered; everywhere when it does not say. */
type Offered = 'windows' | 'mac' | 'opencode'

export interface SettingEntry {
  section: SettingsSection
  /** The setting's title in Settings, by which it is found there; none for the page itself. */
  setting?: string
  /** What the list calls it. */
  title: string
  /** The page's name, for a setting. */
  page?: string
  keywords?: string
  only?: Offered
}

interface Page {
  id: SettingsSection
  label: string
  keywords?: string
  only?: Offered
  /** Titles as Settings shows them, with more to say where the title alone is not enough. */
  settings: Array<string | { title: string; label?: string; keywords?: string; only?: Offered }>
}

/**
 * The pages and settings of the Settings dialog, for Go anywhere, which cannot look at a dialog that is not open.
 * `test/settings-index.test.ts` compares it with the dialog, so a setting added there must be added here.
 */
const PAGES: readonly Page[] = [
  { id: 'appearance', label: 'Appearance', keywords: 'look', settings: [
    { title: 'Application theme', keywords: 'colors colours dark light mode' },
    { title: 'Card terminals', keywords: 'rounded' },
    { title: 'WSL resource meter', keywords: 'cpu memory ram', only: 'windows' },
    { title: 'Code font', keywords: 'family monospace' },
  ] },
  { id: 'notifications', label: 'Notifications', keywords: 'alerts', settings: [
    { title: 'Toasts', keywords: 'notifications popup' },
    'Details in toasts',
    { title: 'Toasts outside MDE', keywords: 'desktop notifications', only: 'opencode' },
    { title: 'Sounds', keywords: 'notifications audio mute' },
    { title: 'Volume', keywords: 'sound' },
    'Done sound', 'Needs input sound', 'Failed sound',
    { title: 'Only when MDE is in the background', keywords: 'notifications toasts sounds' },
    'Flash the taskbar button',
    { title: 'Taskbar colour and badge', keywords: 'color', only: 'windows' },
    { title: 'Dock badge', only: 'mac' },
  ] },
  { id: 'voice', label: 'Voice', keywords: 'dictation speech', settings: [
    { title: 'Voice dictation', keywords: 'speech to text microphone' },
    { title: 'Speech model', keywords: 'voice whisper parakeet qwen' },
    { title: 'Hardware acceleration', keywords: 'voice gpu vulkan metal' },
    { title: 'Unload idle model', keywords: 'voice vram memory' },
    { title: 'Microphone', keywords: 'voice audio input device' },
    { title: 'Speech language', keywords: 'voice' },
    { title: 'Hold to record', keywords: 'voice push to talk' },
  ] },
  { id: 'shortcuts', label: 'Keyboard shortcuts', keywords: 'keys hotkeys keybindings', settings: [] },
  { id: 'stored-data', label: 'Stored data', keywords: 'privacy disk', settings: [
    { title: 'Unsent messages', label: 'Delete unsent messages', keywords: 'stored drafts' },
    { title: 'Side chats', label: 'Delete side chats', keywords: 'stored btw' },
    { title: 'MDE browser', label: 'Delete the browser’s data', keywords: 'stored cookies' },
    { title: 'Thread details', label: 'Stored thread details' },
    { title: 'To-dos and automations', label: 'Stored to-dos and automations' },
    { title: 'Saved keys', label: 'Delete saved keys', keywords: 'stored credentials' },
    { title: 'Conversations', label: 'Conversations kept by OpenCode', keywords: 'stored transcripts', only: 'opencode' },
    { title: 'Delete conversations with their threads', only: 'opencode' },
  ] },
  { id: 'inbox', label: 'Inbox', settings: [
    { title: 'Working section', keywords: 'running active group sort thread list' },
    { title: 'Preview line', keywords: 'snippet thread list' },
    { title: 'Git changes', label: 'Git changes in the thread list' },
    { title: 'Full file paths', keywords: 'folders replies' },
    { title: 'Working animation', keywords: 'spinner' },
    { title: 'Step transition', keywords: 'animation' },
    { title: 'Suggest next message', keywords: 'suggestion' },
    'Search parked threads',
  ] },
  { id: 'terminal', label: 'Terminal', settings: [
    { title: 'Font family', label: 'Terminal font' },
    { title: 'Font size', label: 'Terminal font size' },
    { title: 'Line height', label: 'Terminal line height' },
    { title: 'Exit fullscreen with Escape', keywords: 'terminal' },
    { title: 'Clipboard access from terminal programs', keywords: 'osc52 copy' },
    { title: 'WSL distribution', label: 'WSL distribution of the terminal', keywords: 'distro', only: 'windows' },
  ] },
  { id: 'browser', label: 'Browser', settings: [
    'Enable the MDE browser',
    { title: 'Clicking a web link opens it in', keywords: 'links' },
    { title: 'Allowed hosts', keywords: 'browser' },
    { title: 'Allow WebRTC', keywords: 'browser' },
    { title: 'Browsing data', keywords: 'cookies history clear' },
  ] },
  { id: 'opencode', label: 'OpenCode', only: 'opencode', settings: [
    { title: 'Executable', label: 'OpenCode executable', keywords: 'command path' },
    { title: 'When quitting MDE', keywords: 'exit', only: 'mac' },
    { title: 'OpenCode configuration', keywords: 'permissions providers json' },
    { title: 'Endpoint URL', label: 'Tool reviewer endpoint', keywords: 'url' },
    { title: 'Model', label: 'Tool reviewer model' },
    { title: 'API key', label: 'Tool reviewer API key' },
    { title: 'Ask about medium risk', keywords: 'tool reviewer' },
    { title: 'Approve edits in the project', keywords: 'tool reviewer auto' },
    { title: 'Approve shell file writes in the project', keywords: 'tool reviewer auto' },
    { title: 'Approve reading commands', keywords: 'tool reviewer auto' },
    { title: 'Approve Git reading commands', keywords: 'tool reviewer auto' },
    { title: 'Review instructions', keywords: 'tool reviewer prompt' },
    { title: 'Send routine actions to the model too', keywords: 'tool reviewer' },
    { title: 'Try an action', label: 'Try the tool reviewer' },
  ] },
  { id: 'mcp', label: 'MDE MCP', only: 'opencode', settings: [
    { title: 'WSL distro', label: 'WSL distro of the MDE MCP', keywords: 'distribution', only: 'windows' },
    { title: 'MDE MCP server', label: 'MDE MCP server', keywords: 'install' },
    { title: 'See your other threads', label: 'What agents see of other threads', keywords: 'mcp teamwork' },
    { title: 'Start new threads', label: 'Agents starting threads', keywords: 'mcp teamwork permission' },
    { title: 'Read other threads', label: 'Agents reading other threads', keywords: 'mcp teamwork permission approval' },
    { title: 'Send messages to other threads', label: 'Agents sending messages to other threads', keywords: 'mcp teamwork permission approval' },
    { title: 'Threads that may read others', keywords: 'mcp teamwork access revoke permission' },
    { title: 'Limits on teamwork', keywords: 'mcp agents security rules' },
    { title: 'Commands in terminals agents open', keywords: 'mcp approval' },
  ] },
  { id: 'sandboxes', label: 'Sandboxes', keywords: 'docker containers', settings: [
    { title: 'Model endpoints', label: 'Sandbox model endpoints', keywords: 'llm provider openai' },
    { title: 'Network', label: 'Sandbox network', keywords: 'allow hosts' },
    { title: 'Upstream proxy', label: 'Sandbox upstream proxy', keywords: 'cntlm certificate' },
    { title: 'Images', label: 'Sandbox images', keywords: 'docker build npm pip apt memory cpu' },
    { title: 'Image recipes', label: 'Sandbox image recipes', keywords: 'custom' },
  ] },
  { id: 'about', label: 'About MDE', keywords: 'version licenses', settings: [] },
]

/** Everything Settings offers on this platform. */
export function settingEntries(platform: string | undefined): SettingEntry[] {
  const offered = (only: Offered | undefined): boolean => only === undefined
    || (only === 'windows' ? platform === 'win32' : only === 'mac' ? platform === 'darwin' : platform === 'win32' || platform === 'darwin')
  return PAGES.filter((page) => offered(page.only)).flatMap((page) => [
    { section: page.id, title: page.label, keywords: `settings ${page.keywords ?? ''}` },
    ...page.settings
      .map((item) => (typeof item === 'string' ? { title: item } : item))
      .filter((item) => offered('only' in item ? item.only : undefined))
      .map((item: { title: string; label?: string; keywords?: string }) => ({
        section: page.id,
        setting: item.title,
        title: item.label ?? item.title,
        page: page.label,
        keywords: `settings ${item.keywords ?? ''}`,
      })),
  ])
}
