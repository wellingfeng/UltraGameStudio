//! Official provider usage / quota probes for the title-bar usage panel.
//!
//! Only official query surfaces are supported; third-party relays (kuro
//! gateway, PackyCode, …) never appear here:
//! - Claude Code subscription: GET https://api.anthropic.com/api/oauth/usage
//!   with the OAuth token from ~/.claude/.credentials.json.
//! - Codex (ChatGPT account): GET https://chatgpt.com/backend-api/wham/usage
//!   with the OAuth tokens from ~/.codex/auth.json.
//! - Gemini Google account: `agy usage --json` (official Antigravity CLI
//!   subcommand).
//! - Grok (xAI account): GET https://cli-chat-proxy.grok.com/v1/billing?format=credits
//!   with the OAuth token from ~/.grok/auth.json.
//! - DeepSeek: GET https://api.deepseek.com/user/balance (documented).
//!
//! Entries whose credentials are missing locally are omitted entirely; entries
//! whose probe failed are returned with `status: "error"` so the panel can
//! surface the failure instead of silently dropping a channel.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::process::Command;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const CLAUDE_USAGE_URL: &str = "https://api.anthropic.com/api/oauth/usage";
const CODEX_USAGE_URL: &str = "https://chatgpt.com/backend-api/wham/usage";
const DEEPSEEK_BALANCE_PATH: &str = "/user/balance";
const HTTP_TIMEOUT: Duration = Duration::from_secs(25);
const AGY_USAGE_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UsageChannelInput {
    id: String,
    kind: String,
    name: String,
    base_url: Option<String>,
    api_key: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UsageBucket {
    name: String,
    window: String,
    remaining_fraction: Option<f64>,
    reset_time: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UsageGroup {
    name: String,
    description: String,
    buckets: Vec<UsageBucket>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UsageBalance {
    currency: String,
    total: String,
    granted: String,
    topped_up: String,
    available: bool,
    /// `prepaid`：Grok 预付费余额（Claude Code / Codex 等第三方模型，以及超出
    /// 每周包含额度的用量）。缺省走 DeepSeek 的充值/赠送拆分。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    kind: Option<String>,
    /// 本月附加用量，美元字符串（已从分换算）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    spent: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    spent_resets_at: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProviderUsageEntry {
    id: String,
    title: String,
    subtitle: String,
    status: &'static str,
    error: Option<String>,
    groups: Vec<UsageGroup>,
    balance: Option<UsageBalance>,
    fetched_at: u64,
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

async fn read_json(response: reqwest::Response, label: &str) -> Result<Value, String> {
    let text = response
        .text()
        .await
        .map_err(|err| http_error(&format!("读取{label}响应失败"), err))?;
    serde_json::from_str(&text).map_err(|err| format!("解析{label}响应失败：{err}"))
}

fn ok_entry(
    id: String,
    title: String,
    subtitle: String,
    groups: Vec<UsageGroup>,
    balance: Option<UsageBalance>,
) -> ProviderUsageEntry {
    ProviderUsageEntry {
        id,
        title,
        subtitle,
        status: "ok",
        error: None,
        groups,
        balance,
        fetched_at: now_millis(),
    }
}

fn error_entry(id: &str, title: &str, subtitle: &str, error: String) -> ProviderUsageEntry {
    error_entry_owned(id.to_owned(), title.to_owned(), subtitle.to_owned(), error)
}

fn http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .https_only(true)
        .connect_timeout(Duration::from_secs(10))
        .read_timeout(HTTP_TIMEOUT)
        .build()
        .map_err(|err| format!("初始化用量查询客户端失败：{err}"))
}

fn http_error(prefix: &str, err: reqwest::Error) -> String {
    if let Some(status) = err.status() {
        format!("{prefix}：HTTP {}", status.as_u16())
    } else if err.is_timeout() {
        format!("{prefix}：连接超时")
    } else {
        format!("{prefix}：{}", err.without_url())
    }
}

/* ---------- Claude Code (claude.ai 订阅 OAuth) ---------- */

fn claude_credentials_path() -> Option<PathBuf> {
    crate::storage_paths::user_home_dir().map(|home| home.join(".claude/.credentials.json"))
}

fn claude_oauth_token() -> Option<String> {
    let path = claude_credentials_path()?;
    let text = std::fs::read_to_string(path).ok()?;
    let json: Value = serde_json::from_str(&text).ok()?;
    let token = json["claudeAiOauth"]["accessToken"].as_str()?.trim().to_owned();
    (!token.is_empty()).then_some(token)
}

fn claude_window_name(key: &str) -> String {
    match key {
        "five_hour" => "5 小时限额".to_owned(),
        "seven_day" => "每周限额".to_owned(),
        other => other.trim_start_matches("seven_day_").replace('_', " "),
    }
}

/// Parse the `/api/oauth/usage` payload: top-level objects shaped like
/// `{utilization: 0..100, resets_at: "ISO"}` become quota buckets.
fn claude_groups(payload: &Value) -> Vec<UsageGroup> {
    let object = match payload.as_object() {
        Some(object) => object,
        None => return Vec::new(),
    };
    let mut ordered: Vec<(&str, &Value)> = Vec::new();
    for key in ["five_hour", "seven_day"] {
        if let Some(value) = object.get(key) {
            ordered.push((key, value));
        }
    }
    for (key, value) in object {
        if ["five_hour", "seven_day"].contains(&key.as_str()) {
            continue;
        }
        if value.get("utilization").is_some() && value.get("resets_at").is_some() {
            ordered.push((key.as_str(), value));
        }
    }
    let buckets = ordered
        .into_iter()
        .filter_map(|(key, value)| {
            let utilization = value["utilization"].as_f64()?;
            Some(UsageBucket {
                name: claude_window_name(key),
                window: if key == "five_hour" { "5h" } else { "weekly" }.to_owned(),
                remaining_fraction: Some((1.0 - utilization / 100.0).clamp(0.0, 1.0)),
                reset_time: value["resets_at"].as_str().map(str::to_owned),
            })
        })
        .collect::<Vec<_>>();
    if buckets.is_empty() {
        return Vec::new();
    }
    vec![UsageGroup {
        name: "Claude 订阅额度".to_owned(),
        description: String::new(),
        buckets,
    }]
}

async fn fetch_claude_code_usage(client: &reqwest::Client) -> Option<ProviderUsageEntry> {
    let token = claude_oauth_token()?;
    let id = "claude-code-account";
    let title = "Claude Code";
    let subtitle = "claude.ai 订阅账号";
    let probe = async {
        let response = client
            .get(CLAUDE_USAGE_URL)
            .header("Authorization", format!("Bearer {token}"))
            .header("anthropic-beta", "oauth-2025-04-20")
            .header("anthropic-version", "2023-06-01")
            .timeout(HTTP_TIMEOUT)
            .send()
            .await
            .and_then(reqwest::Response::error_for_status)
            .map_err(|err| http_error("查询 Claude 订阅用量失败", err))?;
        let payload: Value = read_json(response, "Claude 订阅用量").await?;
        let groups = claude_groups(&payload);
        if groups.is_empty() {
            return Err("Claude 订阅用量返回为空。".to_owned());
        }
        Ok(groups)
    };
    match probe.await {
        Ok(groups) => Some(ok_entry(id.into(), title.into(), subtitle.into(), groups, None)),
        Err(err) => Some(error_entry(id, title, subtitle, err)),
    }
}

/* ---------- Codex（ChatGPT 账号 OAuth） ---------- */

fn codex_home() -> Option<PathBuf> {
    std::env::var_os("CODEX_HOME")
        .map(PathBuf::from)
        .or_else(|| crate::storage_paths::user_home_dir().map(|home| home.join(".codex")))
}

struct CodexAuth {
    access_token: String,
    account_id: String,
}

fn codex_chatgpt_auth() -> Option<CodexAuth> {
    let text = std::fs::read_to_string(codex_home()?.join("auth.json")).ok()?;
    let json: Value = serde_json::from_str(&text).ok()?;
    let tokens = json.get("tokens")?.as_object()?;
    let access_token = tokens["access_token"].as_str()?.trim().to_owned();
    if access_token.is_empty() {
        return None;
    }
    let account_id = tokens["account_id"]
        .as_str()
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(str::to_owned)
        .unwrap_or_default();
    Some(CodexAuth { access_token, account_id })
}

fn epoch_seconds_to_iso(seconds: i64) -> String {
    let days = seconds.div_euclid(86_400);
    let secs = seconds.rem_euclid(86_400);
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let year = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if month <= 2 { year + 1 } else { year };
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        secs / 3600,
        (secs % 3600) / 60,
        secs % 60
    )
}

fn codex_window_reset(window: &Value) -> Option<String> {
    if let Some(seconds) = window["reset_at"].as_i64() {
        if seconds > 0 {
            return Some(epoch_seconds_to_iso(seconds));
        }
    }
    for key in ["resets_at", "reset_time", "reset_date"] {
        if let Some(text) = window[key].as_str().filter(|text| !text.is_empty()) {
            return Some(text.to_owned());
        }
    }
    None
}

fn codex_bucket(name: &str, window: &str, payload: &Value) -> Option<UsageBucket> {
    let used = payload["used_percent"]
        .as_f64()
        .or_else(|| payload["utilization"].as_f64())
        .or_else(|| payload["usedPercent"].as_f64())?;
    Some(UsageBucket {
        name: name.to_owned(),
        window: window.to_owned(),
        remaining_fraction: Some((1.0 - used / 100.0).clamp(0.0, 1.0)),
        reset_time: codex_window_reset(payload),
    })
}

/// Parse the `wham/usage` payload: `rate_limit.primary_window` (5h lane) and
/// `secondary_window` (weekly lane), plus model-specific `additional_rate_limits`.
fn codex_groups(payload: &Value) -> Vec<UsageGroup> {
    let rate_limit = &payload["rate_limit"];
    let mut buckets = Vec::new();
    if let Some(bucket) = codex_bucket("5 小时限额", "5h", &rate_limit["primary_window"]) {
        buckets.push(bucket);
    }
    if let Some(bucket) = codex_bucket("每周限额", "weekly", &rate_limit["secondary_window"]) {
        buckets.push(bucket);
    }
    let mut groups = Vec::new();
    if !buckets.is_empty() {
        let plan = payload["plan_type"].as_str().unwrap_or("ChatGPT");
        groups.push(UsageGroup {
            name: format!("Codex 额度（{plan}）"),
            description: String::new(),
            buckets,
        });
    }
    if let Some(extra) = payload["additional_rate_limits"].as_array() {
        for limit in extra {
            let name = limit["limit_name"]
                .as_str()
                .or_else(|| limit["name"].as_str())
                .or_else(|| limit["model"].as_str())
                .unwrap_or("模型限额")
                .to_owned();
            let mut extra_buckets = Vec::new();
            if let Some(bucket) = codex_bucket("5 小时限额", "5h", &limit["primary_window"]) {
                extra_buckets.push(bucket);
            }
            if let Some(bucket) = codex_bucket("每周限额", "weekly", &limit["secondary_window"]) {
                extra_buckets.push(bucket);
            }
            if !extra_buckets.is_empty() {
                groups.push(UsageGroup {
                    name,
                    description: String::new(),
                    buckets: extra_buckets,
                });
            }
        }
    }
    groups
}

async fn fetch_codex_usage(client: &reqwest::Client) -> Option<ProviderUsageEntry> {
    let auth = codex_chatgpt_auth()?;
    let id = "codex-account";
    let title = "Codex";
    let subtitle = "ChatGPT 账号";
    let probe = async {
        let mut request = client
            .get(CODEX_USAGE_URL)
            .header("Authorization", format!("Bearer {}", auth.access_token))
            .timeout(HTTP_TIMEOUT);
        if !auth.account_id.is_empty() {
            request = request.header("ChatGPT-Account-Id", auth.account_id.clone());
        }
        let response = request
            .send()
            .await
            .and_then(reqwest::Response::error_for_status)
            .map_err(|err| http_error("查询 Codex 用量失败", err))?;
        let payload: Value = read_json(response, "Codex 用量").await?;
        let groups = codex_groups(&payload);
        if groups.is_empty() {
            return Err("Codex 用量返回为空。".to_owned());
        }
        Ok(groups)
    };
    match probe.await {
        Ok(groups) => Some(ok_entry(id.into(), title.into(), subtitle.into(), groups, None)),
        Err(err) => Some(error_entry(id, title, subtitle, err)),
    }
}

/* ---------- Grok（xAI 账号 · 官方 billing 接口） ---------- */

/// `grok` CLI 的 `/usage` 查询的就是这个 billing 接口：用
/// `~/.grok/auth.json` 的 OAuth token 读取 unified billing 周期额度。
const GROK_BILLING_URL: &str = "https://cli-chat-proxy.grok.com/v1/billing?format=credits";

fn grok_period_label(period_type: &str) -> (String, String) {
    let normalized = period_type.trim().to_ascii_uppercase();
    if normalized.ends_with("WEEKLY") {
        ("每周限额".to_owned(), "weekly".to_owned())
    } else if normalized.ends_with("MONTHLY") {
        ("每月限额".to_owned(), "monthly".to_owned())
    } else {
        ("当前周期限额".to_owned(), "other".to_owned())
    }
}

/// Protobuf money `{ "val": cents }`（也接受裸数字）。1945 = $19.45。
fn grok_cents(value: &Value) -> Option<f64> {
    let raw = value.get("val").unwrap_or(value);
    number_from(raw)
}

fn format_cents(cents: f64) -> String {
    format!("{:.2}", cents / 100.0)
}

/// 预付费余额 + 本月附加用量。`prepaidBalance.val` 是余额（分）；
/// `additionalUsageLimit.spent.val` 是本月已用附加额度（分），没有月度上限时
/// `state` 为 `STATE_NONE`，仍然要显示已用金额。旧响应里的 `onDemandUsed`
/// 作为 spent 的后备。
fn grok_balance(payload: &Value) -> Option<UsageBalance> {
    let config = payload.get("config").unwrap_or(payload);
    let prepaid = config.get("prepaidBalance").and_then(grok_cents);
    let additional = config.get("additionalUsageLimit");
    let spent = additional
        .and_then(|limit| limit.get("spent"))
        .and_then(grok_cents)
        .or_else(|| config.get("onDemandUsed").and_then(grok_cents));
    if prepaid.is_none() && spent.is_none() {
        return None;
    }
    let prepaid_cents = prepaid.unwrap_or(0.0);
    let total = format_cents(prepaid_cents);
    let resets = additional
        .and_then(|limit| limit.get("resetsAt"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_owned);
    Some(UsageBalance {
        currency: "USD".to_owned(),
        total: total.clone(),
        granted: "0.00".to_owned(),
        topped_up: total,
        available: prepaid_cents > 0.0,
        kind: Some("prepaid".to_owned()),
        spent: spent.map(format_cents),
        spent_resets_at: resets,
    })
}

/// Parse the `/v1/billing?format=credits` payload's `config`:
/// `currentPeriod { type, start, end }`, `creditUsagePercent` (0..100 used),
/// and `productUsage[]` as fallback when the top-level percent is missing.
/// 预付费余额不在这里，见 `grok_balance`。
fn grok_groups(payload: &Value) -> Vec<UsageGroup> {
    let config = payload.get("config").unwrap_or(payload);
    let used_percent = number_from(&config["creditUsagePercent"]).or_else(|| {
        config["productUsage"]
            .as_array()
            .and_then(|products| {
                products
                    .iter()
                    .find_map(|product| number_from(&product["usagePercent"]))
            })
    });
    let Some(used_percent) = used_percent else {
        return Vec::new();
    };
    let period = &config["currentPeriod"];
    let (name, window) = grok_period_label(period["type"].as_str().unwrap_or_default());
    let reset_time = period["end"]
        .as_str()
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_owned)
        .or_else(|| {
            config["billingPeriodEnd"]
                .as_str()
                .map(str::trim)
                .filter(|text| !text.is_empty())
                .map(str::to_owned)
        });
    vec![UsageGroup {
        name: "Grok 额度".to_owned(),
        description: String::new(),
        buckets: vec![UsageBucket {
            name,
            window,
            remaining_fraction: Some((1.0 - used_percent / 100.0).clamp(0.0, 1.0)),
            reset_time,
        }],
    }]
}

async fn fetch_grok_usage(client: &reqwest::Client) -> Option<ProviderUsageEntry> {
    let token = crate::grok_account::access_token()?;
    let id = "grok-account";
    let title = "Grok";
    let subtitle = "xAI 账号";
    let probe = async {
        let response = client
            .get(GROK_BILLING_URL)
            .header("Authorization", format!("Bearer {token}"))
            .header("Accept", "application/json")
            .timeout(HTTP_TIMEOUT)
            .send()
            .await
            .and_then(reqwest::Response::error_for_status)
            .map_err(|err| http_error("查询 Grok 用量失败", err))?;
        let payload: Value = read_json(response, "Grok 用量").await?;
        let groups = grok_groups(&payload);
        let balance = grok_balance(&payload);
        if groups.is_empty() && balance.is_none() {
            return Err("Grok 用量返回为空。".to_owned());
        }
        Ok((groups, balance))
    };
    match probe.await {
        Ok((groups, balance)) => {
            Some(ok_entry(id.into(), title.into(), subtitle.into(), groups, balance))
        }
        Err(err) => Some(error_entry(id, title, subtitle, err)),
    }
}

/* ---------- Gemini（Google 账号 · Antigravity CLI） ---------- */

/// Parse `agy usage --json`: command.data.groups[].buckets[] already carry
/// `remaining_fraction` and ISO `reset_time`.
fn agy_groups(output: &str) -> Result<Vec<UsageGroup>, String> {
    let json: Value = serde_json::from_str(output)
        .map_err(|err| format!("解析 agy usage 输出失败：{err}"))?;
    let groups = json["command"]["data"]["groups"]
        .as_array()
        .ok_or("agy usage 输出缺少配额分组。")?;
    let parsed = groups
        .iter()
        .filter_map(|group| {
            let name = group["name"].as_str()?.to_owned();
            let buckets = group["buckets"]
                .as_array()
                .map(|buckets| {
                    buckets
                        .iter()
                        .filter_map(|bucket| {
                            Some(UsageBucket {
                                name: bucket["name"].as_str()?.to_owned(),
                                window: bucket["window"]
                                    .as_str()
                                    .unwrap_or("other")
                                    .to_owned(),
                                remaining_fraction: bucket["remaining_fraction"].as_f64(),
                                reset_time: bucket["reset_time"]
                                    .as_str()
                                    .filter(|text| !text.is_empty() && !text.starts_with("1970-"))
                                    .map(str::to_owned),
                            })
                        })
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            (!buckets.is_empty()).then(|| UsageGroup {
                name,
                description: group["description"].as_str().unwrap_or_default().to_owned(),
                buckets,
            })
        })
        .collect::<Vec<_>>();
    if parsed.is_empty() {
        return Err("agy usage 没有返回任何配额分组。".to_owned());
    }
    Ok(parsed)
}

fn fetch_gemini_usage_blocking() -> Option<ProviderUsageEntry> {
    let binary = crate::gemini_account::installed_binary()?;
    let id = "gemini-google-account";
    let title = "Google Antigravity";
    let subtitle = "Google 账号 · Gemini / Claude / GPT";
    let probe = || -> Result<Vec<UsageGroup>, String> {
        let mut cmd = Command::new(binary);
        crate::hide_console(&mut cmd);
        cmd.args(["usage", "--output-format", "json"]);
        crate::gemini_account::configure(&mut cmd, &Default::default())?;
        let outcome = crate::command_outcome_with_timeout(cmd, AGY_USAGE_TIMEOUT)?;
        if !outcome.success {
            return Err(format!(
                "查询 Gemini 账号配额失败：{}",
                crate::summarize_command_failure(&outcome)
            ));
        }
        agy_groups(&outcome.text)
    };
    match probe() {
        Ok(groups) => Some(ok_entry(id.into(), title.into(), subtitle.into(), groups, None)),
        Err(err) => Some(error_entry(id, title, subtitle, err)),
    }
}

/* ---------- DeepSeek 官方余额 ---------- */

/// Balance lives at the API origin, not under the protocol path: official
/// channels may be saved as `https://api.deepseek.com` or with the
/// Anthropic-compatible `/anthropic` suffix that the chat gateway uses.
fn deepseek_balance_url(base_url: Option<&str>) -> String {
    let base = base_url
        .map(str::trim)
        .filter(|base| !base.is_empty())
        .unwrap_or("https://api.deepseek.com");
    match reqwest::Url::parse(base) {
        Ok(url) if is_deepseek_host(url.host_str()) => {
            format!("{}{DEEPSEEK_BALANCE_PATH}", url.origin().ascii_serialization())
        }
        _ => format!("{}{DEEPSEEK_BALANCE_PATH}", base.trim_end_matches('/')),
    }
}

fn is_deepseek_host(host: Option<&str>) -> bool {
    host.is_some_and(|host| host.eq_ignore_ascii_case("api.deepseek.com"))
}

async fn fetch_deepseek_balance(
    client: &reqwest::Client,
    channel: &UsageChannelInput,
) -> ProviderUsageEntry {
    let id = channel.id.clone();
    let title = channel.name.clone();
    let subtitle = "DeepSeek 官方 API".to_owned();
    let probe = async {
        let key = channel
            .api_key
            .as_deref()
            .map(str::trim)
            .filter(|key| !key.is_empty())
            .ok_or("该渠道未配置 API Key。")?;
        let response = client
            .get(deepseek_balance_url(channel.base_url.as_deref()))
            .header("Authorization", format!("Bearer {key}"))
            .timeout(HTTP_TIMEOUT)
            .send()
            .await
            .and_then(reqwest::Response::error_for_status)
            .map_err(|err| http_error("查询 DeepSeek 余额失败", err))?;
        let payload: Value = read_json(response, "DeepSeek 余额").await?;
        let info = payload["balance_infos"]
            .as_array()
            .and_then(|infos| infos.first())
            .ok_or("DeepSeek 余额返回为空。")?;
        Ok(UsageBalance {
            currency: info["currency"].as_str().unwrap_or("CNY").to_owned(),
            total: info["total_balance"].as_str().unwrap_or("0").to_owned(),
            granted: info["granted_balance"].as_str().unwrap_or("0").to_owned(),
            topped_up: info["topped_up_balance"].as_str().unwrap_or("0").to_owned(),
            available: payload["is_available"].as_bool().unwrap_or(false),
            kind: None,
            spent: None,
            spent_resets_at: None,
        })
    };
    match probe.await {
        Ok(balance) => ok_entry(id, title, subtitle, Vec::new(), Some(balance)),
        Err(err) => error_entry_owned(id, title, subtitle, err),
    }
}

/* ---------- Kimi Code 官方用量 ---------- */

fn number_from(value: &Value) -> Option<f64> {
    value
        .as_f64()
        .or_else(|| value.as_str()?.trim().parse::<f64>().ok())
        .filter(|n| n.is_finite())
}

fn parse_reset_time(value: &Value) -> Option<String> {
    if let Some(text) = value.as_str() {
        let trimmed = text.trim();
        if trimmed.is_empty() {
            return None;
        }
        if let Ok(epoch) = trimmed.parse::<i64>() {
            if epoch > 0 {
                return Some(epoch_to_iso(epoch));
            }
        }
        return Some(trimmed.to_owned());
    }
    let epoch = value.as_i64()?;
    (epoch > 0).then(|| epoch_to_iso(epoch))
}

/// Epoch in seconds or milliseconds -> ISO 8601 (millis detected by magnitude).
fn epoch_to_iso(epoch: i64) -> String {
    let seconds = if epoch.abs() >= 100_000_000_000 {
        epoch / 1000
    } else {
        epoch
    };
    epoch_seconds_to_iso(seconds)
}

fn duration_minutes(window: &Value) -> Option<i64> {
    let amount = window["duration"].as_i64()?;
    let unit = window["timeUnit"]
        .as_str()
        .or_else(|| window["time_unit"].as_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let multiplier = match unit.trim_end_matches('s') {
        "minute" => 1,
        "hour" => 60,
        "day" => 1440,
        "week" => 10_080,
        "month" => 43_200,
        _ => return None,
    };
    Some(amount * multiplier)
}

fn window_label(minutes: Option<i64>) -> (String, String) {
    match minutes {
        Some(minutes) if minutes <= 360 => ("5 小时限额".to_owned(), "5h".to_owned()),
        Some(minutes) if minutes <= 11_520 => ("每周限额".to_owned(), "weekly".to_owned()),
        Some(_) => ("每月限额".to_owned(), "monthly".to_owned()),
        None => ("用量限额".to_owned(), "other".to_owned()),
    }
}

/// `detail {limit, used, remaining, resetTime}` (string or number fields).
fn kimi_detail_bucket(name: String, window: String, detail: &Value) -> Option<UsageBucket> {
    let remaining = number_from(&detail["remaining"]);
    let limit = number_from(&detail["limit"]);
    let used = number_from(&detail["used"]);
    let fraction = match (remaining, limit, used) {
        (Some(remaining), Some(limit), _) if limit > 0.0 => Some(remaining / limit),
        (_, Some(limit), Some(used)) if limit > 0.0 => Some(1.0 - used / limit),
        _ => None,
    }?;
    Some(UsageBucket {
        name,
        window,
        remaining_fraction: Some(fraction.clamp(0.0, 1.0)),
        reset_time: parse_reset_time(&detail["resetTime"]),
    })
}

/// Parse the Kimi Code `/coding/v1/usages` payload. Both the count-based
/// `usage` + `limits` shape and the ratio-pool `usages` shape are accepted.
fn kimi_groups(payload: &Value) -> Vec<UsageGroup> {
    let mut groups = Vec::new();
    let mut top_buckets = Vec::new();
    if let Some(bucket) = kimi_detail_bucket("总用量".to_owned(), "monthly".to_owned(), &payload["usage"]) {
        top_buckets.push(bucket);
    }
    if let Some(limits) = payload["limits"].as_array() {
        for limit in limits {
            let (name, window) = window_label(duration_minutes(&limit["window"]));
            if let Some(bucket) = kimi_detail_bucket(name, window, &limit["detail"]) {
                top_buckets.push(bucket);
            }
        }
    }
    if !top_buckets.is_empty() {
        groups.push(UsageGroup {
            name: "Kimi Code 额度".to_owned(),
            description: String::new(),
            buckets: top_buckets,
        });
    }
    if let Some(usages) = payload["usages"].as_array() {
        for usage in usages {
            let scope = usage["scope"].as_str().unwrap_or("额度").to_owned();
            let mut buckets = Vec::new();
            if let Some(bucket) = kimi_detail_bucket(scope.clone(), "monthly".to_owned(), &usage["detail"]) {
                buckets.push(bucket);
            }
            if let Some(limits) = usage["limits"].as_array() {
                for limit in limits {
                    let (name, window) = window_label(duration_minutes(&limit["window"]));
                    if let Some(bucket) = kimi_detail_bucket(name, window, &limit["detail"]) {
                        buckets.push(bucket);
                    }
                }
            }
            if !buckets.is_empty() {
                groups.push(UsageGroup {
                    name: scope,
                    description: String::new(),
                    buckets,
                });
            }
        }
    }
    groups
}

fn kimi_usages_url(base_url: &str) -> Option<String> {
    let base = base_url.trim().trim_end_matches('/');
    let url = reqwest::Url::parse(base).ok()?;
    let host = url.host_str()?.to_ascii_lowercase();
    if !["api.kimi.com", "api.kimi.ai"].contains(&host.as_str()) {
        return None;
    }
    let path = url.path().trim_end_matches('/');
    if !path.starts_with("/coding") {
        return None;
    }
    let origin = url.origin().ascii_serialization();
    // Some Kimi Code presets already include the `/v1` segment; appending the
    // full `/v1/usages` would then hit `/v1/v1/usages` and 404.
    let suffix = if path.ends_with("/v1") { "/usages" } else { "/v1/usages" };
    Some(format!("{origin}{path}{suffix}"))
}

fn is_official_kimi(channel: &UsageChannelInput) -> bool {
    let base = channel.base_url.as_deref().unwrap_or("").trim();
    if base.is_empty() {
        return false;
    }
    kimi_usages_url(base).is_some() && matches!(channel.kind.as_str(), "kimi" | "anthropic")
}

async fn fetch_kimi_usage(client: &reqwest::Client, channel: &UsageChannelInput) -> ProviderUsageEntry {
    let id = channel.id.clone();
    let title = channel.name.clone();
    let subtitle = "Kimi Code 官方 API".to_owned();
    let probe = async {
        let key = channel
            .api_key
            .as_deref()
            .map(str::trim)
            .filter(|key| !key.is_empty())
            .ok_or("该渠道未配置 API Key。")?;
        let url = kimi_usages_url(channel.base_url.as_deref().unwrap_or(""))
            .ok_or("渠道地址不是 Kimi Code 官方接口。")?;
        let response = client
            .get(url)
            .header("Authorization", format!("Bearer {key}"))
            .header("Accept", "application/json")
            .timeout(HTTP_TIMEOUT)
            .send()
            .await
            .and_then(reqwest::Response::error_for_status)
            .map_err(|err| http_error("查询 Kimi Code 用量失败", err))?;
        let payload: Value = read_json(response, "Kimi Code 用量").await?;
        let groups = kimi_groups(&payload);
        if groups.is_empty() {
            return Err("Kimi Code 用量返回为空。".to_owned());
        }
        Ok(groups)
    };
    match probe.await {
        Ok(groups) => ok_entry(id, title, subtitle, groups, None),
        Err(err) => error_entry_owned(id, title, subtitle, err),
    }
}

/* ---------- z.ai / GLM Coding Plan 官方配额 ---------- */

fn zai_quota_url(base_url: Option<&str>) -> Option<String> {
    let base = base_url
        .map(str::trim)
        .filter(|base| !base.is_empty())
        .unwrap_or("https://api.z.ai");
    let url = reqwest::Url::parse(base).ok()?;
    let host = url.host_str()?.to_ascii_lowercase();
    if !["api.z.ai", "open.bigmodel.cn"].contains(&host.as_str()) {
        return None;
    }
    let origin = url.origin().ascii_serialization();
    Some(format!("{origin}/api/monitor/usage/quota/limit"))
}

fn is_official_zai(channel: &UsageChannelInput) -> bool {
    channel.kind == "zcode" && zai_quota_url(channel.base_url.as_deref()).is_some()
}

fn zai_duration_minutes(limit: &Value) -> Option<i64> {
    let unit = limit["unit"].as_str()?.to_ascii_lowercase();
    let number = limit["number"].as_i64()?;
    let window = json!({"duration": number, "timeUnit": unit});
    duration_minutes(&window)
}

fn zai_groups(payload: &Value) -> Vec<UsageGroup> {
    let data = &payload["data"];
    let limits = match data["limits"].as_array() {
        Some(limits) => limits,
        None => return Vec::new(),
    };
    let buckets = limits
        .iter()
        .filter_map(|limit| {
            let percentage = number_from(&limit["percentage"])?;
            let limit_type = limit["type"].as_str().unwrap_or("");
            let (name, window) = if limit_type == "TIME_LIMIT" {
                ("MCP 限额".to_owned(), "hourly".to_owned())
            } else {
                window_label(zai_duration_minutes(limit))
            };
            let reset_time = limit["nextResetTime"]
                .as_i64()
                .filter(|epoch| *epoch > 0)
                .map(epoch_to_iso)
                .or_else(|| parse_reset_time(&limit["nextResetTime"]));
            Some(UsageBucket {
                name,
                window,
                remaining_fraction: Some((1.0 - percentage / 100.0).clamp(0.0, 1.0)),
                reset_time,
            })
        })
        .collect::<Vec<_>>();
    if buckets.is_empty() {
        return Vec::new();
    }
    let plan = data["planName"]
        .as_str()
        .or_else(|| data["plan"].as_str())
        .or_else(|| data["plan_type"].as_str())
        .unwrap_or("GLM Coding Plan");
    vec![UsageGroup {
        name: plan.to_owned(),
        description: String::new(),
        buckets,
    }]
}

async fn fetch_zai_quota(client: &reqwest::Client, channel: &UsageChannelInput) -> ProviderUsageEntry {
    let id = channel.id.clone();
    let title = channel.name.clone();
    let subtitle = "z.ai 官方 API".to_owned();
    let probe = async {
        let key = channel
            .api_key
            .as_deref()
            .map(str::trim)
            .filter(|key| !key.is_empty())
            .ok_or("该渠道未配置 API Key。")?;
        let url = zai_quota_url(channel.base_url.as_deref()).ok_or("渠道地址不是 z.ai 官方接口。")?;
        let response = client
            .get(url)
            .header("Authorization", format!("Bearer {key}"))
            .header("Accept", "application/json")
            .timeout(HTTP_TIMEOUT)
            .send()
            .await
            .and_then(reqwest::Response::error_for_status)
            .map_err(|err| http_error("查询 z.ai 配额失败", err))?;
        let payload: Value = read_json(response, "z.ai 配额").await?;
        let groups = zai_groups(&payload);
        if groups.is_empty() {
            return Err("z.ai 配额返回为空。".to_owned());
        }
        Ok(groups)
    };
    match probe.await {
        Ok(groups) => ok_entry(id, title, subtitle, groups, None),
        Err(err) => error_entry_owned(id, title, subtitle, err),
    }
}

fn error_entry_owned(
    id: String,
    title: String,
    subtitle: String,
    error: String,
) -> ProviderUsageEntry {
    ProviderUsageEntry {
        id,
        title,
        subtitle,
        status: "error",
        error: Some(error),
        groups: Vec::new(),
        balance: None,
        fetched_at: now_millis(),
    }
}

fn is_official_deepseek(channel: &UsageChannelInput) -> bool {
    if channel.kind != "deepseek-harness" {
        return false;
    }
    let base = channel.base_url.as_deref().unwrap_or("").trim();
    if base.is_empty() {
        return true;
    }
    // Host-only match: the channel may legitimately carry the `/anthropic`
    // path (Anthropic-compatible gateway) and still be the official account.
    reqwest::Url::parse(base)
        .ok()
        .is_some_and(|url| is_deepseek_host(url.host_str()))
}

#[tauri::command]
pub(crate) async fn fetch_provider_usage(
    channels: Vec<UsageChannelInput>,
    gemini_google_account: bool,
) -> Result<Vec<ProviderUsageEntry>, String> {
    let client = http_client()?;
    let deepseek: Vec<&UsageChannelInput> = channels.iter().filter(|c| is_official_deepseek(c)).collect();
    let kimi: Vec<&UsageChannelInput> = channels.iter().filter(|c| is_official_kimi(c)).collect();
    let zai: Vec<&UsageChannelInput> = channels.iter().filter(|c| is_official_zai(c)).collect();

    let gemini = gemini_google_account.then(|| std::thread::spawn(fetch_gemini_usage_blocking));
    let claude = fetch_claude_code_usage(&client);
    let codex = fetch_codex_usage(&client);
    let grok = fetch_grok_usage(&client);

    let mut entries: Vec<ProviderUsageEntry> = Vec::new();
    let mut channel_entries = Vec::new();
    for channel in deepseek {
        channel_entries.push(fetch_deepseek_balance(&client, channel).await);
    }
    for channel in kimi {
        channel_entries.push(fetch_kimi_usage(&client, channel).await);
    }
    for channel in zai {
        channel_entries.push(fetch_zai_quota(&client, channel).await);
    }
    if let Some(entry) = claude.await {
        entries.push(entry);
    }
    if let Some(entry) = codex.await {
        entries.push(entry);
    }
    if let Some(handle) = gemini {
        if let Ok(Some(entry)) = handle.join() {
            entries.push(entry);
        }
    }
    if let Some(entry) = grok.await {
        entries.push(entry);
    }
    entries.extend(channel_entries);
    Ok(entries)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_claude_oauth_usage_windows() {
        let payload = json!({
            "five_hour": {"utilization": 21.0, "resets_at": "2026-12-02T16:55:42Z"},
            "seven_day": {"utilization": 74.4, "resets_at": "2026-12-08T07:10:12Z"},
            "seven_day_o_m": {"utilization": 3.0, "resets_at": "2026-12-08T07:10:12Z"}
        });
        let groups = claude_groups(&payload);
        assert_eq!(groups.len(), 1);
        let buckets = &groups[0].buckets;
        assert_eq!(buckets[0].name, "5 小时限额");
        assert_eq!(buckets[0].window, "5h");
        assert_eq!(buckets[0].remaining_fraction, Some(0.79));
        assert_eq!(
            buckets[1].remaining_fraction.map(|v| (v * 1000.0).round() / 1000.0),
            Some(0.256)
        );
        assert_eq!(buckets[2].name, "o m");
        assert_eq!(buckets[2].window, "weekly");
    }

    #[test]
    fn codex_usage_maps_primary_and_secondary_windows() {
        let payload = json!({
            "plan_type": "plus",
            "rate_limit": {
                "primary_window": {"used_percent": 14.0, "reset_at": 1764728942},
                "secondary_window": {"used_percent": 53.5, "reset_at": 1767903012}
            },
            "additional_rate_limits": [
                {"limit_name": "GPT-6-Codex-Spark",
                 "primary_window": {"used_percent": 0, "reset_at": 1764728942}}
            ]
        });
        let groups = codex_groups(&payload);
        assert_eq!(groups.len(), 2);
        assert_eq!(groups[0].name, "Codex 额度（plus）");
        let main = &groups[0].buckets;
        assert_eq!(main[0].window, "5h");
        assert_eq!(main[0].remaining_fraction, Some(0.86));
        assert_eq!(main[0].reset_time.as_deref(), Some("2025-12-03T02:29:02Z"));
        assert_eq!(main[1].window, "weekly");
        assert_eq!(groups[1].name, "GPT-6-Codex-Spark");
        assert_eq!(groups[1].buckets.len(), 1);
    }

    #[test]
    fn parses_agy_usage_json() {
        let output = r#"{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[
            {"name":"Gemini Models","description":"Models within this group: Gemini 4 Neon",
             "buckets":[
                {"id":"gemini-weekly","name":"Weekly Limit Remaining","window":"weekly","remaining_fraction":0.4664,"reset_time":"2026-12-08T07:10:12Z"},
                {"id":"gemini-5h","name":"Five Hour Limit Remaining","window":"5h","remaining_fraction":0.7876,"reset_time":"2026-12-02T16:55:42Z"}]},
            {"name":"Claude and GPT models","description":"",
             "buckets":[{"id":"3p-weekly","name":"Weekly Limit Remaining","window":"weekly","remaining_fraction":1,"reset_time":"1970-01-01T00:00:00Z"}]}]}}}"#;
        let groups = agy_groups(output).unwrap();
        assert_eq!(groups.len(), 2);
        assert_eq!(groups[0].buckets[0].remaining_fraction, Some(0.4664));
        // The 1970 sentinel reset time is dropped.
        assert_eq!(groups[1].buckets[0].reset_time, None);
    }

    #[test]
    fn grok_billing_maps_weekly_credit_usage() {
        let payload = json!({
            "config": {
                "currentPeriod": {
                    "type": "USAGE_PERIOD_TYPE_WEEKLY",
                    "start": "2026-12-20T09:30:11.273+00:00",
                    "end": "2026-12-27T09:30:11.273+00:00"
                },
                "creditUsagePercent": 8.0,
                "productUsage": [{"product": "GrokBuild", "usagePercent": 8.0}],
                "isUnifiedBillingUser": true,
                "prepaidBalance": {"val": 1945},
                "additionalUsageLimit": {
                    "state": "STATE_NONE",
                    "spent": {"val": 56},
                    "resetsAt": "2027-01-01T00:00:00+00:00"
                }
            }
        });
        let groups = grok_groups(&payload);
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].name, "Grok 额度");
        let bucket = &groups[0].buckets[0];
        assert_eq!(bucket.name, "每周限额");
        assert_eq!(bucket.window, "weekly");
        assert_eq!(bucket.remaining_fraction, Some(0.92));
        assert_eq!(
            bucket.reset_time.as_deref(),
            Some("2026-12-27T09:30:11.273+00:00")
        );
        let balance = grok_balance(&payload).expect("prepaid balance");
        assert_eq!(balance.kind.as_deref(), Some("prepaid"));
        assert_eq!(balance.currency, "USD");
        assert_eq!(balance.total, "19.45");
        assert_eq!(balance.topped_up, "19.45");
        assert!(balance.available);
        assert_eq!(balance.spent.as_deref(), Some("0.56"));
        assert_eq!(
            balance.spent_resets_at.as_deref(),
            Some("2027-01-01T00:00:00+00:00")
        );
    }

    #[test]
    fn grok_balance_accepts_ondemand_spent_and_hides_when_absent() {
        let legacy = json!({
            "config": {
                "prepaidBalance": {"val": 0},
                "onDemandUsed": {"val": 1250}
            }
        });
        let balance = grok_balance(&legacy).expect("legacy prepaid");
        assert_eq!(balance.total, "0.00");
        assert!(!balance.available);
        assert_eq!(balance.spent.as_deref(), Some("12.50"));
        assert!(grok_balance(&json!({"config": {"creditUsagePercent": 1}})).is_none());
    }

    #[test]
    fn grok_billing_falls_back_to_product_usage_and_monthly_period() {
        let payload = json!({
            "config": {
                "currentPeriod": {"type": "USAGE_PERIOD_TYPE_MONTHLY"},
                "productUsage": [{"product": "GrokBuild", "usagePercent": 125}],
                "billingPeriodEnd": "2027-01-01T00:00:00Z"
            }
        });
        let groups = grok_groups(&payload);
        let bucket = &groups[0].buckets[0];
        assert_eq!(bucket.name, "每月限额");
        assert_eq!(bucket.window, "monthly");
        assert_eq!(bucket.remaining_fraction, Some(0.0));
        assert_eq!(bucket.reset_time.as_deref(), Some("2027-01-01T00:00:00Z"));
        assert!(grok_groups(&json!({"config": {}})).is_empty());
    }

    #[test]
    fn deepseek_balance_url_defaults_to_official_host() {
        assert_eq!(
            deepseek_balance_url(None),
            "https://api.deepseek.com/user/balance"
        );
        assert_eq!(
            deepseek_balance_url(Some("https://api.deepseek.com/")),
            "https://api.deepseek.com/user/balance"
        );
        // Anthropic-compatible channel path still resolves to the account balance.
        assert_eq!(
            deepseek_balance_url(Some("https://api.deepseek.com/anthropic")),
            "https://api.deepseek.com/user/balance"
        );
        let official = UsageChannelInput {
            id: "p".into(),
            kind: "deepseek-harness".into(),
            name: "MyDeepSeek".into(),
            base_url: Some("https://api.deepseek.com".into()),
            api_key: None,
        };
        let official_anthropic = UsageChannelInput {
            id: "pa".into(),
            kind: "deepseek-harness".into(),
            name: "DeepSeekHarness".into(),
            base_url: Some("https://api.deepseek.com/anthropic".into()),
            api_key: None,
        };
        let relay = UsageChannelInput {
            id: "k".into(),
            kind: "deepseek-harness".into(),
            name: "Kuro".into(),
            base_url: Some("https://ai-gateway.kurogames.com".into()),
            api_key: None,
        };
        let other_kind = UsageChannelInput {
            id: "a".into(),
            kind: "anthropic".into(),
            name: "x".into(),
            base_url: None,
            api_key: None,
        };
        assert!(is_official_deepseek(&official));
        assert!(is_official_deepseek(&official_anthropic));
        assert!(!is_official_deepseek(&relay));
        assert!(!is_official_deepseek(&other_kind));
    }

    #[test]
    fn epoch_seconds_convert_to_iso() {
        assert_eq!(epoch_seconds_to_iso(0), "1970-01-01T00:00:00Z");
        assert_eq!(
            epoch_seconds_to_iso(1764728942),
            "2025-12-03T02:29:02Z"
        );
    }

    #[test]
    fn kimi_usage_maps_total_and_window_limits() {
        let payload = json!({
            "usage": {"limit": "1000000", "used": "200000", "remaining": "800000", "resetTime": "2026-12-08T07:10:12Z"},
            "limits": [
                {"window": {"duration": 5, "timeUnit": "hour"}, "detail": {"limit": "50000", "used": "10000", "remaining": "40000", "resetTime": 1764742542}},
                {"window": {"duration": 1, "timeUnit": "week"}, "detail": {"limit": "400000", "used": "0", "remaining": "400000", "resetTime": "2026-12-09T00:00:00Z"}}
            ]
        });
        let groups = kimi_groups(&payload);
        assert_eq!(groups.len(), 1);
        let buckets = &groups[0].buckets;
        assert_eq!(buckets[0].name, "总用量");
        assert_eq!(buckets[0].remaining_fraction, Some(0.8));
        assert_eq!(buckets[1].name, "5 小时限额");
        assert_eq!(buckets[1].window, "5h");
        assert_eq!(buckets[1].reset_time.as_deref(), Some("2025-12-03T06:15:42Z"));
        assert_eq!(buckets[2].window, "weekly");
    }

    #[test]
    fn kimi_official_detection_accepts_both_hosts_and_kinds() {
        let kimi_kind = UsageChannelInput {
            id: "k1".into(), kind: "kimi".into(), name: "MyKimiCode".into(),
            base_url: Some("https://api.kimi.com/coding/".into()), api_key: None,
        };
        let anthropic_kind = UsageChannelInput {
            id: "k2".into(), kind: "anthropic".into(), name: "MyKimiCC".into(),
            base_url: Some("https://api.kimi.ai/coding/".into()), api_key: None,
        };
        let relay = UsageChannelInput {
            id: "k3".into(), kind: "kimi".into(), name: "KuroKimi".into(),
            base_url: Some("https://ai-gateway.kurogames.com".into()), api_key: None,
        };
        let moonshot = UsageChannelInput {
            id: "k4".into(), kind: "kimi".into(), name: "Moonshot".into(),
            base_url: Some("https://api.moonshot.cn/anthropic".into()), api_key: None,
        };
        assert!(is_official_kimi(&kimi_kind));
        assert!(is_official_kimi(&anthropic_kind));
        assert!(!is_official_kimi(&relay));
        assert!(!is_official_kimi(&moonshot));
        assert_eq!(
            kimi_usages_url("https://api.kimi.ai/coding/"),
            Some("https://api.kimi.ai/coding/v1/usages".to_owned())
        );
        // A preset that already carries `/v1` must not become `/v1/v1/usages`.
        assert_eq!(
            kimi_usages_url("https://api.kimi.com/coding/v1"),
            Some("https://api.kimi.com/coding/v1/usages".to_owned())
        );
        assert_eq!(
            kimi_usages_url("https://api.kimi.com/coding/v1/"),
            Some("https://api.kimi.com/coding/v1/usages".to_owned())
        );
        assert_eq!(
            kimi_usages_url("https://api.kimi.com/coding/"),
            Some("https://api.kimi.com/coding/v1/usages".to_owned())
        );
        assert_eq!(kimi_usages_url("https://api.kimi.com/v1"), None);
    }

    #[test]
    fn zai_quota_maps_percentage_windows() {
        let payload = json!({
            "code": 200,
            "data": {
                "planName": "GLM Coding Pro",
                "limits": [
                    {"type": "TOKENS_LIMIT", "percentage": 13, "usage": 2000000, "currentValue": 260000,
                     "nextResetTime": 1764728942000i64, "unit": "hour", "number": 5},
                    {"type": "TIME_LIMIT", "percentage": 0, "nextResetTime": 1764730000i64, "unit": "hour", "number": 1}
                ]
            }
        });
        let groups = zai_groups(&payload);
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].name, "GLM Coding Pro");
        let buckets = &groups[0].buckets;
        assert_eq!(buckets[0].name, "5 小时限额");
        assert_eq!(buckets[0].remaining_fraction, Some(0.87));
        assert_eq!(buckets[0].reset_time.as_deref(), Some("2025-12-03T02:29:02Z"));
        assert_eq!(buckets[1].name, "MCP 限额");
        let official = UsageChannelInput {
            id: "z".into(), kind: "zcode".into(), name: "ZCode/GLM".into(),
            base_url: Some("https://api.z.ai".into()), api_key: None,
        };
        let relay = UsageChannelInput {
            id: "k".into(), kind: "zcode".into(), name: "Kuro".into(),
            base_url: Some("https://ai-gateway.kurogames.com".into()), api_key: None,
        };
        assert!(is_official_zai(&official));
        assert!(!is_official_zai(&relay));
        assert_eq!(
            zai_quota_url(Some("https://api.z.ai")),
            Some("https://api.z.ai/api/monitor/usage/quota/limit".to_owned())
        );
    }
}
