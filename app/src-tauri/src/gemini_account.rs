use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

const LOGIN_HINT: &str = "请在 Gemini 渠道点「登录 Google 账号」，完成登录后重试。";

#[cfg(windows)]
fn default_binary_path() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA").map(|root| PathBuf::from(root).join("agy/bin/agy.exe"))
}

#[cfg(not(windows))]
fn default_binary_path() -> Option<PathBuf> {
    crate::storage_paths::user_home_dir().map(|home| home.join(".local/bin/agy"))
}

pub(super) fn installed_binary() -> Option<PathBuf> {
    // The CLI may have been installed after UGS captured its process PATH.
    default_binary_path()
        .filter(|path| path.is_file())
        .or_else(|| crate::cli_runtime::resolve_command_path("agy"))
}

pub(super) fn is_selected(env: &HashMap<String, String>) -> bool {
    crate::env_value(env, "UGS_GEMINI_GOOGLE_ACCOUNT") == Some("1")
        && !crate::env_has_value(env, "GEMINI_API_KEY")
        && !crate::env_has_value(env, "GOOGLE_API_KEY")
        && !crate::env_has_value(env, "GOOGLE_GEMINI_BASE_URL")
}

pub(super) async fn ensure_installed(on_progress: impl Fn(u8)) -> Result<PathBuf, String> {
    if let Some(path) = installed_binary() {
        return Ok(path);
    }
    #[cfg(windows)]
    {
        static INSTALL: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
        let _install = INSTALL.lock().await;
        if let Some(path) = installed_binary() {
            return Ok(path);
        }
        let target = default_binary_path().ok_or("找不到当前用户的本地应用数据目录。")?;
        install_windows_cli(target, on_progress).await
    }
    #[cfg(not(windows))]
    {
        let _ = on_progress;
        Err("未找到 Google Antigravity CLI。请安装 Antigravity CLI 后，再登录 Google 账号。".into())
    }
}

#[cfg(windows)]
async fn retry_cli_request<T, F>(mut request: impl FnMut() -> F) -> Result<T, reqwest::Error>
where
    F: std::future::Future<Output = Result<T, reqwest::Error>>,
{
    for delay in [Duration::from_millis(500), Duration::from_secs(2)] {
        match request().await {
            Err(err)
                if err.is_request()
                    || err.is_timeout()
                    || err.is_body()
                    || matches!(
                        err.status().map(|status| status.as_u16()),
                        Some(408 | 500 | 502 | 503 | 504)
                    ) =>
            {
                tokio::time::sleep(delay).await;
            }
            result => return result,
        }
    }
    request().await
}

#[cfg(windows)]
fn cli_request_error(err: reqwest::Error) -> String {
    if let Some(status) = err.status() {
        format!("Google 下载服务器返回 HTTP {}。", status.as_u16())
    } else if err.is_timeout() {
        "连接 Google 下载服务器超时，自动重试后仍未成功。".into()
    } else if err.is_request() || err.is_body() {
        "与 Google 下载服务器的连接失败，自动重试后仍未成功。".into()
    } else {
        err.without_url().to_string()
    }
}

#[cfg(windows)]
async fn install_windows_cli(target: PathBuf, on_progress: impl Fn(u8)) -> Result<PathBuf, String> {
    use sha2::{Digest, Sha512};
    use tokio::io::AsyncWriteExt;

    #[derive(serde::Deserialize)]
    struct Release {
        url: String,
        sha512: String,
    }

    let platform = match std::env::consts::ARCH {
        "x86_64" => "windows_amd64",
        "aarch64" => "windows_arm64",
        _ => return Err("当前 Windows 架构没有受支持的 Antigravity CLI 安装包。".into()),
    };
    // This is the release feed used by Google's Windows CLI installer.
    let manifest_url = format!(
        "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/{platform}.json"
    );
    let client = reqwest::Client::builder()
        .https_only(true)
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(Duration::from_secs(45))
        .build()
        .map_err(|err| format!("初始化 Antigravity CLI 下载失败：{err}"))?;
    let manifest = retry_cli_request(|| async {
        client
            .get(&manifest_url)
            .timeout(Duration::from_secs(25))
            .send()
            .await?
            .error_for_status()?
            .text()
            .await
    })
    .await
    .map_err(|err| {
        format!(
            "获取 Antigravity CLI 发布信息失败：{}",
            cli_request_error(err)
        )
    })?;
    let release: Release = serde_json::from_str(&manifest)
        .map_err(|err| format!("Antigravity CLI 发布信息格式错误：{err}"))?;
    let expected_hash = hex::decode(&release.sha512)
        .ok()
        .filter(|hash| hash.len() == 64)
        .ok_or("Antigravity CLI 发布信息缺少有效的 SHA-512 校验值。")?;

    let mut response =
        retry_cli_request(|| async { client.get(&release.url).send().await?.error_for_status() })
            .await
            .map_err(|err| format!("下载 Antigravity CLI 失败：{}", cli_request_error(err)))?;
    let install_dir = target.parent().ok_or("找不到 Antigravity CLI 安装目录。")?;
    tokio::fs::create_dir_all(install_dir)
        .await
        .map_err(|err| format!("创建 Antigravity CLI 安装目录失败：{err}"))?;
    let staging = install_dir.join(format!(".agy-{}.download", crate::temp_stamp()));
    let mut file = tokio::fs::File::create_new(&staging)
        .await
        .map_err(|err| format!("创建 Antigravity CLI 下载文件失败：{err}"))?;
    let staging = crate::TempFileGuard::new(staging);
    let mut digest = Sha512::new();
    let total = response.content_length().filter(|total| *total > 0);
    let mut received = 0u64;
    let mut reported = 0;
    if total.is_some() {
        on_progress(reported);
    }
    let result = async {
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|err| format!("Antigravity CLI 下载中断：{err}"))?
        {
            file.write_all(&chunk)
                .await
                .map_err(|err| format!("写入 Antigravity CLI 下载文件失败：{err}"))?;
            digest.update(&chunk);
            if let Some(total) = total {
                received += chunk.len() as u64;
                let percent = (received.saturating_mul(100) / total).min(99) as u8;
                if percent > reported {
                    reported = percent;
                    on_progress(percent);
                }
            }
        }
        file.flush()
            .await
            .map_err(|err| format!("保存 Antigravity CLI 下载文件失败：{err}"))
    }
    .await;
    drop(file);
    result?;
    if digest.finalize()[..] != expected_hash {
        return Err("Antigravity CLI 文件校验失败，请重试。".into());
    }
    if !target.is_file() {
        if let Err(err) = tokio::fs::rename(staging.path(), &target).await {
            if !target.is_file() {
                return Err(format!("安装 Antigravity CLI 失败：{err}"));
            }
        }
    }
    Ok(target)
}

pub(super) fn configure(cmd: &mut Command, env: &HashMap<String, String>) -> Result<(), String> {
    #[cfg(windows)]
    {
        const PROFILE_DIR: &str = "gemini-google-account";
        let root = crate::storage_paths::ensure_global_root_with_dirs(&[PROFILE_DIR])?;
        // agy loads shared gateway settings from USERPROFILE. The system keyring
        // remains available to the child process with a separate config directory.
        cmd.env("USERPROFILE", root.join(PROFILE_DIR));
    }
    cmd.env_remove("GEMINI_API_KEY")
        .env_remove("GOOGLE_API_KEY")
        .env_remove("GOOGLE_GEMINI_BASE_URL")
        .env_remove("GOOGLE_GENAI_USE_VERTEXAI")
        .env_remove("AGY_LLM_GATEWAY_URL")
        .env_remove("AGY_LLM_GATEWAY_PROXY_URL")
        .env_remove("AGY_LLM_GATEWAY_API_KEY")
        .env_remove("AGY_LLM_GATEWAY_MODELS");
    crate::configure_cli_https_proxy(cmd, env, "https://cloudcode-pa.googleapis.com");
    Ok(())
}

pub(super) fn launch_args(
    model: Option<&str>,
    permission: Option<&str>,
    dirs: &[String],
) -> Vec<String> {
    let mut args = vec![
        "--input-format".into(),
        "stream-json".into(),
        "--output-format".into(),
        "stream-json".into(),
    ];
    if let Some(model) = model
        .map(str::trim)
        .filter(|model| !model.is_empty() && *model != "default")
    {
        args.extend(["--model".into(), model.into()]);
    }
    match permission.unwrap_or("full") {
        "readonly" => args.extend(["--mode".into(), "plan".into()]),
        "full" => args.push("--dangerously-skip-permissions".into()),
        _ => {}
    }
    for dir in dirs {
        args.extend(["--add-dir".into(), dir.clone()]);
    }
    args
}

fn readonly_chat_settings(allow_project_read: bool) -> String {
    let mut deny = vec![
        "write_file(*)",
        "read_url(*)",
        "execute_url(*)",
        "download_url(*)",
        "mcp(*)",
    ];
    let mut allow = Vec::new();
    if allow_project_read {
        // Read-only commands only: SAFE_ARGS bars chaining, redirection, and
        // command substitution outside quotes while allowing regex syntax like
        // `|` and `()` inside quoted arguments. Double quotes still forbid `$`
        // and `` ` `` to block expansion/subshells and PowerShell escaping.
        // Character classes keep PowerShell cmdlets case-insensitive without
        // relying on regex inline flags the CLI engine may not support.
        const SAFE_ARGS: &str =
            r#"(?:[^;|&><`$()'"\r\n]+|"[^"`$\r\n]*"|'[^'\r\n]*')+"#;
        // sed/awk/sort/tee/tar 等被排除：它们靠自身参数即可写文件或执行命令
        // （sed -i、awk system()、sort -o、find -exec），SAFE_ARGS 挡不住。
        const READ_COMMANDS: &str = concat!(
            "rg|grep|cat|type|head|tail|more|less|wc|jq|findstr|fd|dir|ls|tree",
            "|echo|pwd|which|where|uniq|cut|tr|diff|du|df|file|stat|basename|dirname|realpath",
            "|[Gg]et-[Cc]hild[Ii]tem|[Gg]et-[Cc]ontent|[Gg]et-[Ii]tem|[Gg]et-[Ll]ocation",
            "|[Ss]elect-[Ss]tring|[Ss]elect-[Oo]bject|[Ss]ort-[Oo]bject|[Gg]roup-[Oo]bject",
            "|[Ww]here-[Oo]bject|[Mm]easure-[Oo]bject|[Cc]ompare-[Oo]bject",
            "|[Ff]ormat-[Tt]able|[Ff]ormat-[Ll]ist|[Oo]ut-[Ss]tring",
            "|[Tt]est-[Pp]ath|[Rr]esolve-[Pp]ath",
            "|git\\s+(?:grep|status|log|show|diff|ls-files|blame|ls-tree",
            "|rev-parse|describe|reflog|shortlog|whatchanged)",
        );
        let chain = format!(
            "^(?:{READ_COMMANDS})(\\s+{SAFE_ARGS})?(?:\\s*\\|\\s*(?:{READ_COMMANDS})(\\s+{SAFE_ARGS})?)*$"
        );
        allow.push(format!("command(regex:{chain})"));
        allow.push(format!("unsandboxed(regex:{chain})"));
    } else {
        deny.push("command(*)");
        deny.push("read_file(*)");
    }
    json!({
        "toolPermission": "request-review",
        "permissions": {
            "allow": allow,
            "deny": deny,
        }
    })
    .to_string()
}

pub(super) fn readonly_chat_launch_args(
    model: Option<&str>,
    allow_project_read: bool,
    dirs: &[String],
) -> Vec<String> {
    let mut args = vec![
        "--input-format".into(),
        "stream-json".into(),
        "--output-format".into(),
        "stream-json".into(),
        "--disable-slash-commands".into(),
        "--settings".into(),
        readonly_chat_settings(allow_project_read),
    ];
    if let Some(model) = model
        .map(str::trim)
        .filter(|model| !model.is_empty() && *model != "default")
    {
        args.extend(["--model".into(), model.into()]);
    }
    for dir in dirs {
        args.extend(["--add-dir".into(), dir.clone()]);
    }
    args
}

pub(super) fn prompt_message(prompt: &str) -> String {
    format!("{}\n", json!({"event":"user","message":{"content":prompt}}))
}

fn login_command(binary: &Path) -> Result<Command, String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let mut cmd = Command::new(binary);
        cmd.creation_flags(0x00000010); // CREATE_NEW_CONSOLE
        Ok(cmd)
    }
    #[cfg(target_os = "macos")]
    {
        let mut cmd = Command::new("/usr/bin/open");
        cmd.args(["-a", "Terminal"]).arg(binary);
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
                return Ok(cmd);
            }
        }
        Err("请打开系统终端，运行 agy 并完成 Google 账号登录。".into())
    }
}

#[tauri::command]
pub(crate) async fn open_gemini_account_login(
    on_progress: tauri::ipc::Channel<u8>,
) -> Result<(), String> {
    static LOGIN: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _login = LOGIN.try_lock().map_err(|_| "正在准备 Google 登录。")?;
    let binary = ensure_installed(|percent| {
        let _ = on_progress.send(percent);
    })
    .await?;

    crate::native_background::run_bounded(
        crate::native_background::control_lane(),
        Duration::from_secs(8),
        move || {
            let mut cmd = login_command(&binary)?;
            configure(&mut cmd, &Default::default())?;
            if let Some(home) = crate::storage_paths::user_home_dir() {
                cmd.current_dir(home);
            }
            let mut child = cmd
                .spawn()
                .map_err(|err| format!("打开 Google 登录失败：{err}"))?;
            std::thread::spawn(move || {
                let _ = child.wait();
            });
            Ok(())
        },
    )
    .await
}

/// One entry of the Google account model catalog exposed by `agy models`.
/// `id` is the exact value passed to `--model`; `label` is the human-readable
/// name after the tab separator; `family`/`base_model`/`effort` are derived so
/// the frontend can group Gemini / Claude / GPT and collapse effort variants.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
pub(crate) struct AccountModel {
    pub(crate) id: String,
    pub(crate) label: String,
    pub(crate) family: String,
    pub(crate) base_model: String,
    pub(crate) effort: Option<String>,
}

/// Effort suffixes `agy` appends to model ids, strongest first within the same
/// length class is irrelevant here — matching is done on a trailing `-<level>`.
const EFFORT_SUFFIXES: [&str; 5] = ["low", "medium", "high", "xhigh", "max"];

fn split_effort(id: &str) -> (String, Option<String>) {
    for level in EFFORT_SUFFIXES {
        let suffix = format!("-{level}");
        if let Some(base) = id.strip_suffix(&suffix) {
            if !base.is_empty() {
                return (base.to_owned(), Some(level.to_owned()));
            }
        }
    }
    (id.to_owned(), None)
}

fn family_of(id: &str) -> &'static str {
    let lower = id.to_ascii_lowercase();
    if lower.starts_with("gemini") {
        "gemini"
    } else if lower.starts_with("claude") {
        "claude"
    } else if lower.starts_with("gpt")
        || lower.starts_with("codex")
        || lower
            .strip_prefix('o')
            .is_some_and(|rest| rest.starts_with(|c: char| c.is_ascii_digit()))
    {
        "gpt"
    } else {
        "other"
    }
}

fn model_catalog(output: &str) -> Vec<AccountModel> {
    output
        .lines()
        .filter_map(|line| {
            let (id, label) = line.split_once('\t')?;
            let label = label.trim();
            (!id.is_empty()
                && id
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"-._/".contains(&c)))
            .then(|| {
                let (base_model, effort) = split_effort(id);
                AccountModel {
                    id: id.to_owned(),
                    label: label.to_owned(),
                    family: family_of(id).to_owned(),
                    base_model,
                    effort,
                }
            })
        })
        .collect()
}

fn model_ids(output: &str) -> Vec<String> {
    model_catalog(output)
        .into_iter()
        .map(|entry| entry.id)
        .collect()
}

fn account_models(binary: PathBuf) -> Result<Vec<AccountModel>, String> {
    let mut cmd = Command::new(binary);
    crate::hide_console(&mut cmd);
    cmd.arg("models");
    configure(&mut cmd, &Default::default())?;
    let outcome = crate::command_outcome_with_timeout(cmd, Duration::from_secs(30))?;
    if !outcome.success {
        return Err(format!(
            "{LOGIN_HINT} {}",
            crate::summarize_command_failure(&outcome)
        ));
    }
    let catalog = model_catalog(&outcome.text);
    if catalog.is_empty() {
        return Err(format!("没有获取到账号模型。{LOGIN_HINT}"));
    }
    Ok(catalog)
}

#[tauri::command]
pub(crate) async fn list_gemini_account_models() -> Result<Vec<String>, String> {
    let binary = ensure_installed(|_| {}).await?;
    crate::native_background::run_bounded(
        crate::native_background::probe_lane(),
        Duration::from_secs(35),
        move || {
            Ok(account_models(binary)?
                .into_iter()
                .map(|entry| entry.id)
                .collect())
        },
    )
    .await
}

#[tauri::command]
pub(crate) async fn list_gemini_account_catalog() -> Result<Vec<AccountModel>, String> {
    let binary = ensure_installed(|_| {}).await?;
    crate::native_background::run_bounded(
        crate::native_background::probe_lane(),
        Duration::from_secs(35),
        move || account_models(binary),
    )
    .await
}

#[derive(Default)]
pub(super) struct Stream {
    received_text: bool,
    started_tools: HashSet<u64>,
    finished_tools: HashSet<u64>,
}

impl Stream {
    /// Convert Antigravity's NDJSON to the Gemini events consumed by UGS.
    pub(super) fn events(&mut self, event: Value) -> [Option<Value>; 2] {
        let mut events = [None, None];
        match event["event"].as_str() {
            Some("init") => {
                // agy 1.5.23 nests the model under `init.model`; older builds
                // carried it at the top level. Accept both shapes.
                let model = event["init"]["model"].clone();
                let model = if model.is_null() { event["model"].clone() } else { model };
                events[0] = Some(json!({"type":"init","model":model}));
            }
            Some("step_update") => {
                let step = &event["step_update"];
                match step["step_type"].as_str() {
                    Some("agent_response") => {
                        if let Some(text) =
                            step["text_delta"].as_str().filter(|text| !text.is_empty())
                        {
                            self.received_text = true;
                            events[0] =
                                Some(json!({"type":"message","role":"assistant","content":text}));
                        }
                    }
                    Some("tool") => {
                        if let (Some(id), Some(name)) =
                            (step["step_index"].as_u64(), step["tool_name"].as_str())
                        {
                            let info = &step["tool_info"];
                            if self.started_tools.insert(id) {
                                events[0] =
                                    Some(json!({"type":"tool_use","tool_id":id.to_string(),
                                    "tool_name":name,"parameters":info["parameters"]}));
                            }
                            let error = &info["error"];
                            let failed = !error.is_null();
                            if (failed || step["state"] == "DONE") && self.finished_tools.insert(id)
                            {
                                let value = if failed {
                                    &error["message"]
                                } else {
                                    &info["output"]
                                };
                                let output = match value {
                                    Value::Null => String::new(),
                                    Value::String(string) => string.clone(),
                                    other => other.to_string(),
                                };
                                events[1] = Some(
                                    json!({"type":"tool_result","tool_id":id.to_string(),
                                    "tool_name":name,"status":if failed { "error" } else { "success" }, "output":output}),
                                );
                            }
                        }
                    }
                    _ => {}
                }
            }
            Some("result") => {
                let result = &event["result"];
                if result["status"] == "SUCCESS" {
                    let response_text = result["response"]
                        .as_str()
                        .filter(|text| !text.is_empty());
                    if !self.received_text {
                        if let Some(text) = response_text {
                            self.received_text = true;
                            events[0] =
                                Some(json!({"type":"message","role":"assistant","content":text}));
                        }
                    }
                    if !self.received_text {
                        if let Some(denied) = result["denied_actions"]
                            .as_array()
                            .filter(|items| !items.is_empty())
                        {
                            let names: Vec<&str> = denied
                                .iter()
                                .filter_map(|item| {
                                    item["display_name"]
                                        .as_str()
                                        .or_else(|| item["action"].as_str())
                                })
                                .collect();
                            let detail = if names.is_empty() {
                                "随手聊只读模式拦截了未授权的工具操作，模型未返回回答。".to_string()
                            } else {
                                format!(
                                    "随手聊只读模式拦截了工具权限（{}），模型未返回回答。",
                                    names.join("、")
                                )
                            };
                            events[1] =
                                Some(json!({"type":"result","is_error":true,"result":detail}));
                            return events;
                        }
                    }
                    let mut stats = result["usage"].clone();
                    if stats.is_object() {
                        stats["cached"] = stats["cache_read_tokens"].clone();
                    }
                    events[1] = Some(json!({"type":"result","stats":stats}));
                } else {
                    let error = result["error"]
                        .as_str()
                        .or_else(|| result["error"]["message"].as_str())
                        .unwrap_or("Google 账号调用失败");
                    events[1] = Some(json!({"type":"result","is_error":true,"result":error}));
                }
            }
            _ => {}
        }
        events
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn account_launch_isolates_gateway_configuration() {
        use std::ffi::OsStr;

        let mut cmd = Command::new("agy");
        cmd.env("AGY_LLM_GATEWAY_URL", "http://127.0.0.1:3425");
        configure(&mut cmd, &Default::default()).unwrap();

        let profile = crate::storage_paths::global_root()
            .unwrap()
            .join("gemini-google-account");
        assert!(cmd.get_envs().any(|(key, value)| {
            key == OsStr::new("USERPROFILE") && value == Some(profile.as_os_str())
        }));
        assert!(cmd
            .get_envs()
            .any(|(key, value)| { key == OsStr::new("AGY_LLM_GATEWAY_URL") && value.is_none() }));
    }

    #[cfg(windows)]
    #[test]
    fn cli_download_retries_an_interrupted_request() {
        use std::io::{BufRead, BufReader, Write};
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/manifest", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            for reply in [
                "",
                "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nOK",
            ] {
                let (mut connection, _) = listener.accept().unwrap();
                connection
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                let mut reader = BufReader::new(&connection);
                let mut line = String::new();
                while reader.read_line(&mut line).unwrap() != 0 && line != "\r\n" {
                    line.clear();
                }
                connection.write_all(reply.as_bytes()).unwrap();
            }
        });
        let result = tauri::async_runtime::block_on(async {
            let client = reqwest::Client::builder()
                .no_proxy()
                .timeout(Duration::from_secs(5))
                .build()
                .unwrap();
            retry_cli_request(|| async {
                client
                    .get(&url)
                    .send()
                    .await?
                    .error_for_status()?
                    .text()
                    .await
            })
            .await
        });

        assert_eq!(result.unwrap(), "OK");
        server.join().unwrap();
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "downloads the official Windows CLI into UGS_TEST_GEMINI_CLI_DIR"]
    fn installs_official_windows_cli() {
        let dir = std::env::var_os("UGS_TEST_GEMINI_CLI_DIR").expect("test install directory");
        let target = PathBuf::from(dir).join(format!("agy-{}.exe", crate::temp_stamp()));
        let _installed_file = crate::TempFileGuard::new(target.clone());
        let progress = std::cell::Cell::new(0);
        let report = |percent| {
            assert!(percent >= progress.get());
            progress.set(percent);
        };
        let binary =
            tauri::async_runtime::block_on(install_windows_cli(target.clone(), report)).unwrap();
        assert_eq!(binary, target);
        assert!(binary.is_file());
        assert_eq!(progress.get(), 99);

        let mut cmd = Command::new(binary);
        cmd.arg("--version");
        let outcome = crate::command_outcome_with_timeout(cmd, Duration::from_secs(20)).unwrap();
        assert!(
            outcome.success,
            "{}",
            crate::summarize_command_failure(&outcome)
        );
        println!("Antigravity CLI {}", outcome.text.trim());
    }

    #[test]
    fn account_models_and_default_launch() {
        assert_eq!(
            model_ids("gemini-4-hydrogen-medium\tHydrogen\nI1128 native log\n"),
            ["gemini-4-hydrogen-medium"]
        );
        let catalog = model_catalog(
            "gemini-4-neon-medium\tGemini 4 Neon (Medium)\n\
             claude-opus-5-5-low\tClaude Opus 5.5 (Low)\n\
             claude-opus-5-5-high\tClaude Opus 5.5 (High)\n\
             gpt-6-codex\tGPT-6 Codex\n\
             gemini-pro-orchestrator\tOrchestrator\n",
        );
        assert_eq!(catalog.len(), 5);
        assert_eq!(catalog[0].family, "gemini");
        assert_eq!(catalog[0].base_model, "gemini-4-neon");
        assert_eq!(catalog[0].effort.as_deref(), Some("medium"));
        assert_eq!(catalog[0].label, "Gemini 4 Neon (Medium)");
        assert_eq!(catalog[1].family, "claude");
        assert_eq!(catalog[1].base_model, "claude-opus-5-5");
        assert_eq!(catalog[1].effort.as_deref(), Some("low"));
        assert_eq!(catalog[2].base_model, "claude-opus-5-5");
        assert_eq!(catalog[2].effort.as_deref(), Some("high"));
        assert_eq!(catalog[3].family, "gpt");
        assert_eq!(catalog[3].base_model, "gpt-6-codex");
        assert_eq!(catalog[3].effort, None);
        // 无后缀变体的模型保持原样，不虚构 base/effort。
        assert_eq!(catalog[4].family, "gemini");
        assert_eq!(catalog[4].base_model, "gemini-pro-orchestrator");
        assert_eq!(catalog[4].effort, None);
        assert!(!launch_args(Some("default"), Some("readonly"), &[])
            .iter()
            .any(|arg| arg == "--model"));
        assert!(
            launch_args(Some("gemini-4-hydrogen-medium"), Some("readonly"), &[])
                .ends_with(&["--mode".into(), "plan".into()])
        );
    }

    #[test]
    fn init_event_reads_nested_and_legacy_model() {
        let mut stream = Stream::default();
        // agy 1.5.23 实测结构：模型名嵌在 init 子对象里。
        let [event, _] = stream.events(
            json!({"event":"init","init":{"model":"claude-sonnet-5-5-low","session_id":"s1"}}),
        );
        assert_eq!(event.unwrap()["model"], "claude-sonnet-5-5-low");
        // 旧版本平铺结构仍然兼容。
        let [event, _] = stream.events(json!({"event":"init","model":"gemini-4-neon-medium"}));
        assert_eq!(event.unwrap()["model"], "gemini-4-neon-medium");
    }

    #[test]
    fn account_tool_completion_and_failed_turn_are_forwarded() {
        let mut stream = Stream::default();
        let tool = json!({"event":"step_update","step_update":{
            "step_type":"tool","step_index":3,"tool_name":"view_file","state":"DONE",
            "tool_info":{"parameters":{"path":"notes.txt"},"output":"content"}
        }});
        let [start, end] = stream.events(tool.clone());
        assert_eq!(start.unwrap()["type"], "tool_use");
        assert_eq!(end.unwrap()["output"], "content");
        assert_eq!(stream.events(tool), [None, None]);
        let [_, result] =
            stream.events(json!({"event":"result","result":{"status":"ERROR","error":"quota"}}));
        assert_eq!(
            crate::claude_result_failure(&result.unwrap()).as_deref(),
            Some("quota")
        );
    }

    #[test]
    fn readonly_chat_launch_uses_scoped_permissions_without_plan_mode() {
        let with_project = readonly_chat_launch_args(
            Some("gemini-4-neon-medium"),
            true,
            &["F:\\Engine".into()],
        );
        assert!(!with_project.iter().any(|arg| arg == "--mode" || arg == "plan"));
        assert!(with_project.iter().any(|arg| arg == "--disable-slash-commands"));
        let settings_idx = with_project.iter().position(|arg| arg == "--settings").unwrap();
        let settings: Value = serde_json::from_str(&with_project[settings_idx + 1]).unwrap();
        let deny = settings["permissions"]["deny"].as_array().unwrap();
        let allow = settings["permissions"]["allow"].as_array().unwrap();
        assert!(deny.iter().any(|v| v == "write_file(*)"));
        assert!(!deny.iter().any(|v| v == "command(*)"));
        let chain = allow
            .iter()
            .filter_map(Value::as_str)
            .find(|entry| entry.starts_with("command(regex:"))
            .unwrap();
        for command in [
            "rg", "grep", "cat", "tree", "[Gg]et-[Cc]ontent", "[Ss]elect-[Ss]tring",
            "[Ss]ort-[Oo]bject", "git", "rev-parse",
        ] {
            assert!(chain.contains(command), "{command}");
        }
        // 可写/可执行的命令不得进入白名单。
        for banned in ["sed", "awk", "tee", "tar", "cmd", "powershell"] {
            assert!(!chain.contains(banned), "{banned}");
        }
        assert!(chain.starts_with("command(regex:^(?:"), "{chain}");
        assert!(chain.ends_with("$)"), "{chain}");
        assert!(chain.contains(r#""[^"`$\r\n]*""#), "{chain}");
        assert!(chain.contains(r"'[^'\r\n]*'"), "{chain}");
        assert!(allow
            .iter()
            .filter_map(Value::as_str)
            .any(|entry| entry == chain.replacen("command(", "unsandboxed(", 1)));

        let without_project = readonly_chat_launch_args(Some("gemini-4-neon-medium"), false, &[]);
        let settings_idx = without_project.iter().position(|arg| arg == "--settings").unwrap();
        let settings: Value = serde_json::from_str(&without_project[settings_idx + 1]).unwrap();
        let deny = settings["permissions"]["deny"].as_array().unwrap();
        let allow = settings["permissions"]["allow"].as_array().unwrap();
        assert!(deny.iter().any(|v| v == "command(*)"));
        assert!(deny.iter().any(|v| v == "read_file(*)"));
        assert!(allow.is_empty());
    }

    #[test]
    fn empty_success_with_denied_actions_reports_permission_error() {
        let mut stream = Stream::default();
        let [_, result] = stream.events(json!({
            "event": "result",
            "result": {
                "status": "SUCCESS",
                "response": "",
                "denied_actions": [{"action": "command", "display_name": "Bash"}]
            }
        }));
        let err = crate::claude_result_failure(&result.unwrap()).unwrap();
        assert!(err.contains("Bash"));
    }
}
