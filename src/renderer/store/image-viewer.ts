import { create } from 'zustand'
import type { ImageReadResponse } from '@shared/types'

/** One picture the image viewer can show, and where it came from. */
export interface ViewerImage {
  /** Says which picture it is; also its key in the image cache. */
  key: string
  /** What the capsule calls it: the alt text a reply gave it, or its file name. */
  name: string
  /** Its file name, when `name` is something else. */
  file?: string
  /** The filmstrip's group it belongs to, such as "You · 14:28". */
  group: string
  /** A small preview, shown until the picture itself is loaded. */
  thumbnail?: string
  mime?: string
  size?: number
  width?: number
  height?: number
  /** Reads the picture in full. */
  read: () => Promise<ImageReadResponse>
  /** Opens the picture's file in MDE's file viewer; absent for a picture that is no file of the folder. */
  openFile?: () => void
  /** Closes the viewer and scrolls to the message the picture is in, which `source` names. */
  reveal?: () => void
  source?: string
}

interface ImageViewerState {
  /** The pictures the viewer steps through and the one it shows, while it is open. */
  open: { images: ViewerImage[]; index: number } | null
  show: (images: ViewerImage[], index: number) => void
  go: (index: number) => void
  close: () => void
}

/** The full-window image viewer: one at a time, over everything. */
export const useImageViewer = create<ImageViewerState>((set) => ({
  open: null,
  show: (images, index) => {
    if (images.length === 0) return
    set({ open: { images, index: Math.max(0, Math.min(images.length - 1, index)) } })
  },
  go: (index) => set((state) => state.open
    ? { open: { ...state.open, index: Math.max(0, Math.min(state.open.images.length - 1, index)) } }
    : state),
  close: () => set({ open: null }),
}))

/** Opens the viewer at `key` among `images`, or at the first of them when none has that key. */
export function showImage(images: ViewerImage[], key: string): void {
  const index = images.findIndex((image) => image.key === key)
  useImageViewer.getState().show(images, Math.max(0, index))
}
