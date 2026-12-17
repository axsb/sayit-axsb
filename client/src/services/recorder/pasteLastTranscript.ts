// SayIt-Plus: "Paste last transcript" shortcut (branch own/paste-last-transcript).
//
// When a dictation was not inserted (focus lost, the app swallowed Ctrl+V, the fallback card was closed),
// one shortcut puts the newest history transcript at the current cursor again, through the same native
// paste path and fallback card as a normal dictation. Everything except the small hooks lives here.

import { getPTTPhysicalKeyStates } from '../bridge'
import { listHistory, type HistoryRecord } from '../store'

/** Setting key; empty = off (same convention as the translate / ask shortcuts). */
export const PASTE_LAST_SHORTCUT_KEY = 'shortcutPasteLast'
/** Event the Rust global shortcut emits (see VOICE_ACTION_SHORTCUTS in commands/shortcuts.rs). */
export const PASTE_LAST_EVENT = 'paste-last-transcript'

/** How many of the newest records to look at for one with text (failed runs are stored empty). */
const LOOKBACK = 5

/** The text that was (or would have been) pasted for a record: AI-cleaned text first, raw transcript second. */
export function recordText(record: Pick<HistoryRecord, 'llmText' | 'asrText' | 'isEmpty'>): string {
  if (record.isEmpty) return ''
  const text = record.llmText || record.asrText || ''
  return text.trim() ? text : ''
}

/** Newest history record with text, or '' if there is none (empty history or history turned off). */
export async function findLastTranscript(
  list: (query: { limit: number }) => Promise<HistoryRecord[]> = listHistory,
): Promise<string> {
  const records = await list({ limit: LOOKBACK })
  for (const record of records) {
    const text = recordText(record)
    if (text) return text
  }
  return ''
}

const MODIFIER_CODES = [
  'ControlLeft', 'ControlRight', 'ShiftLeft', 'ShiftRight',
  'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight',
]

/**
 * The global shortcut fires on key *press*, so its modifiers are still held when we paste. A held Shift or
 * Alt turns Ctrl+V into something else in many apps. Wait until no modifier is physically down
 * (at most `timeoutMs`; after that paste anyway, Rust also releases modifiers synthetically).
 */
export async function waitForModifiersReleased(
  timeoutMs = 1500,
  pollMs = 25,
  getStates: (codes: string[]) => Promise<boolean[]> = getPTTPhysicalKeyStates,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const states = await getStates(MODIFIER_CODES).catch(() => [] as boolean[])
    if (!states.some(Boolean)) return true
    if (Date.now() >= deadline) return false
    await new Promise((resolve) => setTimeout(resolve, pollMs))
  }
}
