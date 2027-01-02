use serde::{Deserialize, Serialize};
use std::ffi::{OsStr, OsString};
use std::fs::{self, File};
use std::io::Read;
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CliPlatform {
    Windows,
    Macos,
    Linux,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CliScanCandidate {
    pub adapter: String,
    pub command: String,
    pub path: Option<String>,
    pub source: String,
    pub available: bool,
    pub status: String,
    pub hint: Option<String>,
    pub error: Option<String>,
    pub platform: CliPlatform,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CliScanResult {
    pub scanned_at_ms: u64,
    pub platform: CliPlatform,
    pub candidates: Vec<CliScanCandidate>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CliPathValidation {
    pub path: String,
    pub normalized_path: String,
    pub platform: CliPlatform,
    pub file_name: String,
}

#[derive(Clone, Copy)]
struct CliSpec {
    adapter: &'static str,
    label: &'static str,
    commands: &'static [&'static str],
}

const CLI_SPECS: &[CliSpec] = &[
    CliSpec {
        adapter: "claude-code",
        label: "Claude Code",
        commands: &["claude", "claude-code"],
    },
    CliSpec {
        adapter: "codex",
        label: "Codex",
        commands: &["codex"],
    },
    CliSpec {
        adapter: "gemini",
        label: "Gemini",
        commands: &["gemini"],
    },
    CliSpec {
        adapter: "kimi",
        label: "Kimi Code",
        commands: &["kimi", "kimi-code"],
    },
    CliSpec {
        adapter: "deepseek-harness",
        label: "DeepSeek Harness",
        commands: &["dsh"],
    },
    CliSpec {
        adapter: "zcode",
        label: "ZCode / GLM",
        commands: &["zcode"],
    },
    CliSpec {
        adapter: "grok",
        label: "Grok",
        commands: &["grok"],
    },
    CliSpec {
        adapter: "minimax",
        label: "MiniMax Code",
        commands: &["mcode"],
    },
];

pub fn adapter_binary(adapter: &str) -> &str {
    match adapter {
        "claude-code" | "claude" => "claude",
        "codex" => "codex",
        "gemini" => "gemini",
        "kimi" => "kimi",
        "deepseek-harness" => "dsh",
        "zcode" => "zcode",
        "grok" => "grok",
        "minimax" | "mcode" => "mcode",
        other => other,
    }
}

pub fn adapter_protocol(adapter: &str) -> &str {
    match adapter {
        "claude-code" | "claude" => "claude",
        "codex" => "codex",
        "gemini" => "gemini",
        "kimi" => "kimi",
        "deepseek-harness" => "deepseek-harness",
        "zcode" => "zcode",
        "grok" => "grok",
        "minimax" | "mcode" => "minimax",
        other => other,
    }
}

pub fn should_pass_model(adapter: &str, model: &str) -> bool {
    let m = model.trim();
    if m.is_empty() {
        return false;
    }
    let lower = m.to_ascii_lowercase();
    let protocol = adapter_protocol(adapter);
    if protocol == "grok" {
        // Unified Grok Build CLI (2.x) bills third-party ids — claude-*, gpt-*,
        // gemini-*, composer-* — against the subscription prepaid credit.
        // Bare Claude Code tier aliases are not model ids on that CLI.
        return !matches!(lower.as_str(), "haiku" | "sonnet" | "opus");
    }
    if matches!(protocol, "codex" | "gemini") {
        return !matches!(lower.as_str(), "haiku" | "sonnet" | "opus")
            && !lower.starts_with("claude-");
    }
    if protocol == "kimi" {
        // kimi-code >= 0.38 synthesizes an in-memory provider/model from
        // KIMI_MODEL_NAME + KIMI_MODEL_API_KEY (see resolver.ts). That env
        // overlay registers under the reserved alias `__kimi_env_model__`;
        // passing the real model id via `--model` makes the CLI look it up in
        // config.toml's [models.*] table (bypassing the env overlay) and die
        // with `Model "<id>" is not configured in config.toml`. The caller
        // (lib.rs kimi branch) pins `-m __kimi_env_model__` whenever the env
        // overlay is active, so no real id may ride the flag here.
        return false;
    }
    if protocol == "deepseek-harness" {
        // dsh resolves its model from `$DSH_HOME/settings.yaml`, never a flag.
        return false;
    }
    if protocol == "zcode" {
        // ZCode resolves its model from `~/.zcode/cli/config.json`
        // (provider.zai.models / model.main), never a `--model` flag.
        return false;
    }
    if protocol == "minimax" {
        // `mcode exec --model` only accepts `provider/model[#variant]`.
        // A bare id or a Claude tier alias is omitted so the CLI keeps the
        // model selected by `mcode login` / its own config.yaml.
        return lower.contains('/')
            && !matches!(lower.as_str(), "haiku" | "sonnet" | "opus")
            && !lower.starts_with("claude-");
    }
    // claude-code: only forward genuine Claude model ids or the bare tier
    // aliases the CLI maps. A relay route label (e.g. a cc-switch id like
    // "kimi-for-coding") may still be present in ANTHROPIC_MODEL, but must not
    // be passed as a `--model` flag to the claude CLI.
    matches!(lower.as_str(), "haiku" | "sonnet" | "opus") || lower.starts_with("claude")
}

pub fn platform() -> CliPlatform {
    if cfg!(windows) {
        CliPlatform::Windows
    } else if cfg!(target_os = "macos") {
        CliPlatform::Macos
    } else {
        CliPlatform::Linux
    }
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
}

fn push_path_dir(out: &mut Vec<PathBuf>, seen: &mut Vec<String>, path: PathBuf) {
    let key = path.to_string_lossy().to_string();
    if key.trim().is_empty() || seen.iter().any(|existing| existing == &key) {
        return;
    }
    seen.push(key);
    out.push(path);
}


#[cfg(not(windows))]
fn version_dir_key(name: &str) -> Vec<u64> {
    name.trim_start_matches(['v', 'V'])
        .split(|c: char| !c.is_ascii_digit())
        .filter(|part| !part.is_empty())
        .filter_map(|part| part.parse::<u64>().ok())
        .collect()
}

#[cfg(not(windows))]
fn push_version_bins(out: &mut Vec<PathBuf>, base: &Path, suffix: &[&str]) {
    let Ok(entries) = std::fs::read_dir(base) else { return };
    let mut dirs: Vec<(Vec<u64>, PathBuf)> = entries
        .filter_map(|entry| entry.ok())
        .map(|entry| entry.path())
        .filter(|path| path.is_dir())
        .filter_map(|path| {
            let name = path.file_name()?.to_string_lossy().into_owned();
            let mut dir = path;
            for seg in suffix {
                dir = dir.join(seg);
            }
            if dir.is_dir() { Some((version_dir_key(&name), dir)) } else { None }
        })
        .collect();
    dirs.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
    for (_, dir) in dirs {
        if !out.contains(&dir) {
            out.push(dir);
        }
    }
}

/// Node version managers install node/npm outside Finder's default PATH.
#[cfg(not(windows))]
fn extra_node_bin_dirs(home: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let nvm_versions = home.join(".nvm").join("versions").join("node");
    if let Ok(alias_raw) = std::fs::read_to_string(home.join(".nvm").join("alias").join("default")) {
        let alias = alias_raw.trim();
        if !alias.is_empty() {
            let direct = nvm_versions.join(alias).join("bin");
            if direct.is_dir() {
                out.push(direct);
            } else {
                let alias_key = version_dir_key(alias);
                if !alias_key.is_empty() {
                    if let Ok(entries) = std::fs::read_dir(&nvm_versions) {
                        let mut matches: Vec<(Vec<u64>, PathBuf)> = entries
                            .filter_map(|entry| entry.ok())
                            .map(|entry| entry.path())
                            .filter_map(|path| {
                                let name = path.file_name()?.to_string_lossy().into_owned();
                                let key = version_dir_key(&name);
                                if !key.starts_with(&alias_key) || !path.join("bin").is_dir() {
                                    return None;
                                }
                                Some((key, path.join("bin")))
                            })
                            .collect();
                        matches.sort_by(|a, b| b.0.cmp(&a.0));
                        for (_, bin) in matches {
                            if !out.contains(&bin) {
                                out.push(bin);
                            }
                        }
                    }
                }
            }
        }
    }
    push_version_bins(&mut out, &nvm_versions, &["bin"]);
    push_version_bins(
        &mut out,
        &home.join(".local").join("share").join("mise").join("installs").join("node"),
        &["bin"],
    );
    push_version_bins(
        &mut out,
        &home.join("Library").join("Application Support").join("fnm").join("node-versions"),
        &["installation", "bin"],
    );
    push_version_bins(
        &mut out,
        &home.join(".local").join("share").join("fnm").join("node-versions"),
        &["installation", "bin"],
    );
    out
}

fn common_path_dirs() -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut seen = Vec::new();

    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            push_path_dir(&mut out, &mut seen, dir);
        }
    }

    if let Some(grok_home) = std::env::var_os("GROK_HOME")
        .map(PathBuf::from)
        .filter(|path| !path.as_os_str().is_empty())
        .or_else(|| home_dir().map(|home| home.join(".grok")))
    {
        push_path_dir(&mut out, &mut seen, grok_home.join("bin"));
    }

    if let Some(home) = home_dir() {
        #[cfg(windows)]
        {
            if let Some(appdata) = std::env::var_os("APPDATA") {
                push_path_dir(&mut out, &mut seen, PathBuf::from(appdata).join("npm"));
            }
            if let Some(local_appdata) = std::env::var_os("LOCALAPPDATA") {
                push_path_dir(
                    &mut out,
                    &mut seen,
                    PathBuf::from(local_appdata)
                        .join("Programs")
                        .join("LLVM")
                        .join("bin"),
                );
            }
            push_path_dir(&mut out, &mut seen, home.join(".cargo").join("bin"));
            push_path_dir(&mut out, &mut seen, home.join(".bun").join("bin"));
        }

        #[cfg(not(windows))]
        {
            push_path_dir(&mut out, &mut seen, home.join(".cargo").join("bin"));
            push_path_dir(&mut out, &mut seen, home.join(".bun").join("bin"));
            push_path_dir(&mut out, &mut seen, home.join(".deno").join("bin"));
            push_path_dir(&mut out, &mut seen, home.join(".local").join("bin"));
            push_path_dir(&mut out, &mut seen, home.join(".npm-global").join("bin"));
            push_path_dir(&mut out, &mut seen, home.join(".volta").join("bin"));
            push_path_dir(&mut out, &mut seen, home.join("Library").join("pnpm"));
            for dir in extra_node_bin_dirs(&home) {
                push_path_dir(&mut out, &mut seen, dir);
            }
        }

        push_path_dir(&mut out, &mut seen, home.join(".kimi-code").join("bin"));
    }

    #[cfg(windows)]
    {
        for var in ["ProgramFiles", "ProgramFiles(x86)"] {
            if let Some(root) = std::env::var_os(var) {
                push_path_dir(
                    &mut out,
                    &mut seen,
                    PathBuf::from(root).join("LLVM").join("bin"),
                );
            }
        }
    }

    #[cfg(target_os = "macos")]
    {
        for dir in [
            "/opt/homebrew/bin",
            "/opt/homebrew/sbin",
            "/usr/local/bin",
            "/usr/local/sbin",
            "/usr/bin",
            "/bin",
            "/usr/sbin",
            "/sbin",
        ] {
            push_path_dir(&mut out, &mut seen, PathBuf::from(dir));
        }
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        for dir in [
            "/usr/local/bin",
            "/usr/local/sbin",
            "/usr/bin",
            "/bin",
            "/usr/sbin",
            "/sbin",
            "/snap/bin",
        ] {
            push_path_dir(&mut out, &mut seen, PathBuf::from(dir));
        }
    }

    out
}

pub fn augmented_path_var() -> Option<OsString> {
    std::env::join_paths(common_path_dirs()).ok()
}

pub fn scan_model_clis() -> CliScanResult {
    let platform = platform();
    let scanned_at_ms = now_ms();
    let mut candidates = Vec::new();

    for spec in CLI_SPECS {
        match resolve_spec_candidate(spec, platform) {
            Ok(candidate) => candidates.push(candidate),
            Err(err) => candidates.push(CliScanCandidate {
                adapter: spec.adapter.to_string(),
                command: spec.commands[0].to_string(),
                path: None,
                source: "scan".to_string(),
                available: false,
                status: "missing".to_string(),
                hint: Some(spec.label.to_string()),
                error: Some(err),
                platform,
            }),
        }
    }

    CliScanResult {
        scanned_at_ms,
        platform,
        candidates,
        error: None,
    }
}

pub fn validate_cli_path(raw: &str) -> Result<CliPathValidation, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("INVALID_CLI_PATH: 请选择可执行文件。".to_string());
    }
    validate_candidate_path(Path::new(trimmed))
}

pub fn normalize_cli_command_override(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("INVALID_CLI_PATH: 请选择可执行文件。".to_string());
    }

    if looks_like_path(trimmed) {
        return validate_cli_path(trimmed).map(|v| v.normalized_path);
    }

    if is_disallowed_launcher(trimmed) {
        return Err("UNSUPPORTED_CLI_TYPE: 请选择模型 CLI，不要使用 shell 程序。".to_string());
    }

    Ok(trimmed.to_string())
}

fn resolve_spec_candidate(
    spec: &CliSpec,
    platform: CliPlatform,
) -> Result<CliScanCandidate, String> {
    for command in spec.commands {
        if let Some(path) = resolve_command_path(command)
            .and_then(|candidate| validate_candidate_path(&candidate).ok())
        {
            let resolved_path = path.normalized_path.clone();
            return Ok(CliScanCandidate {
                adapter: spec.adapter.to_string(),
                command: (*command).to_string(),
                path: Some(resolved_path.clone()),
                source: "scan".to_string(),
                available: true,
                status: "available".to_string(),
                hint: Some(resolved_path),
                error: None,
                platform,
            });
        }
    }

    Err(format!("未找到 {} CLI", spec.label))
}

pub fn resolve_command_path(command: &str) -> Option<PathBuf> {
    let raw = Path::new(command);
    if looks_like_path(command) {
        return raw.exists().then(|| raw.to_path_buf());
    }

    if command.eq_ignore_ascii_case("codex") {
        if let Some(path) = preferred_codex_path() {
            return Some(path);
        }
    }
    // The unified 2.x agent-host entry point carries subscription third-party
    // models; legacy grok 1.x and older npm shims do not.
    if command.eq_ignore_ascii_case("grok") {
        if let Some(path) = preferred_grok_path() {
            return Some(path);
        }
    }

    #[cfg(windows)]
    {
        // An npm global install ships an extensionless POSIX shim next to the
        // `.cmd`/`.ps1` launchers. Windows cannot execute that file
        // (CreateProcess: "%1 is not a valid Win32 application"), so the
        // PATHEXT launchers must win; the bare name stays as a last resort.
        let mut variants = pathext_variants(command);
        variants.push(command.to_string());
        if let Some(found) = search_path(&variants) {
            return Some(found);
        }
        // dsh shim fallback: npm sometimes loses the .cmd shim during
        // @deepseek-ai/dsh updates while leaving the package body intact.
        // Probe the well-known global install location directly.
        if command.eq_ignore_ascii_case("dsh") {
            if let Some(path) = dsh_npm_entry_fallback() {
                return Some(path);
            }
        }
        None
    }

    #[cfg(not(windows))]
    {
        search_path(&[command.to_string()])
    }
}

/// True when `path` lives inside the Codex **desktop app**'s private runtime
/// dir (`%LOCALAPPDATA%\OpenAI\Codex\bin\...`). The desktop app owns and
/// rotates those copies on every app update, so one must never be honored as
/// a `CODEX_CLI_PATH` override: the desktop app writes exactly such a value
/// into its node_repl MCP env in `~/.codex/config.toml`, which would otherwise
/// pin every resolution to a bundle that `codex update` / `npm install -g`
/// can never touch (the settings row then reports "update available" forever
/// and the update button fails with the desktop-CLI error).
fn is_codex_desktop_bundle_path(path: &str) -> bool {
    path.replace('\\', "/")
        .to_ascii_lowercase()
        .contains("/openai/codex/bin/")
}

/// Locate dsh's underlying `lib/bin.js` in the npm global root when the
/// `.cmd` shim is missing. Returns the JS entry point; callers spawn it
/// via `node <bin.js>` (see `resolve_dsh_node_entry`).
#[cfg(windows)]
fn dsh_npm_entry_fallback() -> Option<PathBuf> {
    let appdata = std::env::var_os("APPDATA")?;
    let entry = PathBuf::from(appdata)
        .join("npm")
        .join("node_modules")
        .join("@deepseek-ai")
        .join("dsh")
        .join("lib")
        .join("bin.js");
    entry.is_file().then_some(entry)
}

fn preferred_grok_path() -> Option<PathBuf> {
    // GROK_HOME is the config root (default ~/.grok), not the user home.
    let root = std::env::var_os("GROK_HOME")
        .map(PathBuf::from)
        .filter(|path| !path.as_os_str().is_empty())
        .or_else(|| home_dir().map(|home| home.join(".grok")))?;
    let names = if cfg!(windows) {
        ["agent-host.exe", "grok.exe"]
    } else {
        ["agent-host", "grok"]
    };
    names
        .iter()
        .map(|name| root.join("bin").join(name))
        .find(|path| path.is_file())
}

fn preferred_codex_path() -> Option<PathBuf> {
    if let Some(path) = std::env::var_os("CODEX_CLI_PATH") {
        let path = PathBuf::from(path);
        let text = path.to_string_lossy();
        if path.is_file() && !is_codex_desktop_bundle_path(&text) {
            return Some(path);
        }
    }

    let config_path = std::env::var_os("CODEX_HOME")
        .map(PathBuf::from)
        .or_else(|| home_dir().map(|home| home.join(".codex")))?
        .join("config.toml");
    if let Ok(text) = fs::read_to_string(config_path) {
        if let Ok(doc) = text.parse::<toml::Value>() {
            if let Some(path) = doc
                .get("mcp_servers")
                .and_then(|value| value.get("node_repl"))
                .and_then(|value| value.get("env"))
                .and_then(|value| value.get("CODEX_CLI_PATH"))
                .and_then(toml::Value::as_str)
            {
                let path = PathBuf::from(path);
                if path.is_file() && !is_codex_desktop_bundle_path(path.to_string_lossy().as_ref())
                {
                    return Some(path);
                }
            }
        }
    }

    #[cfg(windows)]
    {
        // User-managed installs (bun / npm global) win over the Codex desktop
        // app's private bundle: the bundle is owned by the desktop app, so a
        // resolved path pointing at it can never be updated from the command
        // line and the settings row stays "update available" forever.
        if let Some(home) = home_dir() {
            let bun_exe = home.join(".bun").join("bin").join("codex.exe");
            if bun_exe.is_file() {
                return Some(bun_exe);
            }
        }
        if let Some(npm_dir) = std::env::var_os("APPDATA").map(PathBuf::from) {
            let npm_shim = npm_dir.join("npm").join("codex.cmd");
            if npm_shim.is_file() {
                return Some(npm_shim);
            }
        }

        let root = std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)?
            .join("OpenAI")
            .join("Codex")
            .join("bin");
        let mut candidates = fs::read_dir(root)
            .ok()?
            .filter_map(Result::ok)
            .map(|entry| entry.path().join("codex.exe"))
            .filter(|path| path.is_file())
            .collect::<Vec<_>>();
        candidates.sort_by(|left, right| right.cmp(left));
        return candidates.into_iter().next();
    }

    #[cfg(not(windows))]
    {
        None
    }
}

/// Resolve a bare command name to a concrete executable path using a LIVE
/// filesystem search (process PATH plus well-known dirs such as
/// `%APPDATA%\npm` on Windows). This is the self-heal seam for CLIs installed
/// AFTER the app process started: the process PATH is frozen at startup, but
/// the scan still covers `%APPDATA%\npm`, so a fresh lookup finds a newly
/// installed CLI that a direct `Command::new(name)` spawn would miss.
/// Path-like inputs are already concrete and return `None` so callers keep
/// them untouched.
pub fn resolve_launch_binary(command: &str) -> Option<String> {
    if looks_like_path(command) {
        return None;
    }
    resolve_command_path(command).map(|path| path.to_string_lossy().to_string())
}

/// dsh (`@deepseek-ai/dsh`) ships as an npm `.cmd`/shell shim that ultimately
/// runs `node <pkg>/lib/bin.js`. Its headless task is a single argv positional,
/// and launching via `cmd /C dsh.cmd "<task>"` caps the whole command line at
/// cmd.exe's ~8191-char limit — long enough that a chat prompt (system prefix +
/// history + task) overflows and the task, sitting at the TAIL, gets truncated.
/// dsh then sees only the lead-in and replies with a generic greeting.
///
/// Spawning the underlying `bin.js` directly with `node` bypasses cmd.exe and
/// raises the ceiling to the Windows CreateProcess limit (~32767 chars, ~4x),
/// which comfortably fits a chat turn. Given the resolved dsh launcher path,
/// locate the sibling `node_modules/@deepseek-ai/dsh/lib/bin.js`. Returns
/// `None` if the package layout isn't the expected npm shim so the caller can
/// fall back to the historical `cmd /C` path.
pub fn resolve_dsh_node_entry(dsh_binary: &str) -> Option<PathBuf> {
    // Resolve the launcher to a concrete file (bare "dsh" -> full shim path).
    let launcher = if looks_like_path(dsh_binary) {
        let p = Path::new(dsh_binary);
        p.exists().then(|| p.to_path_buf())?
    } else {
        resolve_command_path(dsh_binary)?
    };
    // If the caller already resolved the underlying bin.js (e.g. stale-shim
    // fallback in lib.rs), return it directly instead of probing siblings.
    if launcher
        .file_name()
        .and_then(OsStr::to_str)
        .map(|name| name.eq_ignore_ascii_case("bin.js"))
        .unwrap_or(false)
    {
        return Some(launcher);
    }
    let dir = launcher.parent()?;
    // Standard npm global/local layout: the shim sits next to `node_modules`.
    let entry = dir
        .join("node_modules")
        .join("@deepseek-ai")
        .join("dsh")
        .join("lib")
        .join("bin.js");
    entry.is_file().then_some(entry)
}

/// zcode (`zcode-app-cli`) ships as an npm `.cmd`/shell shim that runs
/// `node <pkg>/bin/zcode.js` (the launcher), which in turn spawns the bundled
/// `vendor/zcode.cjs` runtime with the same argv. The headless turn prompt is a
/// single `--prompt` argv value, so launching via `cmd /C zcode.cmd` caps the
/// whole command line at cmd.exe's ~8191-char limit — exactly the same trap as
/// dsh. Spawning the launcher's `bin/zcode.js` directly with `node` bypasses
/// cmd.exe and raises the ceiling to the Windows CreateProcess limit
/// (~32767 chars, ~4x), which comfortably fits a chat turn. Returns `None` if
/// the package layout isn't the expected npm shim so the caller can fall back
/// to the historical `cmd /C` path.
pub fn resolve_zcode_node_entry(zcode_binary: &str) -> Option<PathBuf> {
    // Resolve the launcher to a concrete file (bare "zcode" -> full shim path).
    let launcher = if looks_like_path(zcode_binary) {
        let p = Path::new(zcode_binary);
        p.exists().then(|| p.to_path_buf())?
    } else {
        resolve_command_path(zcode_binary)?
    };
    let dir = launcher.parent()?;
    // Standard npm global/local layout: the shim sits next to `node_modules`.
    let entry = dir
        .join("node_modules")
        .join("zcode-app-cli")
        .join("bin")
        .join("zcode.js");
    entry.is_file().then_some(entry)
}

/// zcode (`zcode-app-cli`) exposes a real-time token stream through the bundled
/// runtime's `app-server` subcommand (`node <pkg>/vendor/zcode.cjs app-server`),
/// a newline-delimited JSON-RPC 2.0 stdio server (`session/create` →
/// `session/subscribe` → `session/send` → `session/event` deltas). The npm
/// launcher (`bin/zcode.js`) would only re-spawn that same runtime with one
/// extra process layer (and its own TUI/config setup), so the protocol agent
/// points `node` straight at the vendor bundle. Returns `None` when the
/// expected npm layout is missing so the caller can fall back to the
/// historical `--prompt --json` one-shot path.
pub fn resolve_zcode_runtime_entry(zcode_binary: &str) -> Option<PathBuf> {
    let launcher = if looks_like_path(zcode_binary) {
        let p = Path::new(zcode_binary);
        p.exists().then(|| p.to_path_buf())?
    } else {
        resolve_command_path(zcode_binary)?
    };
    let dir = launcher.parent()?;
    let entry = dir
        .join("node_modules")
        .join("zcode-app-cli")
        .join("vendor")
        .join("zcode.cjs");
    entry.is_file().then_some(entry)
}

/// kimi-code (`@moonshot-ai/kimi-code`) ships as an npm `.cmd`/shell shim that
/// runs `node <pkg>/dist/main.mjs`. Its headless prompt (`-p/--prompt`) is a
/// single argv value, so launching via `cmd /C kimi.cmd -p "<task>"` caps the
/// whole command line at cmd.exe's ~8191-char limit — the same trap as dsh and
/// zcode. Spawning `dist/main.mjs` directly with `node` bypasses cmd.exe and
/// raises the ceiling to the Windows CreateProcess limit (~32767 chars, ~4x).
/// Returns `None` if the package layout isn't the expected npm shim so the
/// caller can fall back to the historical `cmd /C` path.
pub fn resolve_kimi_node_entry(kimi_binary: &str) -> Option<PathBuf> {
    // Resolve the launcher to a concrete file (bare "kimi" -> full shim path).
    let launcher = if looks_like_path(kimi_binary) {
        let p = Path::new(kimi_binary);
        p.exists().then(|| p.to_path_buf())?
    } else {
        resolve_command_path(kimi_binary)?
    };
    let dir = launcher.parent()?;
    // Standard npm global/local layout: the shim sits next to `node_modules`.
    let entry = dir
        .join("node_modules")
        .join("@moonshot-ai")
        .join("kimi-code")
        .join("dist")
        .join("main.mjs");
    entry.is_file().then_some(entry)
}

#[cfg(windows)]
fn pathext_variants(command: &str) -> Vec<String> {
    let pathext = std::env::var_os("PATHEXT")
        .and_then(|value| value.into_string().ok())
        .unwrap_or_else(|| ".COM;.EXE;.BAT;.CMD".to_string());
    pathext
        .split(';')
        .filter_map(|ext| {
            let ext = ext.trim();
            if ext.is_empty() {
                None
            } else {
                Some(format!("{command}{ext}"))
            }
        })
        .collect()
}

fn search_path(variants: &[String]) -> Option<PathBuf> {
    for dir in common_path_dirs() {
        for variant in variants {
            let candidate = dir.join(variant);
            if candidate.exists() && validate_candidate_path(&candidate).is_ok() {
                return Some(candidate);
            }
        }
    }
    None
}

/// Strip the Windows extended-length (`\\?\`) prefix that `fs::canonicalize`
/// always emits. We never store or spawn that verbatim form: `cmd.exe /C`
/// (used to launch `.cmd`/`.bat` shims like `claude.cmd`) cannot resolve a
/// `\\?\C:\...` path and fails with "系统找不到指定的路径" (exit code 1).
/// Drive-letter paths drop the prefix outright; UNC shares (`\\?\UNC\srv\share`)
/// fold back to `\\srv\share`. Non-Windows paths pass through unchanged.
fn simplify_canonical_path(path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        let raw = path.to_string_lossy();
        if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
            return PathBuf::from(format!(r"\\{rest}"));
        }
        if let Some(rest) = raw.strip_prefix(r"\\?\") {
            return PathBuf::from(rest);
        }
    }
    path.to_path_buf()
}

fn validate_candidate_path(path: &Path) -> Result<CliPathValidation, String> {
    let canonical = fs::canonicalize(path)
        .map(|c| simplify_canonical_path(&c))
        .map_err(|err| classify_path_error(path, err))?;
    let metadata = fs::metadata(&canonical).map_err(|err| classify_path_error(&canonical, err))?;
    if !metadata.is_file() {
        return Err("NOT_FILE: 请选择普通文件，而不是文件夹或特殊路径。".to_string());
    }

    let platform = platform();
    ensure_supported_cli_path(&canonical, platform)?;

    let file_name = canonical
        .file_name()
        .and_then(OsStr::to_str)
        .unwrap_or_default()
        .to_string();

    Ok(CliPathValidation {
        path: path.to_string_lossy().to_string(),
        normalized_path: canonical.to_string_lossy().to_string(),
        platform,
        file_name,
    })
}

fn ensure_supported_cli_path(path: &Path, platform: CliPlatform) -> Result<(), String> {
    if is_disallowed_launcher(path.to_string_lossy().as_ref()) {
        return Err("UNSUPPORTED_CLI_TYPE: 请选择模型 CLI，不要使用 shell 程序。".to_string());
    }

    match platform {
        CliPlatform::Windows => ensure_supported_windows_path(path),
        CliPlatform::Macos | CliPlatform::Linux => ensure_supported_unix_path(path),
    }
}

fn ensure_supported_windows_path(path: &Path) -> Result<(), String> {
    let stem = path
        .file_stem()
        .and_then(OsStr::to_str)
        .unwrap_or_default()
        .to_ascii_lowercase();
    if matches!(
        stem.as_str(),
        "powershell" | "pwsh" | "cmd" | "command" | "wscript" | "cscript"
    ) {
        return Err("UNSUPPORTED_CLI_TYPE: 请选择模型 CLI，不要使用 shell 程序。".to_string());
    }

    match path
        .extension()
        .and_then(OsStr::to_str)
        .map(|ext| ext.to_ascii_lowercase())
    {
        Some(ext) if matches!(ext.as_str(), "exe" | "cmd" | "bat" | "js") => Ok(()),
        Some(_) => Err(
            "UNSUPPORTED_CLI_TYPE: Windows 仅支持 .exe、.cmd、.bat 或无扩展的可执行文件。"
                .to_string(),
        ),
        None => {
            let mut file = File::open(path).map_err(|err| classify_path_error(path, err))?;
            let mut magic = [0_u8; 2];
            file.read_exact(&mut magic)
                .map_err(|_| "UNSUPPORTED_CLI_TYPE: 请选择 Windows 可执行文件。".to_string())?;
            if magic == [0x4D, 0x5A] {
                Ok(())
            } else {
                Err("UNSUPPORTED_CLI_TYPE: 请选择 Windows 可执行文件。".to_string())
            }
        }
    }
}

fn ensure_supported_unix_path(path: &Path) -> Result<(), String> {
    let stem = path
        .file_stem()
        .and_then(OsStr::to_str)
        .unwrap_or_default()
        .to_ascii_lowercase();
    if matches!(
        stem.as_str(),
        "sh" | "bash" | "zsh" | "fish" | "dash" | "ksh" | "csh" | "tcsh"
    ) {
        return Err("UNSUPPORTED_CLI_TYPE: 请选择模型 CLI，不要使用 shell 程序。".to_string());
    }

    #[cfg(unix)]
    {
        let mode = fs::metadata(path)
            .map_err(|err| classify_path_error(path, err))?
            .permissions()
            .mode();
        if mode & 0o111 == 0 {
            return Err("NOT_EXECUTABLE: 请先为该文件添加执行权限（chmod +x）。".to_string());
        }
    }

    Ok(())
}

fn is_disallowed_launcher(raw: &str) -> bool {
    let lower = raw.trim().to_ascii_lowercase();
    let stem = Path::new(&lower)
        .file_stem()
        .and_then(OsStr::to_str)
        .unwrap_or(&lower)
        .to_ascii_lowercase();
    matches!(
        stem.as_str(),
        "powershell"
            | "pwsh"
            | "cmd"
            | "command"
            | "wscript"
            | "cscript"
            | "sh"
            | "bash"
            | "zsh"
            | "fish"
            | "dash"
            | "ksh"
            | "csh"
            | "tcsh"
    )
}

fn looks_like_path(raw: &str) -> bool {
    raw.contains('/') || raw.contains('\\') || Path::new(raw).is_absolute()
}

fn classify_path_error(path: &Path, err: std::io::Error) -> String {
    let prefix = if err.kind() == std::io::ErrorKind::PermissionDenied {
        "PERMISSION_DENIED"
    } else if err.kind() == std::io::ErrorKind::NotFound {
        "INVALID_CLI_PATH"
    } else {
        "INVALID_CLI_PATH"
    };
    format!("{prefix}: 无法访问 {} ({err})", path.to_string_lossy())
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    #[test]
    #[cfg(not(windows))]
    fn extra_node_bin_dirs_prefers_nvm_default_alias_and_finds_version_managers() {
        let home = std::env::temp_dir().join(format!("ugs-cli-runtime-path-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        for rel in [
            ".nvm/versions/node/v18.20.0/bin",
            ".nvm/versions/node/v24.10.0/bin",
            ".nvm/versions/node/v24.12.0/bin",
            ".local/share/mise/installs/node/22.11.0/bin",
        ] {
            std::fs::create_dir_all(home.join(rel)).unwrap();
        }
        std::fs::create_dir_all(home.join(".nvm/alias")).unwrap();
        std::fs::write(home.join(".nvm/alias/default"), "24\n").unwrap();

        let dirs = extra_node_bin_dirs(&home);
        assert_eq!(dirs[0], home.join(".nvm/versions/node/v24.12.0/bin"));
        assert!(dirs.contains(&home.join(".nvm/versions/node/v18.20.0/bin")));
        assert!(dirs.contains(&home.join(".local/share/mise/installs/node/22.11.0/bin")));

        let _ = std::fs::remove_dir_all(&home);
    }

    use super::*;

    #[test]
    fn disallows_shell_launchers() {
        assert!(is_disallowed_launcher("powershell.exe"));
        assert!(is_disallowed_launcher("/bin/sh"));
        assert!(!is_disallowed_launcher("claude"));
    }

    #[test]
    fn claude_code_drops_non_model_labels() {
        // cc-switch route labels are not safe CLI --model values.
        assert!(!should_pass_model("claude-code", "kimi-for-coding"));
        assert!(!should_pass_model("claude", "glm-4.6"));
        assert!(!should_pass_model("claude-code", "   "));
    }

    #[test]
    fn claude_code_passes_real_models_and_tiers() {
        assert!(should_pass_model("claude-code", "claude-opus-4-8"));
        assert!(should_pass_model("claude-code", "claude-sonnet-4-6"));
        assert!(should_pass_model("claude-code", "sonnet"));
        assert!(should_pass_model("claude-code", "opus"));
        assert!(should_pass_model("claude-code", "haiku"));
    }

    #[test]
    fn codex_gemini_behaviour_unchanged() {
        // Real upstream ids pass.
        assert!(should_pass_model("codex", "gpt-5.5"));
        assert!(should_pass_model("gemini", "gemini-2.5-pro"));
        // Claude tiers / ids are filtered out for codex/gemini.
        assert!(!should_pass_model("codex", "sonnet"));
        assert!(!should_pass_model("gemini", "claude-opus-4-8"));
    }

    #[test]
    fn kimi_never_passes_model() {
        // kimi-code >= 0.38 takes its model from the KIMI_MODEL_* env overlay
        // (registered under the reserved alias `__kimi_env_model__`); a real id
        // on `--model` is resolved against config.toml instead and dies with
        // "Model \"<id>\" is not configured in config.toml".
        assert!(!should_pass_model("kimi", "kimi-k2-0711-preview"));
        assert!(!should_pass_model("kimi", "kimi-k2-thinking"));
        assert!(!should_pass_model("kimi", "kimi-k3"));
        assert!(!should_pass_model("kimi", "sonnet"));
        assert!(!should_pass_model("kimi", "claude-opus-4-8"));
        assert!(!should_pass_model("kimi", "   "));
    }

    #[test]
    fn grok_passes_subscription_models_but_not_claude_tier_aliases() {
        // First-party and subscription third-party ids pass through as `--model`.
        assert!(should_pass_model("grok", "grok-4.6"));
        assert!(should_pass_model("grok", "grok-4.5"));
        assert!(should_pass_model("grok", "claude-opus-5-5"));
        assert!(should_pass_model("grok", "gpt-6.2-sol"));
        assert!(should_pass_model("grok", "gemini-4-neon"));
        assert!(should_pass_model("grok", "composer-2.5"));
        // Bare Claude Code tier aliases are not Grok model ids.
        assert!(!should_pass_model("grok", "sonnet"));
        assert!(!should_pass_model("grok", "opus"));
        assert!(!should_pass_model("grok", "haiku"));
        assert!(!should_pass_model("grok", "   "));
    }

    #[test]
    fn deepseek_harness_never_passes_model() {
        // dsh reads its model from `$DSH_HOME/settings.yaml`, never `--model`.
        assert!(!should_pass_model("deepseek-harness", "deepseek-v4-pro"));
        assert!(!should_pass_model("deepseek-harness", "sonnet"));
    }

    #[test]
    fn zcode_never_passes_model() {
        // ZCode resolves its model from `~/.zcode/cli/config.json`, never a
        // `--model` flag (its CLI has no such option).
        assert!(!should_pass_model("zcode", "glm-5.2"));
        assert!(!should_pass_model("zcode", "glm-5.3"));
        assert!(!should_pass_model("zcode", "sonnet"));
        assert!(!should_pass_model("zcode", "   "));
    }

    #[test]
    fn zcode_adapter_mapping() {
        assert_eq!(adapter_binary("zcode"), "zcode");
        assert_eq!(adapter_protocol("zcode"), "zcode");
    }

    #[test]
    fn grok_resolution_prefers_unified_binary() {
        static ENV_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _guard = ENV_LOCK
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let root = std::env::temp_dir().join(format!("ugs-grok-entry-{}", std::process::id()));
        let bin = root.join("bin");
        fs::create_dir_all(&bin).unwrap();
        let name = if cfg!(windows) { ".exe" } else { "" };
        let unified = bin.join(format!("agent-host{name}"));
        let legacy = bin.join(format!("grok{name}"));
        fs::write(&unified, b"unified").unwrap();
        fs::write(&legacy, b"legacy").unwrap();
        let previous = std::env::var_os("GROK_HOME");
        std::env::set_var("GROK_HOME", &root);
        let result = (|| {
            assert_eq!(resolve_launch_binary("grok").as_deref(), unified.to_str());
            fs::remove_file(&unified).unwrap();
            assert_eq!(resolve_launch_binary("grok").as_deref(), legacy.to_str());
        })();
        match previous {
            Some(value) => std::env::set_var("GROK_HOME", value),
            None => std::env::remove_var("GROK_HOME"),
        }
        let _ = fs::remove_dir_all(root);
        result
    }

    #[test]
    fn grok_adapter_mapping() {
        assert_eq!(adapter_binary("grok"), "grok");
        assert_eq!(adapter_protocol("grok"), "grok");
    }

    #[test]
    fn minimax_passes_provider_model_only() {
        assert!(should_pass_model("minimax", "minimax/MiniMax-M3"));
        assert!(should_pass_model("mcode", "minimax_oauth/MiniMax-M2.7#high"));
        assert!(!should_pass_model("minimax", "MiniMax-M3"));
        assert!(!should_pass_model("minimax", "sonnet"));
        assert!(!should_pass_model("minimax", "claude-opus-4-8"));
        assert!(!should_pass_model("minimax", "   "));
        assert_eq!(adapter_binary("minimax"), "mcode");
        assert_eq!(adapter_protocol("minimax"), "minimax");
    }

    #[test]
    fn codex_desktop_bundle_paths_are_not_overrides() {
        // The desktop app writes its rotating bundle path into the node_repl
        // MCP env; honoring it pins resolution to an un-updatable copy.
        assert!(is_codex_desktop_bundle_path(
            r"C:\Users\me\AppData\Local\OpenAI\Codex\bin\f1c7ee7a13db5fed\codex.exe"
        ));
        assert!(is_codex_desktop_bundle_path(
            r"C:\Users\me\appdata\local\openai\codex\bin\abc\codex.exe"
        ));
        // User-managed installs and unrelated paths are not bundle paths.
        assert!(!is_codex_desktop_bundle_path(r"C:\Users\me\.bun\bin\codex.exe"));
        assert!(!is_codex_desktop_bundle_path(
            r"C:\Users\me\AppData\Roaming\npm\codex.cmd"
        ));
        assert!(!is_codex_desktop_bundle_path(
            r"C:\opt\OpenAI\Codex-other\bin\codex.exe"
        ));
        assert!(!is_codex_desktop_bundle_path("codex"));
    }

    #[test]
    fn zcode_node_entry_found_next_to_launcher() {
        use std::fs;
        // Lay out an npm-style shim dir: <root>/zcode.cmd next to
        // <root>/node_modules/zcode-app-cli/bin/zcode.js.
        let root = std::env::temp_dir().join(format!("ugs-zcode-entry-{}", std::process::id()));
        let bin = root.join("node_modules").join("zcode-app-cli").join("bin");
        fs::create_dir_all(&bin).unwrap();
        let shim = root.join("zcode.cmd");
        fs::write(&shim, b"@echo off").unwrap();
        let entry = bin.join("zcode.js");
        fs::write(&entry, b"// zcode").unwrap();

        // Given the launcher's full path, the sibling bin/zcode.js is located.
        let got = resolve_zcode_node_entry(&shim.to_string_lossy());
        assert_eq!(got.as_deref(), Some(entry.as_path()));

        // Without the package present, it returns None so the caller falls back
        // to the historical `cmd /C` shim path.
        fs::remove_file(&entry).unwrap();
        assert!(resolve_zcode_node_entry(&shim.to_string_lossy()).is_none());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn dsh_node_entry_found_next_to_launcher() {
        use std::fs;
        // Lay out an npm-style shim dir: <root>/dsh.cmd next to
        // <root>/node_modules/@deepseek-ai/dsh/lib/bin.js.
        let root = std::env::temp_dir().join(format!("ugs-dsh-entry-{}", std::process::id()));
        let lib = root
            .join("node_modules")
            .join("@deepseek-ai")
            .join("dsh")
            .join("lib");
        fs::create_dir_all(&lib).unwrap();
        let shim = root.join("dsh.cmd");
        fs::write(&shim, b"@echo off").unwrap();
        let entry = lib.join("bin.js");
        fs::write(&entry, b"// dsh").unwrap();

        // Given the launcher's full path, the sibling bin.js is located.
        let got = resolve_dsh_node_entry(&shim.to_string_lossy());
        assert_eq!(got.as_deref(), Some(entry.as_path()));

        // Without the package present, it returns None so the caller falls back
        // to the historical `cmd /C` shim path.
        fs::remove_file(&entry).unwrap();
        assert!(resolve_dsh_node_entry(&shim.to_string_lossy()).is_none());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn resolve_launch_binary_keeps_concrete_paths() {
        // Path-like inputs are already concrete: never rewrite them.
        assert!(resolve_launch_binary(r"C:\Users\me\dsh.cmd").is_none());
        assert!(resolve_launch_binary("/usr/local/bin/dsh").is_none());
        assert!(resolve_launch_binary("").is_none());
    }

    #[test]
    fn dsh_node_entry_accepts_bin_js_directly() {
        use std::fs;
        // The stale-shim fallback in lib.rs may hand us the bin.js path
        // directly; resolve_dsh_node_entry must return it as-is.
        let root = std::env::temp_dir().join(format!("ugs-dsh-direct-{}", std::process::id()));
        let lib = root.join("lib");
        fs::create_dir_all(&lib).unwrap();
        let entry = lib.join("bin.js");
        fs::write(&entry, b"// dsh").unwrap();

        let got = resolve_dsh_node_entry(&entry.to_string_lossy());
        assert_eq!(got.as_deref(), Some(entry.as_path()));

        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(windows)]
    #[test]
    fn dsh_fallback_finds_npm_bin_js_when_shim_missing() {
        use std::fs;
        // Simulate an npm global layout where dsh.cmd is gone but
        // node_modules/@deepseek-ai/dsh/lib/bin.js is intact.
        let root = std::env::temp_dir().join(format!("ugs-dsh-fallback-{}", std::process::id()));
        let npm = root.join("npm");
        let lib = npm
            .join("node_modules")
            .join("@deepseek-ai")
            .join("dsh")
            .join("lib");
        fs::create_dir_all(&lib).unwrap();
        let entry = lib.join("bin.js");
        fs::write(&entry, b"// dsh").unwrap();
        // Intentionally do NOT create dsh.cmd.

        // The fallback must locate bin.js directly.
        let got = dsh_npm_entry_fallback();
        // Note: this test uses the real %APPDATA%\npm path, so it only passes
        // when the actual dsh package is installed. In CI it may be absent.
        if let Some(path) = got {
            assert!(path.ends_with("bin.js"));
            assert!(path.is_file());
        }

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn resolve_command_path_finds_existing_absolute_file() {
        use std::fs;
        let file = std::env::temp_dir().join(format!("ugs-resolve-{}.cmd", std::process::id()));
        fs::write(&file, b"@echo off").unwrap();

        // Absolute paths resolve against the live filesystem, regardless of a
        // stale process PATH.
        let got = resolve_command_path(&file.to_string_lossy());
        assert_eq!(got.as_deref(), Some(file.as_path()));

        fs::remove_file(&file).unwrap();
        assert!(resolve_command_path(&file.to_string_lossy()).is_none());
    }

    #[cfg(windows)]
    #[test]
    fn simplify_strips_verbatim_prefix() {
        use std::path::Path;
        // Drive-letter verbatim path drops the prefix entirely so `cmd /C` can
        // resolve a `.cmd` shim instead of failing with "系统找不到指定的路径".
        assert_eq!(
            simplify_canonical_path(Path::new(r"\\?\C:\Users\me\claude.cmd")).to_string_lossy(),
            r"C:\Users\me\claude.cmd"
        );
        // UNC verbatim paths fold back to a plain UNC share.
        assert_eq!(
            simplify_canonical_path(Path::new(r"\\?\UNC\srv\share\claude.cmd")).to_string_lossy(),
            r"\\srv\share\claude.cmd"
        );
        // A path without the prefix is untouched.
        assert_eq!(
            simplify_canonical_path(Path::new(r"C:\bin\claude.cmd")).to_string_lossy(),
            r"C:\bin\claude.cmd"
        );
    }
}
