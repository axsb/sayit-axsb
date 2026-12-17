// SayIt-Plus: helpers of the "Paste last transcript" shortcut.
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../bridge', () => ({ getPTTPhysicalKeyStates: vi.fn(async () => []) }))
vi.mock('../../store', () => ({ listHistory: vi.fn(async () => []) }))

import { findLastTranscript, recordText, waitForModifiersReleased } from '../pasteLastTranscript'

describe('recordText', () => {
  it('prefers the AI-cleaned text, falls back to the raw transcript', () => {
    expect(recordText({ llmText: 'clean', asrText: 'raw' })).toBe('clean')
    expect(recordText({ llmText: '', asrText: 'raw' })).toBe('raw')
  })
  it('ignores empty and whitespace-only records', () => {
    expect(recordText({ llmText: 'x', asrText: 'x', isEmpty: true })).toBe('')
    expect(recordText({ llmText: '  ', asrText: '' })).toBe('')
  })
})

describe('findLastTranscript', () => {
  it('returns the first record with text and asks for a few records only', async () => {
    const list = vi.fn(async () => [
      { id: '1', asrText: '', llmText: '', isEmpty: true, timestamp: 2 },
      { id: '2', asrText: 'hello', llmText: 'Hello.', timestamp: 1 },
    ] as never)
    await expect(findLastTranscript(list)).resolves.toBe('Hello.')
    expect(list).toHaveBeenCalledWith({ limit: 5 })
  })
  it('returns an empty string for an empty history', async () => {
    await expect(findLastTranscript(async () => [])).resolves.toBe('')
  })
})

describe('waitForModifiersReleased', () => {
  it('returns as soon as no modifier is held', async () => {
    const states = vi.fn()
      .mockResolvedValueOnce([true, false])
      .mockResolvedValueOnce([false, false])
    await expect(waitForModifiersReleased(1000, 1, states)).resolves.toBe(true)
    expect(states).toHaveBeenCalledTimes(2)
  })
  it('gives up after the timeout', async () => {
    await expect(waitForModifiersReleased(20, 5, async () => [true])).resolves.toBe(false)
  })
})
