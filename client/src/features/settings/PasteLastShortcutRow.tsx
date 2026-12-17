// SayIt-Plus: settings row for the "Paste last transcript" shortcut (branch own/paste-last-transcript).
// Key combinations go through the Rust global-shortcut table (like translate / ask); a mouse button (side or
// middle) goes through the small hook in src-tauri/src/paste_last_mouse.rs.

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
