import { BrowserWindow, Menu, nativeImage, Tray, type WebContents } from 'electron'

// A red recording light with a white stop square. The system tray stays
// accessible when the window is minimized and never contains transcript text.
export function recordingTray(owner: WebContents, discard: () => void): Tray {
  const size = 18
  const pixels = Buffer.alloc(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = Math.abs(x - 8.5)
      const dy = Math.abs(y - 8.5)
      const radius = Math.hypot(dx, dy)
      if (radius > 9) continue
      const white = radius > 8 || Math.max(dx, dy) < 3
      pixels.writeUInt32LE(white ? 0xffffffff : 0xffdc2626, (y * size + x) * 4)
    }
  }
  const show = (): void => {
    if (owner.isDestroyed()) return
    const window = BrowserWindow.fromWebContents(owner)
    if (window?.isMinimized()) window.restore()
    window?.show()
  }
  const menu = Menu.buildFromTemplate([
    { label: 'MDE is recording', enabled: false },
    { label: 'Show MDE', click: show },
    { label: 'Discard recording', click: discard },
  ])
  const tray = new Tray(nativeImage.createFromBitmap(pixels, { width: size, height: size }))
  tray.setToolTip('MDE is recording dictation')
  tray.setContextMenu(menu)
  tray.on('click', show)
  return tray
}
