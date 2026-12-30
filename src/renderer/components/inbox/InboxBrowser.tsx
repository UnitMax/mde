import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Bug,
  ExternalLink,
  Globe,
  History,
  LoaderCircle,
  MoreHorizontal,
  Plus,
  RotateCw,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react'
import { isLoopbackHost, matchBrowserHistory, type BrowserTab } from '@shared/browser'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuHint,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { SIDEBAR_SAYS, SidebarTool, SidebarTools } from '@/components/ui/sidebar-sheet'
import { MENU_SHIELD_SELECTOR } from '@/components/ui/menu-shield'
import { cn } from '@/lib/utils'
import { openInSystemBrowser } from '@/lib/web-links'
import { useInboxBrowser } from '@/store/inbox-browser'
import { useWorkspace } from '@/store/workspace'
import { useShortcutLabel } from '@/store/shortcuts'

const ICON = 'h-3.5 w-3.5'

/** Layers the app draws over everything that are not children of `<body>` besides the app itself. */
const LAYERS = '.mde-toasts > *, [data-window-overlay], [data-browser-history]'
/** How many pages of the history the address field offers at once. */
const HISTORY_SHOWN = 8

function intersects(a: DOMRect, b: DOMRect): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom && a.width > 0 && a.height > 0
}

/**
 * Whether anything of the app's is drawn over the panel: a menu, dialog, popover or toast (portalled into
 * `<body>`), the drop-down terminal or To Do, or an overlay inside the app such as the file viewer. The page is a native view
 * above the whole window, so it would hide them.
 */
function coveredPanel(panel: HTMLElement, rect: DOMRect): boolean {
  for (const child of Array.from(document.body.children)) {
    if (!(child instanceof HTMLElement) || child.contains(panel) || child.tagName === 'SCRIPT' || child.tagName === 'STYLE' ||
      child.matches(MENU_SHIELD_SELECTOR)) continue
    if (intersects(child.getBoundingClientRect(), rect)) return true
  }
  for (const layer of Array.from(document.querySelectorAll<HTMLElement>(LAYERS))) {
    if (intersects(layer.getBoundingClientRect(), rect)) return true
  }
  // What is on top at points across the panel: anything there but the panel itself covers it.
  const columns = 6
  const rows = 8
  for (let column = 0; column < columns; column += 1) {
    for (let row = 0; row < rows; row += 1) {
      const x = rect.left + ((column + 0.5) * rect.width) / columns
      const y = rect.top + ((row + 0.5) * rect.height) / rows
      const hit = document.elementFromPoint(x, y)
      // An open menu has a clear shield over the whole window (components/ui/menu-shield.ts), which is hit wherever the
      // menu is not. Neither that nor the page's background is over the panel; the menu itself was measured above.
      if (hit && hit !== document.documentElement && hit !== document.body && !hit.matches(MENU_SHIELD_SELECTOR) && !panel.contains(hit)) return true
    }
  }
  return false
}

/**
 * Where the page is drawn. The page itself is a native view the main process lays over this box. While anything of
 * the app's is over the box the page steps aside and the box stays empty: no picture stands in, since one goes stale
 * and a resize under it would stretch it.
 */
function BrowserViewport({ tabId }: { tabId: string }): JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const panel = ref.current
    if (!panel) return
    let frame = 0
    let last = ''
    let stopped = false
    const measure = (): void => {
      frame = 0
      if (stopped) return
      const rect = panel.getBoundingClientRect()
      const onScreen = rect.width >= 2 && rect.height >= 2 && document.visibilityState === 'visible' &&
        (typeof panel.checkVisibility !== 'function' || panel.checkVisibility({ visibilityProperty: true }))
      const covered = onScreen ? coveredPanel(panel, rect) : false
      const key = !onScreen ? 'off' : covered ? 'covered' : [rect.left, rect.top, rect.width, rect.height].join(',')
      if (key === last) return
      last = key
      void window.api.browser.setBounds(
        onScreen && !covered ? { x: rect.left, y: rect.top, width: rect.width, height: rect.height } : null,
      )
    }
    const schedule = (): void => {
      if (!frame && !stopped) frame = requestAnimationFrame(measure)
    }
    const resize = new ResizeObserver(schedule)
    resize.observe(panel)
    const mutations = new MutationObserver(schedule)
    mutations.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class', 'data-state', 'hidden', 'open'] })
    window.addEventListener('resize', schedule)
    window.addEventListener('scroll', schedule, true)
    document.addEventListener('visibilitychange', schedule)
    // Animations move things without a change to observe; a slow look catches where they end.
    const timer = window.setInterval(schedule, 400)
    schedule()
    return () => {
      stopped = true
      if (frame) cancelAnimationFrame(frame)
      resize.disconnect()
      mutations.disconnect()
      window.removeEventListener('resize', schedule)
      window.removeEventListener('scroll', schedule, true)
      document.removeEventListener('visibilitychange', schedule)
      window.clearInterval(timer)
      void window.api.browser.setBounds(null)
    }
  }, [tabId])
  return (
    <div ref={ref} data-testid="inbox-browser-viewport" className="relative min-h-0 flex-1 overflow-hidden bg-bg" />
  )
}

/**
 * The browser's history under an address field: shown when the field is clicked, on Arrow Down, and while typing,
 * where it narrows to the pages that match. Arrow keys pick a page and Enter opens it.
 */
function useAddressHistory(go: (url: string) => void) {
  const history = useInboxBrowser((state) => state.history)
  const loadHistory = useInboxBrowser((state) => state.loadHistory)
  const listId = useId()
  const [open, setOpen] = useState(false)
  // What was typed since the field was entered; nothing typed offers the whole history.
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(-1)
  const items = open ? matchBrowserHistory(history, query, HISTORY_SHOWN) : []
  const show = (): void => {
    if (!open) void loadHistory()
    setOpen(true)
  }
  const hide = (): void => {
    setOpen(false)
    setIndex(-1)
  }
  const pick = (url: string): void => {
    hide()
    setQuery('')
    go(url)
  }
  return {
    items,
    index,
    listId,
    pick,
    /** Props for the input. */
    props: {
      role: 'combobox' as const,
      'aria-expanded': items.length > 0,
      'aria-controls': listId,
      'aria-autocomplete': 'list' as const,
      'aria-activedescendant': index >= 0 && items[index] ? `${listId}-${index}` : undefined,
      onClick: show,
      onBlur: () => {
        hide()
        setQuery('')
      },
    },
    /** The text changed: the list narrows to it. */
    typed: (text: string) => {
      setQuery(text)
      setIndex(-1)
      show()
    },
    /** True when the key was the list's. */
    key: (event: KeyboardEvent<HTMLInputElement>): boolean => {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        if (!open) {
          show()
          setIndex(event.key === 'ArrowDown' ? 0 : -1)
          return true
        }
        const count = items.length
        if (count === 0) return true
        // Up from the first page goes back to what was typed.
        setIndex((current) => (event.key === 'ArrowDown' ? Math.min(current + 1, count - 1) : Math.max(current - 1, -1)))
        return true
      }
      if (event.key === 'Enter' && open && index >= 0 && items[index]) {
        event.preventDefault()
        pick(items[index].url)
        return true
      }
      if (event.key === 'Escape' && open) {
        event.preventDefault()
        hide()
        return true
      }
      return false
    },
  }
}

/** The pages of the history that the address field offers, under the field. */
function AddressHistoryList({ list }: { list: ReturnType<typeof useAddressHistory> }): JSX.Element | null {
  if (list.items.length === 0) return null
  return (
    <ul
      id={list.listId}
      role="listbox"
      aria-label="History"
      data-browser-history=""
      data-testid="inbox-browser-history"
      className="absolute inset-x-0 top-full z-50 mt-1 overflow-hidden rounded-md border border-line bg-elevated py-1 text-left shadow-lg"
    >
      {list.items.map((entry, at) => (
        <li
          key={entry.url}
          id={`${list.listId}-${at}`}
          role="option"
          aria-selected={at === list.index}
          data-testid="inbox-browser-history-entry"
          title={entry.url}
          className={cn(
            'flex cursor-default items-center gap-2 px-2 py-1',
            at === list.index ? 'bg-hover text-fg' : 'text-fg-muted hover:bg-hover',
          )}
          // The field keeps the keyboard, so the list stays until the page is picked.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => list.pick(entry.url)}
        >
          <History aria-hidden className="h-3.5 w-3.5 shrink-0 text-fg-subtle" />
          <span className="flex min-w-0 flex-1 flex-col">
            {entry.title && <span className="truncate text-[12px] text-fg">{entry.title}</span>}
            <span className="truncate font-mono text-[11px] text-fg-subtle">{entry.url}</span>
          </span>
        </li>
      ))}
    </ul>
  )
}

/**
 * The browser's tabs behind their number, as on a phone: the sidebar is narrow, and what counts there is the address. The
 * list switches, closes (also with Delete) and opens them.
 */
function BrowserTabsButton({ tabs, activeId }: { tabs: BrowserTab[]; activeId: string }): JSX.Element {
  const store = useInboxBrowser()
  const label = `${tabs.length} ${tabs.length === 1 ? 'tab' : 'tabs'}`
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <SidebarTool label={label} data-testid="inbox-browser-tabs">
          <span aria-hidden className="browser-tab-count">{tabs.length > 99 ? '99' : tabs.length}</span>
        </SidebarTool>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <div className="max-h-[min(24rem,60vh)] overflow-y-auto">
          {tabs.map((tab) => {
            const name = tab.title || tab.url || 'New tab'
            const selected = tab.id === activeId
            return (
              <DropdownMenuItem
                key={tab.id}
                data-testid="inbox-browser-tab"
                aria-current={selected || undefined}
                title={tab.url || name}
                onSelect={() => void store.select(tab.id)}
                onKeyDown={(event) => {
                  if (event.key !== 'Delete') return
                  event.preventDefault()
                  void store.close(tab.id)
                }}
              >
                {tab.loading ? <LoaderCircle aria-label="Loading" className="animate-spin motion-reduce:animate-none" /> : <Globe aria-hidden />}
                <span className={cn('min-w-0 flex-1 truncate', selected && 'font-semibold')}>{name}</span>
                <button
                  type="button"
                  tabIndex={-1}
                  aria-label={`Close ${name}`}
                  title="Close tab (Delete)"
                  data-testid="inbox-browser-tab-close"
                  className="-mr-1 flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded text-fg-subtle hover:bg-active hover:text-fg"
                  // The row's own click would switch to the tab and close the list.
                  onPointerUp={(event) => event.stopPropagation()}
                  onClick={(event) => {
                    event.stopPropagation()
                    void store.close(tab.id)
                  }}
                >
                  <X className="h-3 w-3" aria-hidden />
                </button>
              </DropdownMenuItem>
            )
          })}
        </div>
        <DropdownMenuSeparator />
        <DropdownMenuItem data-testid="inbox-browser-new-tab" onSelect={() => void store.newTab()}>
          <Plus aria-hidden />
          New tab
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/**
 * An address as it is read at rest: a local one without `http://` and without a lone last slash, since the sidebar is
 * narrow and the port is what tells such pages apart. Any other address keeps its scheme.
 */
function restingAddress(url: string): string {
  const [, host, rest] = /^http:\/\/([^/?#]+)(.*)$/.exec(url) ?? []
  if (!host || !isLoopbackHost(host.replace(/:\d+$/, ''))) return url
  return host + (rest === '/' ? '' : rest)
}

/** The view's row of tools: back, reload, the address, the tabs and the rest behind More. */
function BrowserToolbar({ tab, tabs }: { tab: BrowserTab; tabs: BrowserTab[] }): JSX.Element {
  const store = useInboxBrowser()
  const backKey = useShortcutLabel('browser-back')
  const forwardKey = useShortcutLabel('browser-forward')
  const reloadKey = useShortcutLabel('browser-reload')
  const devtoolsKey = useShortcutLabel('browser-devtools')
  const openSettings = useWorkspace((state) => state.openSettings)
  const [address, setAddress] = useState(tab.url)
  const [editing, setEditing] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  // Entering the field shows the whole address, selected: after the change, which would drop a selection made before it.
  useLayoutEffect(() => {
    if (editing) field.current?.select()
  }, [editing])
  // The address follows the page, except while it is being typed into.
  useEffect(() => {
    if (!editing) setAddress(tab.url)
  }, [tab.url, editing])
  const go = (url: string): void => {
    setEditing(false)
    setAddress(url)
    void store.navigate(tab.id, url)
    ;(document.activeElement as HTMLElement | null)?.blur()
  }
  const list = useAddressHistory(go)
  const submit = (event: FormEvent): void => {
    event.preventDefault()
    if (address.trim()) go(address)
  }
  const live = Boolean(tab.url) && !tab.blocked
  return (
    <SidebarTools className="pl-1.5">
      <SidebarTool label="Back" title={`Back${backKey.hint}`} disabled={!tab.canGoBack} onClick={() => void store.act(tab.id, 'back')}><ArrowLeft /></SidebarTool>
      <SidebarTool
        label={tab.loading ? 'Stop' : 'Reload'}
        title={tab.loading ? 'Stop' : `Reload${reloadKey.hint}`}
        data-testid="inbox-browser-reload"
        disabled={!live}
        onClick={() => void store.act(tab.id, tab.loading ? 'stop' : 'reload')}
      >
        {tab.loading ? <X /> : <RotateCw />}
      </SidebarTool>
      <form className="relative mx-1 min-w-0 flex-1" onSubmit={submit}>
        <input
          {...list.props}
          ref={field}
          value={editing ? address : restingAddress(address)}
          onChange={(event) => {
            setAddress(event.target.value)
            list.typed(event.target.value)
          }}
          onFocus={() => setEditing(true)}
          onBlur={() => {
            setEditing(false)
            list.props.onBlur()
          }}
          onKeyDown={(event) => {
            if (list.key(event) || event.key !== 'Escape') return
            setEditing(false)
            setAddress(tab.url)
            event.currentTarget.blur()
          }}
          placeholder="localhost:3000"
          // A new tab is only its address field, so it starts there.
          autoFocus={!tab.url}
          spellCheck={false}
          autoComplete="off"
          aria-label="Address"
          data-testid="inbox-browser-address"
          className="block h-[26px] w-full rounded-md border border-transparent bg-hover px-2 text-[12.5px] text-fg placeholder:text-fg-subtle focus:border-accent focus:bg-elevated focus:outline-none"
        />
        <AddressHistoryList list={list} />
      </form>
      <BrowserTabsButton tabs={tabs} activeId={tab.id} />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <SidebarTool label="More browser actions" title="More" data-testid="inbox-browser-more"><MoreHorizontal /></SidebarTool>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem data-testid="inbox-browser-forward" disabled={!tab.canGoForward} onSelect={() => void store.act(tab.id, 'forward')}>
            <ArrowRight aria-hidden />
            Forward
            <DropdownMenuHint>{forwardKey.text}</DropdownMenuHint>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem data-testid="inbox-browser-devtools" disabled={!live} onSelect={() => void store.act(tab.id, 'devtools')}>
            <Bug aria-hidden />
            Developer tools
            <DropdownMenuHint>{devtoolsKey.text}</DropdownMenuHint>
          </DropdownMenuItem>
          <DropdownMenuItem disabled={!tab.url} onSelect={() => openInSystemBrowser(tab.url)}>
            <ExternalLink aria-hidden />
            Open in system browser
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => openSettings('browser')}>
            <ShieldAlert aria-hidden />
            Allowed hosts…
          </DropdownMenuItem>
          <DropdownMenuItem data-testid="inbox-browser-clear-data" onSelect={() => void store.clearData()}>
            <Trash2 aria-hidden />
            Clear browsing data
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </SidebarTools>
  )
}

/** The page a tab shows in place of one whose host is not allowed: nothing was sent to that host. */
function BlockedPage({ tab }: { tab: BrowserTab }): JSX.Element {
  const store = useInboxBrowser()
  const blocked = tab.blocked!
  return (
    <div data-testid="inbox-browser-blocked" className="flex min-h-0 flex-1 flex-col items-center gap-3 overflow-y-auto px-6 py-10 text-center">
      <ShieldAlert aria-hidden className="h-6 w-6 text-fg-subtle" />
      <div className="space-y-1">
        <p className="text-[13px] text-fg">
          Allow <span className="font-mono">{blocked.host}</span>?
        </p>
        <p className="text-[12px] text-fg-subtle">
          The MDE browser opens local addresses and the hosts you allow. Nothing has been sent to this host. Allow only
          hosts you trust: an allowed host can be opened from any page in this browser.
        </p>
        <p className="break-all font-mono text-[11px] text-fg-subtle">{blocked.url}</p>
      </div>
      <div className="flex flex-wrap justify-center gap-2">
        <Button size="sm" data-testid="inbox-browser-go-back" onClick={() => void store.act(tab.id, 'back')}>
          <ArrowLeft aria-hidden className={ICON} />
          Go back
        </Button>
        <Button size="sm" variant="secondary" data-testid="inbox-browser-allow" onClick={() => void store.allowHost(blocked.host)}>
          Allow and open
        </Button>
        <Button size="sm" variant="secondary" onClick={() => openInSystemBrowser(blocked.url)}>
          <ExternalLink aria-hidden className={ICON} />
          Open in system browser
        </Button>
      </div>
    </div>
  )
}

/**
 * Hosts the page tried to reach and was refused, each of which can be allowed (which reloads the page); a local host
 * refused to a page from another host cannot.
 */
function RefusedHosts({ tab }: { tab: BrowserTab }): JSX.Element | null {
  const store = useInboxBrowser()
  if (tab.blockedHosts.length === 0) return null
  const count = tab.blockedHosts.length
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-testid="inbox-browser-refused"
          className="mx-2 my-2 flex items-center gap-1.5 rounded-md bg-warn/10 px-2 py-1 text-left text-[11.5px] text-fg-muted hover:bg-warn/15"
          title="The page asked for these hosts and was refused before anything was sent"
        >
          <ShieldAlert aria-hidden className="h-3.5 w-3.5 shrink-0 text-warn" />
          <span className="min-w-0 truncate">
            Refused {count} {count === 1 ? 'host' : 'hosts'}: {tab.blockedHosts.join(', ')}
          </span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-w-[22rem]">
        {tab.blockedHosts.map((host) =>
          // A local host is refused because the page is not a local one, which allowing cannot change.
          isLoopbackHost(host) ? (
            <DropdownMenuItem
              key={host}
              disabled
              data-testid="inbox-browser-refused-local"
              title="Only local pages may reach local addresses, so this page cannot reach your machine's services"
            >
              <span className="min-w-0 flex-1 truncate font-mono text-[11.5px]">{host}</span>
              <span className="shrink-0 text-[11px] text-fg-subtle">Local pages only</span>
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem key={host} data-testid="inbox-browser-refused-allow" onSelect={() => void store.allowHost(host)}>
              <span className="min-w-0 flex-1 truncate font-mono text-[11.5px]">{host}</span>
              <span className="shrink-0 text-[11px] text-fg-subtle">Allow</span>
            </DropdownMenuItem>
          ),
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/**
 * A tab with nothing open yet, or no tab at all: where to start, and the hosts it may open. Without a tab it has its
 * own address field, which opens the first one.
 */
function StartPage({ allowedHosts, withField = false }: { allowedHosts: string[]; withField?: boolean }): JSX.Element {
  const store = useInboxBrowser()
  const [address, setAddress] = useState('')
  const list = useAddressHistory((url) => {
    setAddress(url)
    void store.open(url)
  })
  const submit = (event: FormEvent): void => {
    event.preventDefault()
    if (address.trim()) void store.open(address)
  }
  return (
    <div data-testid="inbox-browser-start" className="flex min-h-0 flex-1 flex-col items-center gap-2 overflow-y-auto px-6 py-10 text-center">
      <Globe aria-hidden className="h-6 w-6 text-fg-subtle" />
      <p className="text-[13px] text-fg-muted">Open the app you are working on, such as localhost:5173.</p>
      {withField && (
        <form className="mt-1 flex w-full max-w-[18rem] items-center gap-1.5" onSubmit={submit}>
          <div className="relative min-w-0 flex-1">
            <input
              {...list.props}
              value={address}
              onChange={(event) => {
                setAddress(event.target.value)
                list.typed(event.target.value)
              }}
              onKeyDown={(event) => void list.key(event)}
              placeholder="localhost:5173"
              spellCheck={false}
              autoComplete="off"
              aria-label="Address"
              data-testid="inbox-browser-start-address"
              className="h-7 w-full rounded-md border border-line bg-bg px-2 font-mono text-[12px] text-fg placeholder:text-fg-subtle focus:border-accent focus:outline-none"
            />
            <AddressHistoryList list={list} />
          </div>
          <Button type="submit" size="sm" variant="secondary" disabled={!address.trim()} data-testid="inbox-browser-start-open">
            Open
          </Button>
        </form>
      )}
      <p className="mt-1 text-[12px] text-fg-subtle">
        This browser opens localhost and 127.0.0.1{allowedHosts.length > 0 ? `, and ${allowedHosts.join(', ')}` : ''}.
        For other hosts, choose whether to allow the host or open the address in your system browser.
      </p>
    </div>
  )
}

/** The Browser view's contents: its row of tools and the page. */
export function InboxBrowser(): JSX.Element {
  const store = useInboxBrowser()
  const { tabs, activeId, allowedHosts } = store.state
  useEffect(() => useInboxBrowser.getState().init(), [])
  const tab = tabs.find((item) => item.id === activeId) ?? null
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="inbox-browser">
      {tab
        ? <BrowserToolbar key={tab.id} tab={tab} tabs={tabs} />
        : <SidebarTools>
            <span className={SIDEBAR_SAYS}>No page open</span>
            <SidebarTool label="New tab" data-testid="inbox-browser-new-tab" onClick={() => void store.newTab()}><Plus /></SidebarTool>
          </SidebarTools>}
      {store.error && (
        <p role="alert" className="mx-2 my-2 flex items-start gap-1.5 rounded-md bg-danger/10 px-2 py-1 text-[11.5px] text-danger">
          <AlertCircle aria-hidden className="mt-px h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 flex-1">{store.error}</span>
          <button type="button" aria-label="Dismiss" className="shrink-0 opacity-70 hover:opacity-100" onClick={store.clearError}>
            <X className="h-3 w-3" aria-hidden />
          </button>
        </p>
      )}
      {tab ? (
        <>
          <RefusedHosts tab={tab} />
          <div className="flex min-h-0 flex-1 flex-col">
            {tab.blocked ? (
              <BlockedPage tab={tab} />
            ) : tab.error ? (
              <div data-testid="inbox-browser-error" className="flex min-h-0 flex-1 flex-col items-center gap-3 px-6 py-10 text-center">
                <AlertCircle aria-hidden className="h-6 w-6 text-fg-subtle" />
                <p className="break-all text-[12px] text-fg-muted">{tab.error}</p>
                <Button size="sm" variant="secondary" onClick={() => void store.act(tab.id, 'reload')}>
                  <RotateCw aria-hidden className={ICON} />
                  Try again
                </Button>
              </div>
            ) : tab.url ? (
              <BrowserViewport tabId={tab.id} />
            ) : (
              <StartPage allowedHosts={allowedHosts} />
            )}
          </div>
        </>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <StartPage allowedHosts={allowedHosts} withField />
        </div>
      )}
    </div>
  )
}
