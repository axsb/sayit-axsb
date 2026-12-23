// SayIt-Plus: the overlay pill with buttons (✕ discard, ✓ finish) that keeps one fixed width.
// Everything about its look is decided here; Overlay.tsx, OverlayService and window/pill_hit.rs only read it.

export type OverlayPillStyle = 'buttons' | 'classic'
export type OverlayPillSize = 'small' | 'large'
/** Color of the ✓ button: the last wave color, or plain white. */
export type OverlayPillCheck = 'wave' | 'white'

export interface OverlayPillSettings {
  style: OverlayPillStyle
  size: OverlayPillSize
  check: OverlayPillCheck
}

export const OVERLAY_PILL_KEY = 'overlayPill'
export const DEFAULT_OVERLAY_PILL: OverlayPillSettings = { style: 'buttons', size: 'small', check: 'wave' }

export interface OverlayPillMetrics {
  width: number
  height: number
  button: number
  icon: number
  barWidth: number
  barGap: number
  barMax: number
}

/** CSS px. The bars plus both buttons must fit into `width` (see overlayPill.test.ts). */
export const OVERLAY_PILL_METRICS: Record<OverlayPillSize, OverlayPillMetrics> = {
  small: { width: 96, height: 30, button: 18, icon: 12, barWidth: 2.4, barGap: 1.6, barMax: 17 },
  large: { width: 120, height: 38, button: 23, icon: 15, barWidth: 2.4, barGap: 2.4, barMax: 22 },
}

export const OVERLAY_PILL_BAR_COUNT = 10
/**
 * Height factor per bar. computeBarsFromPCM already lowers the edges a little (centerShape 0.15); together with
 * these factors the outer bars end up at 60 % of the middle.
 */
export const OVERLAY_PILL_BAR_SHAPE = [0.69, 0.83, 0.94, 0.99, 1, 1, 0.99, 0.94, 0.83, 0.69]
/** Bar height from computeBarsFromPCM (3 to 18) that fills barMax, so that peaks of normal speech get there. */
export const OVERLAY_PILL_BAR_FULL = 14
/** Space between the pill's edge and its buttons, border included. */
export const OVERLAY_PILL_INSET = 6
/** The window is click-through around the pill, so it can stay wide enough for the longest short message. */
export const OVERLAY_PILL_WINDOW_WIDTH = 360

export function normalizeOverlayPill(value: unknown): OverlayPillSettings {
  const raw = (value && typeof value === 'object' ? value : {}) as Partial<Record<keyof OverlayPillSettings, unknown>>
  return {
    style: raw.style === 'classic' || raw.style === 'buttons' ? raw.style : DEFAULT_OVERLAY_PILL.style,
    size: raw.size === 'large' || raw.size === 'small' ? raw.size : DEFAULT_OVERLAY_PILL.size,
    check: raw.check === 'white' || raw.check === 'wave' ? raw.check : DEFAULT_OVERLAY_PILL.check,
  }
}

export function sameOverlayPill(a: OverlayPillSettings, b: OverlayPillSettings): boolean {
  return a.style === b.style && a.size === b.size && a.check === b.check
}

/** Sent with every overlay update. width/height tell the native side which area takes clicks. */
export function overlayPillPayload(pill: OverlayPillSettings) {
  const { width, height } = OVERLAY_PILL_METRICS[pill.size]
  return { ...pill, width, height }
}
