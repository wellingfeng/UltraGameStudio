//! xAI Grok 账号（OAuth）登录、状态与账号模型目录。
//!
//! `grok` CLI 支持两种凭据：`XAI_API_KEY`（console.x.ai 的 API key）与
//! `grok login` 写入 `~/.grok/auth.json` 的 OAuth 会话。UGS 的 Grok 渠道在
//! API key 留空时走后者（Premium 订阅额度），因此和 Gemini 的「登录 Google
//! 账号」一样，需要在渠道卡片上提供一个拉起浏览器授权的入口。

use serde_json::Value;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

pub(super) const LOGIN_HINT: &str = "请在 Grok 渠道点「登录 xAI 账号」，完成授权后重试。";

fn grok_home_dir() -> Option<PathBuf> {
    std::env::var_os("GROK_HOME")
        .map(PathBuf::from)
        .filter(|path| !path.as_os_str().is_empty())
        .or_else(|| crate::storage_paths::user_home_dir().map(|home| home.join(".grok")))
}

fn auth_file() -> Option<PathBuf> {
    Some(grok_home_dir()?.join("auth.json"))
}

pub(super) fn installed_binary() -> Option<PathBuf> {
    crate::cli_runtime::resolve_command_path("grok")
}

/// `grok login` 默认走 device-code（需要用户手抄验证码），`--oauth` 则直接
/// 拉起浏览器回环授权 —— 与 UGS 按钮「点一下就开始」的语义一致。
fn login_command(binary: &Path) -> Result<Command, String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // 新建控制台：登录是交互式的，用户需要看到进度/授权结果。
        // Rust 的 Command 会把 `.cmd` 启动器交给 cmd.exe，无需手工包装。
        let mut cmd = Command::new(binary);
        cmd.args(["login", "--oauth"]);
        cmd.creation_flags(0x00000010); // CREATE_NEW_CONSOLE
        Ok(cmd)
    }
    #[cfg(target_os = "macos")]
    {
        // Terminal.app 不接收「运行某命令」参数：`open -a Terminal <bin>` 只会
        // 以无参方式启动 grok（进 TUI，而不是登录）。写一个临时 .command
        // 脚本交给 open 才是可靠做法。
        use std::os::unix::fs::PermissionsExt;
        let script = std::env::temp_dir().join("ugs-grok-login.command");
        std::fs::write(
            &script,
            format!("#!/bin/sh\nexec \"{}\" login --oauth\n", binary.display()),
        )
        .map_err(|err| format!("写入 Grok 登录脚本失败：{err}"))?;
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755))
            .map_err(|err| format!("设置 Grok 登录脚本权限失败：{err}"))?;
        let mut cmd = Command::new("/usr/bin/open");
        cmd.arg(script);
        Ok(cmd)
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        for (terminal, flag) in [
            ("x-terminal-emulator", "-e"),
            ("gnome-terminal", "--"),
            ("konsole", "-e"),
            ("xterm", "-e"),
        ] {
            if let Some(path) = crate::cli_runtime::resolve_command_path(terminal) {
                let mut cmd = Command::new(path);
                cmd.arg(flag).arg(binary);
                cmd.args(["login", "--oauth"]);
                return Ok(cmd);
            }
        }
        Err("请打开系统终端，运行 grok login 并完成 xAI 账号登录。".into())
    }
}

/// `open_grok_account_login` 的返回值：仅表示登录窗口已拉起，授权结果由
/// `grok_account_status` 轮询。
#[tauri::command]
pub(crate) async fn open_grok_account_login() -> Result<(), String> {
    static LOGIN: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _login = LOGIN.try_lock().map_err(|_| "正在打开 xAI 登录。")?;
    let binary = installed_binary().ok_or_else(|| {
        "未找到 grok CLI。请先在「本机 CLI 运行时」里安装/更新 Grok，再登录 xAI 账号。".to_string()
    })?;

    crate::native_background::run_bounded(
        crate::native_background::control_lane(),
        Duration::from_secs(8),
        move || {
            let mut cmd = login_command(&binary)?;
            // 新控制台里要能找到 node（npm 全局目录未必在系统 PATH 上）。
            if let Some(path) = crate::cli_runtime::augmented_path_var() {
                cmd.env("PATH", path);
            }
            // accounts.x.ai 与 api.x.ai 同属 xAI 域名；没有系统代理时登录会
            // 卡在 TCP 超时（与请求链路同一个坑）。
            crate::configure_cli_https_proxy(
                &mut cmd,
                &std::collections::HashMap::new(),
                "https://accounts.x.ai",
            );
            let mut child = cmd
                .spawn()
                .map_err(|err| format!("打开 xAI 登录失败：{err}"))?;
            std::thread::spawn(move || {
                let _ = child.wait();
            });
            Ok(())
        },
    )
    .await
}

#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GrokAccountStatus {
    pub(crate) logged_in: bool,
    pub(crate) email: Option<String>,
    pub(crate) expires_at: Option<String>,
}

/// `~/.grok/auth.json` 的形状：`{ "<issuer>::<client-id>": { key, email,
/// expires_at, refresh_token, oidc_issuer, … } }`。统一版 CLI 还会写入
/// `cursor::session`（Cursor 订阅会话）。只读取展示所需的字段，绝不外传 token。
fn is_xai_issuer(text: &str) -> bool {
    let trimmed = text.trim().trim_end_matches('/');
    let host_port = trimmed
        .strip_prefix("https://")
        .or_else(|| trimmed.strip_prefix("http://"))
        .unwrap_or(trimmed);
    let host = host_port.split(['/', ':']).next().unwrap_or("");
    host.eq_ignore_ascii_case("x.ai") || host.to_ascii_lowercase().ends_with(".x.ai")
}

fn is_xai_session(map_key: &str, entry: &Value) -> bool {
    if entry
        .get("oidc_issuer")
        .and_then(Value::as_str)
        .is_some_and(is_xai_issuer)
    {
        return true;
    }
    let scope = map_key.split("::").next().unwrap_or(map_key);
    is_xai_issuer(scope)
}

fn is_cursor_session(map_key: &str, entry: &Value) -> bool {
    if map_key
        .split("::")
        .next()
        .is_some_and(|scope| scope.eq_ignore_ascii_case("cursor"))
    {
        return true;
    }
    entry
        .get("oidc_issuer")
        .and_then(Value::as_str)
        .and_then(|issuer| issuer.split("://").nth(1))
        .and_then(|rest| rest.split(['/', ':']).next())
        .is_some_and(|host| {
            host.eq_ignore_ascii_case("cursor.com")
                || host.to_ascii_lowercase().ends_with(".cursor.com")
        })
}

fn select_xai_entry(value: &Value, require_key: bool) -> Option<&Value> {
    let usable = |entry: &Value| {
        let has_key = entry
            .get("key")
            .and_then(Value::as_str)
            .is_some_and(|key| !key.trim().is_empty());
        if require_key {
            return has_key;
        }
        has_key || entry.get("refresh_token").and_then(Value::as_str).is_some()
    };
    let flat = value
        .as_object()
        .filter(|obj| obj.get("key").is_some() || obj.get("refresh_token").is_some())
        .map(|_| vec![("", value)]);
    let candidates: Vec<(&str, &Value)> = match flat {
        Some(list) => list,
        None => value
            .as_object()?
            .iter()
            .filter(|(_, entry)| entry.is_object())
            .map(|(key, entry)| (key.as_str(), entry))
            .collect(),
    };
    if let Some((_, entry)) = candidates
        .iter()
        .find(|(key, entry)| is_xai_session(key, entry) && usable(entry))
    {
        return Some(*entry);
    }
    candidates
        .into_iter()
        .find(|(key, entry)| {
            entry.get("oidc_issuer").and_then(Value::as_str).is_none()
                && !is_cursor_session(key, entry)
                && usable(entry)
        })
        .map(|(_, entry)| entry)
}

fn parse_auth(raw: &str) -> GrokAccountStatus {
    let Ok(value) = serde_json::from_str::<Value>(raw) else {
        return GrokAccountStatus::default();
    };
    let Some(entry) = select_xai_entry(&value, false) else {
        return GrokAccountStatus::default();
    };
    GrokAccountStatus {
        logged_in: true,
        email: entry
            .get("email")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|email| !email.is_empty())
            .map(str::to_owned),
        expires_at: entry
            .get("expires_at")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_owned),
    }
}

#[tauri::command]
pub(crate) fn grok_account_status() -> GrokAccountStatus {
    auth_file()
        .and_then(|path| std::fs::read_to_string(path).ok())
        .map(|raw| parse_auth(&raw))
        .unwrap_or_default()
}

/// `~/.grok/auth.json` 里 xAI 登录会话的 OAuth access token（`key` 字段），
/// 供用量面板查询官方 billing 接口。token 只在本机 Rust 侧使用，不外传前端。
pub(crate) fn access_token() -> Option<String> {
    let raw = std::fs::read_to_string(auth_file()?).ok()?;
    parse_access_token(&raw)
}

fn parse_access_token(raw: &str) -> Option<String> {
    let value = serde_json::from_str::<Value>(raw).ok()?;
    select_xai_entry(&value, true)?
        .get("key")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|token| !token.is_empty())
        .map(str::to_owned)
}

/// `grok models` 的输出（1.0.104 只有 Grok 自家模型；统一版 2.x 会在同一
/// 列表或后续分组里带上订阅里的 Claude / GPT / Gemini）：
///
/// ```text
/// You are logged in with grok.com.
///
/// Default model: grok-4.6
///
/// Available models:
///   * grok-4.6 (default)
///   - grok-4.5
///
/// Third-party models:
///   - claude-opus-5-5
///   - gpt-6.2-sol
/// ```
///
/// 从 `Available models:` 起收项目符号行；分组标题（以 `:` 结尾）跳过，
/// 其它非列表行视为列表结束，避免把 usage 提示里的 `-m` 当成模型 id。
fn parse_models(output: &str) -> Vec<String> {
    let mut in_list = false;
    let mut models: Vec<String> = Vec::new();
    for line in output.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if !in_list {
            if trimmed.starts_with("Available models") {
                in_list = true;
            }
            continue;
        }
        if is_model_bullet_line(trimmed) {
            let rest = trimmed.trim_start_matches(['*', '-', '•']).trim();
            if let Some(id) = rest.split_whitespace().next() {
                push_model_id(&mut models, id);
            }
            continue;
        }
        if trimmed.ends_with(':') {
            continue;
        }
        break;
    }
    models
}

fn is_model_bullet_line(trimmed: &str) -> bool {
    trimmed.starts_with('*') || trimmed.starts_with('-') || trimmed.starts_with('•')
}

fn is_model_id(id: &str) -> bool {
    !id.is_empty()
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-._/".contains(&c))
}

fn push_model_id(models: &mut Vec<String>, id: &str) {
    if is_model_id(id) && !models.iter().any(|known| known == id) {
        models.push(id.to_string());
    }
}

/// `~/.grok/models_cache.json`：旧版 1.x 目录可能只写入缓存，作为其文本目录的
/// 补集。统一版返回第三方模型时以实时目录为准，避免混入旧版缓存里的失效模型。
fn models_cache_file() -> Option<PathBuf> {
    Some(grok_home_dir()?.join("models_cache.json"))
}

fn parse_models_cache(raw: &str) -> Vec<String> {
    let Ok(value) = serde_json::from_str::<Value>(raw) else {
        return Vec::new();
    };
    let Some(models) = value.get("models").and_then(Value::as_object) else {
        return Vec::new();
    };
    let mut out: Vec<String> = Vec::new();
    for (key, entry) in models {
        let info = entry.get("info").unwrap_or(entry);
        if info.get("hidden").and_then(Value::as_bool) == Some(true) {
            continue;
        }
        let id = info
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or(key)
            .trim();
        push_model_id(&mut out, id);
    }
    out
}

fn merge_model_ids(primary: Vec<String>, extra: Vec<String>) -> Vec<String> {
    if primary
        .iter()
        .any(|id| !id.starts_with("grok-") && id != "default")
    {
        return primary;
    }
    let mut models = primary;
    for id in extra {
        push_model_id(&mut models, &id);
    }
    models
}

fn account_models(binary: &Path) -> Result<Vec<String>, String> {
    let mut cmd = Command::new(binary);
    crate::hide_console(&mut cmd);
    cmd.arg("models");
    crate::configure_cli_https_proxy(
        &mut cmd,
        &std::collections::HashMap::new(),
        "https://api.x.ai",
    );
    let outcome = crate::command_outcome_with_timeout(cmd, Duration::from_secs(25))?;
    if !outcome.success {
        return Err(format!(
            "{LOGIN_HINT} {}",
            crate::summarize_command_failure(&outcome)
        ));
    }
    let cached = models_cache_file()
        .and_then(|path| std::fs::read_to_string(path).ok())
        .map(|raw| parse_models_cache(&raw))
        .unwrap_or_default();
    let models = merge_model_ids(parse_models(&outcome.text), cached);
    if models.is_empty() {
        return Err(format!("没有获取到 Grok 账号模型。{LOGIN_HINT}"));
    }
    Ok(models)
}

/// 随手聊启动前的账号门槛：本机要有 grok，且 `~/.grok/auth.json` 已登录。
pub(super) fn require_account() -> Result<PathBuf, String> {
    let binary = installed_binary().ok_or_else(|| {
        "未找到 grok CLI。请先在「本机 CLI 运行时」里安装/更新 Grok，再登录 xAI 账号。".to_string()
    })?;
    if !grok_account_status().logged_in {
        return Err(LOGIN_HINT.into());
    }
    Ok(binary)
}

/// 随手聊权限：只禁修改，放开本地只读检索与联网查询。
/// `dontAsk` 下未预批准的写操作直接拒绝；deny 优先级最高，再显式封掉内置自动批准的 mkdir/touch 与写盘工具。
/// grok ≥ 1.0.13 的 `-p` 会吞掉下一个参数，提示词只走 `--prompt-file`。
pub(super) fn readonly_chat_args(model: Option<&str>, cwd: Option<&Path>, prompt_file: &Path) -> Vec<String> {
    let mut args = vec![
        "--output-format".into(),
        "streaming-messages-json".into(),
        "--include-partial-messages".into(),
        "--permission-mode".into(),
        "dontAsk".into(),
        "--no-subagents".into(),
    ];
    for allow in ["Read", "Grep", "WebSearch", "WebFetch"] {
        args.extend(["--allow".into(), allow.into()]);
    }
    for deny in ["Edit", "Write", "MCPTool(*)", "Bash(mkdir*)", "Bash(touch*)"] {
        args.extend(["--deny".into(), deny.into()]);
    }
    args.extend([
        "--disallowed-tools".into(),
        "write,search_replace,StrReplace,EditNotebook,Delete".into(),
    ]);
    if let Some(model) = model
        .map(str::trim)
        .filter(|model| crate::cli_runtime::should_pass_model("grok", model))
    {
        args.extend(["--model".into(), model.into()]);
    }
    if let Some(dir) = cwd.map(|dir| dir.to_string_lossy().into_owned()).filter(|dir| !dir.is_empty()) {
        args.extend(["--cwd".into(), dir]);
    }
    args.extend(["--prompt-file".into(), prompt_file.to_string_lossy().into_owned()]);
    args
}

pub(super) fn configure_readonly_chat(cmd: &mut Command) {
    crate::prepare_command_for_spawn(cmd);
    crate::configure_cli_https_proxy(
        cmd,
        &std::collections::HashMap::new(),
        crate::GROK_CLI_CHAT_PROXY_ORIGIN,
    );
    cmd.env("GROK_WEB_FETCH", "1");
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum ReadonlyChatPiece {
    /// 流式文本增量。
    Delta(String),
    /// `assistant` 完整消息里的一段文本；仅在未出现增量流时按轮拼接。
    Message(String),
    /// `result` 的最终完整文本；仅在从未收到正文时兜底。
    Complete(String),
    /// 工具调用 id 与展示文案，按 id 去重避免重复刷状态。
    Status(String, String),
    Error(String),
}

fn tool_status_label(block: &Value) -> String {
    let name = block.get("name").and_then(Value::as_str).unwrap_or("").to_ascii_lowercase();
    if name.contains("web_search") || name == "websearch" || name.contains("google_search") || name == "search_web" {
        if let Some(query) = block.pointer("/input/query").and_then(Value::as_str).map(str::trim).filter(|q| !q.is_empty()) {
            return format!("正在联网搜索「{}」…", query.chars().take(32).collect::<String>());
        }
        return "正在联网搜索…".into();
    }
    if name.contains("web_fetch") || name.contains("read_url") || name == "webfetch" || name == "fetch" {
        return "正在读取网页…".into();
    }
    if name.contains("read") || name.contains("view") {
        return "正在读取文件…".into();
    }
    if name.contains("grep") || name.contains("list") || name.contains("search") {
        return "正在检索本地目录…".into();
    }
    if name.contains("terminal") || name.contains("bash") || name.contains("shell") || name.contains("command") {
        return "正在执行只读命令…".into();
    }
    "正在执行只读工具…".into()
}

/// Grok `streaming-messages-json` 可能只发整轮 `assistant` 消息（多轮工具调用时第一轮开场白也是 `assistant`），
/// 也可能在 `--include-partial-messages` 下额外发 `stream_event` 增量；两种形态在这里统一拆成片段列表。
pub(super) fn parse_readonly_chat_line(value: &Value) -> Vec<ReadonlyChatPiece> {
    match value.get("type").and_then(Value::as_str) {
        Some("stream_event") => {
            let Some(event) = value.get("event") else { return Vec::new() };
            if event.get("type").and_then(Value::as_str) != Some("content_block_delta") {
                return Vec::new();
            }
            let Some(delta) = event.get("delta") else { return Vec::new() };
            if delta.get("type").and_then(Value::as_str) != Some("text_delta") {
                return Vec::new();
            }
            delta
                .get("text")
                .and_then(Value::as_str)
                .filter(|text| !text.is_empty())
                .map(|text| vec![ReadonlyChatPiece::Delta(text.to_owned())])
                .unwrap_or_default()
        }
        Some("assistant") => {
            let Some(blocks) = value.pointer("/message/content").and_then(Value::as_array) else {
                return Vec::new();
            };
            let mut pieces = Vec::new();
            let mut text = String::new();
            for block in blocks {
                if block.get("type").and_then(Value::as_str) == Some("text") {
                    if let Some(part) = block.get("text").and_then(Value::as_str) {
                        text.push_str(part);
                    }
                }
            }
            if !text.is_empty() {
                pieces.push(ReadonlyChatPiece::Message(text));
            }
            for block in blocks {
                let kind = block.get("type").and_then(Value::as_str).unwrap_or("");
                if matches!(kind, "tool_use" | "server_tool_use") {
                    let id = block.get("id").and_then(Value::as_str).unwrap_or("").to_owned();
                    pieces.push(ReadonlyChatPiece::Status(id, tool_status_label(block)));
                }
            }
            pieces
        }
        Some("result") => {
            let failed = value.get("is_error").and_then(Value::as_bool).unwrap_or(false)
                || value
                    .get("subtype")
                    .and_then(Value::as_str)
                    .is_some_and(|subtype| subtype.starts_with("error"));
            if failed {
                let detail = value
                    .get("result")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|text| !text.is_empty())
                    .map(str::to_owned)
                    .unwrap_or_else(|| "Grok 账号调用失败".into());
                return vec![ReadonlyChatPiece::Error(detail)];
            }
            value
                .get("result")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|text| !text.is_empty())
                .map(|text| vec![ReadonlyChatPiece::Complete(text.to_owned())])
                .unwrap_or_default()
        }
        _ => Vec::new(),
    }
}

#[tauri::command]
pub(crate) async fn list_grok_account_models() -> Result<Vec<String>, String> {
    let binary = installed_binary().ok_or_else(|| {
        "未找到 grok CLI。请先在「本机 CLI 运行时」里安装/更新 Grok。".to_string()
    })?;
    crate::native_background::run_bounded(
        crate::native_background::probe_lane(),
        Duration::from_secs(35),
        move || account_models(&binary),
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_grok_models_listing() {
        let output = "You are logged in with grok.com.\n\nDefault model: grok-4.6\n\nAvailable models:\n  * grok-4.6 (default)\n  - grok-4.5\n";
        assert_eq!(parse_models(output), vec!["grok-4.6", "grok-4.5"]);
    }

    #[test]
    fn parses_third_party_section_after_available_models() {
        let output = "You are logged in with grok.com.\n\nDefault model: grok-4.7\n\nAvailable models:\n  * grok-4.7 (default)\n  - grok-4.6\n\nThird-party models:\n  - claude-opus-5-5\n  - gpt-6.2-sol\n  - gemini-4-carbon\n\nUsage:\n  grok -m claude-opus-5-5\n";
        assert_eq!(
            parse_models(output),
            vec![
                "grok-4.7",
                "grok-4.6",
                "claude-opus-5-5",
                "gpt-6.2-sol",
                "gemini-4-carbon",
            ]
        );
    }

    #[test]
    fn parses_models_cache_skipping_hidden_entries() {
        let raw = r#"{
            "models": {
                "grok-4.7": { "info": { "id": "grok-4.7", "hidden": false } },
                "claude-opus-5-5": { "info": { "id": "claude-opus-5-5", "name": "Claude Opus 5.5" } },
                "ghost": { "info": { "id": "ghost-model", "hidden": true } }
            }
        }"#;
        assert_eq!(
            parse_models_cache(raw),
            vec!["claude-opus-5-5", "grok-4.7"]
        );
        assert_eq!(
            merge_model_ids(vec!["grok-4.7".into()], parse_models_cache(raw)),
            vec!["grok-4.7", "claude-opus-5-5"]
        );
    }

    #[test]
    fn third_party_catalog_does_not_revive_stale_legacy_models() {
        let listed = parse_models(
            "Available models:\n  - grok-4.7\n  - claude-sonnet-5-6\n  - gpt-6.2-sol\n",
        );
        let cached = parse_models_cache(
            r#"{"models":{"grok-4.7-build-fast":{"info":{"id":"grok-4.7-build-fast"}}}}"#,
        );
        assert_eq!(
            merge_model_ids(listed, cached),
            vec!["grok-4.7", "claude-sonnet-5-6", "gpt-6.2-sol"]
        );
    }

    #[test]
    fn ignores_preamble_when_model_list_is_missing() {
        let output = "You are logged in with grok.com.\nDefault model: grok-4.6\n";
        assert!(parse_models(output).is_empty());
    }

    #[test]
    fn parses_oidc_auth_file() {
        let raw = r#"{
            "https://auth.x.ai::client": {
                "key": "k",
                "auth_mode": "oidc",
                "email": "fengwei0220@gmail.com",
                "refresh_token": "r",
                "expires_at": "2026-12-06T19:00:08Z"
            }
        }"#;
        let status = parse_auth(raw);
        assert!(status.logged_in);
        assert_eq!(status.email.as_deref(), Some("fengwei0220@gmail.com"));
        assert_eq!(status.expires_at.as_deref(), Some("2026-12-06T19:00:08Z"));
    }

    #[test]
    fn empty_auth_file_is_logged_out() {
        assert_eq!(parse_auth("{}"), GrokAccountStatus::default());
        assert_eq!(parse_auth("not json"), GrokAccountStatus::default());
    }

    #[test]
    fn extracts_access_token_from_oidc_auth_file() {
        let raw = r#"{
            "https://auth.x.ai::client": {
                "key": "  token-abc  ",
                "auth_mode": "oidc",
                "email": "a@b.c",
                "refresh_token": "r"
            }
        }"#;
        assert_eq!(parse_access_token(raw).as_deref(), Some("token-abc"));
        assert_eq!(parse_access_token("{}"), None);
        assert_eq!(
            parse_access_token(r#"{"https://auth.x.ai::c":{"key":" ","refresh_token":"r"}}"#),
            None
        );
    }

    #[test]
    fn cursor_session_in_auth_file_never_overrides_xai_session() {
        let raw = r#"{
            "cursor::session": {
                "key": "cursor-jwt",
                "auth_mode": "oidc",
                "oidc_issuer": "https://cursor.com",
                "email": null,
                "expires_at": "2027-02-21T02:17:56Z"
            },
            "https://auth.x.ai::b1a00492": {
                "key": "xai-jwt",
                "auth_mode": "oidc",
                "oidc_issuer": "https://auth.x.ai",
                "email": "user@example.com",
                "refresh_token": "r",
                "expires_at": "2026-12-23T07:34:13Z"
            }
        }"#;
        assert_eq!(parse_access_token(raw).as_deref(), Some("xai-jwt"));
        let status = parse_auth(raw);
        assert!(status.logged_in);
        assert_eq!(status.email.as_deref(), Some("user@example.com"));
        assert_eq!(status.expires_at.as_deref(), Some("2026-12-23T07:34:13Z"));
    }

    #[test]
    fn cursor_only_auth_file_is_not_logged_into_xai() {
        let raw = r#"{
            "cursor::session": {
                "key": "cursor-jwt",
                "refresh_token": "cursor-refresh",
                "oidc_issuer": "https://cursor.com"
            }
        }"#;
        assert_eq!(parse_access_token(raw), None);
        assert_eq!(parse_auth(raw), GrokAccountStatus::default());
    }

    #[test]
    fn legacy_entry_without_issuer_still_works_alongside_cursor() {
        let raw = r#"{
            "cursor::session": { "key": "cursor-jwt", "oidc_issuer": "https://cursor.com" },
            "session": { "key": "legacy-xai", "refresh_token": "r" }
        }"#;
        assert_eq!(parse_access_token(raw).as_deref(), Some("legacy-xai"));
    }

    #[test]
    fn readonly_chat_allows_reads_and_web_but_blocks_writes() {
        let prompt = Path::new(r"C:\temp\ugs-grok-chat\prompt.txt");
        let args = readonly_chat_args(Some("grok-4.7"), Some(Path::new(r"E:\UltraGameStudio")), prompt);
        let idx = args.iter().position(|arg| arg == "--permission-mode").unwrap();
        assert_eq!(args[idx + 1], "dontAsk");
        assert!(!args.iter().any(|arg| arg == "plan" || arg == "--mode"));
        assert!(args.iter().any(|arg| arg == "--no-subagents"));
        assert!(args.iter().any(|arg| arg == "--include-partial-messages"));
        let allows: Vec<_> = args.iter().enumerate().filter(|(_, a)| a.as_str() == "--allow").map(|(i, _)| args[i + 1].as_str()).collect();
        assert!(allows.contains(&"Read") && allows.contains(&"WebSearch") && allows.contains(&"WebFetch"));
        let denies: Vec<_> = args.iter().enumerate().filter(|(_, a)| a.as_str() == "--deny").map(|(i, _)| args[i + 1].as_str()).collect();
        for expected in ["Edit", "Write", "Bash(mkdir*)", "Bash(touch*)"] {
            assert!(denies.contains(&expected), "{expected} missing in {denies:?}");
        }
        for forbidden in ["Bash", "Bash(*)", "command(*)"] {
            assert!(!denies.contains(&forbidden), "{forbidden} must not be denied");
        }
        assert!(args.iter().any(|arg| arg == "--disallowed-tools"));
        assert!(!args.iter().any(|arg| arg == "-p" || arg == "--single"));
        let bare = readonly_chat_args(Some("opus"), None, prompt);
        assert!(!bare.iter().any(|arg| arg == "--model"));
        assert!(bare.ends_with(&[
            "--prompt-file".into(),
            prompt.to_string_lossy().into_owned(),
        ]));

        let mut cmd = Command::new("grok");
        configure_readonly_chat(&mut cmd);
        assert!(cmd.get_envs().any(|(key, value)| {
            key == "GROK_WEB_FETCH" && value == Some(std::ffi::OsStr::new("1"))
        }));
    }

    #[test]
    fn parses_streaming_messages_without_duplicating_roles() {
        let delta = serde_json::json!({
            "type": "stream_event",
            "event": { "type": "content_block_delta", "delta": { "type": "text_delta", "text": "你好" } }
        });
        assert_eq!(parse_readonly_chat_line(&delta), vec![ReadonlyChatPiece::Delta("你好".into())]);
        let assistant = serde_json::json!({
            "type": "assistant",
            "message": { "content": [
                { "type": "text", "text": "先查一下" },
                { "type": "server_tool_use", "id": "ws1", "name": "web_search", "input": {"query": "Unreal 主干"} },
                { "type": "tool_use", "id": "t2", "name": "web_fetch", "input": {"url": "https://example.com"} }
            ] }
        });
        assert_eq!(
            parse_readonly_chat_line(&assistant),
            vec![
                ReadonlyChatPiece::Message("先查一下".into()),
                ReadonlyChatPiece::Status("ws1".into(), "正在联网搜索「Unreal 主干」…".into()),
                ReadonlyChatPiece::Status("t2".into(), "正在读取网页…".into()),
            ]
        );
        let final_assistant = serde_json::json!({
            "type": "assistant",
            "message": { "content": [{ "type": "text", "text": "最终回答" }] }
        });
        assert_eq!(parse_readonly_chat_line(&final_assistant), vec![ReadonlyChatPiece::Message("最终回答".into())]);
        let result = serde_json::json!({ "type": "result", "result": "GROK_RESULT" });
        assert_eq!(parse_readonly_chat_line(&result), vec![ReadonlyChatPiece::Complete("GROK_RESULT".into())]);
        let failed = serde_json::json!({ "type": "result", "is_error": true, "result": "未登录" });
        assert_eq!(parse_readonly_chat_line(&failed), vec![ReadonlyChatPiece::Error("未登录".into())]);
        assert!(parse_readonly_chat_line(&serde_json::json!({"type":"system"})).is_empty());
        let content_start_without_full_input = serde_json::json!({
            "type": "stream_event",
            "event": { "type": "content_block_start", "index": 1, "content_block": { "type": "tool_use", "id": "t9", "name": "web_fetch", "input": {} } }
        });
        assert!(parse_readonly_chat_line(&content_start_without_full_input).is_empty());
    }
}
