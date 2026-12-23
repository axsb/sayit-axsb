// SayIt-Plus: the overlay pill with ✕ and ✓. Its width never changes: warnings go into a line above it,
// and the elapsed time only shows up as a countdown in the last minute.
// Used by the real overlay and by the preview in Settings → Appearance.

import type { MouseEvent, ReactNode } from 'react'
import { Check, Sparkles, X } from 'lucide-react'
import { useT } from '@/i18n/useT'
import {
  OVERLAY_PILL_BAR_COUNT,
  OVERLAY_PILL_BAR_FULL,
  OVERLAY_PILL_BAR_SHAPE,
  OVERLAY_PILL_INSET,
  OVERLAY_PILL_METRICS,
  type OverlayPillSettings,
} from '@/services/recorder/overlayPill'

export type ButtonPillPhase = 'preparing' | 'listening' | 'transcribing' | 'cleanup'

const ALERT_COLOR = { warn: '#fbbf24', error: '#f87171' } as const

interface ButtonPillProps {
  pill: OverlayPillSettings
  phase: ButtonPillPhase
  bars: number[]
  palette: string[]
  /** Color of the dots and the star; brighter than the wave where that one is too dark on black. */
  workColor: string
  /** Set in the last minute only; replaces the wave. */
  countdown?: string
  urgent?: boolean
  /** Shown in a line above the pill (microphone muted, still waiting, …). */
  note?: string
  noteTone?: 'warn' | 'error'
  onCancel?: () => void
  onConfirm?: () => void
}

// The overlay window never takes the keyboard focus; the button must not ask for it either.
const keepFocus = (event: MouseEvent) => event.preventDefault()

export function ButtonPill({
  pill, phase, bars, palette, workColor, countdown, urgent = false, note, noteTone = 'warn', onCancel, onConfirm,
}: ButtonPillProps) {
  const t = useT()
  const m = OVERLAY_PILL_METRICS[pill.size]
  const accent = palette[palette.length - 1] ?? '#f1f5f9'
  const recording = phase === 'preparing' || phase === 'listening'
  const buttonSize = { width: m.button, height: m.button }

  let middle: ReactNode
  if (phase === 'preparing') {
    middle = <PillDots color="var(--overlay-text-dim)" />
  } else if (phase === 'transcribing') {
    middle = <PillDots color={workColor} label={t('overlayPill.transcribing')} />
  } else if (phase === 'cleanup') {
    middle = (
      <span role="img" aria-label={t('overlay.processingAi')} className="flex items-center gap-[3px]" style={{ color: workColor }}>
        <Sparkles className="overlay-ai-sparkle" style={{ width: m.icon + 3, height: m.icon + 3 }} strokeWidth={2.2} aria-hidden />
        <span className="overlay-pill-cleanup-line" style={{ width: m.button, backgroundColor: workColor }} aria-hidden />
      </span>
    )
  } else if (countdown) {
    middle = (
      <span
        className={`text-xs font-semibold tabular-nums${urgent ? ' overlay-breathe' : ''}`}
        style={{ color: urgent ? '#fb923c' : '#fbbf24' }}
      >
        {countdown}
      </span>
    )
  } else {
    middle = (
      <span className="flex items-center" style={{ gap: m.barGap, height: m.barMax }} aria-hidden>
        {Array.from({ length: OVERLAY_PILL_BAR_COUNT }, (_, index) => {
          const level = Math.min(OVERLAY_PILL_BAR_FULL, Math.max(3, bars[index] ?? 3)) / OVERLAY_PILL_BAR_FULL
          return (
            <span
              key={index}
              className="rounded-full"
              style={{
                width: m.barWidth,
                height: Math.max(3, level * m.barMax * OVERLAY_PILL_BAR_SHAPE[index]),
                backgroundColor: note && noteTone === 'error' ? ALERT_COLOR.error : palette[index],
                opacity: 0.7 + level * 0.3,
                transition: 'height 80ms linear, opacity 80ms linear',
              }}
            />
          )
        })}
      </span>
    )
  }

  return (
    <>
      {note && (
        <span
          key={note}
          className="max-w-[calc(100vw-16px)] truncate rounded-full border px-3 py-1 text-xs"
          style={{ background: 'var(--overlay-bg)', borderColor: 'var(--overlay-border)', color: ALERT_COLOR[noteTone] }}
        >
          {note}
        </span>
      )}
      <div
        className="pointer-events-auto flex shrink-0 items-center justify-between rounded-full border"
        style={{
          width: m.width,
          height: m.height,
          padding: `0 ${OVERLAY_PILL_INSET - 1}px`,
          background: 'var(--overlay-bg)',
          borderColor: note ? ALERT_COLOR[noteTone] : 'var(--overlay-border)',
        }}
      >
        <button
          type="button"
          tabIndex={-1}
          aria-label={t('overlayPill.discard')}
          onMouseDown={keepFocus}
          onClick={onCancel}
          className="overlay-pill-button bg-zinc-700 text-white"
          style={buttonSize}
        >
          <X style={{ width: m.icon, height: m.icon }} strokeWidth={2.6} aria-hidden />
        </button>
        {middle}
        <button
          type="button"
          tabIndex={-1}
          aria-label={t('overlayPill.finish')}
          aria-disabled={!recording}
          onMouseDown={keepFocus}
          onClick={recording ? onConfirm : undefined}
          className={`overlay-pill-button${recording ? '' : ' overlay-pill-button-idle'}`}
          style={{ ...buttonSize, backgroundColor: pill.check === 'white' ? '#ffffff' : accent, color: '#0b0b0c' }}
        >
          <Check style={{ width: m.icon, height: m.icon }} strokeWidth={3} aria-hidden />
        </button>
      </div>
    </>
  )
}

/** Short messages (Canceled, no speech, errors) in the same shape and height. */
export function ButtonPillMessage({ pill, text, color }: { pill: OverlayPillSettings; text: string; color: string }) {
  const m = OVERLAY_PILL_METRICS[pill.size]
  return (
    <div
      className="flex max-w-[calc(100vw-8px)] items-center justify-center rounded-full border px-3.5 text-xs"
      style={{ minWidth: m.width, height: m.height, background: 'var(--overlay-bg)', borderColor: 'var(--overlay-border)', color }}
    >
      <span className="truncate">{text}</span>
    </div>
  )
}

function PillDots({ color, label }: { color: string; label?: string }) {
  return (
    <span className="flex items-center gap-1" {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}>
      {[0, 1, 2].map((index) => (
        <span
          key={index}
          className="overlay-pill-dot"
          style={{ backgroundColor: color, animationDelay: `${index * 160}ms` }}
        />
      ))}
    </span>
  )
}
