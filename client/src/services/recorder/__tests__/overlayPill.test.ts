import { describe, expect, it } from 'vitest'
import {
  DEFAULT_OVERLAY_PILL,
  normalizeOverlayPill,
  OVERLAY_PILL_BAR_COUNT,
  OVERLAY_PILL_BAR_SHAPE,
  OVERLAY_PILL_INSET,
  OVERLAY_PILL_METRICS,
  overlayPillPayload,
} from '../overlayPill'

describe('overlay pill settings', () => {
  it('falls back to the default for every field it cannot read', () => {
    expect(normalizeOverlayPill(undefined)).toEqual(DEFAULT_OVERLAY_PILL)
    expect(normalizeOverlayPill('large')).toEqual(DEFAULT_OVERLAY_PILL)
    expect(normalizeOverlayPill({ style: 'classic', size: 'huge', check: 'white' }))
      .toEqual({ style: 'classic', size: 'small', check: 'white' })
  })

  it('reads its own payload back', () => {
    const pill = { style: 'buttons', size: 'large', check: 'white' } as const
    expect(normalizeOverlayPill(overlayPillPayload(pill))).toEqual(pill)
  })

  it.each(['small', 'large'] as const)('%s: buttons, wave and countdown fit into the fixed width', (size) => {
    const m = OVERLAY_PILL_METRICS[size]
    const free = m.width - 2 * OVERLAY_PILL_INSET - 2 * m.button
    const wave = OVERLAY_PILL_BAR_COUNT * m.barWidth + (OVERLAY_PILL_BAR_COUNT - 1) * m.barGap
    // at least 4.5 px of air between the wave and each button
    expect(wave + 9).toBeLessThanOrEqual(free)
    expect(OVERLAY_PILL_BAR_SHAPE).toHaveLength(OVERLAY_PILL_BAR_COUNT)
    expect(m.button).toBeLessThan(m.height)
    // the wave is almost as tall as the buttons, never taller
    expect(m.button - m.barMax).toBe(1)
  })
})
