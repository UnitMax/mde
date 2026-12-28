import type { LiveScene } from './scene'

/** Every scene of the live view, in the order they are offered; the first is shown until another is chosen. */
export const LIVE_SCENES: readonly LiveScene[] = [
  {
    id: 'storm',
    label: 'Storm',
    description: 'Clouds over a dark sea; every tool call is a bolt of lightning.',
    tone: 'dark',
    ground: '#070a11',
    capacity: 8,
    load: () => import('./storm').then((module) => module.createStorm),
  },
]

/** The scene with this ID, or the first one when there is none (any more). */
export function liveScene(id: string | null, scenes: readonly LiveScene[] = LIVE_SCENES): LiveScene {
  return scenes.find((scene) => scene.id === id) ?? scenes[0]!
}
