use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::OnceLock;
use std::time::Duration;

const LOGIN_HINT: &str = "请在 Gemini 渠道点「登录 Google 账号」，完成登录后重试。";
const IMAGE_LOGIN_HINT: &str = "请在生图渠道点「登录 Google 账号」，完成登录后重试。";
const IMAGE_DEFAULT_MODEL: &str = "gemini-3.1-flash-image";
const IMAGE_PROJECT: &str = "aicode-consumers";
const IMAGE_REQUEST_TIMEOUT: Duration = Duration::from_secs(180);
const IMAGE_HOSTS: [&str; 2] = [
    "https://daily-cloudcode-pa.googleapis.com/v1internal:generateContent",
    "https://cloudcode-pa.googleapis.com/v1internal:generateContent",
];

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
    cmd.env("AGY_CLI_DISABLE_AUTO_UPDATE", "1");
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

fn is_loopback_url(url: &str) -> bool {
    let without_scheme = url
        .trim()
        .strip_prefix("http://")
        .or_else(|| url.trim().strip_prefix("https://"))
        .unwrap_or(url.trim());
    let authority = without_scheme.split('/').next().unwrap_or("");
    let host = if let Some(rest) = authority.strip_prefix('[') {
        rest.split(']').next().unwrap_or("")
    } else {
        authority.split(':').next().unwrap_or("")
    };
    matches!(host, "127.0.0.1" | "localhost" | "::1")
}

/// Configure `agy` for API-key / custom-gateway Gemini channels (including
/// KuroGemini via the local `KuroGeminiProxy`), keeping `GEMINI_API_KEY` and
/// `GOOGLE_GEMINI_BASE_URL` intact while isolating profile state from the
/// Google OAuth account directory.
pub(super) fn configure_api(
    cmd: &mut Command,
    env: &HashMap<String, String>,
) -> Result<(), String> {
    #[cfg(windows)]
    {
        const PROFILE_DIR: &str = "gemini-api-account";
        let root = crate::storage_paths::ensure_global_root_with_dirs(&[PROFILE_DIR])?;
        cmd.env("USERPROFILE", root.join(PROFILE_DIR));
    }
    cmd.env("AGY_CLI_DISABLE_AUTO_UPDATE", "1");
    cmd.env_remove("GOOGLE_GENAI_USE_VERTEXAI")
        .env_remove("AGY_LLM_GATEWAY_URL")
        .env_remove("AGY_LLM_GATEWAY_PROXY_URL")
        .env_remove("AGY_LLM_GATEWAY_API_KEY")
        .env_remove("AGY_LLM_GATEWAY_MODELS");
    // `agy` with `modelProvider: "gemini"` reads GEMINI_API_KEY. Mirror
    // GOOGLE_API_KEY when only the latter was provided by a channel config.
    if !crate::env_has_value(env, "GEMINI_API_KEY") {
        if let Some(key) = crate::env_value(env, "GOOGLE_API_KEY") {
            cmd.env("GEMINI_API_KEY", key);
        }
    }
    // `agy` warns whenever both variables are present; the Gemini provider
    // reads `GEMINI_API_KEY`, so drop the duplicate before spawning.
    cmd.env_remove("GOOGLE_API_KEY");
    let base_url = crate::env_value(env, "GOOGLE_GEMINI_BASE_URL")
        .unwrap_or("https://generativelanguage.googleapis.com");
    if !is_loopback_url(base_url) {
        crate::configure_cli_https_proxy(cmd, env, base_url);
    }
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

/// Launch arguments for API-key / custom-gateway Gemini channels running
/// through `agy`. Sets `modelProvider: "gemini"` inline so `agy` skips Google
/// OAuth and sends standard `/v1beta/models/<model>:streamGenerateContent`
/// requests to `GOOGLE_GEMINI_BASE_URL` using `GEMINI_API_KEY`.
/// Also registers the selected model under `customModelsConfig.customModels`
/// so gateway model IDs not built into `agy` (e.g. `gemini-helium`) are
/// accepted instead of failing with "not recognized as a known model".
pub(super) fn api_launch_args(
    model: Option<&str>,
    permission: Option<&str>,
    dirs: &[String],
) -> Vec<String> {
    let model = model
        .map(str::trim)
        .map(|m| m.strip_prefix("models/").unwrap_or(m))
        .filter(|m| !m.is_empty() && *m != "default");
    let mut args = launch_args(model, permission, dirs);
    let mut settings = json!({"modelProvider": "gemini"});
    if let Some(model_id) = model {
        settings["customModelsConfig"] = json!({
            "customModels": {
                model_id: {
                    "modelId": model_id,
                    "modelName": format!("gemini-api://{model_id}"),
                    "label": model_id,
                    "apiProvider": "API_PROVIDER_GOOGLE_GEMINI"
                }
            }
        });
    }
    args.extend(["--settings".into(), settings.to_string()]);
    args
}

/// Pass the selected thinking level to `agy` via `--effort`. Both Google OAuth
/// and `modelProvider: "gemini"` modes translate `--effort` into Gemini's
/// `thinkingConfig.thinkingLevel`; the model id itself must stay unsuffixed
/// because `--model <base>-<level>` conflicts with `--effort`.
pub(super) fn push_effort_args(args: &mut Vec<String>, thinking_level: Option<&str>) {
    if let Some(level) = thinking_level.map(str::trim).filter(|value| !value.is_empty()) {
        args.extend(["--effort".into(), level.to_string()]);
    }
}

fn readonly_chat_settings(_allow_project_read: bool) -> String {
    let deny = vec![
        "write_file(*)",
        "write_to_file(*)",
        "edit_file(*)",
        "replace_file_content(*)",
        "multi_replace_file_content(*)",
        "notebook_edit(*)",
        "notebook_execution(*)",
        "sed_file(*)",
        "execute_url(*)",
        "download_url(*)",
        "mcp(*)",
        "call_mcp_tool(*)",
        "generate_image(*)",
        "run_workflow(*)",
    ];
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
        "|git(?:\\s+(?:-C\\s+[^;\\s|&><`$()'\"\\r\\n]+|--no-pager|--no-optional-locks))*\\s+(?:grep|status|log|show|diff|ls-files|blame|ls-tree",
        "|rev-parse|describe|reflog|shortlog|whatchanged|ls-remote)",
        "|p4\\s+(?:info|opened|filelog|changes|describe|diff|diff2|annotate|where|fstat)",
    );
    let chain = format!(
        "^(?:{READ_COMMANDS})(\\s+{SAFE_ARGS})?(?:\\s*\\|\\s*(?:{READ_COMMANDS})(\\s+{SAFE_ARGS})?)*$"
    );
    let allow = vec![
        "read_file(*)".to_string(),
        "view_file(*)".to_string(),
        "list_dir(*)".to_string(),
        "find_by_name(*)".to_string(),
        "grep_search(*)".to_string(),
        "codebase_search(*)".to_string(),
        "search_files(*)".to_string(),
        "read_url(*)".to_string(),
        "read_url_content(*)".to_string(),
        "google_search(*)".to_string(),
        "web_search(*)".to_string(),
        "web_fetch(*)".to_string(),
        "search_web(*)".to_string(),
        format!("command(regex:{chain})"),
        format!("unsandboxed(regex:{chain})"),
    ];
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
                    Some("user_input") => {
                        // Stream-json runs one turn per user message in the
                        // same process; each turn may fall back to its own
                        // `result.response` when no text_delta was streamed.
                        self.received_text = false;
                    }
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
                        if let Some(cached) = stats
                            .get("cache_read_tokens")
                            .and_then(Value::as_u64)
                        {
                            stats["cached"] = json!(cached);
                        }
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

fn system_https_proxy(origin: &str) -> Option<String> {
    for key in ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"] {
        if let Ok(value) = std::env::var(key) {
            if !value.trim().is_empty() {
                return Some(value);
            }
        }
    }
    let endpoint = origin.parse().ok()?;
    hyper_util::client::proxy::matcher::Matcher::from_system()
        .intercept(&endpoint)
        .map(|proxy| proxy.uri().to_string())
}

fn google_https_agent(timeout: Duration) -> Result<ureq::Agent, String> {
    let mut builder = ureq::AgentBuilder::new().timeout(timeout);
    if let Some(proxy) = system_https_proxy("https://daily-cloudcode-pa.googleapis.com") {
        builder = builder.proxy(
            ureq::Proxy::new(&proxy).map_err(|err| format!("配置系统代理失败：{err}"))?,
        );
    }
    Ok(builder.build())
}

fn image_user_agent() -> String {
    static VERSION: OnceLock<String> = OnceLock::new();
    let version = VERSION.get_or_init(|| {
        let Some(path) = installed_binary() else {
            return "1.6.1".into();
        };
        let mut cmd = Command::new(path);
        crate::hide_console(&mut cmd);
        cmd.env("AGY_CLI_DISABLE_AUTO_UPDATE", "1");
        cmd.arg("--version");
        crate::command_outcome_with_timeout(cmd, Duration::from_secs(5))
            .ok()
            .and_then(|out| {
                out.text.lines().next().map(|line| line.trim().to_string())
            })
            .filter(|line| {
                !line.is_empty() && line.chars().all(|c| c.is_ascii_digit() || c == '.')
            })
            .unwrap_or_else(|| "1.6.1".into())
    });
    let os_name = if cfg!(windows) {
        "windows"
    } else if cfg!(target_os = "macos") {
        "darwin"
    } else {
        "linux"
    };
    let arch = if cfg!(target_arch = "aarch64") {
        "arm64"
    } else {
        "amd64"
    };
    format!(
        "antigravity/cli/{version} (aidev_client; os_type={os_name}; arch={arch}; cl=1005016104; auth_method=consumer)"
    )
}

fn token_file_candidates() -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Some(home) = crate::storage_paths::user_home_dir() {
        out.push(home.join(".gemini/jetski-standalone-oauth-token"));
        out.push(home.join(".gemini/antigravity-cli/antigravity-oauth-token"));
    }
    out
}

fn windows_account_entry_specs() -> &'static [(&'static str, &'static str, &'static str)] {
    &[
        // agy stores a Generic credential whose Windows target is exactly this string.
        ("gemini:antigravity", "gemini:antigravity", "antigravity"),
        // keyring 2's default Windows target is `{user}.{service}`.
        ("antigravity.gemini:antigravity", "gemini:antigravity", "antigravity"),
    ]
}

fn decode_account_token_blob(blob: &[u8]) -> Option<Value> {
    let parse = |text: &str| serde_json::from_str::<Value>(text.trim_end_matches('\0').trim()).ok();
    if let Ok(text) = std::str::from_utf8(blob) {
        if let Some(value) = parse(text) {
            return Some(value);
        }
    }
    if blob.starts_with(&[0xEF, 0xBB, 0xBF]) {
        if let Ok(text) = std::str::from_utf8(&blob[3..]) {
            if let Some(value) = parse(text) {
                return Some(value);
            }
        }
    }
    if blob.len() >= 2 && blob.len() % 2 == 0 {
        let units: Vec<u16> = blob
            .chunks_exact(2)
            .map(|chunk| u16::from_le_bytes([chunk[0], chunk[1]]))
            .collect();
        if let Ok(text) = String::from_utf16(&units) {
            if let Some(value) = parse(&text) {
                return Some(value);
            }
        }
    }
    None
}

#[cfg(windows)]
fn read_windows_generic_credential_blob(target: &str) -> Result<Option<Vec<u8>>, String> {
    use windows_sys::Win32::Foundation::{GetLastError, ERROR_NOT_FOUND};
    use windows_sys::Win32::Security::Credentials::{CredFree, CredReadW, CRED_TYPE_GENERIC};

    let target_w: Vec<u16> = target.encode_utf16().chain(std::iter::once(0)).collect();
    let mut cred = std::ptr::null_mut();
    let ok = unsafe { CredReadW(target_w.as_ptr(), CRED_TYPE_GENERIC, 0, &mut cred) };
    if ok == 0 {
        let err = unsafe { GetLastError() };
        if err == ERROR_NOT_FOUND {
            return Ok(None);
        }
        return Err(format!("读取 Google 账号凭据失败：Win32 {err}"));
    }
    if cred.is_null() {
        return Err("读取 Google 账号凭据失败：空指针".into());
    }
    let blob = unsafe {
        let size = (*cred).CredentialBlobSize as usize;
        let ptr = (*cred).CredentialBlob;
        let bytes = if ptr.is_null() || size == 0 {
            Vec::new()
        } else {
            std::slice::from_raw_parts(ptr, size).to_vec()
        };
        CredFree(cred.cast());
        bytes
    };
    Ok(Some(blob))
}

fn read_account_token_json() -> Result<Value, String> {
    #[cfg(windows)]
    {
        let mut format_error = None;
        for &(target, service, user) in windows_account_entry_specs() {
            match read_windows_generic_credential_blob(target) {
                Ok(Some(blob)) => {
                    if let Some(value) = decode_account_token_blob(&blob) {
                        return Ok(value);
                    }
                    format_error = Some(format!("Google 账号凭据格式错误（{target}）"));
                }
                Ok(None) => {}
                Err(err) => return Err(err),
            }
            if let Ok(entry) = keyring::Entry::new_with_target(target, service, user) {
                if let Ok(raw) = entry.get_password() {
                    if let Ok(value) = serde_json::from_str(&raw) {
                        return Ok(value);
                    }
                }
            }
        }
        if let Some(err) = format_error {
            for path in token_file_candidates() {
                if let Ok(raw) = std::fs::read_to_string(&path) {
                    if let Ok(value) = serde_json::from_str(&raw) {
                        return Ok(value);
                    }
                }
            }
            return Err(err);
        }
    }
    for path in token_file_candidates() {
        if let Ok(raw) = std::fs::read_to_string(&path) {
            if let Ok(value) = serde_json::from_str(&raw) {
                return Ok(value);
            }
        }
    }
    Err(IMAGE_LOGIN_HINT.into())
}

fn nested_token_map(data: &Value) -> &Value {
    data.get("token").filter(|value| value.is_object()).unwrap_or(data)
}

fn access_token_from(data: &Value) -> String {
    let nested = nested_token_map(data);
    for key in ["access_token", "accessToken", "token"] {
        if let Some(value) = nested.get(key).and_then(Value::as_str).map(str::trim).filter(|v| !v.is_empty()) {
            return value.to_string();
        }
    }
    for key in ["access_token", "accessToken"] {
        if let Some(value) = data.get(key).and_then(Value::as_str).map(str::trim).filter(|v| !v.is_empty()) {
            return value.to_string();
        }
    }
    String::new()
}

fn refresh_token_from(data: &Value) -> String {
    let nested = nested_token_map(data);
    nested
        .get("refresh_token")
        .or_else(|| nested.get("refreshToken"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("")
        .to_string()
}

fn find_agy_oauth(bytes: &[u8]) -> Option<(String, String)> {
    const SUFFIX: &[u8] = b".apps.googleusercontent.com";
    const SECRET_PREFIX: &[u8] = b"GOCSPX-";
    let client_id = bytes.windows(SUFFIX.len()).position(|window| window == SUFFIX).and_then(|end| {
        let mut start = end;
        while start > 0 {
            let byte = bytes[start - 1];
            if byte.is_ascii_digit() || byte.is_ascii_lowercase() || byte == b'-' {
                start -= 1;
            } else {
                break;
            }
        }
        (end > start).then(|| String::from_utf8_lossy(&bytes[start..end + SUFFIX.len()]).into_owned())
    })?;
    let secret = bytes.windows(SECRET_PREFIX.len()).position(|window| window == SECRET_PREFIX).and_then(|start| {
        let body = start + SECRET_PREFIX.len();
        let end = body + 28;
        (end <= bytes.len()
            && bytes[body..end]
                .iter()
                .all(|byte| byte.is_ascii_alphanumeric() || *byte == b'-' || *byte == b'_'))
        .then(|| String::from_utf8_lossy(&bytes[start..end]).into_owned())
    })?;
    Some((client_id, secret))
}

fn agy_oauth_client() -> Result<(String, String), String> {
    static CACHED: OnceLock<Result<(String, String), String>> = OnceLock::new();
    CACHED
        .get_or_init(|| {
            let path = installed_binary().ok_or_else(|| IMAGE_LOGIN_HINT.to_string())?;
            let bytes = std::fs::read(&path).map_err(|err| format!("读取 Antigravity CLI 失败：{err}"))?;
            find_agy_oauth(&bytes).ok_or_else(|| "Antigravity CLI 中没有找到可用的 Google 登录凭据。".into())
        })
        .clone()
}

fn refresh_access_token(data: &Value) -> Result<String, String> {
    let refresh = refresh_token_from(data);
    if refresh.is_empty() {
        return Err(IMAGE_LOGIN_HINT.into());
    }
    let (client_id, client_secret) = agy_oauth_client()?;
    let body = serde_urlencoded_refresh(&client_id, &client_secret, &refresh);
    let agent = google_https_agent(Duration::from_secs(30))?;
    let response = agent
        .post("https://oauth2.googleapis.com/token")
        .set("content-type", "application/x-www-form-urlencoded")
        .send_string(&body);
    let response = match response {
        Ok(response) => response,
        Err(ureq::Error::Status(code, resp)) => {
            let detail = resp.into_string().unwrap_or_default();
            return Err(format!("刷新 Google 账号令牌失败（HTTP {code}）：{detail}"));
        }
        Err(err) => return Err(format!("刷新 Google 账号令牌失败：{err}")),
    };
    let payload: Value = response
        .into_json()
        .map_err(|err| format!("刷新 Google 账号令牌失败：{err}"))?;
    payload
        .get("access_token")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .ok_or_else(|| "刷新 Google 账号令牌失败：响应里没有 access_token。".into())
}

fn serde_urlencoded_refresh(client_id: &str, client_secret: &str, refresh: &str) -> String {
    let mut body = format!(
        "client_id={}&refresh_token={}&grant_type=refresh_token",
        urlencoding_component(client_id),
        urlencoding_component(refresh)
    );
    if !client_secret.is_empty() {
        body.push_str("&client_secret=");
        body.push_str(&urlencoding_component(client_secret));
    }
    body
}

fn urlencoding_component(value: &str) -> String {
    let mut out = String::new();
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(byte as char)
            }
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

fn resolve_access_token(force_refresh: bool) -> Result<String, String> {
    let data = read_account_token_json()?;
    if force_refresh {
        return refresh_access_token(&data);
    }
    let access = access_token_from(&data);
    if !access.is_empty() {
        return Ok(access);
    }
    refresh_access_token(&data)
}

fn validate_image_model(model: &str) -> Result<String, String> {
    let trimmed = model.trim();
    let trimmed = if trimmed.is_empty() {
        IMAGE_DEFAULT_MODEL
    } else {
        trimmed
    };
    if trimmed.len() > 128 {
        return Err("模型名称过长。".into());
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
    {
        return Err("模型名称只能包含字母、数字、点、下划线和短横线。".into());
    }
    Ok(trimmed.to_string())
}

fn image_request_id() -> String {
    let millis = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or(0);
    let mut bytes = [0u8; 16];
    let _ = getrandom::getrandom(&mut bytes);
    format!("image_gen/{millis}/{}/1", hex::encode(bytes))
}

fn image_request_body(model: &str, prompt: &str) -> Value {
    json!({
        "project": IMAGE_PROJECT,
        "requestId": image_request_id(),
        "request": {
            "contents": [{
                "role": "user",
                "parts": [{ "text": prompt }]
            }],
            "generationConfig": {
                "candidateCount": 1,
                "imageConfig": { "aspectRatio": "1:1" }
            }
        },
        "model": model,
        "userAgent": "antigravity",
        "requestType": "image_gen"
    })
}

fn find_inline_image(value: &Value) -> Option<(String, String)> {
    match value {
        Value::Array(items) => items.iter().find_map(find_inline_image),
        Value::Object(map) => {
            for key in ["inlineData", "inline_data"] {
                if let Some(blob) = map.get(key).and_then(Value::as_object) {
                    if let Some(data) = blob.get("data").and_then(Value::as_str).filter(|data| !data.is_empty()) {
                        let mime = blob
                            .get("mimeType")
                            .or_else(|| blob.get("mime_type"))
                            .and_then(Value::as_str)
                            .filter(|mime| !mime.is_empty())
                            .unwrap_or("image/png");
                        return Some((mime.to_string(), data.to_string()));
                    }
                }
            }
            map.values().find_map(find_inline_image)
        }
        _ => None,
    }
}

fn image_data_url(mime: &str, data: &str) -> String {
    if data.starts_with("data:") {
        return data.to_string();
    }
    format!("data:{mime};base64,{data}")
}

fn summarize_google_error(status: u16, payload: &Value) -> String {
    let error = payload.get("error").unwrap_or(payload);
    let message = error
        .get("message")
        .and_then(Value::as_str)
        .unwrap_or("Google 账号生图失败");
    let reason = error
        .get("details")
        .and_then(Value::as_array)
        .and_then(|details| {
            details.iter().find_map(|item| {
                item.get("reason").and_then(Value::as_str)
            })
        })
        .unwrap_or("");
    if reason.is_empty() {
        format!("Google 账号生图返回 HTTP {status}：{message}")
    } else {
        format!("Google 账号生图返回 HTTP {status}：{message}（{reason}）")
    }
}

fn post_account_json(url: &str, body: &Value, access: &str) -> Result<(u16, Value), String> {
    let agent = google_https_agent(IMAGE_REQUEST_TIMEOUT)?;
    let result = agent
        .post(url)
        .set("authorization", &format!("Bearer {access}"))
        .set("content-type", "application/json")
        .set("user-agent", &image_user_agent())
        .send_json(body.clone());
    match result {
        Ok(response) => {
            let status = response.status();
            let payload = response
                .into_json()
                .map_err(|err| format!("Google 账号生图响应不是有效 JSON：{err}"))?;
            Ok((status, payload))
        }
        Err(ureq::Error::Status(code, response)) => {
            let payload = response
                .into_json()
                .unwrap_or_else(|_| json!({ "message": "Google 账号生图失败" }));
            Ok((code, payload))
        }
        Err(err) => Err(format!("Google 账号生图请求失败：{err}")),
    }
}

fn generate_account_image_blocking(model: String, prompt: String) -> Result<String, String> {
    let prompt = prompt.trim();
    if prompt.is_empty() {
        return Err("生图提示词不能为空。".into());
    }
    let model = validate_image_model(&model)?;
    let body = image_request_body(&model, prompt);
    let mut access = resolve_access_token(false)?;
    let mut last_error = String::new();
    for url in IMAGE_HOSTS {
        let (mut status, mut payload) = post_account_json(url, &body, &access)?;
        if status == 401 {
            access = resolve_access_token(true)?;
            (status, payload) = post_account_json(url, &body, &access)?;
        }
        if status == 200 && payload.get("error").is_none() {
            let (mime, data) = find_inline_image(&payload)
                .ok_or_else(|| "Google 账号生图成功，但响应里没有图片。".to_string())?;
            return Ok(image_data_url(&mime, &data));
        }
        last_error = summarize_google_error(status, &payload);
        if matches!(status, 400 | 403 | 429) {
            break;
        }
    }
    if last_error.is_empty() {
        Err(IMAGE_LOGIN_HINT.into())
    } else {
        Err(last_error)
    }
}

#[tauri::command]
pub(crate) async fn generate_gemini_account_image(
    model: String,
    prompt: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || generate_account_image_blocking(model, prompt))
        .await
        .map_err(|err| format!("Google 账号生图任务失败：{err}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_inline_image_from_cloud_code_wrapper() {
        let payload = json!({
            "metadata": {"foo": 1},
            "response": {
                "candidates": [{
                    "content": {
                        "parts": [
                            {"text": "here"},
                            {"inlineData": {"mimeType": "image/jpeg", "data": "abcd"}}
                        ]
                    }
                }]
            },
            "traceId": "t"
        });
        assert_eq!(
            find_inline_image(&payload),
            Some(("image/jpeg".into(), "abcd".into()))
        );
    }

    #[test]
    fn scans_oauth_client_from_agy_like_bytes() {
        let bytes = b"xxxx30060185654-mu1nfoqpkum2abcd.apps.googleusercontent.comyyyyGOCSPX-abcdefghijklmnopqrstuvwxyz12zzzz";
        let (id, secret) = find_agy_oauth(bytes).unwrap();
        assert!(id.ends_with(".apps.googleusercontent.com"));
        assert!(secret.starts_with("GOCSPX-"));
        assert_eq!(secret.len(), 7 + 28);
    }

    #[test]
    fn account_image_body_uses_image_gen_envelope() {
        let body = image_request_body("gemini-3.1-flash-image", "a red cube");
        assert_eq!(body["project"], IMAGE_PROJECT);
        assert_eq!(body["model"], "gemini-3.1-flash-image");
        assert_eq!(body["requestType"], "image_gen");
        assert_eq!(body["userAgent"], "antigravity");
        assert_eq!(
            body["request"]["generationConfig"]["imageConfig"]["aspectRatio"],
            "1:1"
        );
    }

    #[test]
    fn windows_account_entries_prefer_agy_credman_target() {
        let specs = windows_account_entry_specs();
        assert_eq!(specs[0], ("gemini:antigravity", "gemini:antigravity", "antigravity"));
        assert_eq!(
            specs[1],
            (
                "antigravity.gemini:antigravity",
                "gemini:antigravity",
                "antigravity"
            )
        );
    }

    #[test]
    fn decodes_utf8_and_utf16_credential_blobs() {
        let json = r#"{"token":{"access_token":"abc"}}"#;
        assert_eq!(
            decode_account_token_blob(json.as_bytes()).unwrap()["token"]["access_token"],
            "abc"
        );
        let utf16: Vec<u8> = json.encode_utf16().flat_map(u16::to_le_bytes).collect();
        assert_eq!(
            decode_account_token_blob(&utf16).unwrap()["token"]["access_token"],
            "abc"
        );
    }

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

    #[test]
    fn agy_launch_disables_background_auto_update() {
        use std::ffi::OsStr;

        let mut account_cmd = Command::new("agy");
        configure(&mut account_cmd, &HashMap::new()).unwrap();
        assert!(account_cmd.get_envs().any(|(key, value)| {
            key == OsStr::new("AGY_CLI_DISABLE_AUTO_UPDATE")
                && value == Some(OsStr::new("1"))
        }));

        let mut api_cmd = Command::new("agy");
        configure_api(&mut api_cmd, &HashMap::new()).unwrap();
        assert!(api_cmd.get_envs().any(|(key, value)| {
            key == OsStr::new("AGY_CLI_DISABLE_AUTO_UPDATE")
                && value == Some(OsStr::new("1"))
        }));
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
            "[Ss]ort-[Oo]bject", "git", "rev-parse", "filelog", "diff2", "annotate",
        ] {
            assert!(chain.contains(command), "{command}");
        }
        // 可写/可执行的命令不得进入白名单（p4 print -o 可写本地文件，也排除）。
        for banned in ["sed", "awk", "tee", "tar", "cmd", "powershell", "print"] {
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
        for blocked in [
            "command(*)", "read_file(*)", "read_url(*)", "google_search(*)",
        ] {
            assert!(!deny.iter().any(|v| v == blocked), "{blocked}");
        }
        for blocked in [
            "write_file(*)", "write_to_file(*)", "replace_file_content(*)",
            "multi_replace_file_content(*)", "notebook_edit(*)", "download_url(*)",
            "execute_url(*)", "mcp(*)", "sed_file(*)", "notebook_execution(*)", "call_mcp_tool(*)",
        ] {
            assert!(deny.iter().any(|v| v == blocked), "{blocked}");
        }
        for granted in ["read_file(*)", "read_url(*)", "read_url_content(*)", "search_web(*)", "google_search(*)", "list_dir(*)"] {
            assert!(allow.iter().any(|v| v == granted), "{granted}");
        }
        assert!(allow.iter().any(|v| v.as_str().is_some_and(|s| s.starts_with("command(regex:"))));
        assert!(deny.iter().any(|v| v == "edit_file(*)"));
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

    #[test]
    fn api_launch_args_sets_gemini_provider_and_strips_models_prefix() {
        let args = api_launch_args(
            Some("models/gemini-4-neon"),
            Some("full"),
            &["E:\\UltraGameStudio".into()],
        );
        let model_idx = args.iter().position(|arg| arg == "--model").unwrap();
        assert_eq!(args[model_idx + 1], "gemini-4-neon");
        assert!(args.iter().any(|arg| arg == "--dangerously-skip-permissions"));
        assert!(args.iter().any(|arg| arg == "--add-dir"));
        let settings_idx = args.iter().position(|arg| arg == "--settings").unwrap();
        let settings: Value = serde_json::from_str(&args[settings_idx + 1]).unwrap();
        assert_eq!(settings["modelProvider"], "gemini");
        let entry = &settings["customModelsConfig"]["customModels"]["gemini-4-neon"];
        assert_eq!(entry["modelId"], "gemini-4-neon");
        assert_eq!(entry["modelName"], "gemini-api://gemini-4-neon");
        assert_eq!(entry["label"], "gemini-4-neon");
        assert_eq!(entry["apiProvider"], "API_PROVIDER_GOOGLE_GEMINI");

        let custom = api_launch_args(Some("gemini-helium"), Some("full"), &[]);
        let settings_idx = custom.iter().position(|arg| arg == "--settings").unwrap();
        let settings: Value = serde_json::from_str(&custom[settings_idx + 1]).unwrap();
        let entry = &settings["customModelsConfig"]["customModels"]["gemini-helium"];
        assert_eq!(entry["modelId"], "gemini-helium");
        assert_eq!(entry["modelName"], "gemini-api://gemini-helium");

        let default_args = api_launch_args(Some("default"), Some("full"), &[]);
        assert!(!default_args.iter().any(|arg| arg == "--model"));
        let settings_idx = default_args.iter().position(|arg| arg == "--settings").unwrap();
        let settings: Value = serde_json::from_str(&default_args[settings_idx + 1]).unwrap();
        assert!(settings.get("customModelsConfig").is_none());
    }

    #[test]
    fn push_effort_args_appends_effort_flag_without_touching_model() {
        let mut args = api_launch_args(Some("gemini-4-neon"), Some("full"), &[]);
        push_effort_args(&mut args, Some(" xhigh "));
        let model_idx = args.iter().position(|arg| arg == "--model").unwrap();
        assert_eq!(args[model_idx + 1], "gemini-4-neon");
        assert_eq!(args[args.len() - 2..], ["--effort".to_string(), "xhigh".to_string()]);

        let before = args.clone();
        push_effort_args(&mut args, None);
        push_effort_args(&mut args, Some("   "));
        assert_eq!(args, before);
    }

    #[test]
    fn stream_resets_text_fallback_for_next_turn_in_same_process() {
        let mut stream = Stream::default();
        let first = stream.events(json!({
            "event": "step_update",
            "step_update": { "step_type": "agent_response", "step_index": 1, "text_delta": "first answer" }
        }));
        assert_eq!(
            first[0].as_ref().and_then(|v| v["content"].as_str()),
            Some("first answer")
        );
        let _ = stream.events(json!({
            "event": "result",
            "result": { "status": "SUCCESS", "response": "first answer" }
        }));

        // Turn 2 starts in the same process with a user_input step, then emits
        // only `result.response` (no streamed text_delta).
        let _ = stream.events(json!({
            "event": "step_update",
            "step_update": { "step_type": "user_input", "step_index": 6 }
        }));
        let second = stream.events(json!({
            "event": "result",
            "result": { "status": "SUCCESS", "response": "second answer" }
        }));
        assert_eq!(
            second[0].as_ref().and_then(|v| v["content"].as_str()),
            Some("second answer")
        );
        assert_eq!(
            second[1].as_ref().and_then(|v| v["type"].as_str()),
            Some("result")
        );
    }

    #[test]
    fn is_loopback_url_detects_local_proxy_addresses() {
        assert!(is_loopback_url("http://127.0.0.1:12345"));
        assert!(is_loopback_url("http://localhost:8080/v1beta"));
        assert!(is_loopback_url("http://[::1]:9000"));
        assert!(!is_loopback_url("https://ai-gateway.kurogames.com"));
        assert!(!is_loopback_url("https://generativelanguage.googleapis.com"));
    }
}
