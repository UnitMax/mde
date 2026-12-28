import { create } from 'zustand'
import { windowSettings } from '@/lib/window-settings'

const SCENE_SETTING = 'mde.live-view-scene'

interface Store {
  open: boolean
  /** The scene last chosen; null until one is. Kept between runs. */
  sceneId: string | null
  show: () => void
  close: () => void
  chooseScene: (id: string) => void
}

function savedScene(): string | null {
  try {
    return windowSettings.getItem(SCENE_SETTING)
  } catch {
    return null
  }
}

/** The live view: the agents at work, drawn as a scene over the whole window (`components/live/LiveView.tsx`). */
export const useLiveView = create<Store>((set) => ({
  open: false,
  sceneId: savedScene(),
  show: () => set({ open: true }),
  close: () => set({ open: false }),
  chooseScene: (sceneId) => {
    set({ sceneId })
    try {
      windowSettings.setItem(SCENE_SETTING, sceneId)
    } catch {
      // The choice then lasts until MDE is closed.
    }
  },
}))
