/** A canvas that fills the stage. */
export function stageCanvas(): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%'
  return canvas
}

export function plainContext(canvas: HTMLCanvasElement, alpha: boolean): CanvasRenderingContext2D {
  const context = canvas.getContext('2d', { alpha })
  if (!context) throw new Error('No canvas is available.')
  return context
}

/** Gives a canvas `by` pixels for every CSS pixel of a stage of this size. */
export function sizeCanvas(canvas: HTMLCanvasElement, width: number, height: number, by: number): void {
  canvas.width = Math.max(1, Math.round(width * by))
  canvas.height = Math.max(1, Math.round(height * by))
}

/** Lets a context draw in the stage's CSS pixels, whatever its canvas has. */
export function inPixels(context: CanvasRenderingContext2D, width: number, height: number): CanvasRenderingContext2D {
  context.setTransform(context.canvas.width / width, 0, 0, context.canvas.height / height, 0, 0)
  return context
}
