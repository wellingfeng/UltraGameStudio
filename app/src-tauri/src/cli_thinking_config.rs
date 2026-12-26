//! 思考档位下发到各 CLI 时的纯函数配置构造（Kimi / Grok / ZCode / MiniMax）。
//! 集中在这里便于脱离子进程单测，lib.rs 只负责写临时文件、挂 TempFileGuard
//! 和注入 env / args。

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde_json::{json, Value};

fn env_str<'a>(env: Option<&'a HashMap<String, String>>, key: &str) -> Option<&'a str> {
    env.and_then(|vars| vars.get(key))
        .map(|value| value.trim())
        .filter(|value| !value.is_empty())
}

fn non_default(value: &str) -> Option<&str> {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("default") {
        None
    } else {
        Some(trimmed)
    }
}

/// 优先取前端 `ThinkingPlan`（按通道匹配）里的 `wire` 拼写，其次退回
/// `UGS_THINKING_LEVEL`。两者都过滤空串与 `"default"`。
pub fn selected_wire_effort(
    plan: Option<&crate::dsh_log::ThinkingPlan>,
    thinking_level: Option<&str>,
    channel: &str,
) -> Option<String> {
    if let Some(plan) = plan {
        if plan.channel == channel {
            if let Some(wire) = plan.wire.as_deref().and_then(non_default) {
                return Some(wire.to_string());
            }
        }
    }
    thinking_level.and_then(non_default).map(str::to_string)
}

/// Kimi Code CLI 的 `KIMI_MODEL_THINKING_EFFORT`：直接收 low/medium/high/xhigh/max/off。
pub fn kimi_effort(
    plan: Option<&crate::dsh_log::ThinkingPlan>,
    thinking_level: Option<&str>,
) -> Option<String> {
    selected_wire_effort(plan, thinking_level, "cli-kimi-effort").map(|value| {
        if value.eq_ignore_ascii_case("disabled") {
            "off".to_string()
        } else {
            value
        }
    })
}

/// Grok CLI `--reasoning-effort` 只接受这四个词（grok clap 枚举校验，其它词直接报错）。
pub fn grok_effort(
    plan: Option<&crate::dsh_log::ThinkingPlan>,
    thinking_level: Option<&str>,
) -> Option<String> {
    selected_wire_effort(plan, thinking_level, "cli-grok-effort")
        .filter(|value| matches!(value.as_str(), "low" | "medium" | "high" | "xhigh"))
}

/// ZCode 原生 `reasoningLevel` 拼写（`off` 映射为 `disabled`）。
pub fn zcode_wire_effort(
    plan: Option<&crate::dsh_log::ThinkingPlan>,
    thinking_level: Option<&str>,
) -> Option<String> {
    selected_wire_effort(plan, thinking_level, "cli-zcode-effort").map(|value| {
        if value == "off" {
            "disabled".to_string()
        } else {
            value
        }
    })
}

/// 选中模型的完整标识（保留 `provider/model` 形式）；缺省退回 `ZCODE_MODEL`。
pub fn zcode_model_string(
    model: Option<&str>,
    env: Option<&HashMap<String, String>>,
) -> Option<String> {
    model
        .and_then(non_default)
        .or_else(|| env_str(env, "ZCODE_MODEL"))
        .map(str::to_string)
}

pub fn zcode_provider_and_model(selected: &str) -> (String, String) {
    match selected.split_once('/') {
        Some((provider, id)) if !provider.trim().is_empty() && !id.trim().is_empty() => {
            (provider.trim().to_string(), id.trim().to_string())
        }
        _ => ("zai".to_string(), selected.trim().to_string()),
    }
}

/// 未显式选档时的安全默认 `reasoningLevel`（必须是该模型 `values` 集合内的值：
/// ZCode 内置兜底规则 `.*` 给所有模型 `disabled/enabled`，故兜底 `enabled` 恒合法）。
pub fn zcode_default_reasoning_level(model_id: &str) -> String {
    let id = model_id.trim().to_ascii_lowercase();
    if id.starts_with("glm-5.2") || id.starts_with("glm-5.3") || id.starts_with("glm-5.4") {
        return "max".to_string();
    }
    if id.starts_with("glm-4") || id == "glm-5" || id.starts_with("glm-5-turbo") || id.starts_with("glm-5.1") {
        return "enabled".to_string();
    }
    if id.starts_with("k3") || id.starts_with("kimi-k3") || id.starts_with("gpt-") || id.starts_with("claude-") || id.starts_with("deepseek-") {
        return "high".to_string();
    }
    "enabled".to_string()
}

/// `session/setModel`（同时更新 reasoningLevel 与 thoughtLevel）或
/// `session/setThoughtLevel` 请求。注意 params 绝不能带 `workspace`
/// （app-server schema 严格拒绝多余键），也不含与启动响应冲突的 id。
pub fn zcode_set_reasoning_message(
    session_id: &str,
    model: Option<&str>,
    effort: Option<&str>,
) -> Option<Value> {
    if let Some(selected) = model.map(str::trim).filter(|value| !value.is_empty()) {
        let (provider, id) = zcode_provider_and_model(selected);
        let level = effort
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| zcode_default_reasoning_level(&id));
        return Some(json!({
            "id": "ugs-zcode-set-model",
            "method": "session/setModel",
            "params": {
                "sessionId": session_id,
                "model": {
                    "providerId": provider,
                    "modelId": id,
                    "options": { "reasoningLevel": level }
                }
            }
        }));
    }
    effort
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(|level| {
            json!({
                "id": "ugs-zcode-set-thought",
                "method": "session/setThoughtLevel",
                "params": {
                    "sessionId": session_id,
                    "thoughtLevel": level
                }
            })
        })
}

/// 构造 `session/create` 的 params：只要带 `model` 就必须同时给
/// `model.options.reasoningLevel`（否则 ZCode 抛 Reasoning level is required）。
pub fn zcode_session_create_params(
    workspace: &Value,
    mode: &str,
    model: Option<&str>,
    effort: Option<&str>,
) -> Value {
    let mut params = json!({ "workspace": workspace, "mode": mode });
    if let Some(selected) = model.map(str::trim).filter(|value| !value.is_empty()) {
        let (provider, id) = zcode_provider_and_model(selected);
        let level = effort
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| zcode_default_reasoning_level(&id));
        params["model"] = json!({
            "providerId": provider,
            "modelId": id,
            "options": { "reasoningLevel": level }
        });
        params["thoughtLevel"] = json!(level);
    } else if let Some(level) = effort.map(str::trim).filter(|value| !value.is_empty()) {
        params["thoughtLevel"] = json!(level);
    }
    params
}

/// ZCode v2 注册表（`~/.zcode/v2/provider_config.json`）合并：以用户现有文件为底，
/// 把渠道的 apiKey / baseUrl 与选中模型合入目标 provider 规则，产出临时 JSON。
/// 不修改用户磁盘上的原文件。
pub fn zcode_personal_provider_json(
    existing_json: Option<&str>,
    api_key: Option<&str>,
    base_url: Option<&str>,
    model: Option<&(String, String)>,
) -> String {
    let mut root: Value = existing_json
        .and_then(|text| serde_json::from_str::<Value>(text).ok())
        .filter(|value| value.is_object())
        .unwrap_or_else(|| json!({ "schemaVersion": 1 }));
    if root.get("config").and_then(Value::as_object).is_none() {
        root["config"] = json!({});
    }
    let config = root["config"].as_object_mut().expect("config object");
    if config.get("modelConfigRules").is_none() {
        config.insert(
            "modelConfigRules".into(),
            json!({ "providerModelRules": [], "manualProviderModelRules": [] }),
        );
    }
    if config.get("providerConfigRules").and_then(Value::as_object).is_none() {
        config.insert("providerConfigRules".into(), json!({ "providerRules": [] }));
    }
    if !config["providerConfigRules"]
        .get("providerRules")
        .map(Value::is_array)
        .unwrap_or(false)
    {
        config["providerConfigRules"] = json!({ "providerRules": [] });
    }
    let rules = config["providerConfigRules"]["providerRules"]
        .as_array_mut()
        .expect("providerRules array");

    let target_provider = model
        .map(|(provider, _)| provider.as_str())
        .unwrap_or("zai");
    let pos = rules.iter().position(|rule| {
        rule.get("providerId").and_then(Value::as_str) == Some(target_provider)
    });
    let index = match pos {
        Some(index) => index,
        None => {
            rules.push(json!({
                "providerId": target_provider,
                "providerName": target_provider,
                "config": {
                    "group": "standard-personal",
                    "access": { "type": "api-key" },
                    "api": { "type": "anthropic-messages" },
                    "personalModelIds": [],
                    "modelOrder": []
                }
            }));
            rules.len() - 1
        }
    };
    let rule_config = &mut rules[index]["config"];
    if rule_config.get("access").map(Value::is_object) != Some(true) {
        rule_config["access"] = json!({ "type": "api-key" });
    }
    if let Some(key) = api_key.map(str::trim).filter(|value| !value.is_empty()) {
        rule_config["access"]["type"] = json!("api-key");
        rule_config["access"]["apiKey"] = json!(key);
    }
    if rule_config.get("api").map(Value::is_object) != Some(true) {
        rule_config["api"] = json!({ "type": "anthropic-messages" });
    }
    if let Some(url) = base_url.map(str::trim).filter(|value| !value.is_empty()) {
        if rule_config["api"].get("type").and_then(Value::as_str).is_none() {
            rule_config["api"]["type"] = json!("anthropic-messages");
        }
        rule_config["api"]["baseUrl"] = json!(url);
    }
    if let Some((provider, model_id)) = model {
        if provider == target_provider && !model_id.trim().is_empty() {
            for key in ["personalModelIds", "modelOrder"] {
                if !rule_config.get(key).map(Value::is_array).unwrap_or(false) {
                    rule_config[key] = json!([]);
                }
                let arr = rule_config[key].as_array_mut().expect("model id array");
                let exists = arr.iter().any(|item| item.as_str() == Some(model_id.as_str()));
                if !exists {
                    arr.push(json!(model_id));
                }
            }
        }
    }
    serde_json::to_string_pretty(&root).unwrap_or_else(|_| "{}".to_string())
}

/// 查找 ZCode builtin 注册表 JSON：优先 `~/.zcode/v2/runtime/provider/**` 下最新
/// 修改的 `zcode-builtin.json`，退回随包分发的 `vendor/provider/zcode-builtin.json`。
pub fn find_zcode_builtin_json(home: &Path, zcode_node_entry: Option<&str>) -> Option<PathBuf> {
    fn collect(dir: &Path, depth: usize, out: &mut Vec<(std::time::SystemTime, PathBuf)>) {
        if depth > 6 {
            return;
        }
        let Ok(entries) = std::fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                collect(&path, depth + 1, out);
            } else if path.file_name().and_then(|name| name.to_str()) == Some("zcode-builtin.json") {
                let mtime = entry
                    .metadata()
                    .and_then(|meta| meta.modified())
                    .unwrap_or(std::time::UNIX_EPOCH);
                out.push((mtime, path));
            }
        }
    }

    let mut found = Vec::new();
    collect(&home.join(".zcode").join("v2").join("runtime").join("provider"), 0, &mut found);
    found.sort_by_key(|(mtime, _)| *mtime);
    if let Some((_, path)) = found.into_iter().next_back() {
        return Some(path);
    }
    if let Some(entry) = zcode_node_entry {
        if let Some(parent) = Path::new(entry).parent() {
            let bundled = parent.join("provider").join("zcode-builtin.json");
            if bundled.is_file() {
                return Some(bundled);
            }
        }
    }
    None
}

fn toml_string(value: &str) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| "\"\"".to_string())
}

/// 把用户填写的 Grok 网关 base_url 归一成带 `/v1` 的形式（Grok 在 base_url 后拼 `/chat/completions`）。
pub fn grok_models_base_url(raw: &str) -> String {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return trimmed.to_string();
    }
    if let Some((_origin, path)) = trimmed.split_once("://") {
        let has_path = path.contains('/');
        if !has_path {
            return format!("{trimmed}/v1");
        }
    }
    trimmed.to_string()
}

/// 自定义网关 Grok 的隔离 `config.toml`：显式声明模型 `reasoning_efforts`，否则
/// grok 从 `/models` 拉不到该元数据会警告并忽略 `--reasoning-effort`；同时指定
/// `env_key = "XAI_API_KEY"`，避免 grok 回退用 OAuth token 打第三方网关造成 401。
pub fn grok_custom_config_toml(base_url_with_v1: &str, model: &str) -> String {
    let base = grok_models_base_url(base_url_with_v1);
    format!(
        "[endpoints]\nmodels_base_url = {}\n\n[model.{}]\nmodel = {}\nbase_url = {}\nname = {}\nenv_key = \"XAI_API_KEY\"\napi_backend = \"chat_completions\"\nsupports_reasoning_effort = true\nreasoning_efforts = [\"low\", \"medium\", \"high\", \"xhigh\"]\ncontext_window = 500000\n\n[marketplace]\ndefault_skills_installs_purged = true\n",
        toml_string(&base),
        toml_string(model),
        toml_string(model),
        toml_string(&base),
        toml_string(model),
    )
}

/// 稳定的每网关独立 `GROK_HOME`（保留 sessions 以支持 `--resume`，不污染用户 `~/.grok`）。
pub fn grok_custom_home_dir(home: &Path, base_url_with_v1: &str) -> PathBuf {
    use std::hash::{Hash, Hasher};
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    grok_models_base_url(base_url_with_v1).hash(&mut hasher);
    let dir = home
        .join(".ultragamestudio")
        .join("grok-cli-home")
        .join(format!("{:016x}", hasher.finish()));
    let _ = std::fs::create_dir_all(&dir);
    dir
}

fn yaml_key(value: &str) -> serde_yaml::Value {
    serde_yaml::Value::String(value.to_string())
}

fn yaml_map_get<'a>(map: &'a serde_yaml::Mapping, key: &str) -> Option<&'a serde_yaml::Value> {
    map.get(&serde_yaml::Value::String(key.to_string()))
}

fn yaml_map_get_mut<'a>(
    map: &'a mut serde_yaml::Mapping,
    key: &str,
) -> Option<&'a mut serde_yaml::Value> {
    map.get_mut(&serde_yaml::Value::String(key.to_string()))
}

fn insert_yaml(map: &mut serde_yaml::Mapping, key: &str, value: serde_yaml::Value) {
    map.insert(serde_yaml::Value::String(key.to_string()), value);
}

/// 从模型标识取裸模型 id（去掉 `provider:` / `provider/` 前缀与 `#variant` 后缀）。
pub fn mcode_bare_model_id(raw: &str) -> String {
    let without_variant = raw.trim().split('#').next().unwrap_or(raw.trim());
    let tail = without_variant
        .rsplit_once('/')
        .map(|(_, tail)| tail)
        .unwrap_or(without_variant);
    tail.trim().to_string()
}

/// 生成 MiniMax mcode 本次运行专用的临时 `config.yaml`：
/// - 新建/覆盖 `custom_provider.ugs`，`models.<model>` 显式带
///   `thinking.effortOptions`（否则 mcode 本地校验 `--effort` 直接 exit 2）；
/// - `defaultModel` 指向 `custom_provider:ugs/<model>`；
/// - apiKey 优先取渠道传入值，缺失时退回用户现有 `custom_provider` 里的 Key。
/// 找不到任何可用 apiKey 时返回 `Ok(None)`，调用方退回原有行为。
pub fn mcode_thinking_config_yaml(
    base_yaml: Option<&str>,
    model_id: &str,
    base_url: Option<&str>,
    api_key: Option<&str>,
    default_effort: &str,
) -> Result<Option<String>, String> {
    let mut root: serde_yaml::Value = base_yaml
        .and_then(|text| serde_yaml::from_str::<serde_yaml::Value>(text).ok())
        .filter(|value| value.is_mapping())
        .unwrap_or_else(|| serde_yaml::Value::Mapping(serde_yaml::Mapping::new()));
    let root_map = root.as_mapping_mut().expect("root mapping");

    let existing_custom = root_map
        .get(&yaml_key("custom_provider"))
        .and_then(serde_yaml::Value::as_mapping);

    // 挑一个有完整 models / apiKey 的现有 custom_provider 条目做模板。
    let mut template_provider: Option<&serde_yaml::Mapping> = None;
    let mut fallback_key: Option<String> = None;
    let mut fallback_base_url: Option<String> = None;
    if let Some(custom) = existing_custom {
        for (_, value) in custom {
            let Some(provider_map) = value.as_mapping() else {
                continue;
            };
            if template_provider.is_none() {
                template_provider = Some(provider_map);
            }
            if let Some(options) = yaml_map_get(provider_map, "options").and_then(serde_yaml::Value::as_mapping) {
                if fallback_key.is_none() {
                    fallback_key = yaml_map_get(options, "apiKey")
                        .and_then(serde_yaml::Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string);
                }
                if fallback_base_url.is_none() {
                    fallback_base_url = yaml_map_get(options, "baseURL")
                        .and_then(serde_yaml::Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string);
                }
            }
            let has_target_model = yaml_map_get(provider_map, "models")
                .and_then(serde_yaml::Value::as_mapping)
                .and_then(|models| models.get(&yaml_key(model_id)))
                .is_some();
            if has_target_model {
                template_provider = Some(provider_map);
                if let Some(options) = yaml_map_get(provider_map, "options").and_then(serde_yaml::Value::as_mapping) {
                    if let Some(key) = yaml_map_get(options, "apiKey").and_then(serde_yaml::Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                        fallback_key = Some(key.to_string());
                    }
                    if let Some(url) = yaml_map_get(options, "baseURL").and_then(serde_yaml::Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                        fallback_base_url = Some(url.to_string());
                    }
                }
                break;
            }
        }
    }

    let resolved_key = api_key
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or(fallback_key);
    let Some(resolved_key) = resolved_key else {
        return Ok(None);
    };
    let resolved_base_url = base_url
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or(fallback_base_url);

    let mut provider_map = template_provider
        .cloned()
        .unwrap_or_else(serde_yaml::Mapping::new);
    insert_yaml(&mut provider_map, "name", yaml_key("UGS Thinking"));
    insert_yaml(&mut provider_map, "kind", yaml_key("custom"));
    insert_yaml(&mut provider_map, "enabled", serde_yaml::Value::Bool(true));
    if yaml_map_get(&provider_map, "api").and_then(serde_yaml::Value::as_str).is_none() {
        insert_yaml(&mut provider_map, "api", yaml_key("anthropic-messages"));
    }

    let mut options = yaml_map_get(&provider_map, "options")
        .and_then(serde_yaml::Value::as_mapping)
        .cloned()
        .unwrap_or_else(serde_yaml::Mapping::new);
    if let Some(url) = resolved_base_url {
        insert_yaml(&mut options, "baseURL", yaml_key(&url));
    }
    insert_yaml(&mut options, "authMode", yaml_key("api-key"));
    insert_yaml(&mut options, "apiKey", yaml_key(&resolved_key));
    insert_yaml(&mut provider_map, "options", serde_yaml::Value::Mapping(options));

    let mut models = yaml_map_get(&provider_map, "models")
        .and_then(serde_yaml::Value::as_mapping)
        .cloned()
        .unwrap_or_else(serde_yaml::Mapping::new);
    let mut model_entry = models
        .get(&yaml_key(model_id))
        .and_then(serde_yaml::Value::as_mapping)
        .cloned()
        .unwrap_or_else(serde_yaml::Mapping::new);
    insert_yaml(&mut model_entry, "reasoning", serde_yaml::Value::Bool(true));
    insert_yaml(
        &mut model_entry,
        "thinking_config",
        serde_yaml::Value::Mapping(serde_yaml::Mapping::from_iter([(
            yaml_key("mode"),
            yaml_key("forced_on"),
        )])),
    );
    let efforts = ["low", "medium", "high", "xhigh", "max"]
        .iter()
        .map(|value| yaml_key(value))
        .collect::<Vec<_>>();
    let mut thinking = serde_yaml::Mapping::new();
    insert_yaml(
        &mut thinking,
        "effortOptions",
        serde_yaml::Value::Sequence(efforts),
    );
    insert_yaml(&mut thinking, "defaultEffort", yaml_key(default_effort));
    insert_yaml(&mut model_entry, "thinking", serde_yaml::Value::Mapping(thinking));
    models.insert(yaml_key(model_id), serde_yaml::Value::Mapping(model_entry));
    insert_yaml(&mut provider_map, "models", serde_yaml::Value::Mapping(models));

    if !root_map.contains_key(&yaml_key("custom_provider")) {
        insert_yaml(root_map, "custom_provider", serde_yaml::Value::Mapping(serde_yaml::Mapping::new()));
    }
    let custom_map = yaml_map_get_mut(root_map, "custom_provider")
        .and_then(serde_yaml::Value::as_mapping_mut)
        .expect("custom_provider mapping");
    custom_map.insert(yaml_key("ugs"), serde_yaml::Value::Mapping(provider_map));
    insert_yaml(
        root_map,
        "defaultModel",
        yaml_key(&format!("custom_provider:ugs/{model_id}")),
    );

    serde_yaml::to_string(&root)
        .map(Some)
        .map_err(|error| format!("序列化 mcode 临时配置失败: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn selected_wire_effort_prefers_matching_plan_wire() {
        let plan = crate::dsh_log::ThinkingPlan {
            channel: "cli-zcode-effort".into(),
            level: "off".into(),
            wire: Some("disabled".into()),
            efforts: Vec::new(),
            thinking_format: None,
        };
        assert_eq!(zcode_wire_effort(Some(&plan), Some("off")).as_deref(), Some("disabled"));
        assert_eq!(zcode_wire_effort(None, Some("off")).as_deref(), Some("disabled"));
        assert_eq!(kimi_effort(None, Some("off")).as_deref(), Some("off"));
        assert_eq!(kimi_effort(None, Some("default")), None);
        assert_eq!(grok_effort(None, Some("xhigh")).as_deref(), Some("xhigh"));
        assert_eq!(grok_effort(None, Some("off")), None);
        assert_eq!(grok_effort(None, Some("ultra")), None);
    }

    #[test]
    fn zcode_session_messages_always_carry_reasoning_level_without_workspace_in_setters() {
        let workspace = json!({ "workspacePath": "E:/p", "workspaceKey": "E:/p" });
        let create = zcode_session_create_params(&workspace, "yolo", Some("zai/glm-5.3"), Some("low"));
        assert_eq!(create["model"]["providerId"], "zai");
        assert_eq!(create["model"]["modelId"], "glm-5.3");
        assert_eq!(create["model"]["options"]["reasoningLevel"], "low");
        assert_eq!(create["thoughtLevel"], "low");

        let default_level = zcode_session_create_params(&workspace, "yolo", Some("glm-5.3-flash"), None);
        assert_eq!(default_level["model"]["options"]["reasoningLevel"], "max");
        let switch_default = zcode_session_create_params(&workspace, "yolo", Some("glm-5.1"), None);
        assert_eq!(switch_default["model"]["options"]["reasoningLevel"], "enabled");

        let set_model = zcode_set_reasoning_message("s-1", Some("glm-5.3"), Some("high")).unwrap();
        assert_eq!(set_model["method"], "session/setModel");
        assert!(set_model["params"].get("workspace").is_none());
        assert_eq!(set_model["params"]["model"]["options"]["reasoningLevel"], "high");

        let set_level = zcode_set_reasoning_message("s-1", None, Some("max")).unwrap();
        assert_eq!(set_level["method"], "session/setThoughtLevel");
        assert!(set_level["params"].get("workspace").is_none());
        assert_eq!(set_level["params"]["thoughtLevel"], "max");
        assert!(zcode_set_reasoning_message("s-1", None, None).is_none());
    }

    #[test]
    fn zcode_personal_config_merges_key_url_and_model_preserving_existing_rules() {
        let existing = json!({
            "schemaVersion": 1,
            "config": {
                "providerOrder": ["zai"],
                "providerConfigRules": {
                    "providerRules": [{
                        "providerId": "zai",
                        "providerName": "Z.AI Coding Plan",
                        "config": {
                            "group": "standard-personal",
                            "access": { "type": "api-key", "apiKey": "old" },
                            "api": { "type": "anthropic-messages", "baseUrl": "https://old" },
                            "personalModelIds": ["glm-5.3"],
                            "modelOrder": ["glm-5.3"]
                        }
                    }]
                }
            }
        })
        .to_string();
        let model = ("zai".to_string(), "glm-5.3-flash".to_string());
        let merged = zcode_personal_provider_json(
            Some(&existing),
            Some("new-key"),
            Some("https://ai-gateway.kurogames.com"),
            Some(&model),
        );
        let value: Value = serde_json::from_str(&merged).unwrap();
        let cfg = &value["config"]["providerConfigRules"]["providerRules"][0]["config"];
        assert_eq!(cfg["access"]["apiKey"], "new-key");
        assert_eq!(cfg["api"]["baseUrl"], "https://ai-gateway.kurogames.com");
        assert_eq!(cfg["personalModelIds"], json!(["glm-5.3", "glm-5.3-flash"]));
        assert_eq!(cfg["modelOrder"], json!(["glm-5.3", "glm-5.3-flash"]));
        assert_eq!(value["config"]["providerOrder"], json!(["zai"]));
    }

    #[test]
    fn grok_custom_toml_declares_reasoning_efforts_and_v1_base_url() {
        assert_eq!(grok_models_base_url("https://ai-gateway.kurogames.com/"), "https://ai-gateway.kurogames.com/v1");
        assert_eq!(grok_models_base_url("https://example.com/v1"), "https://example.com/v1");
        let toml_text = grok_custom_config_toml("https://ai-gateway.kurogames.com", "grok-4.6");
        assert!(toml_text.contains("models_base_url = \"https://ai-gateway.kurogames.com/v1\""));
        assert!(toml_text.contains("[model.\"grok-4.6\"]"));
        assert!(toml_text.contains("env_key = \"XAI_API_KEY\""));
        assert!(toml_text.contains("supports_reasoning_effort = true"));
        assert!(toml_text.contains("reasoning_efforts = [\"low\", \"medium\", \"high\", \"xhigh\"]"));
    }

    #[test]
    fn mcode_yaml_builds_effort_options_with_custom_provider_model() {
        let base = "defaultModel: custom_provider:kuro/MiniMax-M3\ncustom_provider:\n  kuro:\n    api: anthropic-messages\n    kind: custom\n    options:\n      baseURL: https://ai-gateway.kurogames.com\n      apiKey: existing-key\n    models:\n      MiniMax-M3:\n        reasoning: true\n";
        assert_eq!(mcode_bare_model_id("custom_provider:kuro/MiniMax-M4"), "MiniMax-M4");
        assert_eq!(mcode_bare_model_id("MiniMax-M4#high"), "MiniMax-M4");
        let yaml_text = mcode_thinking_config_yaml(
            Some(base),
            "MiniMax-M4",
            Some("https://ai-gateway.kurogames.com"),
            Some("channel-key"),
            "xhigh",
        )
        .unwrap()
        .unwrap();
        let doc: serde_yaml::Value = serde_yaml::from_str(&yaml_text).unwrap();
        fn yget<'a>(value: &'a serde_yaml::Value, key: &str) -> Option<&'a serde_yaml::Value> {
            yaml_map_get(value.as_mapping().unwrap(), key)
        }
        let root = doc.as_mapping().unwrap();
        assert_eq!(yaml_map_get(root, "defaultModel").unwrap().as_str().unwrap(), "custom_provider:ugs/MiniMax-M4");
        let ugs = yget(yget(&doc, "custom_provider").unwrap(), "ugs").unwrap();
        let options = yget(ugs, "options").unwrap();
        assert_eq!(yget(options, "apiKey").unwrap().as_str().unwrap(), "channel-key");
        let m4 = yget(yget(ugs, "models").unwrap(), "MiniMax-M4").unwrap();
        assert_eq!(yget(yget(m4, "thinking_config").unwrap(), "mode").unwrap().as_str().unwrap(), "forced_on");
        let thinking = yget(m4, "thinking").unwrap();
        assert_eq!(yget(thinking, "defaultEffort").unwrap().as_str().unwrap(), "xhigh");
        let opts = yget(thinking, "effortOptions").unwrap().as_sequence().unwrap();
        assert_eq!(opts.len(), 5);

        // 渠道没给 key 时回退现有 custom_provider 的 key；完全无 key 时返回 None。
        let fallback = mcode_thinking_config_yaml(Some(base), "MiniMax-M4", None, None, "low").unwrap().unwrap();
        assert!(fallback.contains("existing-key"));
        assert!(mcode_thinking_config_yaml(None, "MiniMax-M4", None, None, "low").unwrap().is_none());
    }
}
