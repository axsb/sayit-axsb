// SayIt-Plus: settings row for the "Paste last transcript" shortcut.
// Registered in VOICE_ACTION_SHORTCUTS like translate / ask: key combinations go through the Rust global
// shortcut, a mouse button (side or middle) through the low-level hook.

import { useEffect, useState } from 'react'
import { useT } from '@/i18n/useT'
import * as bridge from '@/services/bridge'
import { refreshRecorderSettings } from '@/services/recorder'
import { PASTE_LAST_SHORTCUT_KEY } from '@/services/recorder/pasteLastTranscript'
import { getSetting, setSetting } from '@/services/store'
import { checkVoiceActionShortcut } from '@/services/voiceActions/shortcutConflicts'
import { ComboShortcutInput } from './ShortcutInputs'

export default function PasteLastShortcutRow() {
  const t = useT()
  const [value, setValue] = useState('')

  useEffect(() => {
    let alive = true
    getSetting<string>(PASTE_LAST_SHORTCUT_KEY, '')
      .then((saved) => { if (alive) setValue(saved) })
      .catch(() => {})
    return () => { alive = false }
  }, [])

  const save = async (next: string) => {
    setValue(next)
    await setSetting(PASTE_LAST_SHORTCUT_KEY, next)
    bridge.notifyShortcutsChanged()
    await refreshRecorderSettings()
  }

  return (
    <ComboShortcutInput
      layout="row"
      value={value}
      comboOnly
      allowMouseShortcut
      validate={(next) => checkVoiceActionShortcut(next, 'pasteLast')}
      onChange={(next) => { void save(next) }}
      label={t('pasteLast.title')}
      description={t('pasteLast.desc')}
    />
  )
}
