import { describe, expect, it } from 'vitest'
import { PIXEL_ICONS, PIXEL_ICON_SIZE, pixelIconLayers } from '../src/renderer/lib/pixel-icons'
import { INBOX_FOLDER_SYMBOLS } from '../src/shared/inbox-folder-icons'

describe('pixel icons', () => {
  it('draws every picture the picker offers, and no other', () => {
    expect(Object.keys(PIXEL_ICONS).sort()).toEqual(INBOX_FOLDER_SYMBOLS.map((option) => option.id).sort())
  })

  it.each(Object.entries(PIXEL_ICONS))('%s: is a full square, and every cell drawn has a color', (id, icon) => {
    expect(icon.rows).toHaveLength(PIXEL_ICON_SIZE)
    for (const row of icon.rows) expect(row).toHaveLength(PIXEL_ICON_SIZE)
    // The area of the paths is the number of cells that are not ground: a letter without a color would be missing.
    const cells = icon.rows.join('').replaceAll('.', '').length
    const drawn = pixelIconLayers(id as keyof typeof PIXEL_ICONS)
      .flatMap((layer) => Array.from(layer.d.matchAll(/h(\d+)v1/g), (run) => Number(run[1])))
      .reduce((sum, run) => sum + run, 0)
    expect(drawn).toBe(cells)
  })
})
