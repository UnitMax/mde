import { useEffect, useState } from 'react'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { loadImage, type LoadedImage } from '@/lib/image-cache'
import type { ViewerImage } from '@/store/image-viewer'

export type ImageLoad =
  | { status: 'loading' }
  | { status: 'ready'; image: LoadedImage }
  | { status: 'error'; error: string }

/**
 * Loads a picture through the shared cache while `enabled`. Null for no picture. A picture that is asked for again
 * after it loaded is there at once; a new `version` asks again (after the cache let go of it).
 */
export function useLoadedImage(image: Pick<ViewerImage, 'key' | 'read'> | null, enabled = true, version = 0): ImageLoad {
  const [state, setState] = useState<ImageLoad>({ status: 'loading' })
  const key = image?.key
  useEffect(() => {
    if (!image || !enabled) return
    let alive = true
    setState({ status: 'loading' })
    loadImage(image.key, image.read).then(
      (loaded) => { if (alive) setState({ status: 'ready', image: loaded }) },
      (error) => { if (alive) setState({ status: 'error', error: ipcErrorMessage(error, 'The image could not be loaded.') }) },
    )
    return () => { alive = false }
    // The picture is the same while its key is.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled, version])
  return state
}

/** Puts a loaded picture on the clipboard as PNG, drawn through a canvas so every kind copies the same way. */
export async function copyImage(image: LoadedImage): Promise<void> {
  const element = new Image()
  element.src = image.url
  await element.decode()
  const canvas = document.createElement('canvas')
  canvas.width = element.naturalWidth || image.width || 1
  canvas.height = element.naturalHeight || image.height || 1
  const context = canvas.getContext('2d')
  if (!context) throw new Error('The image could not be copied.')
  context.drawImage(element, 0, 0, canvas.width, canvas.height)
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('The image could not be copied.')
  await window.api.clipboard.writeImage(new Uint8Array(await blob.arrayBuffer()))
}
