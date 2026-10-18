//! 录音期间暂停正在播放的媒体（Windows 系统媒体传输控件 SMTC），录音结束只恢复被我们暂停的那些。
//!
//! 与 `audio_mute`（整机静音）相互独立，两者怎么组合由前端决定（见 recorder/outputQuieting.ts）：
//! - `prewarm_media_control`：开关打开时在后台取到并缓存 SMTC 会话管理器，RequestAsync 的冷启动不进录音路径。
//! - `pause_media_playback`：只暂停 PlaybackStatus == Playing 的会话并记下；`check_audible` 为真时，
//!   等淡出后再看默认输出设备上是否仍有声音（没有媒体控件的来源，如通话），供前端决定要不要保持静音。
//! - `resume_media_playback`：只对记下的会话、且此刻仍是 Paused 的才 TryPlayAsync。
//!
//! 刻意不用「播放/暂停」媒体键兜底：那是个开关键，不知道当前状态，会把用户本来暂停着的东西放出来。
//!
//! 三个命令都是 async：Tauri 的同步命令跑在主线程上，而 WinRT 的 `.get()` 会阻塞，所以一律放进
//! spawn_blocking。暂停与恢复由同一把 Mutex 串行；前端两个 IPC 的到达顺序没有保证，
//! 再用 token 拦住「恢复之后才轮到的暂停」，否则媒体会一直停着。

use serde::Serialize;
use std::collections::HashSet;

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaPauseResult {
    /// 本次被暂停的会话（SourceAppUserModelId）。
    pub paused: Vec<String>,
    /// 暂停后默认输出设备上是否仍有声音。None = 没查或查失败，前端此时保持静音。
    pub audible: Option<bool>,
    /// 这次录音已经恢复过（暂停请求迟到），什么都没做。
    pub skipped: bool,
}

/// SMTC PlaybackStatus 里我们关心的三种情况。
#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Playback {
    Playing,
    Paused,
    Other,
}

/// 只暂停正在播放的；已暂停 / 已停止的一律不碰，否则恢复时会把用户本来停着的东西放出来。
#[cfg_attr(not(windows), allow(dead_code))]
fn indices_to_pause(statuses: &[Playback]) -> Vec<usize> {
    statuses
        .iter()
        .enumerate()
        .filter(|(_, status)| **status == Playback::Playing)
        .map(|(index, _)| index)
        .collect()
}

#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Debug, PartialEq, Eq)]
enum ResumeTarget {
    /// 恢复暂停时记下的那个会话对象。
    Original,
    /// 原对象已失效，恢复同一应用当前唯一的那个会话（下标对应传入的 same_app_now）。
    SameApp(usize),
    Nothing,
}

/// 恢复判定，原则是只恢复我们暂停的：
/// - 记下的会话对象还能查询：仍是 Paused 才恢复；用户中途自己点了播放或停止就不动。
/// - 对象已失效（应用重建了会话）：暂停时该应用只有这一个会话、现在也恰好一个且是 Paused 才恢复。
///   浏览器的多个标签页共用一个 AUMID，有多个时宁可不恢复，也不放出用户本来暂停的那个。
#[cfg_attr(not(windows), allow(dead_code))]
fn resume_target(
    original: Option<Playback>,
    id_was_unique: bool,
    same_app_now: &[Playback],
) -> ResumeTarget {
    match original {
        Some(Playback::Paused) => ResumeTarget::Original,
        Some(_) => ResumeTarget::Nothing,
        None if id_was_unique && same_app_now == [Playback::Paused] => ResumeTarget::SameApp(0),
        None => ResumeTarget::Nothing,
    }
}

/// 峰值低于约 -60 dBFS 视为无声。暂停后的播放器常常保留会话、持续送 0。
#[cfg_attr(not(windows), allow(dead_code))]
const AUDIBLE_PEAK: f32 = 0.001;

/// 一次读表得到的某个音频会话的电平。
#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Debug, Clone, Copy)]
struct SessionLevel {
    pid: u32,
    system_sounds: bool,
    peak: f32,
}

/// `root` 及其全部子孙进程。SayIt 的就绪提示音由 WebView2 子进程（msedgewebview2.exe）播放，
/// 必须按进程树排除；不能按 exe 名整体排除，否则 Teams、Outlook 这些同样基于 WebView2 的应用会被漏掉。
#[cfg_attr(not(windows), allow(dead_code))]
fn process_tree(root: u32, parent_links: &[(u32, u32)]) -> HashSet<u32> {
    let mut tree = HashSet::from([root]);
    let mut frontier = vec![root];
    while let Some(parent) = frontier.pop() {
        for &(pid, ppid) in parent_links {
            // PID 会被复用，父子关系可能成环；已收录的不再展开。
            if ppid == parent && pid != 0 && tree.insert(pid) {
                frontier.push(pid);
            }
        }
    }
    tree
}

/// 仍在出声的进程（排除自身进程树与系统提示音会话），按首次出现的顺序去重。
#[cfg_attr(not(windows), allow(dead_code))]
fn audible_pids(levels: &[SessionLevel], own_tree: &HashSet<u32>) -> Vec<u32> {
    let mut pids = Vec::new();
    for level in levels {
        if level.system_sounds || own_tree.contains(&level.pid) || level.peak < AUDIBLE_PEAK {
            continue;
        }
        if !pids.contains(&level.pid) {
            pids.push(level.pid);
        }
    }
    pids
}

#[cfg(windows)]
mod imp {
    use super::{
        audible_pids, indices_to_pause, process_tree, resume_target, MediaPauseResult, Playback,
        ResumeTarget, SessionLevel,
    };
    use crate::commands::system::write_log_line;
    use once_cell::sync::Lazy;
    use std::collections::VecDeque;
    use std::sync::{Mutex, MutexGuard};
    use std::time::{Duration, Instant};
    use windows::Media::Control::{
        GlobalSystemMediaTransportControlsSession as Session,
        GlobalSystemMediaTransportControlsSessionManager as Manager,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
    };

    /// 等播放器把声音淡出，再测电平。
    const FADE_OUT: Duration = Duration::from_millis(200);
    /// 测电平读多次取最大，免得正好落在两句话之间的停顿上。
    const METER_READS: u32 = 10;
    const METER_INTERVAL: Duration = Duration::from_millis(30);
    /// 记住最近已恢复的 token，足够覆盖迟到的暂停请求。
    const RESUMED_TOKENS_KEPT: usize = 16;

    struct PausedSession {
        app_id: String,
        id_was_unique: bool,
        session: Session,
    }

    #[derive(Default)]
    struct State {
        manager: Option<Manager>,
        paused: Vec<PausedSession>,
        resumed_tokens: VecDeque<String>,
    }

    static STATE: Lazy<Mutex<State>> = Lazy::new(|| Mutex::new(State::default()));

    fn lock_state() -> MutexGuard<'static, State> {
        STATE.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// 让进程常驻一个 MTA。spawn_blocking 线程没有初始化 COM：加入隐式 MTA 后 WinRT 与
    /// CoCreateInstance 都能直接用，缓存的管理器也不会因为某个线程 CoUninitialize 而失效。
    fn ensure_mta() {
        static ONCE: std::sync::Once = std::sync::Once::new();
        ONCE.call_once(|| unsafe {
            if let Err(e) = windows::Win32::System::Com::CoIncrementMTAUsage() {
                write_log_line(&format!("[RUST] [media_pause] CoIncrementMTAUsage failed: {}", e));
            }
        });
    }

    fn playback_of(session: &Session) -> windows::core::Result<Playback> {
        let status = session.GetPlaybackInfo()?.PlaybackStatus()?;
        Ok(if status == Status::Playing {
            Playback::Playing
        } else if status == Status::Paused {
            Playback::Paused
        } else {
            Playback::Other
        })
    }

    fn app_id_of(session: &Session) -> String {
        session
            .SourceAppUserModelId()
            .map(|id| id.to_string())
            .unwrap_or_default()
    }

    fn manager(state: &mut State) -> Result<Manager, String> {
        if let Some(manager) = &state.manager {
            return Ok(manager.clone());
        }
        let manager = Manager::RequestAsync()
            .and_then(|op| op.get())
            .map_err(|e| format!("RequestAsync: {}", e))?;
        state.manager = Some(manager.clone());
        Ok(manager)
    }

    /// 当前所有会话。缓存的管理器失效（如系统媒体服务重启）时丢掉重取一次。
    fn sessions(state: &mut State) -> Result<Vec<Session>, String> {
        let list = match manager(state)?.GetSessions() {
            Ok(list) => list,
            Err(first) => {
                write_log_line(&format!(
                    "[RUST] [media_pause] cached manager failed ({}), requesting a new one",
                    first
                ));
                state.manager = None;
                manager(state)?
                    .GetSessions()
                    .map_err(|e| format!("GetSessions: {}", e))?
            }
        };
        Ok(list.into_iter().collect())
    }

    pub(super) fn prewarm() -> Result<bool, String> {
        ensure_mta();
        let started = Instant::now();
        let mut state = lock_state();
        if state.manager.is_some() {
            return Ok(true);
        }
        manager(&mut state)?;
        write_log_line(&format!(
            "[RUST] [media_pause] SMTC manager ready in {}ms",
            started.elapsed().as_millis()
        ));
        Ok(true)
    }

    pub(super) fn pause(token: &str, check_audible: bool) -> Result<MediaPauseResult, String> {
        ensure_mta();
        let started = Instant::now();
        let paused = {
            let mut state = lock_state();
            if state.resumed_tokens.iter().any(|t| t == token) {
                write_log_line("[RUST] [media_pause] pause skipped: recording already ended");
                return Ok(MediaPauseResult {
                    skipped: true,
                    ..MediaPauseResult::default()
                });
            }
            let sessions = sessions(&mut state)?;
            let app_ids: Vec<String> = sessions.iter().map(app_id_of).collect();
            let statuses: Vec<Playback> = sessions
                .iter()
                .map(|session| playback_of(session).unwrap_or(Playback::Other))
                .collect();

            let mut paused = Vec::new();
            for index in indices_to_pause(&statuses) {
                let app_id = &app_ids[index];
                match sessions[index].TryPauseAsync().and_then(|op| op.get()) {
                    Ok(true) => {
                        state.paused.push(PausedSession {
                            app_id: app_id.clone(),
                            id_was_unique: app_ids.iter().filter(|id| *id == app_id).count() == 1,
                            session: sessions[index].clone(),
                        });
                        paused.push(app_id.clone());
                    }
                    Ok(false) => write_log_line(&format!(
                        "[RUST] [media_pause] {} refused to pause",
                        app_id
                    )),
                    Err(e) => write_log_line(&format!(
                        "[RUST] [media_pause] pausing {} failed: {}",
                        app_id, e
                    )),
                }
            }
            write_log_line(&format!(
                "[RUST] [media_pause] paused {:?} ({} session(s) total) in {}ms",
                paused,
                sessions.len(),
                started.elapsed().as_millis()
            ));
            paused
        };

        // 测电平时不持锁：录音若在这期间结束，恢复不必等它。
        let audible = if check_audible {
            if !paused.is_empty() {
                std::thread::sleep(FADE_OUT);
            }
            match audible_processes() {
                Ok(processes) => {
                    write_log_line(&format!(
                        "[RUST] [media_pause] still audible after pause: {:?}",
                        processes
                    ));
                    Some(!processes.is_empty())
                }
                Err(e) => {
                    write_log_line(&format!("[RUST] [media_pause] level check failed: {}", e));
                    None
                }
            }
        } else {
            None
        };

        Ok(MediaPauseResult {
            paused,
            audible,
            skipped: false,
        })
    }

    pub(super) fn resume(token: &str) -> Result<u32, String> {
        ensure_mta();
        let started = Instant::now();
        let mut state = lock_state();
        if !state.resumed_tokens.iter().any(|t| t == token) {
            state.resumed_tokens.push_back(token.to_string());
            while state.resumed_tokens.len() > RESUMED_TOKENS_KEPT {
                state.resumed_tokens.pop_front();
            }
        }
        let paused = std::mem::take(&mut state.paused);
        if paused.is_empty() {
            return Ok(0);
        }

        let mut resumed = Vec::new();
        for entry in paused {
            let original = playback_of(&entry.session).ok();
            let same_app: Vec<Session> = if original.is_none() {
                sessions(&mut state)
                    .unwrap_or_default()
                    .into_iter()
                    .filter(|session| app_id_of(session) == entry.app_id)
                    .collect()
            } else {
                Vec::new()
            };
            let same_app_status: Vec<Playback> = same_app
                .iter()
                .map(|session| playback_of(session).unwrap_or(Playback::Other))
                .collect();
            let target = match resume_target(original, entry.id_was_unique, &same_app_status) {
                ResumeTarget::Original => entry.session.clone(),
                ResumeTarget::SameApp(index) => same_app[index].clone(),
                ResumeTarget::Nothing => {
                    write_log_line(&format!(
                        "[RUST] [media_pause] left {} as is (status now {:?})",
                        entry.app_id, original
                    ));
                    continue;
                }
            };
            match target.TryPlayAsync().and_then(|op| op.get()) {
                Ok(true) => resumed.push(entry.app_id),
                Ok(false) => write_log_line(&format!(
                    "[RUST] [media_pause] {} refused to resume",
                    entry.app_id
                )),
                Err(e) => write_log_line(&format!(
                    "[RUST] [media_pause] resuming {} failed: {}",
                    entry.app_id, e
                )),
            }
        }
        write_log_line(&format!(
            "[RUST] [media_pause] resumed {:?} in {}ms",
            resumed,
            started.elapsed().as_millis()
        ));
        Ok(resumed.len() as u32)
    }

    /// 默认输出设备上仍在出声的进程（exe 名），已排除 SayIt 自身进程树与系统提示音。
    ///
    /// 会话电平在端点静音之后照样上报（2026-10-18 实测：静音前后同一会话都读到 0.030），
    /// 所以组合模式可以先静音、再在静音状态下判断还有没有声音。
    fn audible_processes() -> Result<Vec<String>, String> {
        use windows::core::Interface;
        use windows::Win32::Foundation::S_OK;
        use windows::Win32::Media::Audio::Endpoints::IAudioMeterInformation;
        use windows::Win32::Media::Audio::{
            eConsole, eRender, AudioSessionStateActive, IAudioSessionControl2,
            IAudioSessionManager2, IMMDeviceEnumerator, MMDeviceEnumerator,
        };
        use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_ALL, CLSCTX_INPROC_SERVER};

        let processes = process_snapshot()?;
        let links: Vec<(u32, u32)> = processes.iter().map(|p| (p.0, p.1)).collect();
        let own_tree = process_tree(std::process::id(), &links);

        unsafe {
            let enumerator: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_INPROC_SERVER)
                    .map_err(|e| format!("CoCreateInstance MMDeviceEnumerator: {}", e))?;
            let device = enumerator
                .GetDefaultAudioEndpoint(eRender, eConsole)
                .map_err(|e| format!("GetDefaultAudioEndpoint: {}", e))?;
            let session_manager: IAudioSessionManager2 = device
                .Activate(CLSCTX_ALL, None)
                .map_err(|e| format!("Activate IAudioSessionManager2: {}", e))?;

            let mut levels = Vec::new();
            for read in 0..METER_READS {
                if read > 0 {
                    std::thread::sleep(METER_INTERVAL);
                }
                let list = session_manager
                    .GetSessionEnumerator()
                    .map_err(|e| format!("GetSessionEnumerator: {}", e))?;
                let count = list.GetCount().map_err(|e| format!("GetCount: {}", e))?;
                for index in 0..count {
                    let Ok(control) = list.GetSession(index) else { continue };
                    if !matches!(control.GetState(), Ok(state) if state == AudioSessionStateActive) {
                        continue;
                    }
                    let (Ok(control2), Ok(meter)) = (
                        control.cast::<IAudioSessionControl2>(),
                        control.cast::<IAudioMeterInformation>(),
                    ) else {
                        continue;
                    };
                    levels.push(SessionLevel {
                        pid: control2.GetProcessId().unwrap_or(0),
                        system_sounds: control2.IsSystemSoundsSession() == S_OK,
                        peak: meter.GetPeakValue().unwrap_or(0.0),
                    });
                }
                // 已经确定有声音就不必读满整个窗口。
                if !audible_pids(&levels, &own_tree).is_empty() {
                    break;
                }
            }

            Ok(audible_pids(&levels, &own_tree)
                .into_iter()
                .map(|pid| {
                    processes
                        .iter()
                        .find(|p| p.0 == pid)
                        .map(|p| p.2.clone())
                        .unwrap_or_else(|| format!("pid {}", pid))
                })
                .collect())
        }
    }

    /// 全部进程的 (pid, 父 pid, exe 名)。
    fn process_snapshot() -> Result<Vec<(u32, u32, String)>, String> {
        use windows::Win32::Foundation::CloseHandle;
        use windows::Win32::System::Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
            TH32CS_SNAPPROCESS,
        };

        unsafe {
            let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)
                .map_err(|e| format!("CreateToolhelp32Snapshot: {}", e))?;
            let mut entry = PROCESSENTRY32W {
                dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
                ..Default::default()
            };
            let mut processes = Vec::new();
            let mut more = Process32FirstW(snapshot, &mut entry).is_ok();
            while more {
                let len = entry
                    .szExeFile
                    .iter()
                    .position(|c| *c == 0)
                    .unwrap_or(entry.szExeFile.len());
                processes.push((
                    entry.th32ProcessID,
                    entry.th32ParentProcessID,
                    String::from_utf16_lossy(&entry.szExeFile[..len]),
                ));
                more = Process32NextW(snapshot, &mut entry).is_ok();
            }
            let _ = CloseHandle(snapshot);
            Ok(processes)
        }
    }
}

#[cfg(windows)]
async fn run_blocking<T: Send + 'static>(
    job: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(job)
        .await
        .map_err(|e| format!("media task: {}", e))?
}

/// 开关打开时调用：取到并缓存 SMTC 会话管理器。
#[tauri::command]
pub async fn prewarm_media_control() -> Result<bool, String> {
    #[cfg(windows)]
    {
        run_blocking(imp::prewarm).await
    }
    #[cfg(not(windows))]
    {
        Ok(false)
    }
}

/// 暂停所有正在播放的媒体会话并记下；`check_audible` 时再报告暂停后是否仍有声音。
#[tauri::command]
pub async fn pause_media_playback(
    token: String,
    check_audible: bool,
) -> Result<MediaPauseResult, String> {
    #[cfg(windows)]
    {
        run_blocking(move || imp::pause(&token, check_audible)).await
    }
    #[cfg(not(windows))]
    {
        let _ = (token, check_audible);
        Ok(MediaPauseResult::default())
    }
}

/// 恢复 `pause_media_playback` 暂停的会话，返回实际恢复的个数。
#[tauri::command]
pub async fn resume_media_playback(token: String) -> Result<u32, String> {
    #[cfg(windows)]
    {
        run_blocking(move || imp::resume(&token)).await
    }
    #[cfg(not(windows))]
    {
        let _ = token;
        Ok(0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_playing_sessions_are_paused() {
        let statuses = [
            Playback::Paused,
            Playback::Playing,
            Playback::Other,
            Playback::Playing,
        ];
        assert_eq!(indices_to_pause(&statuses), vec![1, 3]);
        assert!(indices_to_pause(&[Playback::Paused, Playback::Other]).is_empty());
        assert!(indices_to_pause(&[]).is_empty());
    }

    #[test]
    fn resume_only_what_is_still_paused() {
        assert_eq!(resume_target(Some(Playback::Paused), true, &[]), ResumeTarget::Original);
        // 用户中途自己点了播放，或者播放器已经停了：不动
        assert_eq!(resume_target(Some(Playback::Playing), true, &[]), ResumeTarget::Nothing);
        assert_eq!(resume_target(Some(Playback::Other), true, &[]), ResumeTarget::Nothing);
    }

    #[test]
    fn vanished_session_falls_back_only_when_unambiguous() {
        assert_eq!(
            resume_target(None, true, &[Playback::Paused]),
            ResumeTarget::SameApp(0)
        );
        // 暂停时同一 AUMID 有多个会话（浏览器多个标签页）：不猜
        assert_eq!(resume_target(None, false, &[Playback::Paused]), ResumeTarget::Nothing);
        // 现在有多个，或者唯一那个不是暂停状态：不猜
        assert_eq!(
            resume_target(None, true, &[Playback::Paused, Playback::Paused]),
            ResumeTarget::Nothing
        );
        assert_eq!(resume_target(None, true, &[Playback::Playing]), ResumeTarget::Nothing);
        assert_eq!(resume_target(None, true, &[]), ResumeTarget::Nothing);
    }

    #[test]
    fn process_tree_covers_webview_grandchildren_only() {
        // sayit(100) → msedgewebview2 浏览器进程(200) → 音频服务(300)；Teams(500) 的 WebView2(600) 不属于我们
        let links = [(200, 100), (300, 200), (310, 200), (600, 500), (100, 4)];
        let tree = process_tree(100, &links);
        assert_eq!(tree, HashSet::from([100, 200, 300, 310]));
        assert!(!tree.contains(&600));
    }

    #[test]
    fn process_tree_survives_pid_cycles() {
        // PID 复用可能让父子关系成环，不能死循环
        let links = [(2, 1), (1, 2), (3, 2)];
        assert_eq!(process_tree(1, &links), HashSet::from([1, 2, 3]));
    }

    #[test]
    fn audible_ignores_own_tree_system_sounds_and_silence() {
        let own = HashSet::from([100, 300]);
        let level = |pid, system_sounds, peak| SessionLevel { pid, system_sounds, peak };
        let levels = [
            level(300, false, 0.2),    // 自己的就绪提示音
            level(0, true, 0.5),       // 系统提示音会话
            level(700, false, 0.0),    // 已暂停的播放器，会话还在、送 0
            level(800, false, 0.0004), // 底噪，低于 -60 dBFS
            level(900, false, 0.05),   // 通话
            level(900, false, 0.08),   // 同一进程第二次读表
            level(600, false, 0.01),   // 另一个 WebView2 应用
        ];
        assert_eq!(audible_pids(&levels, &own), vec![900, 600]);
    }

    #[test]
    fn nothing_audible_means_mute_can_be_released() {
        let own = HashSet::from([100]);
        let levels = [SessionLevel { pid: 700, system_sounds: false, peak: 0.0 }];
        assert!(audible_pids(&levels, &own).is_empty());
        assert!(audible_pids(&[], &own).is_empty());
    }
}
