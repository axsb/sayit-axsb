import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MediaPauseResult } from '../../bridge'

const mocks = vi.hoisted(() => ({
  muteSystemOutput: vi.fn(() => Promise.resolve(true)),
  restoreSystemOutput: vi.fn(() => Promise.resolve(true)),
  prewarmMediaControl: vi.fn(() => Promise.resolve(true)),
  pauseMediaPlayback: vi.fn((_token: string, _checkAudible: boolean) => Promise.resolve({
    paused: ['Spotify.exe'],
    audible: null,
    skipped: false,
  } as MediaPauseResult)),
  resumeMediaPlayback: vi.fn((_token: string) => Promise.resolve(1)),
}))

vi.mock('../../bridge', () => mocks)
vi.mock('../../debugLog', () => ({ addRuntimeEvent: vi.fn() }))

import { OUTPUT_QUIET_DELAY_MS, SystemOutputQuieter, planOutputQuieting } from '../outputQuieting'
// 源码当字符串读进来，钉住 RecorderOrchestrator 的接线（同 noTextNeverShowsCard.test.ts）。
import ORCHESTRATOR_SOURCE from '../RecorderOrchestrator.ts?raw'

const allBridgeCalls = () => Object.values(mocks).reduce((sum, fn) => sum + fn.mock.calls.length, 0)

/** 让已 resolve 的 IPC 结果跑完 then 回调。 */
async function flushPromises() {
  for (let i = 0; i < 5; i++) await Promise.resolve()
}

function deferredPause() {
  let resolve!: (result: MediaPauseResult) => void
  mocks.pauseMediaPlayback.mockImplementationOnce(() => new Promise((r) => { resolve = r }))
  return (audible: boolean | null) => resolve({ paused: ['Spotify.exe'], audible, skipped: false })
}

function quieter(settings: { muteSystemAudio: boolean; pauseMedia: boolean }, recording = () => true) {
  const q = new SystemOutputQuieter(recording)
  q.updateSettings(settings)
  return q
}

describe('录音期间让外放安静：两个开关的组合', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    for (const fn of Object.values(mocks)) fn.mockClear()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('计划与设置页的四种组合一一对应', () => {
    expect(planOutputQuieting({ muteSystemAudio: false, pauseMedia: false })).toBeNull()
    expect(planOutputQuieting({ muteSystemAudio: true, pauseMedia: false }))
      .toEqual({ muteNow: true, pauseMedia: false, releaseMuteIfSilent: false })
    expect(planOutputQuieting({ muteSystemAudio: false, pauseMedia: true }))
      .toEqual({ muteNow: false, pauseMedia: true, releaseMuteIfSilent: false })
    expect(planOutputQuieting({ muteSystemAudio: true, pauseMedia: true }))
      .toEqual({ muteNow: true, pauseMedia: true, releaseMuteIfSilent: true })
  })

  /** 硬性要求：开关关着时录音链路上不能多出任何原生调用。 */
  it('两个都关：不建定时器、不发任何 IPC', () => {
    const q = quieter({ muteSystemAudio: false, pauseMedia: false })
    q.schedule()
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(10_000)
    q.restore()
    expect(allBridgeCalls()).toBe(0)
  })

  it('只开静音：与原有行为一致，提示音之后静音、结束恢复', () => {
    const q = quieter({ muteSystemAudio: true, pauseMedia: false })
    q.schedule()
    vi.advanceTimersByTime(OUTPUT_QUIET_DELAY_MS - 1)
    expect(mocks.muteSystemOutput).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(mocks.muteSystemOutput).toHaveBeenCalledTimes(1)
    q.restore()
    expect(mocks.restoreSystemOutput).toHaveBeenCalledTimes(1)
    expect(mocks.prewarmMediaControl).not.toHaveBeenCalled()
    expect(mocks.pauseMediaPlayback).not.toHaveBeenCalled()
    expect(mocks.resumeMediaPlayback).not.toHaveBeenCalled()
  })

  it('只开暂停：提示音之后暂停，不测电平、不静音；结束用同一个 token 恢复', async () => {
    const q = quieter({ muteSystemAudio: false, pauseMedia: true })
    q.schedule()
    vi.advanceTimersByTime(OUTPUT_QUIET_DELAY_MS)
    expect(mocks.pauseMediaPlayback).toHaveBeenCalledTimes(1)
    const [token, checkAudible] = mocks.pauseMediaPlayback.mock.calls[0]
    expect(checkAudible).toBe(false)
    await flushPromises()
    q.restore()
    expect(mocks.resumeMediaPlayback).toHaveBeenCalledWith(token)
    expect(mocks.muteSystemOutput).not.toHaveBeenCalled()
    expect(mocks.restoreSystemOutput).not.toHaveBeenCalled()
  })

  it('打开暂停开关时在后台预热一次，之后不再重复', () => {
    const q = quieter({ muteSystemAudio: false, pauseMedia: true })
    q.updateSettings({ muteSystemAudio: true, pauseMedia: true })
    expect(mocks.prewarmMediaControl).toHaveBeenCalledTimes(1)
  })

  it('两个都开、暂停后已无声音：先静音，确认安静后把声音还回去', async () => {
    const answer = deferredPause()
    const q = quieter({ muteSystemAudio: true, pauseMedia: true })
    q.schedule()
    vi.advanceTimersByTime(OUTPUT_QUIET_DELAY_MS)
    expect(mocks.muteSystemOutput).toHaveBeenCalledTimes(1)
    expect(mocks.pauseMediaPlayback.mock.calls[0][1]).toBe(true)
    expect(mocks.muteSystemOutput.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.pauseMediaPlayback.mock.invocationCallOrder[0])

    answer(false)
    await flushPromises()
    expect(mocks.restoreSystemOutput).toHaveBeenCalledTimes(1)

    q.restore()
    // 声音早已还回去，结束时只恢复媒体
    expect(mocks.restoreSystemOutput).toHaveBeenCalledTimes(1)
    expect(mocks.resumeMediaPlayback).toHaveBeenCalledTimes(1)
  })

  it('两个都开、暂停后仍有声音（如通话）：保持静音直到结束；结束时先还声音再恢复媒体', async () => {
    const answer = deferredPause()
    const q = quieter({ muteSystemAudio: true, pauseMedia: true })
    q.schedule()
    vi.advanceTimersByTime(OUTPUT_QUIET_DELAY_MS)
    answer(true)
    await flushPromises()
    expect(mocks.restoreSystemOutput).not.toHaveBeenCalled()

    q.restore()
    expect(mocks.restoreSystemOutput).toHaveBeenCalledTimes(1)
    expect(mocks.resumeMediaPlayback).toHaveBeenCalledTimes(1)
    expect(mocks.restoreSystemOutput.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.resumeMediaPlayback.mock.invocationCallOrder[0])
  })

  it('两个都开、电平查不出来：宁可保持静音', async () => {
    const answer = deferredPause()
    const q = quieter({ muteSystemAudio: true, pauseMedia: true })
    q.schedule()
    vi.advanceTimersByTime(OUTPUT_QUIET_DELAY_MS)
    answer(null)
    await flushPromises()
    expect(mocks.restoreSystemOutput).not.toHaveBeenCalled()
  })

  it('暂停失败：静音照常，结束时照常恢复', async () => {
    mocks.pauseMediaPlayback.mockImplementationOnce(() => Promise.reject(new Error('SMTC unavailable')))
    const q = quieter({ muteSystemAudio: true, pauseMedia: true })
    q.schedule()
    vi.advanceTimersByTime(OUTPUT_QUIET_DELAY_MS)
    await flushPromises()
    expect(mocks.restoreSystemOutput).not.toHaveBeenCalled()
    q.restore()
    expect(mocks.restoreSystemOutput).toHaveBeenCalledTimes(1)
  })

  it('短按（定时器到点前就结束）：什么都不动', () => {
    const q = quieter({ muteSystemAudio: true, pauseMedia: true })
    q.schedule()
    vi.advanceTimersByTime(OUTPUT_QUIET_DELAY_MS - 50)
    q.restore()
    vi.advanceTimersByTime(10_000)
    expect(mocks.muteSystemOutput).not.toHaveBeenCalled()
    expect(mocks.pauseMediaPlayback).not.toHaveBeenCalled()
    expect(mocks.restoreSystemOutput).not.toHaveBeenCalled()
    expect(mocks.resumeMediaPlayback).not.toHaveBeenCalled()
  })

  it('定时器到点时已不在录音（取消、出错）：什么都不动', () => {
    const q = quieter({ muteSystemAudio: true, pauseMedia: true }, () => false)
    q.schedule()
    vi.advanceTimersByTime(OUTPUT_QUIET_DELAY_MS)
    expect(mocks.muteSystemOutput).not.toHaveBeenCalled()
    expect(mocks.pauseMediaPlayback).not.toHaveBeenCalled()
  })

  it('暂停结果在录音结束后才到：不再动静音', async () => {
    const answer = deferredPause()
    const q = quieter({ muteSystemAudio: true, pauseMedia: true })
    q.schedule()
    vi.advanceTimersByTime(OUTPUT_QUIET_DELAY_MS)
    q.restore()
    expect(mocks.restoreSystemOutput).toHaveBeenCalledTimes(1)
    expect(mocks.resumeMediaPlayback).toHaveBeenCalledWith(mocks.pauseMediaPlayback.mock.calls[0][0])

    answer(false)
    await flushPromises()
    expect(mocks.restoreSystemOutput).toHaveBeenCalledTimes(1)
  })

  it('多个复位路径重复调用 restore：每样只恢复一次', async () => {
    const q = quieter({ muteSystemAudio: true, pauseMedia: true })
    q.schedule()
    vi.advanceTimersByTime(OUTPUT_QUIET_DELAY_MS)
    await flushPromises()
    q.restore()
    q.restore()
    q.restore()
    expect(mocks.restoreSystemOutput).toHaveBeenCalledTimes(1)
    expect(mocks.resumeMediaPlayback).toHaveBeenCalledTimes(1)
  })

  it('每次录音用新的 token', async () => {
    const q = quieter({ muteSystemAudio: false, pauseMedia: true })
    for (let i = 0; i < 2; i++) {
      q.schedule()
      vi.advanceTimersByTime(OUTPUT_QUIET_DELAY_MS)
      await flushPromises()
      q.restore()
    }
    const tokens = mocks.pauseMediaPlayback.mock.calls.map((call) => call[0])
    expect(tokens).toHaveLength(2)
    expect(tokens[0]).not.toBe(tokens[1])
    expect(mocks.resumeMediaPlayback.mock.calls.map((call) => call[0])).toEqual(tokens)
  })
})

/**
 * 行为测试管不到 RecorderOrchestrator 本身（它要一整套采集 / Provider 的桩），这里读源码钉住接线：
 * 静音与暂停都只经由 outputQuieter，录音启停的 await 链上绝不等它。
 */
describe('RecorderOrchestrator 的接线', () => {
  it('源码读到了（否则下面几条会假绿）', () => {
    expect(ORCHESTRATOR_SOURCE.length).toBeGreaterThan(1000)
  })

  it('六条结束路径（复位、取消、出错、启动失败、停止失败、停止）都恢复', () => {
    expect(ORCHESTRATOR_SOURCE.match(/this\.outputQuieter\.restore\(\)/g) ?? []).toHaveLength(6)
  })

  it('只发不等，也不绕过 outputQuieter 直接调原生', () => {
    expect(ORCHESTRATOR_SOURCE).not.toMatch(/await\s+this\.outputQuieter/)
    expect(ORCHESTRATOR_SOURCE)
      .not.toMatch(/bridge\.(muteSystemOutput|restoreSystemOutput|prewarmMediaControl|pauseMediaPlayback|resumeMediaPlayback)/)
  })

  it('只在进入 recording 之后安排，且只有一处', () => {
    const scheduled = ORCHESTRATOR_SOURCE.match(/this\.outputQuieter\.schedule\(\)/g) ?? []
    expect(scheduled).toHaveLength(1)
    // 0.2.8 起就绪提示音挪到 beginListening（等第一帧），静音 / 暂停跟着它走。
    // 那里必须先确认仍是本次录音、且状态是 recording，再安排。
    const body = ORCHESTRATOR_SOURCE.match(/private beginListening\([\s\S]*?\n {2}\}/)?.[0] ?? ''
    const guard = body.indexOf("if (!this.isRunCurrent(runId) || this.state !== 'recording') return")
    expect(guard).toBeGreaterThan(-1)
    expect(body.indexOf('this.outputQuieter.schedule()')).toBeGreaterThan(guard)
  })
})
