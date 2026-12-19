// Display only. Each recording gets a fresh scale, shared by both microphone indicators.
export function createWaveformMeter(): (peak: number) => number {
  const noiseFloor = 0.004
  const recent: number[] = []
  let height = 0

  return (peak) => {
    // At 10 readings per second, use three seconds of peaks. The 90th percentile
    // keeps an isolated click from shrinking the following words.
    recent.push(peak)
    if (recent.length > 30) recent.shift()
    const sorted = [...recent].sort((a, b) => a - b)
    const reference = Math.max(0.025, sorted[Math.ceil(sorted.length * 0.9) - 1] ?? peak)

    // Limit gain during pauses and leave a little headroom above typical speech.
    const signal = Math.max(0, peak - noiseFloor)
    const target = Math.min(1, 0.9 * Math.sqrt(signal / (reference - noiseFloor)))
    // Follow attacks immediately, then halve the remaining drop every 100 ms.
    height = target >= height ? target : (height + target) / 2
    return height
  }
}
