import { useEffect, useMemo, useRef, useState } from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { Clapperboard, X } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { ElapsedTime } from '@/components/ElapsedTime'
import { inboxStatusChip } from '@/lib/inbox'
import { reducedMotion } from '@/lib/reduced-motion'
import { cn } from '@/lib/utils'
import { syncWindowChrome } from '@/lib/window-chrome'
import { LiveCast } from '@/live/cast'
import { LivePlayer } from '@/live/player'
import type { LiveActor, LiveScene } from '@/live/scene'
import { liveScene, LIVE_SCENES } from '@/live/scenes'
import { useLiveView } from '@/store/live-view'
import { isShortcut, useShortcutLabel } from '@/store/shortcuts'
import { useWorkspace } from '@/store/workspace'
import { getTerminalSettings } from '@/terminal/terminal-settings'

const TONE_COLORS = { waiting: 'text-(--live-waiting)', failed: 'text-(--live-failed)', done: 'text-(--live-done)', working: 'text-(--live-muted)' }
const ROUND = 'grid h-8 w-8 place-items-center rounded-full bg-(--live-veil) text-(--live-muted) outline-none transition-colors hover:text-(--live-fg) focus-visible:ring-2 focus-visible:ring-(--live-fg)'

/**
 * The live view: the agents at work, drawn as a scene over the whole window. Mounted once; it also listens for its
 * key. Which scenes there are is said in `live/scenes.ts`, and the scene draws everything but the words.
 */
export function LiveView({ scenes = LIVE_SCENES }: { scenes?: readonly LiveScene[] }): JSX.Element | null {
  const open = useLiveView((state) => state.open)
  const sceneId = useLiveView((state) => state.sceneId)
  const close = useLiveView((state) => state.close)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!isShortcut(event, 'live-view')) return
      const view = useLiveView.getState()
      const focused = document.activeElement
      // In a terminal the key is the program's, and an open dialog keeps the keyboard.
      if (!view.open && (focused?.closest('.xterm') || document.querySelector('[role="dialog"], [role="alertdialog"]'))) return
      event.preventDefault()
      event.stopPropagation()
      if (event.repeat) return
      if (view.open) view.close()
      else view.show()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [])
  if (!open) return null
  const scene = liveScene(sceneId, scenes)
  return (
    <DialogPrimitive.Root open onOpenChange={(next) => { if (!next) close() }}>
      {/* Another scene is another stage: nothing of the last one is left in it. */}
      <LiveStageView key={scene.id} scene={scene} scenes={scenes} />
    </DialogPrimitive.Root>
  )
}

function LiveStageView({ scene, scenes }: { scene: LiveScene; scenes: readonly LiveScene[] }): JSX.Element {
  const close = useLiveView((state) => state.close)
  const chooseScene = useLiveView((state) => state.chooseScene)
  const key = useShortcutLabel('live-view')
  const threads = useWorkspace((state) => state.inboxThreads)
  const [stage, setStage] = useState<HTMLDivElement | null>(null)
  const captions = useRef<HTMLDivElement | null>(null)
  const names = useRef(new Map<string, HTMLElement>())
  const [cast, setCast] = useState<{ actors: LiveActor[]; unseen: number }>({ actors: [], unseen: 0 })
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!stage || !captions.current) return
    const members = new LiveCast()
    const player = new LivePlayer({
      scene,
      stage,
      captions: captions.current,
      name: (id) => names.current.get(id) ?? null,
      calm: reducedMotion(),
      onFail: (error) => {
        console.error('The live view could not be shown:', error)
        setFailed(true)
      },
    })
    const tell = (events: ReturnType<LiveCast['threads']>): void => {
      const next = members.onStage(scene.capacity)
      setCast(next)
      player.cast(next.actors)
      const present = new Set(next.actors.map((actor) => actor.id))
      for (const event of events) if (present.has(event.actorId)) player.event(event)
    }
    tell(members.threads(useWorkspace.getState().inboxThreads))
    const stopThreads = useWorkspace.subscribe((state, before) => {
      if (state.inboxThreads !== before.inboxThreads) tell(members.threads(state.inboxThreads))
      // A thread opened some other way, such as from a toast, is what the person wants to see now.
      if (state.selectedInboxThreadId !== before.selectedInboxThreadId) close()
    })
    const stopActivity = window.api.live.onActivity((activity) => {
      const events = members.activity(activity)
      if (events.length > 0) tell(events)
    })
    void window.api.live.watch(true).catch(() => undefined)
    return () => {
      void window.api.live.watch(false).catch(() => undefined)
      stopActivity()
      stopThreads()
      player.dispose()
    }
  }, [stage, scene, close])

  // The window's own buttons lie over the scene, so they take their color from it while it is there.
  useEffect(() => {
    void window.api.windowChrome.set({ color: scene.ground, symbolColor: scene.tone === 'dark' ? '#b4c1d6' : '#465064' }).catch(() => undefined)
    return () => syncWindowChrome(getTerminalSettings().theme)
  }, [scene])

  const byId = useMemo(() => new Map(threads.map((thread) => [thread.id, thread])), [threads])
  const openThread = (id: string): void => {
    close()
    useWorkspace.getState().selectInboxThread(id)
  }

  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Content
        aria-describedby={undefined}
        data-testid="live-view"
        data-scene={scene.id}
        data-tone={scene.tone}
        className="live-view fixed inset-0 z-[70] overflow-hidden outline-none"
        style={{ backgroundColor: scene.ground }}
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          ;(event.currentTarget as HTMLElement | null)?.focus()
        }}
      >
        <DialogPrimitive.Title className="sr-only">Live view</DialogPrimitive.Title>
        <div ref={setStage} aria-hidden data-testid="live-stage" className="absolute inset-0" />
        <div ref={captions} aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden" />
        <div className="app-drag absolute inset-x-0 top-0 h-(--window-row)" />
        <ul aria-label="Threads" className={cn(failed ? 'absolute inset-x-0 top-1/3 flex flex-wrap justify-center gap-6 px-8' : 'contents')}>
          {cast.actors.map((actor) => {
            const thread = byId.get(actor.id)
            return (
              <li
                key={actor.id}
                ref={(element) => { if (element) names.current.set(actor.id, element); else names.current.delete(actor.id) }}
                className={failed ? undefined : 'live-name invisible @container'}
                style={{ width: failed ? undefined : `min(13rem, ${(88 / Math.max(1, cast.actors.length)).toFixed(1)}vw)` }}
              >
                <button
                  type="button"
                  data-testid={`live-thread-${actor.id}`}
                  data-state={actor.state}
                  title={`Open “${actor.title}”`}
                  onClick={() => openThread(actor.id)}
                  className="block w-full rounded-lg px-2 py-1 text-center outline-none transition-colors hover:bg-(--live-veil) focus-visible:ring-2 focus-visible:ring-(--live-fg)"
                >
                  <span className="line-clamp-2 text-[13px] font-semibold leading-snug [overflow-wrap:anywhere]">{actor.title}</span>
                  <span className={cn('block truncate text-[12px] leading-snug', TONE_COLORS[actor.state])}>
                    {actor.state === 'done' ? 'Done' : (thread && inboxStatusChip(thread)?.label) ?? 'Working'}
                    {actor.state === 'working' && thread?.workingSince !== undefined && <span className="hidden @min-[7.5rem]:inline"> · <ElapsedTime since={thread.workingSince} /></span>}
                  </span>
                  {actor.agents.length > 0 && (
                    <span className="block truncate text-[12px] leading-snug text-(--live-muted)">
                      {actor.agents.length} {actor.agents.length === 1 ? 'subagent' : 'subagents'}
                    </span>
                  )}
                </button>
              </li>
            )
          })}
        </ul>
        {(cast.actors.length === 0 || failed) && (
          <div className="pointer-events-none absolute inset-x-0 top-[44%] px-8 text-center" role="status">
            <p className="text-[15px] font-medium">{failed ? 'This scene needs the graphics card, which MDE cannot use right now.' : 'All quiet'}</p>
            {!failed && <p className="mt-1 text-[13px] text-(--live-muted)">Threads appear here when an agent starts to work.</p>}
          </div>
        )}
        {cast.unseen > 0 && (
          <p data-testid="live-unseen" className="absolute bottom-4 left-4 rounded-full bg-(--live-veil) px-3 py-1 text-[12px] text-(--live-muted)">
            {cast.unseen} more {cast.unseen === 1 ? 'thread is' : 'threads are'} working
          </p>
        )}
        <div className="absolute bottom-4 right-4 flex gap-2">
          {scenes.length > 1 && (
            <DropdownMenu>
              <DropdownMenuTrigger className={ROUND} aria-label="Choose a scene" title="Choose a scene" data-testid="live-scenes">
                <Clapperboard aria-hidden className="h-4 w-4" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" side="top" className="z-[80]">
                <DropdownMenuRadioGroup value={scene.id} onValueChange={chooseScene}>
                  {scenes.map((item) => (
                    <DropdownMenuRadioItem key={item.id} value={item.id} title={item.description}>{item.label}</DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          <DialogPrimitive.Close className={ROUND} aria-label="Close the live view" title={`Close (Esc${key.text && ` or ${key.text}`})`} data-testid="live-close">
            <X aria-hidden className="h-4 w-4" />
          </DialogPrimitive.Close>
        </div>
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  )
}
