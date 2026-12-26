use std::ffi::{c_char, c_void, CString};
use std::ptr::NonNull;
use std::time::Duration;

use base64::Engine as _;
use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::MainThreadMarker;
use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSBitmapImageRepPropertyKey, NSImage};
use objc2_foundation::{NSDictionary, NSError, NSString};
use objc2_web_kit::{
    WKContentWorld, WKSnapshotConfiguration, WKUserScript, WKUserScriptInjectionTime, WKWebView,
};
use serde_json::{json, Value};
use tauri::Webview;
use url::Url;

fn async_function_body(script: &str) -> String {
    let encoded = serde_json::to_string(script).unwrap_or_else(|_| "\"\"".to_string());
    format!(
        r#"function __ugsSafe(v) {{
  if (v === undefined) return {{ "__ugsUndefined": true }};
  if (v === null) return null;
  var t = typeof v;
  if (t === "number") return isFinite(v) ? v : String(v);
  if (t === "string" || t === "boolean") return v;
  if (t !== "object") return String(v);
  try {{ var s = JSON.stringify(v); return s === undefined ? null : JSON.parse(s); }}
  catch (_) {{ try {{ return String(v); }} catch (__) {{ return null; }} }}
}}
function __ugsStr(v) {{
  try {{ return JSON.stringify(v); }} catch (_) {{ return null; }}
}}
var __ugsFn = function() {{ return eval({encoded}); }};
return Promise.resolve().then(__ugsFn).then(function(v) {{
  return __ugsStr({{ ok: true, value: __ugsSafe(v) }}) || __ugsStr({{ ok: false, error: "结果序列化失败" }});
}}, function(err) {{
  var msg = "";
  try {{
    msg = err ? String(err) : "脚本执行异常";
    if (err && err.stack && msg && String(err.stack).indexOf(msg) === -1) {{
      msg = msg + "\\n" + String(err.stack);
    }}
    if (!msg || msg === "undefined") msg = "脚本执行异常";
  }} catch (_) {{ msg = "脚本执行异常"; }}
  return __ugsStr({{ ok: false, error: msg }}) || __ugsStr({{ ok: false, error: "脚本执行异常" }});
}});"#
    )
}

fn ns_string(value: &str) -> Result<Retained<NSString>, String> {
    let cstring = CString::new(value).map_err(|_| "脚本包含 NUL 字符，无法传给 WKWebView".to_string())?;
    let ptr: NonNull<c_char> = unsafe { NonNull::new_unchecked(cstring.as_ptr() as *mut c_char) };
    unsafe { NSString::stringWithUTF8String(ptr) }.ok_or_else(|| "无法创建 NSString".to_string())
}

fn cdp_response_for_envelope(envelope: &Value) -> Value {
    if envelope.get("ok").and_then(Value::as_bool) == Some(true) {
        let value = envelope.get("value").cloned().unwrap_or(Value::Null);
        if value.get("__ugsUndefined").is_some() {
            return json!({ "result": { "type": "undefined" } });
        }
        let ty = match &value {
            Value::Null => "object",
            Value::Bool(_) => "boolean",
            Value::Number(_) => "number",
            Value::String(_) => "string",
            _ => "object",
        };
        return json!({ "result": { "type": ty, "value": value } });
    }
    let detail = envelope
        .get("error")
        .and_then(Value::as_str)
        .unwrap_or("脚本执行异常")
        .to_string();
    json!({
        "result": { "type": "object", "subtype": "error", "description": detail },
        "exceptionDetails": { "text": "Uncaught", "exception": { "description": detail } }
    })
}

fn value_from_envelope(envelope: Value) -> Result<Value, String> {
    if envelope.get("ok").and_then(Value::as_bool) == Some(true) {
        let value = envelope.get("value").cloned().unwrap_or(Value::Null);
        if value.get("__ugsUndefined").is_some() {
            return Ok(Value::Null);
        }
        return Ok(value);
    }
    Err(envelope
        .get("error")
        .and_then(Value::as_str)
        .unwrap_or("脚本执行异常")
        .to_string())
}

pub async fn evaluate_envelope(
    browser: &Webview,
    script: &str,
    timeout_secs: u64,
) -> Result<Value, String> {
    let body = async_function_body(script);
    let (tx, mut rx) = tauri::async_runtime::channel::<Result<String, String>>(1);
    browser
        .with_webview(move |platform| unsafe {
            let ptr: *mut c_void = platform.inner();
            if ptr.is_null() {
                let _ = tx.try_send(Err("浏览器 WKWebView 句柄为空".into()));
                return;
            }
            let wk: &WKWebView = &*(ptr as *const WKWebView);
            let ns_body = match ns_string(&body) {
                Ok(s) => s,
                Err(e) => {
                    let _ = tx.try_send(Err(e));
                    return;
                }
            };
            let mtm = MainThreadMarker::new_unchecked();
            let world = WKContentWorld::pageWorld(mtm);
            let block = RcBlock::new(move |result: *mut AnyObject, error: *mut NSError| {
                if !error.is_null() {
                    let msg = (*error).localizedDescription().to_string();
                    let _ = tx.try_send(Err(format!("WKWebView 脚本执行失败: {msg}")));
                    return;
                }
                if result.is_null() {
                    let _ = tx.try_send(Err("WKWebView 脚本未返回结果".into()));
                    return;
                }
                let ns_result: &NSString = &*(result as *const NSString);
                let _ = tx.try_send(Ok(ns_result.to_string()));
            });
            wk.callAsyncJavaScript_arguments_inFrame_inContentWorld_completionHandler(
                &ns_body, None, None, &world, Some(&block),
            );
        })
        .map_err(|e| format!("无法调度到 WKWebView 主线程: {e}"))?;

    let raw = tokio::time::timeout(Duration::from_secs(timeout_secs), rx.recv())
        .await
        .map_err(|_| format!("内置浏览器脚本执行超时 ({timeout_secs}s)"))?
        .ok_or("内置浏览器脚本返回通道已关闭")??;
    serde_json::from_str::<Value>(&raw).map_err(|e| format!("内置浏览器结果解析失败: {e}"))
}

pub fn install_console_hook(browser: &Webview, hook_script: &str) {
    let hook_owned = hook_script.to_string();
    let _ = browser.with_webview(move |platform| unsafe {
        let ptr: *mut c_void = platform.inner();
        if ptr.is_null() {
            return;
        }
        let wk: &WKWebView = &*(ptr as *const WKWebView);
        let mtm = MainThreadMarker::new_unchecked();
        let Some(source) = ns_string(&hook_owned).ok() else {
            return;
        };
        let alloc = mtm.alloc::<WKUserScript>();
        let user_script = WKUserScript::initWithSource_injectionTime_forMainFrameOnly(
            alloc,
            &source,
            WKUserScriptInjectionTime::AtDocumentStart,
            true,
        );
        wk.configuration().userContentController().addUserScript(&user_script);
        wk.evaluateJavaScript_completionHandler(&source, None);
    });
}

pub async fn eval_value(browser: &Webview, script: &str) -> Result<Value, String> {
    let envelope = evaluate_envelope(browser, script, 35).await?;
    value_from_envelope(envelope)
}

pub async fn page_context(browser: &Webview) -> Result<Value, String> {
    let value = eval_value(
        browser,
        "({url:location.href,title:document.title,text:(document.body?.innerText||'').slice(0,60001)})",
    )
    .await?;
    if !value.is_object() {
        return Err("无法读取网页正文".into());
    }
    Ok(value)
}

pub async fn cdp_dispatch(browser: &Webview, method: &str, params: &Value) -> Result<Value, String> {
    match method {
        "Runtime.evaluate" => {
            let expression = params
                .get("expression")
                .and_then(Value::as_str)
                .ok_or("Runtime.evaluate 缺少 expression")?;
            let envelope = evaluate_envelope(browser, expression, 35).await?;
            Ok(cdp_response_for_envelope(&envelope))
        }
        "Page.navigate" => {
            let raw_url = params
                .get("url")
                .and_then(Value::as_str)
                .ok_or("Page.navigate 缺少 url")?;
            let parsed = Url::parse(raw_url).map_err(|e| format!("URL 无效: {e}"))?;
            browser
                .navigate(parsed)
                .map_err(|e| format!("页面跳转失败: {e}"))?;
            Ok(json!({}))
        }
        "Page.reload" => {
            browser.reload().map_err(|e| format!("刷新失败: {e}"))?;
            Ok(json!({}))
        }
        "Page.goBack" => {
            browser
                .eval("history.back()")
                .map_err(|e| format!("后退失败: {e}"))?;
            Ok(json!({}))
        }
        "Page.goForward" => {
            browser
                .eval("history.forward()")
                .map_err(|e| format!("前进失败: {e}"))?;
            Ok(json!({}))
        }
        "Page.stopLoading" => {
            browser
                .eval("window.stop()")
                .map_err(|e| format!("停止加载失败: {e}"))?;
            Ok(json!({}))
        }
        "Browser.getVersion" => {
            let user_agent = eval_value(browser, "navigator.userAgent")
                .await
                .ok()
                .and_then(|v| v.as_str().map(str::to_string))
                .unwrap_or_default();
            Ok(json!({
                "protocolVersion": "1.3",
                "product": "WKWebView (macOS)",
                "userAgent": user_agent,
            }))
        }
        "Page.captureScreenshot" => {
            let png = capture_png(browser).await?;
            Ok(json!({
                "data": base64::engine::general_purpose::STANDARD.encode(png),
            }))
        }
        other => Err(format!(
            "macOS 内置浏览器不支持该 CDP 方法: {other}（支持 Runtime.evaluate、Page.navigate/reload/goBack/goForward/stopLoading/captureScreenshot、Browser.getVersion）"
        )),
    }
}

pub async fn capture_png(browser: &Webview) -> Result<Vec<u8>, String> {
    let (tx, mut rx) = tauri::async_runtime::channel::<Result<Vec<u8>, String>>(1);
    browser
        .with_webview(move |platform| unsafe {
            let ptr: *mut c_void = platform.inner();
            if ptr.is_null() {
                let _ = tx.try_send(Err("浏览器 WKWebView 句柄为空".into()));
                return;
            }
            let wk: &WKWebView = &*(ptr as *const WKWebView);
            let mtm = MainThreadMarker::new_unchecked();
            let config = WKSnapshotConfiguration::new(mtm);
            config.setAfterScreenUpdates(false);
            let block = RcBlock::new(move |image: *mut NSImage, error: *mut NSError| {
                if !error.is_null() {
                    let msg = (*error).localizedDescription().to_string();
                    let _ = tx.try_send(Err(format!("内置浏览器截图失败: {msg}")));
                    return;
                }
                if image.is_null() {
                    let _ = tx.try_send(Err("内置浏览器截图为空".into()));
                    return;
                }
                let ns_image: &NSImage = &*(image as *const NSImage);
                let Some(tiff) = ns_image.TIFFRepresentation() else {
                    let _ = tx.try_send(Err("截图 TIFF 编码失败".into()));
                    return;
                };
                let Some(rep) = NSBitmapImageRep::imageRepWithData(&tiff) else {
                    let _ = tx.try_send(Err("截图位图解析失败".into()));
                    return;
                };
                let props: Retained<NSDictionary<NSBitmapImageRepPropertyKey, AnyObject>> =
                    NSDictionary::new();
                let Some(png_data) =
                    rep.representationUsingType_properties(NSBitmapImageFileType::PNG, &props)
                else {
                    let _ = tx.try_send(Err("截图 PNG 编码失败".into()));
                    return;
                };
                let _ = tx.try_send(Ok(png_data.to_vec()));
            });
            wk.takeSnapshotWithConfiguration_completionHandler(Some(&config), &block);
        })
        .map_err(|e| format!("无法调度截图到 WKWebView 主线程: {e}"))?;

    tokio::time::timeout(Duration::from_secs(20), rx.recv())
        .await
        .map_err(|_| "内置浏览器截图超时".to_string())?
        .ok_or("截图通道已关闭")?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn async_function_body_embeds_script_as_json_literal_and_supports_promises() {
        let s = async_function_body("return `hello \"${1}\"`;\n// comment");
        assert!(s.trim_start().starts_with("function __ugsSafe"));
        assert!(s.contains("eval("));
        assert!(s.contains("return `hello"));
        assert!(s.contains("Promise.resolve()"));
        assert!(s.contains("__ugsUndefined"));
        assert!(s.contains("String(err)"));
        assert!(s.contains("catch"));
    }

    #[test]
    fn cdp_response_maps_values_undefined_and_exceptions() {
        assert_eq!(
            cdp_response_for_envelope(&json!({"ok": true, "value": 42})),
            json!({"result": {"type": "number", "value": 42}})
        );
        assert_eq!(
            cdp_response_for_envelope(&json!({"ok": true, "value": {"__ugsUndefined": true}})),
            json!({"result": {"type": "undefined"}})
        );
        assert_eq!(
            cdp_response_for_envelope(&json!({"ok": true, "value": null})),
            json!({"result": {"type": "object", "value": null}})
        );
        let err = cdp_response_for_envelope(&json!({"ok": false, "error": "Error: missing"}));
        assert_eq!(err["exceptionDetails"]["exception"]["description"], "Error: missing");
    }

    #[test]
    fn value_from_envelope_unwraps_or_propagates_error() {
        assert_eq!(
            value_from_envelope(json!({"ok": true, "value": {"a": 1}})).unwrap(),
            json!({"a": 1})
        );
        assert_eq!(
            value_from_envelope(json!({"ok": true, "value": {"__ugsUndefined": true}})).unwrap(),
            Value::Null
        );
        assert_eq!(
            value_from_envelope(json!({"ok": false, "error": "未找到元素"})).unwrap_err(),
            "未找到元素"
        );
    }
}
