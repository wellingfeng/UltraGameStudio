use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, DragDropEvent, Emitter, Manager, Webview, WebviewEvent, WebviewUrl};
use url::Url;

pub const DEFAULT_AGENT_BROWSER_ID: &str = "agent-test";

#[derive(Default)]
struct BrowserRegistry {
    order: VecDeque<String>,
}

fn registry() -> &'static Mutex<BrowserRegistry> {
    static REGISTRY: OnceLock<Mutex<BrowserRegistry>> = OnceLock::new();
    REGISTRY.get_or_init(|| Mutex::new(BrowserRegistry::default()))
}

fn register_browser_id(browser_id: &str) {
    if let Ok(mut guard) = registry().lock() {
        guard.order.retain(|id| id != browser_id);
        guard.order.push_back(browser_id.to_string());
    }
}

fn unregister_browser_id(browser_id: &str) {
    if let Ok(mut guard) = registry().lock() {
        guard.order.retain(|id| id != browser_id);
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct BrowserEvent {
    browser_id: String,
    url: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct BrowserIdEvent {
    browser_id: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct BrowserTitleEvent {
    browser_id: String,
    title: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct BrowserFileDropEvent {
    browser_id: String,
    paths: Vec<std::path::PathBuf>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserStateEntry {
    pub browser_id: String,
    pub url: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenshotResult {
    pub browser_id: String,
    pub path: String,
    pub bytes: usize,
    pub width: u32,
    pub height: u32,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotResult {
    pub data_url: String,
    pub width: u32,
    pub height: u32,
}

const CONSOLE_HOOK_SCRIPT: &str = r#"(function(){
  if (window.__UGS_CONSOLE_INSTALLED__) return;
  window.__UGS_CONSOLE_INSTALLED__ = true;
  var MAX = 300;
  var logs = window.__UGS_CONSOLE_LOGS__ = window.__UGS_CONSOLE_LOGS__ || [];
  function fmt(v) {
    if (typeof v === 'string') return v;
    if (v instanceof Error) {
      var s = String(v);
      try { if (v.stack && String(v.stack).indexOf(s) === -1) return s + '\n' + v.stack; } catch (_) {}
      return v.stack || v.message || s;
    }
    try { return JSON.stringify(v); } catch (_) { return String(v); }
  }
  function push(level, args) {
    try {
      logs.push({ ts: Date.now(), level: level, text: Array.prototype.map.call(args, fmt).join(' ') });
      if (logs.length > MAX) logs.splice(0, logs.length - MAX);
    } catch (_) {}
  }
  ['log','info','warn','error','debug'].forEach(function(level){
    var orig = console[level];
    if (typeof orig !== 'function') return;
    console[level] = function() {
      push(level, arguments);
      return orig.apply(this, arguments);
    };
  });
  window.addEventListener('error', function(e) {
    push('pageerror', [e && (e.error || e.message) || 'Unknown error']);
  });
  window.addEventListener('unhandledrejection', function(e) {
    push('unhandledrejection', [e && e.reason || 'Unhandled promise rejection']);
  });
})();"#;

pub fn browser_label(browser_id: &str) -> Result<String, String> {
    if browser_id.is_empty() || browser_id.len() > 80
        || !browser_id.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-') {
        return Err("浏览器标识无效".into());
    }
    Ok(format!("floating-browser-{browser_id}"))
}

pub fn resolve_browser_id(app: &AppHandle, requested: Option<&str>) -> Result<String, String> {
    if let Some(id) = requested.map(str::trim).filter(|s| !s.is_empty()) {
        browser_label(id)?;
        return Ok(id.to_string());
    }
    if let Ok(mut guard) = registry().lock() {
        guard.order.retain(|id| {
            browser_label(id)
                .ok()
                .map(|label| {
                    app.get_webview(&label).is_some()
                        || crate::preview_window::has_agent_preview_window(app, id)
                })
                .unwrap_or(false)
        });
        if let Some(last) = guard.order.back() {
            return Ok(last.clone());
        }
    }
    if app.get_webview(&browser_label(DEFAULT_AGENT_BROWSER_ID)?).is_some()
        || crate::preview_window::has_agent_preview_window(app, DEFAULT_AGENT_BROWSER_ID)
    {
        return Ok(DEFAULT_AGENT_BROWSER_ID.to_string());
    }
    Err("当前没有已打开的内置浏览器，请先调用 browser open <url>".into())
}

pub fn list_browsers(app: &AppHandle) -> Vec<BrowserStateEntry> {
    let mut ids = Vec::new();
    if let Ok(mut guard) = registry().lock() {
        guard.order.retain(|id| {
            browser_label(id)
                .ok()
                .and_then(|label| app.get_webview(&label))
                .is_some()
        });
        ids.extend(guard.order.iter().cloned());
    }
    ids.into_iter()
        .filter_map(|browser_id| {
            let label = browser_label(&browser_id).ok()?;
            let webview = app.get_webview(&label)?;
            let url = webview.url().map(|u| u.to_string()).unwrap_or_default();
            Some(BrowserStateEntry { browser_id, url })
        })
        .collect()
}

#[derive(Deserialize)]
pub struct BrowserBounds {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

fn require_main(webview: &Webview) -> Result<(), String> {
    let url = webview.url().map_err(|error| error.to_string())?;
    let app_url = webview.app_handle().config().build.dev_url.as_ref()
        .map(crate::url_origin_for_check);
    let trusted = crate::is_trusted_app_url(&url, app_url.as_deref());
    let allowed = webview.label() == "main" || crate::preview_window::is_preview_window_label(webview.label());
    if allowed && trusted { Ok(()) } else { Err("浏览器接口仅允许应用窗口调用".into()) }
}

fn allowed_url(url: &Url, dev_origin: Option<&str>) -> bool {
    match url.scheme() {
        "file" => url.to_file_path().is_ok(),
        "http" | "https" => {
            let host = url.host_str().unwrap_or_default();
            !host.is_empty() && !host.ends_with(".localhost")
                && dev_origin != Some(url.origin().ascii_serialization().as_str())
        }
        _ => false,
    }
}

fn parse_url(input: &str, dev_origin: Option<&str>) -> Result<Url, String> {
    let input = input.trim();
    let url = if std::path::Path::new(input).is_absolute() {
        Url::from_file_path(input).map_err(|_| "本地路径无效".to_string())?
    } else {
        Url::parse(input).map_err(|_| "网址无效".to_string())?
    };
    if allowed_url(&url, dev_origin) { Ok(url) } else { Err("不允许打开此地址".into()) }
}

fn validate_bounds(bounds: &BrowserBounds) -> Result<(), String> {
    if [bounds.x, bounds.y, bounds.width, bounds.height].iter().all(|value| value.is_finite())
        && bounds.x >= 0.0 && bounds.y >= 0.0 && bounds.width > 0.0 && bounds.height > 0.0
        && bounds.x < 20000.0 && bounds.y < 20000.0 && bounds.width < 20000.0 && bounds.height < 20000.0 {
        Ok(())
    } else { Err("浏览器区域无效".into()) }
}

fn dev_origin_from_app(app: &AppHandle) -> Option<String> {
    app.config().build.dev_url.as_ref().map(|url| url.origin().ascii_serialization())
}

fn dev_origin(webview: &Webview) -> Option<String> {
    dev_origin_from_app(webview.app_handle())
}

#[cfg(target_os = "windows")]
fn install_console_hook(browser: &Webview) {
    use webview2_com::{
        AddScriptToExecuteOnDocumentCreatedCompletedHandler, ExecuteScriptCompletedHandler,
    };
    use windows::core::HSTRING;
    let _ = browser.with_webview(|platform| {
        let script = HSTRING::from(CONSOLE_HOOK_SCRIPT);
        unsafe {
            if let Ok(core) = platform.controller().CoreWebView2() {
                let _ = core.AddScriptToExecuteOnDocumentCreated(
                    &script,
                    &AddScriptToExecuteOnDocumentCreatedCompletedHandler::create(Box::new(|_, _| Ok(()))),
                );
                let _ = core.ExecuteScript(
                    &script,
                    &ExecuteScriptCompletedHandler::create(Box::new(|_, _| Ok(()))),
                );
            }
        }
    });
}

#[cfg(target_os = "macos")]
fn install_console_hook(browser: &Webview) {
    crate::floating_browser_macos::install_console_hook(browser, CONSOLE_HOOK_SCRIPT);
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
fn install_console_hook(_browser: &Webview) {}

#[tauri::command]
pub async fn floating_browser_open(webview: Webview, browser_id: String, url: String, bounds: BrowserBounds) -> Result<(), String> {
    require_main(&webview)?;
    validate_bounds(&bounds)?;
    let origin = dev_origin(&webview);
    let url = parse_url(&url, origin.as_deref())?;
    let label = browser_label(&browser_id)?;
    let app = webview.app_handle().clone();
    if let Some(browser) = app.get_webview(&label) {
        register_browser_id(&browser_id);
        browser.navigate(url).map_err(|error| error.to_string())?;
        return Ok(());
    }
    let host_label = webview.label().to_string();
    let new_window_host = host_label.clone();
    let title_host = host_label.clone();
    let load_host = host_label.clone();
    let drop_host = host_label;
    let new_window_app = app.clone();
    let navigation_origin = origin.clone();
    let new_window_origin = origin.clone();
    let new_window_id = browser_id.clone();
    let title_browser_id = browser_id.clone();
    let drop_browser_id = browser_id.clone();
    let registered_id = browser_id.clone();
    let builder = tauri::webview::WebviewBuilder::new(label, WebviewUrl::External(url))
        .on_navigation(move |url| allowed_url(url, navigation_origin.as_deref()))
        .on_new_window(move |url, _| {
            if allowed_url(&url, new_window_origin.as_deref()) {
                let _ = new_window_app.emit_to(&new_window_host, "ugs:browser-open-url", BrowserEvent { browser_id: new_window_id.clone(), url: url.to_string() });
            }
            tauri::webview::NewWindowResponse::Deny
        })
        .on_document_title_changed(move |browser, title| {
            let _ = browser.app_handle().emit_to(&title_host, "ugs:browser-title", BrowserTitleEvent { browser_id: title_browser_id.clone(), title });
        })
        .on_page_load(move |browser, payload| {
            let _ = browser.app_handle().emit_to(&load_host, "ugs:browser-location", BrowserEvent { browser_id: browser_id.clone(), url: payload.url().to_string() });
        });
    let browser = webview.window().add_child(builder,
        tauri::LogicalPosition::new(bounds.x, bounds.y),
        tauri::LogicalSize::new(bounds.width, bounds.height),
    ).map_err(|error| error.to_string())?;
    register_browser_id(&registered_id);
    install_console_hook(&browser);
    // A child webview receives its own native drops, outside the main webview.
    browser.on_webview_event(move |event| {
        if let WebviewEvent::DragDrop(DragDropEvent::Drop { paths, .. }) = event {
            if !paths.is_empty() {
                let _ = app.emit_to(&drop_host, "ugs:browser-file-drop", BrowserFileDropEvent {
                    browser_id: drop_browser_id.clone(),
                    paths: paths.clone(),
                });
            }
        }
    });
    Ok(())
}

#[tauri::command]
pub async fn floating_browser_bounds(webview: Webview, browser_id: String, bounds: BrowserBounds) -> Result<(), String> {
    require_main(&webview)?;
    validate_bounds(&bounds)?;
    if let Some(browser) = webview.app_handle().get_webview(&browser_label(&browser_id)?) {
        browser.set_position(tauri::LogicalPosition::new(bounds.x, bounds.y)).map_err(|error| error.to_string())?;
        browser.set_size(tauri::LogicalSize::new(bounds.width, bounds.height)).map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn floating_browser_visibility(webview: Webview, browser_id: String, visible: bool) -> Result<(), String> {
    require_main(&webview)?;
    if let Some(browser) = webview.app_handle().get_webview(&browser_label(&browser_id)?) {
        if visible { browser.show() } else { browser.hide() }.map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn floating_browser_action(webview: Webview, browser_id: String, action: String) -> Result<(), String> {
    require_main(&webview)?;
    let browser = webview.app_handle().get_webview(&browser_label(&browser_id)?).ok_or("浏览器尚未打开")?;
    match action.as_str() {
        "back" => browser.eval("history.back()"),
        "forward" => browser.eval("history.forward()"),
        "reload" => browser.reload(),
        _ => return Err("不支持的浏览器操作".into()),
    }.map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn floating_browser_current_url(webview: Webview, browser_id: String) -> Result<String, String> {
    require_main(&webview)?;
    let browser = webview.app_handle().get_webview(&browser_label(&browser_id)?).ok_or("浏览器尚未打开")?;
    browser.url().map(|url| url.to_string()).map_err(|error| error.to_string())
}

// Read the rendered page in its own webview so SPA state and logged-in pages are preserved.
#[tauri::command]
pub async fn floating_browser_page_context(webview: Webview, browser_id: String) -> Result<serde_json::Value, String> {
    require_main(&webview)?;
    let browser = webview.app_handle().get_webview(&browser_label(&browser_id)?).ok_or("浏览器尚未打开")?;
    #[cfg(target_os = "windows")]
    {
        use webview2_com::ExecuteScriptCompletedHandler;
        use windows::core::HSTRING;
        let (sender, mut receiver) = tauri::async_runtime::channel::<Result<String, String>>(1);
        browser.with_webview(move |platform| {
            let fail = sender.clone();
            let script = HSTRING::from("({url:location.href,title:document.title,text:(document.body?.innerText||'').slice(0,60001)})");
            let result = unsafe {
                platform.controller().CoreWebView2().and_then(|core| core.ExecuteScript(&script,
                    &ExecuteScriptCompletedHandler::create(Box::new(move |status, value| {
                        let _ = sender.try_send(status.map(|_| value).map_err(|e| e.to_string()));
                        Ok(())
                    }))))
            };
            if let Err(error) = result { let _ = fail.try_send(Err(error.to_string())); }
        }).map_err(|error| error.to_string())?;
        let raw = receiver.recv().await.ok_or("无法读取网页内容")??;
        let value: serde_json::Value = serde_json::from_str(&raw).map_err(|_| "网页内容解析失败")?;
        if !value.is_object() { return Err("无法读取网页正文".into()); }
        Ok(value)
    }
    #[cfg(target_os = "macos")]
    { crate::floating_browser_macos::page_context(&browser).await }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    { let _ = browser; Err("当前平台暂不支持读取浏览器正文".into()) }
}

#[tauri::command]
pub async fn floating_browser_close(webview: Webview, browser_id: String) -> Result<(), String> {
    require_main(&webview)?;
    unregister_browser_id(&browser_id);
    if let Some(browser) = webview.app_handle().get_webview(&browser_label(&browser_id)?) {
        browser.close().map_err(|error| error.to_string())?;
    }
    Ok(())
}

pub async fn action_in_browser(app: &AppHandle, browser_id: &str, action: &str) -> Result<(), String> {
    let browser = app.get_webview(&browser_label(browser_id)?).ok_or("浏览器尚未打开")?;
    match action {
        "back" => browser.eval("history.back()"),
        "forward" => browser.eval("history.forward()"),
        "reload" => browser.reload(),
        _ => return Err("不支持的浏览器操作".into()),
    }
    .map_err(|error| error.to_string())
}

pub async fn page_context_in_browser(app: &AppHandle, browser_id: &str) -> Result<serde_json::Value, String> {
    let browser = app.get_webview(&browser_label(browser_id)?).ok_or("浏览器尚未打开")?;
    #[cfg(target_os = "windows")]
    {
        use webview2_com::ExecuteScriptCompletedHandler;
        use windows::core::HSTRING;
        let (sender, mut receiver) = tauri::async_runtime::channel::<Result<String, String>>(1);
        browser.with_webview(move |platform| {
            let fail = sender.clone();
            let script = HSTRING::from("({url:location.href,title:document.title,text:(document.body?.innerText||'').slice(0,60001)})");
            let result = unsafe {
                platform.controller().CoreWebView2().and_then(|core| {
                    core.ExecuteScript(
                        &script,
                        &ExecuteScriptCompletedHandler::create(Box::new(move |status, value| {
                            let _ = sender.try_send(status.map(|_| value).map_err(|e| e.to_string()));
                            Ok(())
                        })),
                    )
                })
            };
            if let Err(error) = result {
                let _ = fail.try_send(Err(error.to_string()));
            }
        }).map_err(|error| error.to_string())?;
        let raw = receiver.recv().await.ok_or("无法读取网页内容")??;
        let value: serde_json::Value = serde_json::from_str(&raw).map_err(|_| "网页内容解析失败")?;
        if !value.is_object() {
            return Err("无法读取网页正文".into());
        }
        Ok(value)
    }
    #[cfg(target_os = "macos")]
    {
        crate::floating_browser_macos::page_context(&browser).await
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let _ = browser;
        Err("当前平台暂不支持读取浏览器正文".into())
    }
}

pub async fn cdp_in_browser(
    app: &AppHandle,
    browser_id: &str,
    method: &str,
    params_json: &str,
) -> Result<serde_json::Value, String> {
    let method = method.trim();
    if method.is_empty() {
        return Err("CDP method 不能为空".into());
    }
    let normalized_params = if params_json.trim().is_empty() { "{}" } else { params_json.trim() };
    let params_value: serde_json::Value = serde_json::from_str(normalized_params)
        .map_err(|e| format!("CDP params 不是合法 JSON：{e}"))?;
    let browser = app.get_webview(&browser_label(browser_id)?).ok_or("浏览器尚未打开")?;
    #[cfg(target_os = "windows")]
    {
        use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
        use windows::core::HSTRING;
        let (sender, mut receiver) = tauri::async_runtime::channel::<Result<String, String>>(1);
        let method_owned = method.to_string();
        let params_owned = normalized_params.to_string();
        browser.with_webview(move |platform| {
            let fail = sender.clone();
            let method_h = HSTRING::from(method_owned);
            let params_h = HSTRING::from(params_owned);
            let result = unsafe {
                platform.controller().CoreWebView2().and_then(|core| {
                    core.CallDevToolsProtocolMethod(
                        &method_h,
                        &params_h,
                        &CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |status, value| {
                            let _ = sender.try_send(status.map(|_| value).map_err(|e| e.to_string()));
                            Ok(())
                        })),
                    )
                })
            };
            if let Err(error) = result {
                let _ = fail.try_send(Err(error.to_string()));
            }
        }).map_err(|error| error.to_string())?;
        let raw = tokio::time::timeout(std::time::Duration::from_secs(30), receiver.recv())
            .await
            .map_err(|_| format!("CDP {method} 调用超时"))?
            .ok_or("CDP 调用通道已关闭")??;
        if raw.trim().is_empty() {
            return Ok(serde_json::json!({}));
        }
        serde_json::from_str(&raw).map_err(|e| format!("CDP 响应解析失败：{e}"))
    }
    #[cfg(target_os = "macos")]
    {
        crate::floating_browser_macos::cdp_dispatch(&browser, method, &params_value).await
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let _ = (browser, params_value);
        Err("当前平台暂不支持内置浏览器 CDP".into())
    }
}

pub async fn eval_in_browser(
    app: &AppHandle,
    browser_id: &str,
    script: &str,
) -> Result<serde_json::Value, String> {
    if script.trim().is_empty() {
        return Err("JS 表达式不能为空".into());
    }
    let params = serde_json::json!({
        "expression": script,
        "awaitPromise": true,
        "returnByValue": true,
        "userGesture": true,
    });
    let response = cdp_in_browser(app, browser_id, "Runtime.evaluate", &params.to_string()).await?;
    if let Some(exception) = response.get("exceptionDetails") {
        let detail = exception
            .get("exception")
            .and_then(|e| e.get("description").or_else(|| e.get("value")))
            .and_then(|v| v.as_str())
            .or_else(|| exception.get("text").and_then(|v| v.as_str()))
            .unwrap_or("脚本执行异常");
        return Err(detail.to_string());
    }
    let result = response.get("result").cloned().unwrap_or(serde_json::Value::Null);
    if let Some(value) = result.get("value") {
        return Ok(value.clone());
    }
    if result.get("type").and_then(|t| t.as_str()) == Some("undefined") {
        return Ok(serde_json::Value::Null);
    }
    if let Some(description) = result.get("description") {
        return Ok(description.clone());
    }
    Ok(result)
}

fn default_screenshot_path(browser_id: &str) -> PathBuf {
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    std::env::temp_dir()
        .join("ugs-browser-screenshots")
        .join(format!("{browser_id}-{ts}.png"))
}

fn resolve_screenshot_path(browser_id: &str, out_path: Option<&str>) -> Result<PathBuf, String> {
    let path = match out_path.map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => PathBuf::from(raw),
        None => default_screenshot_path(browser_id),
    };
    if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
        std::fs::create_dir_all(parent).map_err(|e| format!("无法创建截图目录：{e}"))?;
    }
    Ok(path)
}

#[cfg(target_os = "windows")]
async fn capture_preview_png(browser: &Webview) -> Result<Vec<u8>, String> {
    use webview2_com::CapturePreviewCompletedHandler;
    use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG;
    use windows::Win32::System::Com::STREAM_SEEK_SET;
    use windows::Win32::UI::Shell::SHCreateMemStream;

    let (sender, mut receiver) = tauri::async_runtime::channel::<Result<Vec<u8>, String>>(1);
    browser.with_webview(move |platform| {
        let fail = sender.clone();
        let result: Result<(), String> = (|| unsafe {
            let stream = SHCreateMemStream(None).ok_or_else(|| "无法创建内存流".to_string())?;
            let stream_for_cb = stream.clone();
            let core = platform
                .controller()
                .CoreWebView2()
                .map_err(|e| format!("获取 CoreWebView2 失败：{e}"))?;
            core.CapturePreview(
                COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,
                &stream,
                &CapturePreviewCompletedHandler::create(Box::new(move |status| {
                    let outcome = status
                        .map_err(|e| format!("CapturePreview 失败：{e}"))
                        .and_then(|_| {
                            stream_for_cb
                                .Seek(0, STREAM_SEEK_SET, None)
                                .map_err(|e| format!("重置截图流位置失败：{e}"))?;
                            let mut out = Vec::new();
                            let mut chunk = [0u8; 65536];
                            loop {
                                let mut read_bytes = 0u32;
                                let hr = stream_for_cb.Read(
                                    chunk.as_mut_ptr().cast(),
                                    chunk.len() as u32,
                                    Some(&mut read_bytes),
                                );
                                if hr.is_err() {
                                    return Err(format!("读取截图流失败：{hr:?}"));
                                }
                                if read_bytes == 0 {
                                    break;
                                }
                                out.extend_from_slice(&chunk[..read_bytes as usize]);
                            }
                            Ok(out)
                        });
                    let _ = sender.try_send(outcome);
                    Ok(())
                })),
            )
            .map_err(|e| format!("调用 CapturePreview 失败：{e}"))
        })();
        if let Err(error) = result {
            let _ = fail.try_send(Err(error));
        }
    }).map_err(|error| error.to_string())?;

    tokio::time::timeout(std::time::Duration::from_secs(20), receiver.recv())
        .await
        .map_err(|_| "内置浏览器截图超时".to_string())?
        .ok_or("截图通道已关闭")?
}

pub async fn screenshot_browser(
    app: &AppHandle,
    browser_id: &str,
    out_path: Option<&str>,
) -> Result<ScreenshotResult, String> {
    let browser = app.get_webview(&browser_label(browser_id)?).ok_or("浏览器尚未打开")?;
    let target = resolve_screenshot_path(browser_id, out_path)?;
    #[cfg(target_os = "windows")]
    {
        let png_bytes = capture_preview_png(&browser).await?;
        let (width, height) = image::load_from_memory(&png_bytes)
            .map(|img| (img.width(), img.height()))
            .unwrap_or((0, 0));
        std::fs::write(&target, &png_bytes).map_err(|e| format!("保存截图失败：{e}"))?;
        let display_path = normalize_display_path(&target);
        Ok(ScreenshotResult {
            browser_id: browser_id.to_string(),
            path: display_path,
            bytes: png_bytes.len(),
            width,
            height,
        })
    }
    #[cfg(target_os = "macos")]
    {
        let png_bytes = crate::floating_browser_macos::capture_png(&browser).await?;
        let (width, height) = image::load_from_memory(&png_bytes)
            .map(|img| (img.width(), img.height()))
            .unwrap_or((0, 0));
        std::fs::write(&target, &png_bytes).map_err(|e| format!("保存截图失败：{e}"))?;
        let display_path = normalize_display_path(&target);
        Ok(ScreenshotResult {
            browser_id: browser_id.to_string(),
            path: display_path,
            bytes: png_bytes.len(),
            width,
            height,
        })
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let _ = (browser, target);
        Err("当前平台暂不支持内置浏览器截图".into())
    }
}

#[tauri::command]
pub async fn floating_browser_snapshot(webview: Webview, browser_id: String) -> Result<SnapshotResult, String> {
    require_main(&webview)?;
    let browser = webview.app_handle().get_webview(&browser_label(&browser_id)?).ok_or("浏览器尚未打开")?;
    #[cfg(target_os = "windows")]
    {
        use base64::Engine as _;
        let png_bytes = capture_preview_png(&browser).await?;
        let image = image::load_from_memory(&png_bytes).map_err(|e| format!("解析浏览器快照失败：{e}"))?;
        let (width, height) = (image.width(), image.height());
        let mut jpeg = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 85)
            .encode_image(&image)
            .map_err(|e| format!("编码浏览器快照失败：{e}"))?;
        let encoded = base64::engine::general_purpose::STANDARD.encode(&jpeg);
        Ok(SnapshotResult {
            data_url: format!("data:image/jpeg;base64,{encoded}"),
            width,
            height,
        })
    }
    #[cfg(target_os = "macos")]
    {
        use base64::Engine as _;
        let png_bytes = crate::floating_browser_macos::capture_png(&browser).await?;
        let image = image::load_from_memory(&png_bytes).map_err(|e| format!("解析浏览器快照失败：{e}"))?;
        let (width, height) = (image.width(), image.height());
        let mut jpeg = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 85)
            .encode_image(&image)
            .map_err(|e| format!("编码浏览器快照失败：{e}"))?;
        let encoded = base64::engine::general_purpose::STANDARD.encode(&jpeg);
        Ok(SnapshotResult {
            data_url: format!("data:image/jpeg;base64,{encoded}"),
            width,
            height,
        })
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let _ = browser;
        Err("当前平台暂不支持内置浏览器快照".into())
    }
}

fn normalize_display_path(path: &Path) -> String {
    let canonical = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let raw = canonical.display().to_string();
    #[cfg(windows)]
    if let Some(stripped) = raw.strip_prefix(r"\\?\") {
        return stripped.to_string();
    }
    raw
}

pub async fn console_logs_in_browser(
    app: &AppHandle,
    browser_id: &str,
    clear: bool,
    limit: usize,
) -> Result<serde_json::Value, String> {
    let limit = limit.clamp(1, 300);
    let script = format!(
        r#"(function(){{
          {CONSOLE_HOOK_SCRIPT}
          var logs = Array.isArray(window.__UGS_CONSOLE_LOGS__) ? window.__UGS_CONSOLE_LOGS__ : [];
          var slice = logs.slice(-{limit});
          if ({clear}) {{ window.__UGS_CONSOLE_LOGS__ = []; }}
          return {{ count: slice.length, total: logs.length, logs: slice }};
        }})()"#,
        clear = if clear { "true" } else { "false" }
    );
    eval_in_browser(app, browser_id, &script).await
}

pub async fn click_in_browser(
    app: &AppHandle,
    browser_id: &str,
    selector: &str,
) -> Result<serde_json::Value, String> {
    let selector_json = serde_json::to_string(selector).map_err(|e| e.to_string())?;
    let script = format!(
        r#"(function(){{
          var sel = {selector_json};
          var el = document.querySelector(sel);
          if (!el) throw new Error('未找到元素: ' + sel);
          el.scrollIntoView({{ block: 'center', inline: 'center' }});
          if (typeof el.focus === 'function') el.focus();
          var rect = el.getBoundingClientRect();
          var opts = {{ bubbles: true, cancelable: true, view: window, clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 }};
          el.dispatchEvent(new PointerEvent('pointerdown', opts));
          el.dispatchEvent(new MouseEvent('mousedown', opts));
          el.dispatchEvent(new PointerEvent('pointerup', opts));
          el.dispatchEvent(new MouseEvent('mouseup', opts));
          el.click();
          return {{
            clicked: true,
            selector: sel,
            tag: el.tagName,
            text: (el.innerText || el.textContent || '').trim().slice(0, 120)
          }};
        }})()"#
    );
    eval_in_browser(app, browser_id, &script).await
}

pub async fn fill_in_browser(
    app: &AppHandle,
    browser_id: &str,
    selector: &str,
    value: &str,
    clear: bool,
) -> Result<serde_json::Value, String> {
    let selector_json = serde_json::to_string(selector).map_err(|e| e.to_string())?;
    let value_json = serde_json::to_string(value).map_err(|e| e.to_string())?;
    let script = format!(
        r#"(function(){{
          var sel = {selector_json};
          var val = {value_json};
          var clearFirst = {clear};
          var el = document.querySelector(sel);
          if (!el) throw new Error('未找到输入元素: ' + sel);
          el.scrollIntoView({{ block: 'center', inline: 'center' }});
          if (typeof el.focus === 'function') el.focus();
          if (el.isContentEditable) {{
            el.textContent = clearFirst ? val : ((el.textContent || '') + val);
          }} else {{
            var next = clearFirst ? val : ((el.value || '') + val);
            var proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            var setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
            if (setter) setter.call(el, next); else el.value = next;
          }}
          el.dispatchEvent(new Event('input', {{ bubbles: true }}));
          el.dispatchEvent(new Event('change', {{ bubbles: true }}));
          return {{
            filled: true,
            selector: sel,
            tag: el.tagName,
            value: el.isContentEditable ? (el.textContent || '') : (el.value || '')
          }};
        }})()"#,
        clear = if clear { "true" } else { "false" }
    );
    eval_in_browser(app, browser_id, &script).await
}

pub async fn wait_in_browser(
    app: &AppHandle,
    browser_id: &str,
    selector: Option<&str>,
    text: Option<&str>,
    timeout_ms: u64,
) -> Result<serde_json::Value, String> {
    let timeout_ms = timeout_ms.clamp(100, 30_000);
    let sel_json = serde_json::to_string(&selector.unwrap_or("")).map_err(|e| e.to_string())?;
    let text_json = serde_json::to_string(&text.unwrap_or("")).map_err(|e| e.to_string())?;
    let script = format!(
        r#"(async function(){{
          var sel = {sel_json};
          var expectedText = {text_json};
          var deadline = Date.now() + {timeout_ms};
          while (Date.now() <= deadline) {{
            var target = sel ? document.querySelector(sel) : document.body;
            if (target) {{
              var content = (target.innerText || target.textContent || '');
              if (!expectedText || content.includes(expectedText)) {{
                return {{
                  matched: true,
                  selector: sel || null,
                  text: expectedText || null,
                  url: location.href,
                  title: document.title
                }};
              }}
            }}
            await new Promise(function(r) {{ setTimeout(r, 120); }});
          }}
          throw new Error('等待超时 (' + {timeout_ms} + 'ms): selector=' + (sel || '<none>') + ' text=' + (expectedText || '<none>'));
        }})()"#
    );
    eval_in_browser(app, browser_id, &script).await
}

pub async fn open_agent_browser(
    app: &AppHandle,
    requested_id: Option<&str>,
    url_input: &str,
    expanded: bool,
    wait_ms: u64,
) -> Result<serde_json::Value, String> {
    let origin = dev_origin_from_app(app);
    let parsed = parse_url(url_input, origin.as_deref())?;
    let browser_id = match requested_id.map(str::trim).filter(|s| !s.is_empty()) {
        Some(id) => {
            browser_label(id)?;
            id.to_string()
        }
        None => DEFAULT_AGENT_BROWSER_ID.to_string(),
    };
    let label = browser_label(&browser_id)?;
    let url_str = parsed.to_string();

    // Agent-opened previews always use their own detached window so they never share tabs
    // with (or get covered by) the user's main-window previews.
    let file_path = local_file_preview_path(&parsed);
    let is_browser = file_path.is_none();
    let display_title = file_path
        .as_ref()
        .and_then(|path| path.file_name())
        .map(|name| name.to_string_lossy().into_owned());
    let payload = match file_path {
        Some(path) => {
            let basename = path
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_default();
            let cwd = path
                .parent()
                .map(|parent| parent.to_string_lossy().into_owned());
            crate::preview_window::DetachedPreviewPayload::File {
                file_ref: crate::preview_window::DetachedFileRef {
                    path: path.to_string_lossy().into_owned(),
                    basename,
                    line: None,
                    end_line: None,
                },
                cwd,
                diff_enabled: false,
                can_open_externally: true,
            }
        }
        None => crate::preview_window::DetachedPreviewPayload::Browser {
            url: Some(url_str.clone()),
            title: None,
            file: None,
            browser_id: Some(browser_id.clone()),
        },
    };
    let preview_window_id = crate::preview_window::open_agent_preview_window(
        app,
        &browser_id,
        display_title.as_deref(),
        payload,
    )?;

    // If the child webview already exists, navigate immediately as well.
    if let Some(browser) = app.get_webview(&label) {
        register_browser_id(&browser_id);
        if is_browser {
            let _ = browser.navigate(parsed);
        }
    }

    let mut ready = false;
    if is_browser {
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_millis(wait_ms.clamp(500, 15_000));
        while tokio::time::Instant::now() < deadline {
            if let Some(browser) = app.get_webview(&label) {
                if let Ok(current) = browser.url() {
                    if !current.as_str().is_empty() && current.as_str() != "about:blank" {
                        ready = true;
                        break;
                    }
                }
            }
            tokio::time::sleep(std::time::Duration::from_millis(120)).await;
        }
    }

    let current_url = app
        .get_webview(&label)
        .and_then(|b| b.url().ok())
        .map(|u| u.to_string())
        .unwrap_or(url_str);
    Ok(serde_json::json!({
        "browserId": browser_id,
        "url": current_url,
        "ready": ready,
        "expanded": expanded,
        "windowId": preview_window_id,
    }))
}

pub async fn close_agent_browser(app: &AppHandle, browser_id: &str) -> Result<(), String> {
    let label = browser_label(browser_id)?;
    unregister_browser_id(browser_id);
    if let Some(browser) = app.get_webview(&label) {
        browser.close().map_err(|e| e.to_string())?;
    }
    crate::preview_window::close_agent_preview_window(app, browser_id);
    let _ = app.emit_to(
        "main",
        "ugs:browser-agent-close",
        BrowserIdEvent {
            browser_id: browser_id.to_string(),
        },
    );
    Ok(())
}

fn local_file_preview_path(url: &Url) -> Option<PathBuf> {
    if url.scheme() != "file" {
        return None;
    }
    let path = url.to_file_path().ok()?;
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.to_ascii_lowercase());
    if matches!(
        extension.as_deref(),
        Some("html" | "htm" | "xhtml" | "shtml" | "hta")
    ) {
        return None;
    }
    Some(path)
}

#[tauri::command]
pub async fn floating_browser_eval(
    webview: Webview,
    browser_id: String,
    script: String,
) -> Result<serde_json::Value, String> {
    require_main(&webview)?;
    eval_in_browser(webview.app_handle(), &browser_id, &script).await
}

#[tauri::command]
pub async fn floating_browser_cdp(
    webview: Webview,
    browser_id: String,
    method: String,
    params: Option<String>,
) -> Result<serde_json::Value, String> {
    require_main(&webview)?;
    cdp_in_browser(webview.app_handle(), &browser_id, &method, params.as_deref().unwrap_or("{}")).await
}

#[tauri::command]
pub async fn floating_browser_screenshot(
    webview: Webview,
    browser_id: String,
    out_path: Option<String>,
) -> Result<ScreenshotResult, String> {
    require_main(&webview)?;
    screenshot_browser(webview.app_handle(), &browser_id, out_path.as_deref()).await
}

#[tauri::command]
pub async fn floating_browser_console(
    webview: Webview,
    browser_id: String,
    clear: Option<bool>,
    limit: Option<usize>,
) -> Result<serde_json::Value, String> {
    require_main(&webview)?;
    console_logs_in_browser(webview.app_handle(), &browser_id, clear.unwrap_or(false), limit.unwrap_or(100)).await
}

#[tauri::command]
pub async fn floating_browser_bridge_info(webview: Webview) -> Result<Option<crate::floating_browser_bridge::BridgeInfo>, String> {
    require_main(&webview)?;
    Ok(crate::floating_browser_bridge::info())
}

// Open local HTML in the browser registered for HTTPS, even if .html is associated with an editor.
#[tauri::command]
pub async fn floating_browser_open_system_file(webview: Webview, url: String) -> Result<(), String> {
    require_main(&webview)?;
    let url = parse_url(&url, dev_origin(&webview).as_deref())?;
    if url.scheme() != "file" { return Err("只能打开本地网页".into()); }
    open_system_browser_file(&url)
}

#[cfg(target_os = "windows")]
fn open_system_browser_file(url: &Url) -> Result<(), String> {
    use windows_sys::Win32::System::Registry::{RegGetValueW, HKEY, HKEY_CLASSES_ROOT, HKEY_CURRENT_USER, RRF_RT_REG_SZ};

    fn registry_string(root: HKEY, key: &str, value: Option<&str>) -> Result<String, String> {
        let key: Vec<u16> = key.encode_utf16().chain(Some(0)).collect();
        let value = value.map(|v| v.encode_utf16().chain(Some(0)).collect::<Vec<_>>());
        let mut data = vec![0u16; 16384];
        let mut size = (data.len() * 2) as u32;
        let result = unsafe { RegGetValueW(root, key.as_ptr(), value.as_ref().map_or(std::ptr::null(), |v| v.as_ptr()),
            RRF_RT_REG_SZ, std::ptr::null_mut(), data.as_mut_ptr().cast(), &mut size) };
        if result != 0 { return Err(format!("无法读取系统浏览器设置：{result}")); }
        let end = data.iter().position(|&c| c == 0).unwrap_or(data.len());
        Ok(String::from_utf16_lossy(&data[..end]))
    }

    let prog_id = registry_string(HKEY_CURRENT_USER, r"Software\Microsoft\Windows\Shell\Associations\UrlAssociations\https\UserChoice", Some("ProgId"))
        .unwrap_or_else(|_| "https".into());
    let command = registry_string(HKEY_CLASSES_ROOT, &format!(r"{prog_id}\shell\open\command"), None)?;
    let executable = if let Some(rest) = command.trim_start().strip_prefix('"') {
        rest.split('"').next().unwrap_or_default()
    } else {
        command.split_whitespace().next().unwrap_or_default()
    };
    if executable.is_empty() { return Err("无法确定系统浏览器程序".into()); }
    std::process::Command::new(executable).arg(url.as_str()).spawn()
        .map_err(|error| format!("打开系统浏览器失败：{error}"))?;
    Ok(())
}

#[cfg(not(target_os = "windows"))]
fn open_system_browser_file(url: &Url) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let opener = "open";
    #[cfg(not(target_os = "macos"))]
    let opener = "xdg-open";
    std::process::Command::new(opener).arg(url.as_str()).spawn()
        .map_err(|error| format!("打开系统浏览器失败：{error}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn browser_labels_are_unique_and_cannot_target_other_webviews() {
        assert_ne!(browser_label("first-1").unwrap(), browser_label("second-2").unwrap());
        for input in ["", "main", "../main", "bad id", "UPPER"] {
            if input == "main" {
                assert_eq!(browser_label(input).unwrap(), "floating-browser-main");
            } else {
                assert!(browser_label(input).is_err(), "{input}");
            }
        }
    }

    #[test]
    fn blocks_app_origins_and_unsafe_schemes() {
        let dev = Some("http://localhost:5173");
        for input in ["javascript:alert(1)", "https://tauri.localhost/", "http://asset.localhost/x", "http://localhost:5173/"] {
            assert!(parse_url(input, dev).is_err(), "{input}");
        }
        for input in ["https://example.com/", "http://localhost:3000/", "file:///C:/test.html"] {
            assert!(parse_url(input, dev).is_ok(), "{input}");
        }
    }

    #[test]
    fn local_files_open_as_detached_file_previews_but_html_stays_browser() {
        let dev = Some("http://localhost:5173");
        let markdown = parse_url("file:///C:/docs/note.md", dev).unwrap();
        assert_eq!(
            local_file_preview_path(&markdown)
                .and_then(|path| path.extension().map(|ext| ext.to_string_lossy().into_owned())),
            Some("md".to_string())
        );
        let html = parse_url("file:///C:/docs/page.html", dev).unwrap();
        assert!(local_file_preview_path(&html).is_none());
        let web = parse_url("https://example.com/note.md", dev).unwrap();
        assert!(local_file_preview_path(&web).is_none());
    }
}
