//! Local loopback HTTP bridge so any CLI agent (Claude Code, Codex, Gemini, etc.)
//! can control UGS's built-in split-pane browser (`floating_browser`) for live UI testing.
//!
//! Security:
//! - Binds `127.0.0.1:0` only (random ephemeral port).
//! - Requires `Authorization: Bearer <per-launch random hex token>` on every route.
//! - Reuses `floating_browser`'s URL allowlist (blocks app dev_url, tauri.localhost, javascript:).

use serde::{Deserialize, Serialize};
use std::io::Read;
use std::sync::OnceLock;
use tauri::AppHandle;
use tiny_http::{Header, Method, Request, Response, Server};

use crate::floating_browser;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeInfo {
    pub url: String,
    pub token: String,
}

static BRIDGE_INFO: OnceLock<BridgeInfo> = OnceLock::new();

pub fn info() -> Option<BridgeInfo> {
    BRIDGE_INFO.get().cloned()
}

fn generate_token() -> String {
    let mut bytes = [0u8; 32];
    if getrandom::getrandom(&mut bytes).is_err() {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        for (idx, b) in bytes.iter_mut().enumerate() {
            *b = ((now >> ((idx % 16) * 8)) as u8).wrapping_add(idx as u8 * 31);
        }
    }
    hex::encode(bytes)
}

pub fn start(app: AppHandle) {
    if BRIDGE_INFO.get().is_some() {
        return;
    }
    let server = match Server::http("127.0.0.1:0") {
        Ok(server) => server,
        Err(error) => {
            log::warn!("failed to start floating_browser_bridge: {error}");
            return;
        }
    };
    let port = match server.server_addr().to_ip() {
        Some(addr) => addr.port(),
        None => {
            log::warn!("floating_browser_bridge bound without IP port");
            return;
        }
    };
    let token = generate_token();
    let bridge = BridgeInfo {
        url: format!("http://127.0.0.1:{port}"),
        token: token.clone(),
    };
    if BRIDGE_INFO.set(bridge.clone()).is_err() {
        return;
    }
    if let Ok(info_file) = std::env::var("UGS_BROWSER_BRIDGE_INFO_FILE") {
        let trimmed = info_file.trim();
        if !trimmed.is_empty() {
            if let Ok(json) = serde_json::to_string(&bridge) {
                let _ = std::fs::write(trimmed, json);
            }
        }
    }
    log::info!("floating_browser_bridge listening on http://127.0.0.1:{port}");
    std::thread::Builder::new()
        .name("ugs-browser-bridge".into())
        .spawn(move || {
            for request in server.incoming_requests() {
                let app_clone = app.clone();
                let token_clone = token.clone();
                std::thread::spawn(move || {
                    handle_request(request, &app_clone, &token_clone);
                });
            }
        })
        .ok();
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn is_authorized(request: &Request, expected_token: &str) -> bool {
    let expected = format!("Bearer {expected_token}");
    request.headers().iter().any(|header| {
        header.field.as_str().as_str().eq_ignore_ascii_case("authorization")
            && constant_time_eq(header.value.as_str().trim().as_bytes(), expected.as_bytes())
    })
}

fn json_response(status: u16, value: serde_json::Value) -> Response<std::io::Cursor<Vec<u8>>> {
    let body = serde_json::to_vec(&value).unwrap_or_else(|_| b"{}".to_vec());
    let mut response = Response::from_data(body).with_status_code(status);
    if let Ok(header) = Header::from_bytes(b"Content-Type", b"application/json; charset=utf-8") {
        response.add_header(header);
    }
    response
}

fn read_json_body(request: &mut Request) -> Result<serde_json::Value, String> {
    const MAX_BODY: u64 = 2 * 1024 * 1024;
    let mut buf = Vec::new();
    request
        .as_reader()
        .take(MAX_BODY)
        .read_to_end(&mut buf)
        .map_err(|e| format!("读取请求体失败：{e}"))?;
    if buf.is_empty() {
        return Ok(serde_json::json!({}));
    }
    serde_json::from_slice(&buf).map_err(|e| format!("请求体不是合法 JSON：{e}"))
}

fn handle_request(mut request: Request, app: &AppHandle, expected_token: &str) {
    if !is_authorized(&request, expected_token) {
        let _ = request.respond(json_response(
            401,
            serde_json::json!({ "ok": false, "error": "Unauthorized" }),
        ));
        return;
    }
    let method = request.method().clone();
    let path = request.url().split('?').next().unwrap_or("/").to_string();
    let body = if matches!(method, Method::Post) {
        match read_json_body(&mut request) {
            Ok(v) => v,
            Err(error) => {
                let _ = request.respond(json_response(
                    400,
                    serde_json::json!({ "ok": false, "error": error }),
                ));
                return;
            }
        }
    } else {
        serde_json::json!({})
    };

    let outcome: Result<serde_json::Value, (u16, String)> = match (&method, path.as_str()) {
        (Method::Get, "/health") => Ok(serde_json::json!({ "ok": true })),
        (Method::Get, "/state") => {
            let browsers = floating_browser::list_browsers(app);
            let default_id = browsers.last().map(|b| b.browser_id.clone());
            Ok(serde_json::json!({
                "ok": true,
                "defaultBrowserId": default_id,
                "browsers": browsers,
            }))
        }
        (Method::Post, "/open") => dispatch_async(async {
            let url = body
                .get("url")
                .and_then(|v| v.as_str())
                .ok_or("缺少 url 参数")?;
            let browser_id = body.get("browserId").and_then(|v| v.as_str());
            let expanded = body.get("expanded").and_then(|v| v.as_bool()).unwrap_or(false);
            let wait_ms = body.get("waitMs").and_then(|v| v.as_u64()).unwrap_or(6000);
            let data = floating_browser::open_agent_browser(app, browser_id, url, expanded, wait_ms).await?;
            Ok(serde_json::json!({ "ok": true, "data": data }))
        }),
        (Method::Post, "/close") => dispatch_async(async {
            let requested = body.get("browserId").and_then(|v| v.as_str());
            let browser_id = floating_browser::resolve_browser_id(app, requested)?;
            floating_browser::close_agent_browser(app, &browser_id).await?;
            Ok(serde_json::json!({ "ok": true, "data": { "browserId": browser_id, "closed": true } }))
        }),
        (Method::Post, "/action") => dispatch_async(async {
            let requested = body.get("browserId").and_then(|v| v.as_str());
            let action = body.get("action").and_then(|v| v.as_str()).ok_or("缺少 action 参数")?;
            let browser_id = floating_browser::resolve_browser_id(app, requested)?;
            floating_browser::action_in_browser(app, &browser_id, action).await?;
            Ok(serde_json::json!({ "ok": true, "data": { "browserId": browser_id, "action": action } }))
        }),
        (Method::Post, "/text") => dispatch_async(async {
            let requested = body.get("browserId").and_then(|v| v.as_str());
            let browser_id = floating_browser::resolve_browser_id(app, requested)?;
            let data = floating_browser::page_context_in_browser(app, &browser_id).await?;
            Ok(serde_json::json!({ "ok": true, "browserId": browser_id, "data": data }))
        }),
        (Method::Post, "/eval") => dispatch_async(async {
            let requested = body.get("browserId").and_then(|v| v.as_str());
            let script = body.get("script").and_then(|v| v.as_str()).ok_or("缺少 script 参数")?;
            let browser_id = floating_browser::resolve_browser_id(app, requested)?;
            let data = floating_browser::eval_in_browser(app, &browser_id, script).await?;
            Ok(serde_json::json!({ "ok": true, "browserId": browser_id, "data": data }))
        }),
        (Method::Post, "/click") => dispatch_async(async {
            let requested = body.get("browserId").and_then(|v| v.as_str());
            let selector = body.get("selector").and_then(|v| v.as_str()).ok_or("缺少 selector 参数")?;
            let browser_id = floating_browser::resolve_browser_id(app, requested)?;
            let data = floating_browser::click_in_browser(app, &browser_id, selector).await?;
            Ok(serde_json::json!({ "ok": true, "browserId": browser_id, "data": data }))
        }),
        (Method::Post, "/fill") => dispatch_async(async {
            let requested = body.get("browserId").and_then(|v| v.as_str());
            let selector = body.get("selector").and_then(|v| v.as_str()).ok_or("缺少 selector 参数")?;
            let value = body.get("value").and_then(|v| v.as_str()).ok_or("缺少 value 参数")?;
            let clear = body.get("clear").and_then(|v| v.as_bool()).unwrap_or(true);
            let browser_id = floating_browser::resolve_browser_id(app, requested)?;
            let data = floating_browser::fill_in_browser(app, &browser_id, selector, value, clear).await?;
            Ok(serde_json::json!({ "ok": true, "browserId": browser_id, "data": data }))
        }),
        (Method::Post, "/wait") => dispatch_async(async {
            let requested = body.get("browserId").and_then(|v| v.as_str());
            let selector = body.get("selector").and_then(|v| v.as_str());
            let text = body.get("text").and_then(|v| v.as_str());
            if selector.unwrap_or("").is_empty() && text.unwrap_or("").is_empty() {
                return Err("selector 或 text 至少提供一个".into());
            }
            let timeout_ms = body.get("timeoutMs").and_then(|v| v.as_u64()).unwrap_or(5000);
            let browser_id = floating_browser::resolve_browser_id(app, requested)?;
            let data = floating_browser::wait_in_browser(app, &browser_id, selector, text, timeout_ms).await?;
            Ok(serde_json::json!({ "ok": true, "browserId": browser_id, "data": data }))
        }),
        (Method::Post, "/screenshot") => dispatch_async(async {
            let requested = body.get("browserId").and_then(|v| v.as_str());
            let out = body.get("out").and_then(|v| v.as_str());
            let browser_id = floating_browser::resolve_browser_id(app, requested)?;
            let data = floating_browser::screenshot_browser(app, &browser_id, out).await?;
            Ok(serde_json::json!({ "ok": true, "browserId": browser_id, "data": data }))
        }),
        (Method::Post, "/console") => dispatch_async(async {
            let requested = body.get("browserId").and_then(|v| v.as_str());
            let clear = body.get("clear").and_then(|v| v.as_bool()).unwrap_or(false);
            let limit = body.get("limit").and_then(|v| v.as_u64()).unwrap_or(100) as usize;
            let browser_id = floating_browser::resolve_browser_id(app, requested)?;
            let data = floating_browser::console_logs_in_browser(app, &browser_id, clear, limit).await?;
            Ok(serde_json::json!({ "ok": true, "browserId": browser_id, "data": data }))
        }),
        (Method::Post, "/cdp") => dispatch_async(async {
            let requested = body.get("browserId").and_then(|v| v.as_str());
            let method = body.get("method").and_then(|v| v.as_str()).ok_or("缺少 method 参数")?;
            let params_str = match body.get("params") {
                None | Some(serde_json::Value::Null) => "{}".to_string(),
                Some(serde_json::Value::String(s)) => s.clone(),
                Some(other) => other.to_string(),
            };
            let browser_id = floating_browser::resolve_browser_id(app, requested)?;
            let data = floating_browser::cdp_in_browser(app, &browser_id, method, &params_str).await?;
            Ok(serde_json::json!({ "ok": true, "browserId": browser_id, "data": data }))
        }),
        _ => Err((404, format!("未知接口: {} {}", method, path))),
    };

    match outcome {
        Ok(payload) => {
            let _ = request.respond(json_response(200, payload));
        }
        Err((status, error)) => {
            let _ = request.respond(json_response(
                status,
                serde_json::json!({ "ok": false, "error": error }),
            ));
        }
    }
}

fn dispatch_async<F>(future: F) -> Result<serde_json::Value, (u16, String)>
where
    F: std::future::Future<Output = Result<serde_json::Value, String>>,
{
    tauri::async_runtime::block_on(future).map_err(|err| (400, err))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_generation_and_constant_time_compare() {
        let t1 = generate_token();
        let t2 = generate_token();
        assert_eq!(t1.len(), 64);
        assert_ne!(t1, t2);
        assert!(constant_time_eq(t1.as_bytes(), t1.as_bytes()));
        assert!(!constant_time_eq(t1.as_bytes(), t2.as_bytes()));
        assert!(!constant_time_eq(b"short", b"longer"));
    }

    #[test]
    fn auth_header_check_enforces_exact_bearer_token() {
        let server = Server::http("127.0.0.1:0").unwrap();
        let port = server.server_addr().to_ip().unwrap().port();
        let expected = "secret-token-123";
        let handle = std::thread::spawn(move || {
            let mut results = Vec::new();
            for _ in 0..3 {
                let req = server.recv().unwrap();
                let ok = is_authorized(&req, expected);
                results.push(ok);
                let status = if ok { 200 } else { 401 };
                let _ = req.respond(json_response(status, serde_json::json!({ "ok": ok })));
            }
            results
        });

        let url = format!("http://127.0.0.1:{port}/health");
        assert_eq!(ureq::get(&url).call().unwrap_err().into_response().unwrap().status(), 401);
        assert_eq!(
            ureq::get(&url)
                .set("Authorization", "Bearer wrong")
                .call()
                .unwrap_err()
                .into_response()
                .unwrap()
                .status(),
            401
        );
        assert_eq!(
            ureq::get(&url)
                .set("Authorization", "Bearer secret-token-123")
                .call()
                .unwrap()
                .status(),
            200
        );
        assert_eq!(handle.join().unwrap(), vec![false, false, true]);
    }
}
