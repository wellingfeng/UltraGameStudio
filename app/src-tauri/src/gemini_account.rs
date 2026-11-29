use serde_json::{json, Value};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

const SETUP_DOCS: &str = "https://antigravity.google/docs/getting-started?tab=cli";
const NEED_CLI: &str = "请在 Gemini 渠道点「登录 Google 账号」，安装 Google Antigravity CLI。";
const LOGIN_HINT: &str = "请在 Gemini 渠道点「登录 Google 账号」，完成登录后重试。";

fn installed_binary() -> Option<PathBuf> {
    // The official installer may have run after UGS captured its process PATH.
    #[cfg(windows)]
    let default_path =
        std::env::var_os("LOCALAPPDATA").map(|root| PathBuf::from(root).join("agy/bin/agy.exe"));
    #[cfg(not(windows))]
    let default_path =
        crate::storage_paths::user_home_dir().map(|home| home.join(".local/bin/agy"));

    default_path
        .filter(|path| path.is_file())
        .or_else(|| crate::cli_runtime::resolve_command_path("agy"))
}

pub(super) fn binary() -> Result<PathBuf, String> {
    installed_binary().ok_or_else(|| NEED_CLI.into())
}

pub(super) fn configure(cmd: &mut Command, env: &std::collections::HashMap<String, String>) {
    cmd.env_remove("GEMINI_API_KEY")
        .env_remove("GOOGLE_API_KEY")
        .env_remove("GOOGLE_GEMINI_BASE_URL")
        .env_remove("GOOGLE_GENAI_USE_VERTEXAI");
    crate::configure_cli_https_proxy(cmd, env, "https://cloudcode-pa.googleapis.com");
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
pub(crate) async fn open_gemini_account_login() -> Result<bool, String> {
    crate::native_background::run_bounded(
        crate::native_background::control_lane(),
        Duration::from_secs(8),
        || {
            let Some(binary) = installed_binary() else {
                crate::open_external_blocking(SETUP_DOCS.into())?;
                return Ok(false);
            };
            let mut cmd = login_command(&binary)?;
            configure(&mut cmd, &Default::default());
            if let Some(home) = crate::storage_paths::user_home_dir() {
                cmd.current_dir(home);
            }
            let mut child = cmd
                .spawn()
                .map_err(|err| format!("打开 Google 登录失败：{err}"))?;
            std::thread::spawn(move || {
                let _ = child.wait();
            });
            Ok(true)
        },
    )
    .await
}

fn model_ids(output: &str) -> Vec<String> {
    output
        .lines()
        .filter_map(|line| {
            let (id, _) = line.split_once('\t')?;
            (!id.is_empty()
                && id
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"-._/".contains(&c)))
            .then(|| id.to_owned())
        })
        .collect()
}

#[tauri::command]
pub(crate) async fn list_gemini_account_models() -> Result<Vec<String>, String> {
    crate::native_background::run_bounded(
        crate::native_background::probe_lane(),
        Duration::from_secs(35),
        || {
            let mut cmd = Command::new(binary()?);
            cmd.arg("models");
            configure(&mut cmd, &Default::default());
            let outcome = crate::command_outcome_with_timeout(cmd, Duration::from_secs(30))?;
            if !outcome.success {
                return Err(format!(
                    "{LOGIN_HINT} {}",
                    crate::summarize_command_failure(&outcome)
                ));
            }
            let models = model_ids(&outcome.text);
            if models.is_empty() {
                return Err(format!("没有获取到账号模型。{LOGIN_HINT}"));
            }
            Ok(models)
        },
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
            Some("init") => events[0] = Some(json!({"type":"init","model":event["model"]})),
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
                    if !self.received_text {
                        if let Some(text) =
                            result["response"].as_str().filter(|text| !text.is_empty())
                        {
                            events[0] =
                                Some(json!({"type":"message","role":"assistant","content":text}));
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

    #[test]
    fn account_models_and_default_launch() {
        assert_eq!(
            model_ids("gemini-4-hydrogen-medium\tHydrogen\nI1128 native log\n"),
            ["gemini-4-hydrogen-medium"]
        );
        assert!(!launch_args(Some("default"), Some("readonly"), &[])
            .iter()
            .any(|arg| arg == "--model"));
        assert!(
            launch_args(Some("gemini-4-hydrogen-medium"), Some("readonly"), &[])
                .ends_with(&["--mode".into(), "plan".into()])
        );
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
}
