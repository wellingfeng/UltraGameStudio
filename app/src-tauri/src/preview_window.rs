//! Detached native desktop windows for top-level file and browser previews.
//! Supports multi-tab preview windows and drag-and-drop docking between windows.
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{
    Emitter, Manager, PhysicalPosition, PhysicalSize, Webview, WebviewUrl, WebviewWindowBuilder,
    WindowEvent,
};

const DEFAULT_WIDTH: f64 = 1040.0;
const DEFAULT_HEIGHT: f64 = 760.0;
const MIN_WIDTH: f64 = 520.0;
const MIN_HEIGHT: f64 = 360.0;
const WINDOW_DOCK_TOP_ZONE_LOGICAL: f64 = 68.0;
const WINDOW_DOCK_TOP_OVERSHOOT_LOGICAL: f64 = 14.0;

fn default_true() -> bool {
    true
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetachedFileRef {
    pub path: String,
    pub basename: String,
    #[serde(default)]
    pub line: Option<u32>,
    #[serde(default)]
    pub end_line: Option<u32>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum DetachedPreviewPayload {
    File {
        #[serde(rename = "ref")]
        file_ref: DetachedFileRef,
        #[serde(default)]
        cwd: Option<String>,
        #[serde(default)]
        diff_enabled: bool,
        #[serde(default = "default_true")]
        can_open_externally: bool,
    },
    Browser {
        #[serde(default)]
        url: Option<String>,
        #[serde(default)]
        title: Option<String>,
        #[serde(default)]
        file: Option<DetachedFileRef>,
        #[serde(default)]
        browser_id: Option<String>,
    },
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetachedPreviewTab {
    pub tab_id: String,
    #[serde(default)]
    pub dedupe_key: Option<String>,
    pub title: String,
    pub payload: DetachedPreviewPayload,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewWindowState {
    pub id: String,
    pub tabs: Vec<DetachedPreviewTab>,
    pub active_tab_id: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenPreviewWindowRequest {
    pub payload: DetachedPreviewPayload,
    #[serde(default)]
    pub dedupe_key: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub use_cursor_position: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct PreviewWindowClosedEvent {
    id: String,
    dedupe_key: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct PreviewWindowReattachEvent {
    id: String,
    payload: DetachedPreviewPayload,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct PreviewDockTargetEvent {
    active: bool,
    source_window_id: Option<String>,
    source_title: Option<String>,
    tab_count: usize,
}

#[derive(Clone, Debug)]
struct PreviewWindowEntry {
    id: String,
    label: String,
    tabs: Vec<DetachedPreviewTab>,
    active_tab_id: String,
}

impl PreviewWindowEntry {
    fn to_state(&self) -> PreviewWindowState {
        PreviewWindowState {
            id: self.id.clone(),
            tabs: self.tabs.clone(),
            active_tab_id: self.active_tab_id.clone(),
        }
    }

    fn active_tab(&self) -> Option<&DetachedPreviewTab> {
        self.tabs
            .iter()
            .find(|tab| tab.tab_id == self.active_tab_id)
            .or_else(|| self.tabs.first())
    }
}

#[derive(Clone, Debug)]
struct DragSession {
    seq: u64,
    hover_target_id: Option<String>,
}

static NEXT_WINDOW_ID: AtomicU64 = AtomicU64::new(1);
static NEXT_TAB_ID: AtomicU64 = AtomicU64::new(1);
static NEXT_DRAG_SEQ: AtomicU64 = AtomicU64::new(1);
static ENTRIES: OnceLock<Mutex<HashMap<String, PreviewWindowEntry>>> = OnceLock::new();
static DRAG_SESSIONS: OnceLock<Mutex<HashMap<String, DragSession>>> = OnceLock::new();

fn entries() -> &'static Mutex<HashMap<String, PreviewWindowEntry>> {
    ENTRIES.get_or_init(Default::default)
}

fn drag_sessions() -> &'static Mutex<HashMap<String, DragSession>> {
    DRAG_SESSIONS.get_or_init(Default::default)
}

#[cfg(target_os = "windows")]
#[link(name = "user32")]
extern "system" {
    fn GetAsyncKeyState(vkey: i32) -> i16;
}

#[cfg(target_os = "windows")]
fn is_primary_mouse_button_down() -> bool {
    const VK_LBUTTON: i32 = 0x01;
    // SAFETY: GetAsyncKeyState is a thread-safe Win32 query with no pointer arguments.
    unsafe { (GetAsyncKeyState(VK_LBUTTON) as u16 & 0x8000) != 0 }
}

#[cfg(not(target_os = "windows"))]
fn is_primary_mouse_button_down() -> bool {
    false
}

pub fn is_preview_window_label(label: &str) -> bool {
    label.starts_with("file-preview-")
}

fn require_trusted_app_webview(webview: &Webview, allow_preview: bool) -> Result<(), String> {
    let url = webview.url().map_err(|_| "无法验证预览窗口请求来源")?;
    let app_origin = webview
        .app_handle()
        .config()
        .build
        .dev_url
        .as_ref()
        .map(|u| u.origin().ascii_serialization());
    let origin = url.origin().ascii_serialization();
    let trusted = matches!(
        origin.as_str(),
        "tauri://localhost" | "http://tauri.localhost" | "https://tauri.localhost"
    ) || (cfg!(debug_assertions) && app_origin.as_deref() == Some(origin.as_str()));
    let allowed_label =
        webview.label() == "main" || (allow_preview && is_preview_window_label(webview.label()));
    if trusted && allowed_label {
        Ok(())
    } else {
        Err("预览窗口接口仅允许应用主窗口或预览窗口调用".into())
    }
}

fn validate_window_id(id: &str) -> Result<String, String> {
    if id.is_empty()
        || id.len() > 64
        || !id
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
    {
        return Err("预览窗口标识无效".into());
    }
    Ok(format!("file-preview-{id}"))
}

fn next_tab_id() -> String {
    format!("t{}", NEXT_TAB_ID.fetch_add(1, Ordering::Relaxed))
}

fn fallback_title(payload: &DetachedPreviewPayload) -> String {
    match payload {
        DetachedPreviewPayload::File { file_ref, .. } => {
            if file_ref.basename.trim().is_empty() {
                "文件预览".into()
            } else {
                file_ref.basename.clone()
            }
        }
        DetachedPreviewPayload::Browser { file, title, url, .. } => file
            .as_ref()
            .map(|f| f.basename.clone())
            .filter(|s| !s.trim().is_empty())
            .or_else(|| title.clone().filter(|s| !s.trim().is_empty()))
            .or_else(|| url.clone().filter(|s| !s.trim().is_empty()))
            .unwrap_or_else(|| "浏览器预览".into()),
    }
}

fn resolve_title(requested: Option<&str>, payload: &DetachedPreviewPayload) -> String {
    requested
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| fallback_title(payload))
}

fn emit_window_state(app: &tauri::AppHandle, entry: &PreviewWindowEntry) {
    let state = entry.to_state();
    let _ = app.emit_to(&entry.label, "ugs:preview-window-state", &state);
    if let (Some(win), Some(active)) = (app.get_webview_window(&entry.label), entry.active_tab()) {
        let _ = win.set_title(&active.title);
    }
}

fn emit_dock_target(
    app: &tauri::AppHandle,
    target_id: &str,
    active: bool,
    source_window_id: Option<&str>,
    source_title: Option<&str>,
    tab_count: usize,
) {
    let Ok(label) = validate_window_id(target_id) else {
        return;
    };
    let _ = app.emit_to(
        &label,
        "ugs:preview-dock-target",
        PreviewDockTargetEvent {
            active,
            source_window_id: source_window_id.map(ToOwned::to_owned),
            source_title: source_title.map(ToOwned::to_owned),
            tab_count,
        },
    );
}

fn place_window_at_cursor(app: &tauri::AppHandle, window: &tauri::WebviewWindow) -> bool {
    let Ok(cursor) = app.cursor_position() else {
        return false;
    };
    let monitors = app.available_monitors().unwrap_or_default();
    let target = monitors
        .iter()
        .find(|m| {
            let pos = m.position();
            let size = m.size();
            let x0 = f64::from(pos.x);
            let y0 = f64::from(pos.y);
            let x1 = x0 + f64::from(size.width);
            let y1 = y0 + f64::from(size.height);
            cursor.x >= x0 && cursor.x < x1 && cursor.y >= y0 && cursor.y < y1
        })
        .cloned()
        .or_else(|| app.primary_monitor().ok().flatten())
        .or_else(|| monitors.into_iter().next());

    let Some(monitor) = target else {
        let _ = window.set_position(PhysicalPosition::new(
            (cursor.x - DEFAULT_WIDTH / 2.0).round() as i32,
            (cursor.y - 20.0).round() as i32,
        ));
        return true;
    };

    let scale = monitor.scale_factor().max(0.5);
    let mpos = monitor.position();
    let msize = monitor.size();
    let max_w = (f64::from(msize.width) * 0.92).max(MIN_WIDTH * scale);
    let max_h = (f64::from(msize.height) * 0.90).max(MIN_HEIGHT * scale);
    let width_phys = (DEFAULT_WIDTH * scale).min(max_w);
    let height_phys = (DEFAULT_HEIGHT * scale).min(max_h);

    let min_x = f64::from(mpos.x);
    let min_y = f64::from(mpos.y);
    let max_x = (min_x + f64::from(msize.width) - width_phys).max(min_x);
    let max_y = (min_y + f64::from(msize.height) - height_phys).max(min_y);

    let x = (cursor.x - width_phys * 0.5).clamp(min_x, max_x);
    let y = (cursor.y - 20.0 * scale).clamp(min_y, max_y);

    let _ = window.set_size(PhysicalSize::new(
        width_phys.round() as u32,
        height_phys.round() as u32,
    ));
    let _ = window.set_position(PhysicalPosition::new(x.round() as i32, y.round() as i32));
    true
}

fn place_window_near_host(host: &tauri::Window, window: &tauri::WebviewWindow, offset_index: u64) {
    if let (Ok(pos), Ok(size), Ok(scale)) =
        (host.outer_position(), host.outer_size(), host.scale_factor())
    {
        place_window_near_rect(window, pos, size, scale, offset_index);
    }
}

fn place_window_near_rect(
    window: &tauri::WebviewWindow,
    pos: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
    scale: f64,
    offset_index: u64,
) {
    let scale = scale.max(0.5);
    let step = ((offset_index % 6) as f64) * 28.0 * scale;
    let w_phys = DEFAULT_WIDTH * scale;
    let h_phys = DEFAULT_HEIGHT * scale;
    let x = f64::from(pos.x)
        + ((f64::from(size.width) - w_phys) * 0.5).max(32.0 * scale)
        + step;
    let y = f64::from(pos.y)
        + ((f64::from(size.height) - h_phys) * 0.5).max(32.0 * scale)
        + step;
    let _ = window.set_position(PhysicalPosition::new(x.round() as i32, y.round() as i32));
}

fn find_dock_target_at_cursor(
    app: &tauri::AppHandle,
    exclude_window_id: Option<&str>,
    top_strip_only: bool,
) -> Option<String> {
    let cursor = app.cursor_position().ok()?;
    let candidates: Vec<(String, String)> = {
        let guard = entries().lock().ok()?;
        guard
            .values()
            .filter(|entry| exclude_window_id != Some(entry.id.as_str()))
            .map(|entry| (entry.id.clone(), entry.label.clone()))
            .collect()
    };

    let mut fallback_hit: Option<String> = None;
    for (id, label) in candidates {
        let Some(win) = app.get_webview_window(&label) else {
            continue;
        };
        if !win.is_visible().unwrap_or(false) || win.is_minimized().unwrap_or(false) {
            continue;
        }
        let (Ok(pos), Ok(size)) = (win.outer_position(), win.outer_size()) else {
            continue;
        };
        let scale = win.scale_factor().unwrap_or(1.0).max(0.5);
        let x0 = f64::from(pos.x);
        let y0 = f64::from(pos.y);
        let x1 = x0 + f64::from(size.width);
        let y1 = y0 + f64::from(size.height);

        let top_min_y = y0 - WINDOW_DOCK_TOP_OVERSHOOT_LOGICAL * scale;
        let top_max_y = (y0 + WINDOW_DOCK_TOP_ZONE_LOGICAL * scale).min(y1);
        let in_top_strip =
            cursor.x >= x0 && cursor.x <= x1 && cursor.y >= top_min_y && cursor.y <= top_max_y;

        if in_top_strip {
            return Some(id);
        }
        if !top_strip_only
            && fallback_hit.is_none()
            && cursor.x >= x0
            && cursor.x <= x1
            && cursor.y >= y0
            && cursor.y <= y1
        {
            fallback_hit = Some(id);
        }
    }
    fallback_hit
}

fn upsert_tab_into_entry(entry: &mut PreviewWindowEntry, tab: DetachedPreviewTab) -> String {
    if let Some(ref key) = tab.dedupe_key {
        if let Some(existing) = entry
            .tabs
            .iter_mut()
            .find(|item| item.dedupe_key.as_deref() == Some(key.as_str()))
        {
            existing.title = tab.title;
            existing.payload = tab.payload;
            let active_id = existing.tab_id.clone();
            entry.active_tab_id = active_id.clone();
            return active_id;
        }
    }
    let active_id = tab.tab_id.clone();
    entry.tabs.push(tab);
    entry.active_tab_id = active_id.clone();
    active_id
}

fn focus_window_by_label(app: &tauri::AppHandle, label: &str) {
    if let Some(win) = app.get_webview_window(label) {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

fn create_preview_window_with_tab(
    app: &tauri::AppHandle,
    host: Option<&tauri::Window>,
    tab: DetachedPreviewTab,
    use_cursor_position: bool,
) -> Result<String, String> {
    let seq = NEXT_WINDOW_ID.fetch_add(1, Ordering::Relaxed);
    let id = format!("p{seq}");
    let label = validate_window_id(&id)?;
    let title = tab.title.clone();

    {
        let mut guard = entries().lock().map_err(|_| "预览窗口状态锁异常")?;
        guard.insert(
            id.clone(),
            PreviewWindowEntry {
                id: id.clone(),
                label: label.clone(),
                active_tab_id: tab.tab_id.clone(),
                tabs: vec![tab],
            },
        );
    }

    let url = format!("file-preview.html?id={id}");
    let win = WebviewWindowBuilder::new(app, label.clone(), WebviewUrl::App(url.into()))
        .title(title)
        .inner_size(DEFAULT_WIDTH, DEFAULT_HEIGHT)
        .min_inner_size(MIN_WIDTH, MIN_HEIGHT)
        .resizable(true)
        .decorations(false)
        .visible(false)
        .build()
        .map_err(|error| {
            if let Ok(mut guard) = entries().lock() {
                guard.remove(&id);
            }
            format!("创建独立预览窗口失败：{error}")
        })?;

    if !use_cursor_position || !place_window_at_cursor(app, &win) {
        if let Some(host_window) = host {
            place_window_near_host(host_window, &win, seq);
        } else if let Some(main) = app.get_webview_window("main") {
            if let (Ok(pos), Ok(size), Ok(scale)) =
                (main.outer_position(), main.outer_size(), main.scale_factor())
            {
                place_window_near_rect(&win, pos, size, scale, seq);
            }
        }
    }
    let _ = win.show();
    let _ = win.set_focus();

    let cleanup_id = id.clone();
    let cleanup_app = app.clone();
    win.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed) {
            clear_hover_for_source(&cleanup_app, &cleanup_id);
            let removed = entries()
                .lock()
                .ok()
                .and_then(|mut guard| guard.remove(&cleanup_id));
            if let Some(entry) = removed {
                for tab in entry.tabs {
                    let _ = cleanup_app.emit_to(
                        "main",
                        "ugs:preview-window-closed",
                        PreviewWindowClosedEvent {
                            id: cleanup_id.clone(),
                            dedupe_key: tab.dedupe_key,
                        },
                    );
                }
            }
        }
    });

    Ok(id)
}

fn agent_preview_key(browser_id: &str) -> String {
    format!("agent-browser:{browser_id}")
}

/// Open (or update) a dedicated detached window for an agent-owned browser or file preview,
/// so agent previews never share tabs with the user's main-window previews.
pub fn open_agent_preview_window(
    app: &tauri::AppHandle,
    browser_id: &str,
    title: Option<&str>,
    payload: DetachedPreviewPayload,
) -> Result<String, String> {
    let dedupe_key = agent_preview_key(browser_id);
    let resolved_title = resolve_title(title, &payload);

    let existing = {
        let mut guard = entries().lock().map_err(|_| "预览窗口状态锁异常")?;
        let found_window_id = guard.iter().find_map(|(win_id, entry)| {
            entry
                .tabs
                .iter()
                .any(|tab| tab.dedupe_key.as_deref() == Some(dedupe_key.as_str()))
                .then(|| win_id.clone())
        });
        if let Some(win_id) = found_window_id {
            let alive = guard
                .get(&win_id)
                .map(|entry| app.get_webview_window(&entry.label).is_some())
                .unwrap_or(false);
            if !alive {
                guard.remove(&win_id);
                None
            } else if let Some(entry) = guard.get_mut(&win_id) {
                if let Some(tab) = entry
                    .tabs
                    .iter_mut()
                    .find(|tab| tab.dedupe_key.as_deref() == Some(dedupe_key.as_str()))
                {
                    tab.title = resolved_title.clone();
                    tab.payload = payload.clone();
                    entry.active_tab_id = tab.tab_id.clone();
                }
                Some(entry.clone())
            } else {
                None
            }
        } else {
            None
        }
    };
    if let Some(entry) = existing {
        emit_window_state(app, &entry);
        focus_window_by_label(app, &entry.label);
        return Ok(entry.id);
    }

    let tab = DetachedPreviewTab {
        tab_id: next_tab_id(),
        dedupe_key: Some(dedupe_key),
        title: resolved_title,
        payload,
    };
    create_preview_window_with_tab(app, None, tab, false)
}

pub fn has_agent_preview_window(app: &tauri::AppHandle, browser_id: &str) -> bool {
    let dedupe_key = agent_preview_key(browser_id);
    entries()
        .lock()
        .map(|guard| {
            guard.values().any(|entry| {
                entry
                    .tabs
                    .iter()
                    .any(|tab| tab.dedupe_key.as_deref() == Some(dedupe_key.as_str()))
                    && app.get_webview_window(&entry.label).is_some()
            })
        })
        .unwrap_or(false)
}

pub fn close_agent_preview_window(app: &tauri::AppHandle, browser_id: &str) {
    let dedupe_key = agent_preview_key(browser_id);
    let outcome = {
        let Ok(mut guard) = entries().lock() else {
            return;
        };
        let found = guard.iter().find_map(|(win_id, entry)| {
            entry
                .tabs
                .iter()
                .position(|tab| tab.dedupe_key.as_deref() == Some(dedupe_key.as_str()))
                .map(|index| (win_id.clone(), index))
        });
        let Some((win_id, index)) = found else {
            return;
        };
        let (removed_dedupe_key, remaining, empty) = {
            let Some(entry) = guard.get_mut(&win_id) else {
                return;
            };
            let removed = entry.tabs.remove(index);
            let removed_dedupe_key = removed.dedupe_key;
            if entry.tabs.is_empty() {
                (removed_dedupe_key, None, true)
            } else {
                if entry.active_tab_id == removed.tab_id {
                    let next_index = index.min(entry.tabs.len() - 1);
                    entry.active_tab_id = entry.tabs[next_index].tab_id.clone();
                }
                let remaining = entry.clone();
                (removed_dedupe_key, Some(remaining), false)
            }
        };
        let closed = if empty { guard.remove(&win_id) } else { None };
        (closed, remaining, removed_dedupe_key)
    };
    let (closed, remaining, dedupe_key) = outcome;
    if let Some(entry) = remaining {
        emit_window_state(app, &entry);
    }
    if let Some(entry) = closed {
        if let Some(win) = app.get_webview_window(&entry.label) {
            let _ = win.close();
        }
        let _ = app.emit_to(
            "main",
            "ugs:preview-window-closed",
            PreviewWindowClosedEvent {
                id: entry.id,
                dedupe_key,
            },
        );
    }
}

fn update_hover_target(
    app: &tauri::AppHandle,
    source_key: &str,
    next_target: Option<String>,
    source_title: Option<&str>,
    tab_count: usize,
) {
    let prev_target = {
        let Ok(mut guard) = drag_sessions().lock() else {
            return;
        };
        let session = guard.entry(source_key.to_string()).or_insert(DragSession {
            seq: 0,
            hover_target_id: None,
        });
        if session.hover_target_id == next_target {
            return;
        }
        std::mem::replace(&mut session.hover_target_id, next_target.clone())
    };

    if let Some(prev) = prev_target {
        emit_dock_target(app, &prev, false, None, None, 0);
    }
    if let Some(next) = next_target {
        emit_dock_target(
            app,
            &next,
            true,
            Some(source_key),
            source_title,
            tab_count.max(1),
        );
    }
}

fn clear_hover_for_source(app: &tauri::AppHandle, source_key: &str) -> Option<String> {
    let prev = drag_sessions()
        .lock()
        .ok()
        .and_then(|mut guard| guard.remove(source_key))
        .and_then(|session| session.hover_target_id);
    if let Some(ref target) = prev {
        emit_dock_target(app, target, false, None, None, 0);
    }
    prev
}

fn merge_window_into_target(
    app: &tauri::AppHandle,
    source_id: &str,
    target_id: &str,
) -> Result<bool, String> {
    if source_id == target_id {
        return Ok(false);
    }
    let (source_label, target_entry) = {
        let mut guard = entries().lock().map_err(|_| "预览窗口状态锁异常")?;
        if !guard.contains_key(source_id) || !guard.contains_key(target_id) {
            return Ok(false);
        }
        let source = guard
            .remove(source_id)
            .ok_or_else(|| "源预览窗口已不存在".to_string())?;
        let source_active_id = source.active_tab_id.clone();
        let target = guard
            .get_mut(target_id)
            .ok_or_else(|| "目标预览窗口已不存在".to_string())?;

        let mut merged_active_id = None;
        for tab in source.tabs {
            let was_active = tab.tab_id == source_active_id;
            let inserted_id = upsert_tab_into_entry(target, tab);
            if was_active {
                merged_active_id = Some(inserted_id);
            }
        }
        if let Some(active_id) = merged_active_id {
            target.active_tab_id = active_id;
        }
        (source.label, target.clone())
    };

    emit_window_state(app, &target_entry);
    focus_window_by_label(app, &target_entry.label);
    if let Some(source_win) = app.get_webview_window(&source_label) {
        let _ = source_win.close();
    }
    Ok(true)
}

fn finish_window_drag_internal(app: &tauri::AppHandle, source_id: &str) -> Result<bool, String> {
    let last_hover = clear_hover_for_source(app, source_id);
    let target = find_dock_target_at_cursor(app, Some(source_id), true).or(last_hover);
    if let Some(target_id) = target {
        return merge_window_into_target(app, source_id, &target_id);
    }
    Ok(false)
}

#[tauri::command]
pub async fn preview_window_open(
    webview: Webview,
    request: OpenPreviewWindowRequest,
) -> Result<String, String> {
    require_trusted_app_webview(&webview, true)?;
    let app = webview.app_handle().clone();
    let title = resolve_title(request.title.as_deref(), &request.payload);

    // 1. Reuse an already-open tab for the same dedupe_key across all detached windows.
    if let Some(ref key) = request.dedupe_key {
        let existing = {
            let mut guard = entries().lock().map_err(|_| "预览窗口状态锁异常")?;
            let found_window_id = guard.iter().find_map(|(win_id, entry)| {
                entry
                    .tabs
                    .iter()
                    .any(|tab| tab.dedupe_key.as_deref() == Some(key.as_str()))
                    .then(|| win_id.clone())
            });
            if let Some(win_id) = found_window_id {
                let label_alive = guard
                    .get(&win_id)
                    .map(|entry| app.get_webview_window(&entry.label).is_some())
                    .unwrap_or(false);
                if !label_alive {
                    guard.remove(&win_id);
                    None
                } else if let Some(entry) = guard.get_mut(&win_id) {
                    if let Some(tab) = entry
                        .tabs
                        .iter_mut()
                        .find(|tab| tab.dedupe_key.as_deref() == Some(key.as_str()))
                    {
                        tab.title = title.clone();
                        tab.payload = request.payload.clone();
                        entry.active_tab_id = tab.tab_id.clone();
                    }
                    Some(entry.clone())
                } else {
                    None
                }
            } else {
                None
            }
        };
        if let Some(entry) = existing {
            emit_window_state(&app, &entry);
            if request.use_cursor_position && entry.tabs.len() == 1 {
                if let Some(win) = app.get_webview_window(&entry.label) {
                    place_window_at_cursor(&app, &win);
                }
            }
            focus_window_by_label(&app, &entry.label);
            return Ok(entry.id);
        }
    }

    let tab = DetachedPreviewTab {
        tab_id: next_tab_id(),
        dedupe_key: request.dedupe_key.clone(),
        title,
        payload: request.payload.clone(),
    };

    // 2. If dragged from the main window directly onto an existing detached window, dock as a tab.
    if request.use_cursor_position {
        if let Some(target_id) = find_dock_target_at_cursor(&app, None, false) {
            let updated = {
                let mut guard = entries().lock().map_err(|_| "预览窗口状态锁异常")?;
                if let Some(entry) = guard.get_mut(&target_id) {
                    upsert_tab_into_entry(entry, tab.clone());
                    Some(entry.clone())
                } else {
                    None
                }
            };
            if let Some(entry) = updated {
                clear_hover_for_source(&app, "main");
                emit_window_state(&app, &entry);
                focus_window_by_label(&app, &entry.label);
                return Ok(entry.id);
            }
        }
    }

    let host = webview.window();
    create_preview_window_with_tab(&app, Some(&host), tab, request.use_cursor_position)
}

#[tauri::command]
pub async fn preview_window_get_payload(
    webview: Webview,
    id: String,
) -> Result<DetachedPreviewPayload, String> {
    require_trusted_app_webview(&webview, true)?;
    let _ = validate_window_id(&id)?;
    let guard = entries().lock().map_err(|_| "预览窗口状态锁异常")?;
    guard
        .get(&id)
        .and_then(PreviewWindowEntry::active_tab)
        .map(|tab| tab.payload.clone())
        .ok_or_else(|| "未找到对应的预览数据".into())
}

#[tauri::command]
pub async fn preview_window_get_state(
    webview: Webview,
    id: String,
) -> Result<PreviewWindowState, String> {
    require_trusted_app_webview(&webview, true)?;
    let _ = validate_window_id(&id)?;
    let guard = entries().lock().map_err(|_| "预览窗口状态锁异常")?;
    guard
        .get(&id)
        .map(PreviewWindowEntry::to_state)
        .ok_or_else(|| "未找到对应的预览窗口状态".into())
}

#[tauri::command]
pub async fn preview_window_select_tab(
    webview: Webview,
    id: String,
    tab_id: String,
) -> Result<PreviewWindowState, String> {
    require_trusted_app_webview(&webview, true)?;
    let _ = validate_window_id(&id)?;
    let entry = {
        let mut guard = entries().lock().map_err(|_| "预览窗口状态锁异常")?;
        let entry = guard
            .get_mut(&id)
            .ok_or_else(|| "未找到对应的预览窗口".to_string())?;
        if !entry.tabs.iter().any(|tab| tab.tab_id == tab_id) {
            return Err("未找到指定的预览标签".into());
        }
        entry.active_tab_id = tab_id;
        entry.clone()
    };
    let app = webview.app_handle().clone();
    emit_window_state(&app, &entry);
    Ok(entry.to_state())
}

#[tauri::command]
pub async fn preview_window_close_tab(
    webview: Webview,
    id: String,
    tab_id: String,
) -> Result<Option<PreviewWindowState>, String> {
    require_trusted_app_webview(&webview, true)?;
    let label = validate_window_id(&id)?;
    let app = webview.app_handle().clone();

    let (removed_dedupe_key, remaining) = {
        let mut guard = entries().lock().map_err(|_| "预览窗口状态锁异常")?;
        let entry = guard
            .get_mut(&id)
            .ok_or_else(|| "未找到对应的预览窗口".to_string())?;
        let Some(index) = entry.tabs.iter().position(|tab| tab.tab_id == tab_id) else {
            return Ok(Some(entry.to_state()));
        };
        let removed = entry.tabs.remove(index);
        if entry.tabs.is_empty() {
            guard.remove(&id);
            (removed.dedupe_key, None)
        } else {
            if entry.active_tab_id == removed.tab_id {
                let next_index = index.min(entry.tabs.len() - 1);
                entry.active_tab_id = entry.tabs[next_index].tab_id.clone();
            }
            (removed.dedupe_key, Some(entry.clone()))
        }
    };

    let _ = app.emit_to(
        "main",
        "ugs:preview-window-closed",
        PreviewWindowClosedEvent {
            id: id.clone(),
            dedupe_key: removed_dedupe_key,
        },
    );

    if let Some(entry) = remaining {
        emit_window_state(&app, &entry);
        Ok(Some(entry.to_state()))
    } else {
        if let Some(win) = app.get_webview_window(&label) {
            let _ = win.close();
        }
        Ok(None)
    }
}

#[tauri::command]
pub async fn preview_window_reorder_tab(
    webview: Webview,
    id: String,
    tab_id: String,
    to_index: usize,
) -> Result<PreviewWindowState, String> {
    require_trusted_app_webview(&webview, true)?;
    let _ = validate_window_id(&id)?;
    let entry = {
        let mut guard = entries().lock().map_err(|_| "预览窗口状态锁异常")?;
        let entry = guard
            .get_mut(&id)
            .ok_or_else(|| "未找到对应的预览窗口".to_string())?;
        if let Some(from_index) = entry.tabs.iter().position(|tab| tab.tab_id == tab_id) {
            let clamped = to_index.min(entry.tabs.len().saturating_sub(1));
            if from_index != clamped {
                let tab = entry.tabs.remove(from_index);
                entry.tabs.insert(clamped, tab);
            }
        }
        entry.clone()
    };
    let app = webview.app_handle().clone();
    emit_window_state(&app, &entry);
    Ok(entry.to_state())
}

#[tauri::command]
pub async fn preview_window_reattach(
    webview: Webview,
    id: String,
    tab_id: Option<String>,
) -> Result<(), String> {
    require_trusted_app_webview(&webview, true)?;
    let label = validate_window_id(&id)?;
    let (payload, remaining) = {
        let mut guard = entries().lock().map_err(|_| "预览窗口状态锁异常")?;
        let entry = guard
            .get_mut(&id)
            .ok_or_else(|| "未找到对应的预览数据".to_string())?;
        let target_tab_id = tab_id.unwrap_or_else(|| entry.active_tab_id.clone());
        let index = entry
            .tabs
            .iter()
            .position(|tab| tab.tab_id == target_tab_id)
            .unwrap_or(0);
        if entry.tabs.is_empty() {
            return Err("预览窗口没有可移回的标签".into());
        }
        let removed = entry.tabs.remove(index);
        if entry.tabs.is_empty() {
            guard.remove(&id);
            (removed.payload, None)
        } else {
            if entry.active_tab_id == removed.tab_id {
                let next_index = index.min(entry.tabs.len() - 1);
                entry.active_tab_id = entry.tabs[next_index].tab_id.clone();
            }
            (removed.payload, Some(entry.clone()))
        }
    };

    let app = webview.app_handle().clone();
    let _ = app.emit_to(
        "main",
        "ugs:preview-window-reattach",
        PreviewWindowReattachEvent {
            id: id.clone(),
            payload,
        },
    );
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.unminimize();
        let _ = main.show();
        let _ = main.set_focus();
    }
    if let Some(entry) = remaining {
        emit_window_state(&app, &entry);
    } else if let Some(win) = app.get_webview_window(&label) {
        let _ = win.close();
    }
    Ok(())
}

#[tauri::command]
pub async fn preview_window_begin_drag(webview: Webview, id: String) -> Result<(), String> {
    require_trusted_app_webview(&webview, true)?;
    let _ = validate_window_id(&id)?;
    let app = webview.app_handle().clone();
    let seq = NEXT_DRAG_SEQ.fetch_add(1, Ordering::Relaxed);

    let (source_title, tab_count) = {
        let guard = entries().lock().map_err(|_| "预览窗口状态锁异常")?;
        let Some(entry) = guard.get(&id) else {
            return Ok(());
        };
        let title = entry
            .active_tab()
            .map(|t| t.title.clone())
            .unwrap_or_else(|| "预览窗口".into());
        (title, entry.tabs.len())
    };

    {
        let mut guard = drag_sessions().lock().map_err(|_| "拖拽状态锁异常")?;
        guard.insert(
            id.clone(),
            DragSession {
                seq,
                hover_target_id: None,
            },
        );
    }

    #[cfg(target_os = "windows")]
    {
        let watch_id = id.clone();
        let watch_app = app.clone();
        tauri::async_runtime::spawn(async move {
            let started = Instant::now();
            let mut saw_button_down = is_primary_mouse_button_down();
            while started.elapsed() < Duration::from_secs(60) {
                tokio::time::sleep(Duration::from_millis(28)).await;
                let still_current = drag_sessions()
                    .lock()
                    .ok()
                    .and_then(|guard| guard.get(&watch_id).map(|s| s.seq == seq))
                    .unwrap_or(false);
                if !still_current {
                    return;
                }
                let down = is_primary_mouse_button_down();
                if down {
                    saw_button_down = true;
                    let target = find_dock_target_at_cursor(&watch_app, Some(&watch_id), true);
                    update_hover_target(
                        &watch_app,
                        &watch_id,
                        target,
                        Some(&source_title),
                        tab_count,
                    );
                } else if saw_button_down || started.elapsed() >= Duration::from_millis(220) {
                    let _ = finish_window_drag_internal(&watch_app, &watch_id);
                    return;
                }
            }
            clear_hover_for_source(&watch_app, &watch_id);
        });
    }

    #[cfg(not(target_os = "windows"))]
    let _ = (app, source_title, tab_count);

    Ok(())
}

#[tauri::command]
pub async fn preview_window_finish_drag(webview: Webview, id: String) -> Result<bool, String> {
    require_trusted_app_webview(&webview, true)?;
    let _ = validate_window_id(&id)?;
    let app = webview.app_handle().clone();
    finish_window_drag_internal(&app, &id)
}

#[tauri::command]
pub async fn preview_window_tab_drag_hover(
    webview: Webview,
    source_id: String,
    title: String,
) -> Result<Option<String>, String> {
    require_trusted_app_webview(&webview, true)?;
    let exclude = if source_id == "main" {
        None
    } else {
        let _ = validate_window_id(&source_id)?;
        Some(source_id.as_str())
    };
    let app = webview.app_handle().clone();
    let target = find_dock_target_at_cursor(&app, exclude, false);
    update_hover_target(&app, &source_id, target.clone(), Some(&title), 1);
    Ok(target)
}

#[tauri::command]
pub async fn preview_window_tab_drag_clear(
    webview: Webview,
    source_id: String,
) -> Result<(), String> {
    require_trusted_app_webview(&webview, true)?;
    let app = webview.app_handle().clone();
    clear_hover_for_source(&app, &source_id);
    Ok(())
}

#[tauri::command]
pub async fn preview_window_drop_tab(
    webview: Webview,
    source_id: String,
    tab_id: String,
    detach_if_outside: bool,
) -> Result<String, String> {
    require_trusted_app_webview(&webview, true)?;
    let source_label = validate_window_id(&source_id)?;
    let app = webview.app_handle().clone();
    let last_hover = clear_hover_for_source(&app, &source_id);
    let target_id = find_dock_target_at_cursor(&app, Some(&source_id), false).or(last_hover);

    // 1. Dock the single tab into another detached preview window.
    if let Some(target_id) = target_id {
        if target_id != source_id {
            let outcome = {
                let mut guard = entries().lock().map_err(|_| "预览窗口状态锁异常")?;
                if !guard.contains_key(&source_id) || !guard.contains_key(&target_id) {
                    None
                } else {
                    let (moved_tab, source_remaining) = {
                        let source = guard.get_mut(&source_id).unwrap();
                        let Some(index) = source.tabs.iter().position(|t| t.tab_id == tab_id)
                        else {
                            return Ok("none".into());
                        };
                        let tab = source.tabs.remove(index);
                        if source.tabs.is_empty() {
                            (tab, None)
                        } else {
                            if source.active_tab_id == tab.tab_id {
                                let next_index = index.min(source.tabs.len() - 1);
                                source.active_tab_id = source.tabs[next_index].tab_id.clone();
                            }
                            (tab, Some(source.clone()))
                        }
                    };
                    if source_remaining.is_none() {
                        guard.remove(&source_id);
                    }
                    let target = guard.get_mut(&target_id).unwrap();
                    upsert_tab_into_entry(target, moved_tab);
                    Some((source_remaining, target.clone()))
                }
            };
            if let Some((source_remaining, target_entry)) = outcome {
                emit_window_state(&app, &target_entry);
                focus_window_by_label(&app, &target_entry.label);
                if let Some(source_entry) = source_remaining {
                    emit_window_state(&app, &source_entry);
                } else if let Some(source_win) = app.get_webview_window(&source_label) {
                    let _ = source_win.close();
                }
                return Ok("docked".into());
            }
        }
    }

    // 2. Tear off into a brand new detached window when this window has >= 2 tabs.
    if detach_if_outside {
        let extracted = {
            let mut guard = entries().lock().map_err(|_| "预览窗口状态锁异常")?;
            let Some(source) = guard.get_mut(&source_id) else {
                return Ok("none".into());
            };
            if source.tabs.len() <= 1 {
                None
            } else if let Some(index) = source.tabs.iter().position(|t| t.tab_id == tab_id) {
                let tab = source.tabs.remove(index);
                if source.active_tab_id == tab.tab_id {
                    let next_index = index.min(source.tabs.len() - 1);
                    source.active_tab_id = source.tabs[next_index].tab_id.clone();
                }
                Some((tab, source.clone()))
            } else {
                None
            }
        };
        if let Some((tab, source_entry)) = extracted {
            emit_window_state(&app, &source_entry);
            let host = webview.window();
            let _ = create_preview_window_with_tab(&app, Some(&host), tab, true)?;
            return Ok("detached".into());
        }
    }

    Ok("none".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detached_payload_serializes_camel_case_and_browser_id() {
        let browser = DetachedPreviewPayload::Browser {
            url: Some("https://example.com/".into()),
            title: None,
            file: None,
            browser_id: Some("agent-test".into()),
        };
        let value = serde_json::to_value(&browser).unwrap();
        assert_eq!(value["kind"], "browser");
        assert_eq!(value["browserId"], "agent-test");

        let file = DetachedPreviewPayload::File {
            file_ref: DetachedFileRef {
                path: "E:/Docs/note.md".into(),
                basename: "note.md".into(),
                line: None,
                end_line: None,
            },
            cwd: Some("E:/Docs".into()),
            diff_enabled: true,
            can_open_externally: false,
        };
        let value = serde_json::to_value(&file).unwrap();
        assert_eq!(value["kind"], "file");
        assert_eq!(value["ref"]["path"], "E:/Docs/note.md");
        assert_eq!(value["diffEnabled"], true);
        assert_eq!(value["canOpenExternally"], false);
    }
}
