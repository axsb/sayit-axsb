// 录音期间让外放安静下来，避免被麦克风录进去。两个相互独立的开关：
//
// | 暂停媒体 | 静音 | 录音期间 |
// |---|---|---|
// | 关 | 关 | 什么都不做（不建定时器、不发 IPC） |
// | 关 | 开 | 一直静音（原有行为） |
// | 开 | 关 | 暂停正在播放的媒体，结束后只恢复这些 |
// | 开 | 开 | 暂停；暂停后仍有声音（通话、没有媒体控件的播放器）才保持静音 |
//
// 组合模式先静音、再在静音状态下判断还有没有声音：会话电平在端点静音后照样上报，
// 所以用户不会比「只静音」多听到任何声音。判断不出来时保持静音。
//
// 所有原生调用只发不等，绝不进录音启停的 await 链 —— 按下热键到开录、松开到发出识别请求
// 这两段一毫秒都不能多。

import * as bridge from '../bridge'
import { addRuntimeEvent } from '../debugLog'

/** 就绪提示音约 150ms，等它放完再动系统声音，否则会把提示音一起静掉。 */
export const OUTPUT_QUIET_DELAY_MS = 250

export interface OutputQuietingSettings {
  muteSystemAudio: boolean
  pauseMedia: boolean
}

export interface OutputQuietingPlan {
  muteNow: boolean
  pauseMedia: boolean
  /** 暂停后测一次电平，确认没有声音了就把静音还回去。 */
  releaseMuteIfSilent: boolean
}

/** 两个开关都关时返回 null：调用方据此直接跳过，不建定时器。 */
export function planOutputQuieting(settings: OutputQuietingSettings): OutputQuietingPlan | null {
  if (!settings.muteSystemAudio && !settings.pauseMedia) return null
  return {
    muteNow: settings.muteSystemAudio,
    pauseMedia: settings.pauseMedia,
    releaseMuteIfSilent: settings.muteSystemAudio && settings.pauseMedia,
  }
}

export class SystemOutputQuieter {
  private settings: OutputQuietingSettings = { muteSystemAudio: false, pauseMedia: false }
  /** 本次录音是否已施加系统静音，用于配对恢复。 */
  private muteApplied = false
  /** 延迟定时器（等提示音播完）。 */
  private timerId: ReturnType<typeof setTimeout> | null = null
  /** 本次录音的媒体暂停 token；非空 = 已发出暂停、还没恢复。 */
  private mediaToken: string | null = null
  private tokenSequence = 0
  private mediaControlWarmed = false

  /** @param isRecording 定时器到点时是否仍在录音；短按、取消之后就不再动系统声音。 */
  constructor(private readonly isRecording: () => boolean) { }

  updateSettings(settings: OutputQuietingSettings) {
    this.settings = { ...settings }
    // 开关打开后就在后台把 SMTC 管理器取好，第一次录音不必冷启动。
    if (settings.pauseMedia && !this.mediaControlWarmed) {
      this.mediaControlWarmed = true
      void bridge.prewarmMediaControl().catch((e) => {
        this.mediaControlWarmed = false
        addRuntimeEvent('warn', 'recorder', 'Failed to prepare media control', { error: String(e) })
      })
    }
  }

  /** 录音已就绪（提示音已触发）时调用。 */
  schedule() {
    const plan = planOutputQuieting(this.settings)
    if (!plan) return
    this.clearTimer()
    this.timerId = setTimeout(() => {
      this.timerId = null
      // 若此时已不在录音（短按等），什么都不动，避免残留
      if (!this.isRecording()) return
      if (plan.muteNow) this.applyMute()
      if (plan.pauseMedia) this.pauseMedia(plan.releaseMuteIfSilent)
    }, OUTPUT_QUIET_DELAY_MS)
  }

  /** 录音结束（停止、取消、出错、复位）时调用：先把声音还回去，再恢复媒体。可重复调用。 */
  restore() {
    this.restoreMute()
    this.resumeMedia()
  }

  private applyMute() {
    if (this.muteApplied) return
    this.muteApplied = true
    void bridge.muteSystemOutput().catch((e) => {
      this.muteApplied = false
      addRuntimeEvent('warn', 'recorder', 'Failed to mute system audio', { error: String(e) })
    })
  }

  private clearTimer() {
    if (this.timerId) {
      clearTimeout(this.timerId)
      this.timerId = null
    }
  }

  /** 恢复系统输出到静音前的状态，并清除挂起的定时器。 */
  private restoreMute() {
    this.clearTimer()
    if (!this.muteApplied) return
    this.muteApplied = false
    void bridge.restoreSystemOutput().catch((e) => {
      addRuntimeEvent('warn', 'recorder', 'Failed to restore system audio', { error: String(e) })
    })
  }

  private pauseMedia(releaseMuteIfSilent: boolean) {
    const token = `${Date.now().toString(36)}-${++this.tokenSequence}`
    this.mediaToken = token
    void bridge.pauseMediaPlayback(token, releaseMuteIfSilent).then((result) => {
      // 结果迟到：这次录音已经恢复过了，什么都不动
      if (this.mediaToken !== token) return
      if (releaseMuteIfSilent && result.audible === false) this.restoreMute()
    }, (e) => {
      addRuntimeEvent('warn', 'recorder', 'Failed to pause media', { error: String(e) })
    })
  }

  private resumeMedia() {
    const token = this.mediaToken
    if (!token) return
    this.mediaToken = null
    void bridge.resumeMediaPlayback(token).catch((e) => {
      addRuntimeEvent('warn', 'recorder', 'Failed to resume media', { error: String(e) })
    })
  }
}
