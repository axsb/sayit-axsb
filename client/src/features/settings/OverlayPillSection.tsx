// SayIt-Plus: Settings → Appearance → look of the overlay pill (buttons or classic, size, color of ✓) with a preview
// of every step. The preview uses the real component, so it cannot drift away from the overlay.

import { useEffect, useMemo, useState } from 'react'
import { Segmented } from '@/components/ui/segmented'
import { useT } from '@/i18n/useT'
import { buildWavePalette, getWaveThinkingColor, type CustomWaveColors, type OverlayWaveTheme } from '@/lib/overlayWaveColors'
import { ButtonPill, type ButtonPillPhase } from '@/overlay/ButtonPill'
import { OVERLAY_PILL_BAR_COUNT, type OverlayPillSettings } from '@/services/recorder/overlayPill'
import { SettingsRow } from './SettingsLayout'

export function OverlayPillPreview({ pill, theme, customWave }: {
  pill: OverlayPillSettings
  theme: OverlayWaveTheme
  customWave: CustomWaveColors
}) {
  const t = useT()
  const palette = useMemo(() => buildWavePalette(OVERLAY_PILL_BAR_COUNT, theme, customWave), [theme, customWave])
  const [bars, setBars] = useState<number[]>(() => Array(OVERLAY_PILL_BAR_COUNT).fill(8))

  useEffect(() => {
    const timer = setInterval(() => {
      setBars((prev) => prev.map((height) => height + (3 + Math.random() * 12 - height) * 0.35))
    }, 80)
    return () => clearInterval(timer)
  }, [])

  const steps: Array<{ phase: ButtonPillPhase; label: string }> = [
    { phase: 'listening', label: t('overlayPill.recording') },
    { phase: 'transcribing', label: t('overlayPill.transcribing') },
    { phase: 'cleanup', label: t('overlay.processingAi') },
  ]
  return (
    <div className="flex flex-wrap items-end justify-center gap-x-8 gap-y-4">
      {steps.map(({ phase, label }) => (
        <div key={phase} className="flex flex-col items-center gap-2.5">
          <div className="pointer-events-none [&_*]:pointer-events-none" aria-hidden>
            <ButtonPill pill={pill} phase={phase} bars={bars} palette={palette} workColor={getWaveThinkingColor(theme, customWave)} />
          </div>
          <span className="text-xs text-muted-foreground">{label}</span>
        </div>
      ))}
    </div>
  )
}

export function OverlayPillRows({ pill, onChange, animated }: {
  pill: OverlayPillSettings
  onChange: (next: OverlayPillSettings) => void
  animated: boolean
}) {
  const t = useT()
  return (
    <>
      <SettingsRow
        titleId="overlay-pill-style-label"
        title={t('overlayPill.style')}
        description={t('overlayPill.styleDesc')}
        control={(
          <Segmented
            labelledBy="overlay-pill-style-label"
            value={pill.style}
            options={[
              { value: 'buttons', label: t('overlayPill.style.buttons') },
              { value: 'classic', label: t('overlayPill.style.classic') },
            ]}
            onChange={(style) => onChange({ ...pill, style })}
            animated={animated}
            size="sm"
          />
        )}
      />
      {pill.style === 'buttons' && (
        <>
          <SettingsRow
            titleId="overlay-pill-size-label"
            title={t('overlayPill.size')}
            control={(
              <Segmented
                labelledBy="overlay-pill-size-label"
                value={pill.size}
                options={[
                  { value: 'small', label: t('overlayPill.size.small') },
                  { value: 'large', label: t('overlayPill.size.large') },
                ]}
                onChange={(size) => onChange({ ...pill, size })}
                animated={animated}
                size="sm"
              />
            )}
          />
          <SettingsRow
            titleId="overlay-pill-check-label"
            title={t('overlayPill.check')}
            control={(
              <Segmented
                labelledBy="overlay-pill-check-label"
                value={pill.check}
                options={[
                  { value: 'wave', label: t('overlayPill.check.wave') },
                  { value: 'white', label: t('overlayPill.check.white') },
                ]}
                onChange={(check) => onChange({ ...pill, check })}
                animated={animated}
                size="sm"
              />
            )}
          />
        </>
      )}
    </>
  )
}
