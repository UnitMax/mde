import type { LiveCallKind } from '@shared/live'

/**
 * What a scene of the live view is and what it is told. A scene knows nothing of the Inbox, OpenCode or React: it gets
 * a cast of actors (the threads) and the events in their work, draws them however it likes into an element of its own,
 * and says where the names go. See "Live view" in docs/architecture.md for how to add one.
 */

export type LiveActorState = 'working' | 'waiting' | 'done' | 'failed'

/** A tool call an agent makes. */
export interface LiveCall {
  id: string
  kind: LiveCallKind
  label: string
  /** The subagent that made it; null for the thread's own agent. */
  agentId: string | null
}

/** A subagent at work for a thread. */
export interface LiveAgent {
  id: string
  /** What it was asked, in a few words. */
  name: string
  /** The subagent that started it; null when the thread's own agent did. */
  by: string | null
}

/** A thread on stage. */
export interface LiveActor {
  id: string
  title: string
  state: LiveActorState
  /** The calls that are running, those of its subagents among them. */
  calls: readonly LiveCall[]
  /** The subagents at work, in the order they started. */
  agents: readonly LiveAgent[]
}

export type LiveEvent =
  | { type: 'call'; actorId: string; call: LiveCall }
  | { type: 'call-ended'; actorId: string; call: LiveCall; ok: boolean }
  /** A subagent began, or came back with its answer. */
  | { type: 'agent'; actorId: string; agent: LiveAgent }
  | { type: 'agent-ended'; actorId: string; agent: LiveAgent; ok: boolean }
  /** An actor changed its state while on stage: it needs the person, was answered, finished or failed. */
  | { type: 'state'; actorId: string; from: LiveActorState; to: LiveActorState }

/** A place on the stage, in CSS pixels from its top left corner. */
export interface LivePoint {
  x: number
  y: number
}

/** Words the scene wants beside something it draws, such as what a call is about. */
export interface LiveCaption extends LivePoint {
  id: string
  text: string
  opacity: number
  tone: 'plain' | 'waiting' | 'failed'
  /** The most pixels it may take before it is cut; what fits a normal caption when left out. */
  width?: number
  /** The name of someone, such as a subagent, rather than of something they do. */
  name?: boolean
}

/** Where the words go after a frame. The player draws them as page text, so they are sharp and look alike in every scene. */
export interface LiveWords {
  /** The top middle of each actor's name, or its bottom middle with `above`. `width` is the most pixels it may take. An actor without a
   *  place has its name hidden. */
  names: ReadonlyMap<string, LivePoint & { above?: boolean; width?: number }>
  captions: readonly LiveCaption[]
}

export interface LiveStage {
  /** An empty element that fills the stage; the scene puts its canvases or elements in it. */
  host: HTMLElement
  /**
   * The system asks for less motion. The scene then shows how things are, without movement or flashes; it is only
   * asked for a frame now and then.
   */
  calm: boolean
  /** The scene cannot go on, for example because it lost the graphics card. The player starts it anew, or gives up. */
  fail: (error: Error) => void
}

/** A scene that is playing. */
export interface LivePerformance {
  /** The stage's size in CSS pixels; called before the first frame and on every change. */
  resize: (width: number, height: number, pixelRatio: number) => void
  /** Who is on stage, never more than the scene's `capacity`, in the order they joined. */
  cast: (actors: readonly LiveActor[]) => void
  /** Something happened to an actor on stage. The cast that goes with it was given just before. */
  event: (event: LiveEvent) => void
  /** Draws a frame. `time` and `dt` are seconds; time starts at 0 and stands still while the window is hidden. */
  frame: (time: number, dt: number) => LiveWords
  /** The computer cannot keep up: from 1 (all of it) down to 0.4. A scene without this always draws everything. */
  setDetail?: (detail: number) => void
  dispose: () => void
}

export interface LiveScene {
  /** Kept in the settings, so it never changes. */
  id: string
  label: string
  /** One line for the menu it is chosen from. */
  description: string
  /** Whether the words over it are light or dark. */
  tone: 'dark' | 'light'
  /** The color of the stage before the first frame, as `#rrggbb`. The window's own buttons are tinted to suit it. */
  ground: string
  /** How many actors it has room for. */
  capacity: number
  /** Loads the scene's code, which is only needed once it is shown. */
  load: () => Promise<(stage: LiveStage) => LivePerformance>
}
