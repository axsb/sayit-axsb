import { addRuntimeEvent } from '../debugLog'
import { isUnconfirmedPaste } from './helpers'
import type { PasteService, ProbeResult } from './PasteService'

/** 插字的结果。stale = 这一代中途失效了，调用方什么都不用做。 */
export type InsertionOutcome =
  | { kind: 'stale' }
  | { kind: 'inserted' }
  | { kind: 'fallback'; reason: string }

const STALE: InsertionOutcome = { kind: 'stale' }

/**
 * 录音开始时的探测什么都没认出来（gate=no_signal）时，粘贴前对同一个窗口最多再探测几次、间隔多久。
 *
 * 为什么要再看一眼：Chromium / Electron 应用（Claude、ChatGPT、WhatsApp 桌面版）要等有人通过
 * UI Automation 询问，才把无障碍树建出来。f38268d 去掉了每次焦点切换时的 UIA 采集之后，按下热键
 * 那一刻常常就是这个应用很久以来头一次被询问 —— 只拿到顶层窗口（Pane、不可聚焦），四层判据全部
 * 落空，光标明明在输入框里也弹兜底卡片。树是异步建好的，到粘贴时（录音加识别已过去好几秒）再问一次，
 * 通常就能看到输入框。真实日志：0.2.3 之后 307 次口述里有 10 次如此，多在闲置或切换应用之后；
 * 同一应用的下一次口述 9 次都正常认出了 Edit。
 *
 * 代价只落在原本就要弹卡片的路径上：最坏多 3 次探测和 2 × 150ms。
 */
export const REPROBE_ATTEMPTS = 3
export const REPROBE_INTERVAL_MS = 150

/** 再探测的经过，挂在插字的三条结论事件上写进日志（不另起一条事件，理由见 debugLog.ts 的 RECORDER_KEY_EVENT）。 */
interface ReprobeSummary {
  attempts: number
  /** 最后一次再探测的结论层 */
  gate?: string
  sameWindow: boolean
  rescued: boolean
}

interface ReprobeResult {
  /** 认出可编辑时的新快照，粘贴用它（焦点以此刻为准）；没认出时为 null */
  probe: ProbeResult | null
  summary: ReprobeSummary
}

export interface InsertionOptions {
  runId: number
  /** 录音开始时拍的目标窗口快照；没有才现查（现查拿到的可能已经是别的窗口）。 */
  probeResult: ProbeResult | null
  finalReceivedAt: number
  protectClipboard: boolean
  /** 每次 await 之后都要验：这一代还是不是当前代。 */
  isCurrent: () => boolean
  waitForModifierRelease: () => Promise<void>
  /** 真正粘贴之前的最后一步（关掉 Esc 取消）。粘贴一旦发出就撤不回来了。 */
  beforeIrreversiblePaste: () => Promise<void>
}

/**
 * 把识别出的文字送进目标窗口：拿探测结果、判断能不能写、等修饰键松开、粘贴、给结果分类。
 * 从 RecorderOrchestrator.handleTextInsertion 拆出（模块 6），行为不变；
 * 根据结果改状态、弹卡片仍由编排器做。
 */
export class InsertionController {
  constructor(private readonly paste: PasteService) {}

  async insert(text: string, opts: InsertionOptions): Promise<InsertionOutcome> {
    const insertionStartedAt = Date.now()
    const { runId } = opts
    // 始终使用本次 final 携带的 probe 快照，不能读取可能已被下一次录音覆盖的实例字段。
    const capturedProbe = opts.probeResult
    let probe = capturedProbe ?? await this.paste.getProbeResult()
    if (!opts.isCurrent()) return STALE

    const usedCapturedProbe = capturedProbe !== null
    const probeAgeMs = typeof probe.completedAt === 'number' ? Date.now() - probe.completedAt : undefined
    const probeDurationMs = (
      typeof probe.completedAt === 'number'
      && typeof probe.startedAt === 'number'
    )
      ? probe.completedAt - probe.startedAt
      : undefined
    addRuntimeEvent('info', 'recorder', 'Paste decision', {
      runId,
      probeId: probe.probeId,
      editable: probe.editable,
      gate: probe.gate,
      hwnd: probe.hwnd,
      focusHwnd: probe.focusHwnd,
      pid: probe.pid,
      process: probe.process,
      verdict: probe.verdict,
      isCurrentAppProcess: probe.isCurrentAppProcess,
      windowClass: probe.windowClass,
      focusClass: probe.focusClass,
      usedCapturedProbe,
      probeAgeMs,
      probeDurationMs,
      finalToDecisionMs: opts.finalReceivedAt > 0 ? insertionStartedAt - opts.finalReceivedAt : undefined,
      detail: probe.detail,
      textLen: text.length,
    })

    if (probe.isCurrentAppProcess) {
      // SayIt 自身也是 Chromium 窗口，renderer 直插对 React 受控组件无效
      // （DOM value 被设置但 React state 不同步，下次 re-render 会覆盖）。
      // 所以不走 renderer 直插，而是和外部窗口一样走 Rust paste（Ctrl+V）。
      addRuntimeEvent('info', 'recorder', 'Target is SayIt; using native paste instead of renderer insertion', {
        probeId: probe.probeId,
        editable: probe.editable,
        hwnd: probe.hwnd,
        focusHwnd: probe.focusHwnd,
      })
    }

    let reprobe: ReprobeSummary | undefined
    if (!probe.editable) {
      const result = await this.reprobeSameWindow(probe, opts.isCurrent)
      if (result === 'stale') return STALE
      if (result) {
        reprobe = result.summary
        if (result.probe) probe = result.probe
      }
    }

    if (!probe.editable) {
      // 目标不可编辑时只展示主动操作卡片，不提前改写用户剪贴板。
      addRuntimeEvent('info', 'recorder', 'Target is not editable; showing fallback card', {
        probeId: probe.probeId,
        pid: probe.pid,
        process: probe.process,
        verdict: probe.verdict,
        gate: probe.gate,
        isCurrentAppProcess: probe.isCurrentAppProcess,
        detail: probe.detail,
        reprobe,
      })
      if (!opts.isCurrent()) return STALE
      return { kind: 'fallback', reason: 'not_editable' }
    }

    await opts.waitForModifierRelease()
    if (!opts.isCurrent()) return STALE

    await opts.beforeIrreversiblePaste()
    if (!opts.isCurrent()) return STALE

    // Target was editable → paste (pass the captured probe so Rust uses the original hwnd)
    const pasteStartedAt = Date.now()
    const result = await this.paste.pasteText(text, probe, opts.protectClipboard)
    if (!opts.isCurrent()) return STALE
    const pasteExecMs = Date.now() - pasteStartedAt

    // 报成功但拿不准的：交给兜底卡片，文字可能已经进去了，也可能没有（判据见 isUnconfirmedPaste）。
    if (result.ok && isUnconfirmedPaste(result.strategy, pasteExecMs)) {
      addRuntimeEvent('warn', 'recorder', 'External text insertion unconfirmed; showing fallback card', {
        strategy: result.strategy,
        gate: probe.gate,
        detail: result.detail,
        reprobe,
        finalToPasteDoneMs: opts.finalReceivedAt > 0 ? Date.now() - opts.finalReceivedAt : undefined,
        pasteExecMs,
      })
      return { kind: 'fallback', reason: 'paste_unconfirmed' }
    }

    if (result.ok) {
      addRuntimeEvent('info', 'recorder', 'External text insertion succeeded', {
        strategy: result.strategy,
        // 成功侧也要留 gate：SendInput 返回成功并不代表文本真的落进了输入框
        // （UIPI 拦截是静默的），用户报「显示成功但没插进去」时，这一个字段就能
        // 说明当初是靠哪一层判据放行的，不必再让他复现一次。
        gate: probe.gate,
        detail: result.detail,
        attempts: result.attempts,
        // 有这个字段就说明录音开始时没认出输入框，是粘贴前的再探测救回来的。
        reprobe,
        finalToPasteDoneMs: opts.finalReceivedAt > 0 ? Date.now() - opts.finalReceivedAt : undefined,
        pasteExecMs,
      })

      return { kind: 'inserted' }
    }

    // Paste command failed (SendInput error, timeout, etc.). The card now lets the user
    // explicitly copy or dismiss; do not overwrite the clipboard automatically here.
    const level = result.reason === 'paste_exception' ? 'error' : 'warn'
    addRuntimeEvent(level, 'recorder', 'External text insertion failed; showing fallback card', {
      strategy: result.strategy,
      reason: result.reason,
      gate: probe.gate,
      detail: result.detail,
      attempts: result.attempts,
      reprobe,
      finalToPasteDoneMs: opts.finalReceivedAt > 0 ? Date.now() - opts.finalReceivedAt : undefined,
      pasteExecMs: Date.now() - pasteStartedAt,
    })
    return { kind: 'fallback', reason: result.reason || 'paste_failed' }
  }

  /**
   * 第一次探测落空时，粘贴前对同一个窗口再探测几次（次数和理由见 REPROBE_ATTEMPTS）。
   * 返回 null 表示不适用，'stale' 表示这一代中途失效。
   *
   * 只认 no_signal：只读、桌面图标列表这类是判据明确给出的拒绝，不该被推翻。
   * 录音开始时就没有前台窗口的，也不在这里补救。
   * 前台已经换成别的窗口就立刻停 —— 文字不能落进用户没选的地方，那种情况照旧弹卡片。
   */
  private async reprobeSameWindow(
    first: ProbeResult,
    isCurrent: () => boolean,
  ): Promise<ReprobeResult | null | 'stale'> {
    if (first.gate !== 'no_signal' || !first.hwnd || first.hwnd === '0') return null

    let last: ProbeResult | null = null
    for (let attempt = 1; attempt <= REPROBE_ATTEMPTS; attempt++) {
      if (attempt > 1) {
        await new Promise(resolve => setTimeout(resolve, REPROBE_INTERVAL_MS))
        if (!isCurrent()) return 'stale'
      }
      const probe = await this.paste.getProbeResult()
      if (!isCurrent()) return 'stale'

      const sameWindow = probe.hwnd === first.hwnd
      if (!sameWindow || probe.editable) {
        const rescued = sameWindow && probe.editable
        return {
          probe: rescued ? probe : null,
          summary: { attempts: attempt, gate: probe.gate, sameWindow, rescued },
        }
      }
      last = probe
    }

    return {
      probe: null,
      summary: { attempts: REPROBE_ATTEMPTS, gate: last?.gate, sameWindow: true, rescued: false },
    }
  }
}
