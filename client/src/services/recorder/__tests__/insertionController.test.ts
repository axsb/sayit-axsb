import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('../../debugLog', () => ({ addRuntimeEvent: vi.fn() }))

import { addRuntimeEvent } from '../../debugLog'
import { InsertionController, REPROBE_ATTEMPTS, REPROBE_INTERVAL_MS } from '../InsertionController'
import type { PasteService, ProbeResult } from '../PasteService'

// 录音开始时 Claude 桌面版的真实落空形态：顶层窗口、Pane、四层判据全空
const PANE: ProbeResult = {
  editable: false,
  hwnd: '200',
  focusHwnd: '200',
  process: 'claude.exe',
  gate: 'no_signal',
  verdict: 'not_editable',
  detail: 'gate=no_signal editable=false class=Chrome_WidgetWin_1 controlType=Pane kbFocusable=false',
}
const EDIT: ProbeResult = {
  ...PANE,
  editable: true,
  focusHwnd: '201',
  gate: 'uia_editable_control',
  verdict: 'editable',
}

function makePaste(probes: ProbeResult[]) {
  const getProbeResult = vi.fn(async (): Promise<ProbeResult> => (
    probes.shift() ?? { editable: false, hwnd: '0', process: '-', detail: 'exhausted' }
  ))
  const pasteText = vi.fn(async () => ({ ok: true, strategy: 'send_input' }))
  const service = { getProbeResult, pasteText } as unknown as PasteService
  return { controller: new InsertionController(service), getProbeResult, pasteText }
}

function opts(probe: ProbeResult, isCurrent: () => boolean = () => true) {
  return {
    runId: 1,
    probeResult: probe,
    finalReceivedAt: 0,
    protectClipboard: false,
    isCurrent,
    waitForModifierRelease: async () => {},
    beforeIrreversiblePaste: async () => {},
  }
}

function loggedEvent(message: string): Record<string, unknown> | undefined {
  const call = vi.mocked(addRuntimeEvent).mock.calls.find(c => c[2] === message)
  return call?.[3] as Record<string, unknown> | undefined
}

beforeEach(() => {
  vi.mocked(addRuntimeEvent).mockClear()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('InsertionController 粘贴前再探测', () => {
  it('录音开始时已认出输入框：不再探测，日志里没有 reprobe', async () => {
    const { controller, getProbeResult, pasteText } = makePaste([])

    const outcome = await controller.insert('你好', opts(EDIT))

    expect(outcome).toEqual({ kind: 'inserted' })
    expect(getProbeResult).not.toHaveBeenCalled()
    expect(pasteText).toHaveBeenCalledWith('你好', EDIT, false)
    expect(loggedEvent('External text insertion succeeded')?.reprobe).toBeUndefined()
  })

  it('第一次只看到 Pane、粘贴前同一窗口认出输入框：照常插字，用此刻的焦点', async () => {
    const { controller, getProbeResult, pasteText } = makePaste([EDIT])

    const outcome = await controller.insert('你好', opts(PANE))

    expect(outcome).toEqual({ kind: 'inserted' })
    expect(getProbeResult).toHaveBeenCalledTimes(1)
    expect(pasteText).toHaveBeenCalledWith('你好', EDIT, false)
    expect(loggedEvent('External text insertion succeeded')?.reprobe).toEqual({
      attempts: 1, gate: 'uia_editable_control', sameWindow: true, rescued: true,
    })
  })

  it('无障碍树晚一点才建好：第二次再探测认出，也能插字', async () => {
    vi.useFakeTimers()
    const { controller, getProbeResult, pasteText } = makePaste([PANE, EDIT])

    const pending = controller.insert('你好', opts(PANE))
    await vi.advanceTimersByTimeAsync(REPROBE_INTERVAL_MS)

    expect(await pending).toEqual({ kind: 'inserted' })
    expect(getProbeResult).toHaveBeenCalledTimes(2)
    expect(pasteText).toHaveBeenCalledTimes(1)
  })

  it('一直认不出：探测满次数后照旧弹卡片，不插字', async () => {
    vi.useFakeTimers()
    const { controller, getProbeResult, pasteText } = makePaste([PANE, PANE, PANE])

    const pending = controller.insert('你好', opts(PANE))
    await vi.advanceTimersByTimeAsync(REPROBE_INTERVAL_MS * (REPROBE_ATTEMPTS - 1))

    expect(await pending).toEqual({ kind: 'fallback', reason: 'not_editable' })
    expect(getProbeResult).toHaveBeenCalledTimes(REPROBE_ATTEMPTS)
    expect(pasteText).not.toHaveBeenCalled()
    expect(loggedEvent('Target is not editable; showing fallback card')?.reprobe).toEqual({
      attempts: REPROBE_ATTEMPTS, gate: 'no_signal', sameWindow: true, rescued: false,
    })
  })

  it('前台已换成别的窗口：即使那里可编辑也不插字，立刻停止再探测', async () => {
    const { controller, getProbeResult, pasteText } = makePaste([
      { ...EDIT, hwnd: '300', focusHwnd: '300', process: 'notepad.exe' },
    ])

    const outcome = await controller.insert('你好', opts(PANE))

    expect(outcome).toEqual({ kind: 'fallback', reason: 'not_editable' })
    expect(getProbeResult).toHaveBeenCalledTimes(1)
    expect(pasteText).not.toHaveBeenCalled()
    expect(loggedEvent('Target is not editable; showing fallback card')?.reprobe).toMatchObject({
      sameWindow: false, rescued: false,
    })
  })

  it('判据明确拒绝（只读）：不再探测，直接弹卡片', async () => {
    const { controller, getProbeResult, pasteText } = makePaste([EDIT])

    const outcome = await controller.insert('你好', opts({ ...PANE, gate: 'uia_read_only' }))

    expect(outcome).toEqual({ kind: 'fallback', reason: 'not_editable' })
    expect(getProbeResult).not.toHaveBeenCalled()
    expect(pasteText).not.toHaveBeenCalled()
  })

  it('录音开始时没有前台窗口：不再探测', async () => {
    const { controller, getProbeResult } = makePaste([EDIT])

    const outcome = await controller.insert('你好', opts({ ...PANE, hwnd: '0' }))

    expect(outcome).toEqual({ kind: 'fallback', reason: 'not_editable' })
    expect(getProbeResult).not.toHaveBeenCalled()
  })

  it('再探测期间这一代失效：返回 stale，不插字也不弹卡片', async () => {
    let current = true
    const { controller, getProbeResult, pasteText } = makePaste([])
    getProbeResult.mockImplementationOnce(async () => {
      current = false
      return EDIT
    })

    const outcome = await controller.insert('你好', opts(PANE, () => current))

    expect(outcome).toEqual({ kind: 'stale' })
    expect(pasteText).not.toHaveBeenCalled()
    expect(loggedEvent('Target is not editable; showing fallback card')).toBeUndefined()
  })
})
