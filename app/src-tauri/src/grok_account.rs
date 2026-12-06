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

const LOGIN_HINT: &str = "请在 Grok 渠道点「登录 xAI 账号」，完成授权后重试。";

fn auth_file() -> Option<PathBuf> {
    crate::storage_paths::user_home_dir().map(|home| home.join(".grok").join("auth.json"))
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
/// expires_at, refresh_token, … } }`。只读取展示所需的字段，绝不外传 token。
fn parse_auth(raw: &str) -> GrokAccountStatus {
    let Ok(value) = serde_json::from_str::<Value>(raw) else {
        return GrokAccountStatus::default();
    };
    let Some(entries) = value.as_object() else {
        return GrokAccountStatus::default();
    };
    let Some(entry) = entries.values().find(|entry| {
        entry.get("refresh_token").and_then(Value::as_str).is_some()
            || entry.get("key").and_then(Value::as_str).is_some()
    }) else {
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

/// `grok models` 的输出（1.0.104）：
///
/// ```text
/// You are logged in with grok.com.
///
/// Default model: grok-4.6
///
/// Available models:
///   * grok-4.6 (default)
///   - grok-4.5
/// ```
///
/// 只认 `Available models:` 之后的项目符号行，避免把 "Default model:" 或
/// 提示语当成模型 id。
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
        if !(trimmed.starts_with('*') || trimmed.starts_with('-')) {
            // 列表结束（后续通常是 usage 提示）。
            break;
        }
        let rest = trimmed.trim_start_matches(['*', '-']).trim();
        let Some(id) = rest.split_whitespace().next() else {
            continue;
        };
        let valid = !id.is_empty()
            && id
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"-._/".contains(&c));
        if valid && !models.iter().any(|known| known == id) {
            models.push(id.to_string());
        }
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
    let models = parse_models(&outcome.text);
    if models.is_empty() {
        return Err(format!("没有获取到 Grok 账号模型。{LOGIN_HINT}"));
    }
    Ok(models)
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
}
