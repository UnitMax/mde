/*
 * The camera looks at the towers' fronts as through a window: the plane they are in (z = 0) stays where it is on the
 * stage while the camera moves, and everything before and behind it shifts. So names and signs never tremble.
 */

/** The stage's height in units of the city, and how much of it is below the foot of the towers. */
export const VIEW_HEIGHT = 100
export const GROUND_BELOW = 20
/** How far the camera is from the towers' fronts. */
export const DISTANCE = 145
const NEAR = 30
const FAR = 900

export interface Eye {
  x: number
  y: number
}

/** Where the camera is after `time` seconds: it drifts slowly from side to side and a little up and down. */
export function eyeAt(time: number): Eye {
  return { x: 11 * Math.sin(time * 0.061), y: 23 + 3.5 * Math.sin(time * 0.043 + 1) }
}

/** The matrix (by columns, as WebGL wants it) from the city to the screen; `mirrored` shows it upside down below the street. */
export function cameraMatrix(eye: Eye, width: number, mirrored = false): Float32Array {
  const near = NEAR / DISTANCE
  const [left, right] = [(-width / 2 - eye.x) * near, (width / 2 - eye.x) * near]
  const [bottom, top] = [(-GROUND_BELOW - eye.y) * near, (VIEW_HEIGHT - GROUND_BELOW - eye.y) * near]
  const [a, b] = [2 * NEAR / (right - left), 2 * NEAR / (top - bottom)]
  const [c, d] = [(right + left) / (right - left), (top + bottom) / (top - bottom)]
  const [e, f] = [-(FAR + NEAR) / (FAR - NEAR), -2 * FAR * NEAR / (FAR - NEAR)]
  const flip = mirrored ? -1 : 1
  return new Float32Array([
    a, 0, 0, 0,
    0, b * flip, 0, 0,
    c, d, e, -1,
    -a * eye.x - c * DISTANCE, -b * eye.y - d * DISTANCE, -e * DISTANCE + f, DISTANCE,
  ])
}

/** Where a point of the city is on the screen, from -1 to 1 both ways. */
export function project(matrix: Float32Array, [x, y, z]: readonly [number, number, number]): { x: number; y: number } {
  const row = (index: number): number => matrix[index]! * x + matrix[index + 4]! * y + matrix[index + 8]! * z + matrix[index + 12]!
  return { x: row(0) / row(3), y: row(1) / row(3) }
}
