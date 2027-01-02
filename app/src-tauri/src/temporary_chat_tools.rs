use super::{project, web, ChatProtocol};
use serde_json::{json, Value};
use std::collections::BTreeMap;

pub(super) const MAX_DSML_BYTES: usize = 64 * 1024;
const MAX_TOOL_INDEX: usize = 16;
const INVALID_DSML: &str = "渠道返回的原始工具调用格式无效或不完整。";

#[derive(Default)]
struct ToolCall {
    id: String,
    name: String,
    arguments: String,
    input: Option<Value>,
}

#[derive(Default)]
pub(super) struct ToolRound {
    openai_calls: BTreeMap<usize, ToolCall>,
    claude_calls: BTreeMap<usize, ToolCall>,
    claude_blocks: BTreeMap<usize, Value>,
    gemini_parts: Vec<Value>,
    gemini_calls: usize,
    reasoning: Option<String>,
    tool_stop: bool,
}

impl ToolRound {
    pub(super) fn recover_dsml(
        &mut self,
        protocol: ChatProtocol,
        text: &str,
        offset: usize,
    ) -> Result<(), String> {
        if !self.openai_calls.is_empty() || !self.claude_calls.is_empty() {
            return Err("渠道同时返回了原始和结构化工具调用。".into());
        }
        let calls = parse_dsml(text)?;
        if protocol == ChatProtocol::Anthropic {
            // The gateway put the calls in a text block. Keep the original thinking blocks.
            self.claude_blocks
                .retain(|_, block| block["type"] != "text");
            let first_index = self.claude_blocks.keys().next_back().map_or(0, |i| i + 1);
            for (i, (name, input)) in calls.into_iter().enumerate() {
                let id = format!("toolu_ugs_{}", offset + i);
                self.claude_calls.insert(
                    first_index + i,
                    ToolCall {
                        id,
                        name,
                        input: Some(input),
                        ..Default::default()
                    },
                );
            }
        } else {
            for (i, (name, input)) in calls.into_iter().enumerate() {
                let id = format!("call_ugs_{}", offset + i);
                self.openai_calls.insert(
                    i,
                    ToolCall {
                        id,
                        name,
                        arguments: input.to_string(),
                        ..Default::default()
                    },
                );
            }
        }
        self.tool_stop = true;
        Ok(())
    }

    pub(super) fn capture_gemini(&mut self, part: &Value) -> Result<(), String> {
        if let Some(call) = part.get("functionCall") {
            if call["name"]
                .as_str()
                .is_none_or(|name| name.is_empty() || name.len() > 128)
                || call
                    .get("args")
                    .is_some_and(|args| !args.is_object() || args.to_string().len() > 16384)
            {
                return Err("渠道返回了无效的工具调用".into());
            }
            self.gemini_calls += 1;
        }
        self.gemini_parts.push(part.clone());
        Ok(())
    }

    pub(super) fn capture(&mut self, event: &Value) -> Result<(), String> {
        let choice = &event["choices"][0];
        let delta = &choice["delta"];
        if let Some(reasoning) = delta["reasoning_content"].as_str() {
            self.reasoning
                .get_or_insert_with(String::new)
                .push_str(reasoning);
        }
        if let Some(calls) = delta["tool_calls"].as_array() {
            for part in calls {
                let call = self.openai_calls.entry(index(&part["index"])?).or_default();
                if let Some(id) = part["id"].as_str().filter(|id| !id.is_empty()) {
                    call.id = id.into();
                }
                if let Some(name) = part["function"]["name"].as_str() {
                    call.name.push_str(name);
                }
                if let Some(args) = part["function"]["arguments"].as_str() {
                    call.arguments.push_str(args);
                }
            }
        }
        match event["type"].as_str() {
            Some("content_block_start") => {
                let index = index(&event["index"])?;
                let block = &event["content_block"];
                match block["type"].as_str() {
                    Some("tool_use") => {
                        self.claude_calls.insert(
                            index,
                            ToolCall {
                                id: block["id"].as_str().unwrap_or_default().into(),
                                name: block["name"].as_str().unwrap_or_default().into(),
                                input: block.get("input").cloned(),
                                ..ToolCall::default()
                            },
                        );
                    }
                    Some("text" | "thinking" | "redacted_thinking") => {
                        self.claude_blocks.insert(index, block.clone());
                    }
                    _ => {}
                }
            }
            Some("content_block_delta") => {
                let index = index(&event["index"])?;
                let delta = &event["delta"];
                match delta["type"].as_str() {
                    Some("input_json_delta") => {
                        let call = self
                            .claude_calls
                            .get_mut(&index)
                            .ok_or("渠道返回了不完整的工具调用")?;
                        call.arguments
                            .push_str(delta["partial_json"].as_str().unwrap_or_default());
                    }
                    Some("text_delta" | "thinking_delta" | "signature_delta") => {
                        if let Some(block) = self.claude_blocks.get_mut(&index) {
                            let field = match delta["type"].as_str() {
                                Some("text_delta") => "text",
                                Some("thinking_delta") => "thinking",
                                _ => "signature",
                            };
                            let chunk = delta[field].as_str().unwrap_or_default();
                            let mut text = match block[field].take() {
                                Value::String(text) => text,
                                _ => String::new(),
                            };
                            text.push_str(chunk);
                            block[field] = json!(text);
                        }
                    }
                    _ => {}
                }
            }
            _ => {}
        }
        self.tool_stop |=
            choice["finish_reason"] == "tool_calls" || event["delta"]["stop_reason"] == "tool_use";
        if self
            .openai_calls
            .values()
            .chain(self.claude_calls.values())
            .any(|call| {
                call.arguments.len() > 16384 || call.name.len() > 128 || call.id.len() > 256
            })
        {
            return Err("渠道返回的工具调用过大".into());
        }
        Ok(())
    }

    pub(super) fn call_count(&self, protocol: ChatProtocol) -> Result<usize, String> {
        if protocol == ChatProtocol::Gemini {
            return Ok(self.gemini_calls);
        }
        let (calls, other) = if protocol == ChatProtocol::Anthropic {
            (&self.claude_calls, &self.openai_calls)
        } else {
            (&self.openai_calls, &self.claude_calls)
        };
        let has_calls = !calls.is_empty();
        if !other.is_empty()
            || self.tool_stop != has_calls
            || calls
                .values()
                .any(|call| call.id.is_empty() || call.name.is_empty())
        {
            return Err("渠道返回了不完整的工具调用".into());
        }
        Ok(calls.len())
    }

    pub(super) async fn execute(
        self,
        protocol: ChatProtocol,
        text: String,
        project: &project::Project,
        mut on_status: impl FnMut(String) + Send,
    ) -> Vec<Value> {
        if protocol == ChatProtocol::Gemini {
            let mut results = Vec::new();
            for part in &self.gemini_parts {
                let Some(call) = part.get("functionCall") else { continue };
                let name = call["name"].as_str().expect("validated function call");
                let input = call.get("args").cloned().unwrap_or_else(|| json!({}));
                on_status(describe_tool_call(name, &input));
                let (output, error) = run_one(project, name, input).await;
                let response = if error {
                    json!({"error":output})
                } else {
                    json!({"output":output})
                };
                let mut result = json!({"name":name,"response":response});
                if let Some(id) = call["id"].as_str() {
                    result["id"] = json!(id);
                }
                results.push(json!({"functionResponse":result}));
            }
            return vec![
                json!({"role":"model","parts":self.gemini_parts}),
                json!({"role":"user","parts":results}),
            ];
        }
        if protocol == ChatProtocol::Anthropic {
            let mut blocks = self.claude_blocks;
            let mut results = Vec::new();
            for (index, call) in self.claude_calls {
                let input = if call.arguments.is_empty() {
                    call.input.clone().unwrap_or_else(|| json!({}))
                } else {
                    serde_json::from_str(&call.arguments).unwrap_or(Value::Null)
                };
                on_status(describe_tool_call(&call.name, &input));
                let (output, error) = run_one(project, &call.name, input.clone()).await;
                let replay_input = if input.is_object() { input } else { json!({}) };
                blocks.insert(index, json!({"type":"tool_use", "id":call.id, "name":call.name, "input":replay_input}));
                results.push(json!({"type":"tool_result", "tool_use_id":call.id, "content":output, "is_error":error}));
            }
            vec![
                json!({"role":"assistant","content":blocks.into_values().collect::<Vec<_>>() }),
                json!({"role":"user","content":results}),
            ]
        } else {
            let mut assistant =
                json!({"role":"assistant", "content":(!text.is_empty()).then_some(text)});
            if let Some(reasoning) = self.reasoning {
                assistant["reasoning_content"] = json!(reasoning);
            }
            let mut calls = Vec::new();
            let mut results = Vec::new();
            for call in self.openai_calls.into_values() {
                let input: Value = serde_json::from_str(&call.arguments).unwrap_or(Value::Null);
                on_status(describe_tool_call(&call.name, &input));
                let (output, _) = run_one(project, &call.name, input).await;
                calls.push(json!({ "id":call.id, "type":"function", "function":{"name":call.name,"arguments":call.arguments} }));
                results.push(json!({"role":"tool","tool_call_id":call.id,"content":output}));
            }
            assistant["tool_calls"] = json!(calls);
            let mut messages = vec![assistant];
            messages.extend(results);
            messages
        }
    }
}

fn parse_dsml(text: &str) -> Result<Vec<(String, Value)>, String> {
    let mut rest = text
        .trim()
        .strip_prefix("<｜｜DSML｜｜ calls>")
        .and_then(|text| text.strip_suffix("</｜｜DSML｜｜ calls>"))
        .ok_or(INVALID_DSML)?
        .trim();
    let mut calls = Vec::new();
    while !rest.is_empty() {
        if calls.len() == MAX_TOOL_INDEX {
            return Err("渠道返回的工具调用过多".into());
        }
        let (name, after_name) = dsml_name(rest, "<｜｜DSML｜｜ invoke name=\"")?;
        let mut body = after_name
            .strip_prefix('>')
            .ok_or(INVALID_DSML)?
            .trim_start();
        let mut input = serde_json::Map::new();
        while !body.starts_with("</｜｜DSML｜｜ invoke>") {
            let (param, after_param) = dsml_name(body, "<｜｜DSML｜｜ parameter name=\"")?;
            let (kind, value) = after_param
                .strip_prefix(" string=\"")
                .and_then(|text| text.split_once("\">"))
                .ok_or(INVALID_DSML)?;
            let (value, next) = value
                .split_once("</｜｜DSML｜｜ parameter>")
                .ok_or(INVALID_DSML)?;
            let value = match kind {
                "true" => Value::String(value.into()),
                "false" => serde_json::from_str(value).map_err(|_| INVALID_DSML)?,
                _ => return Err(INVALID_DSML.into()),
            };
            if input.insert(param.into(), value).is_some() {
                return Err(INVALID_DSML.into());
            }
            body = next.trim_start();
        }
        let input = Value::Object(input);
        if input.to_string().len() > 16384 {
            return Err("渠道返回的工具参数过大".into());
        }
        calls.push((name.into(), input));
        rest = body
            .strip_prefix("</｜｜DSML｜｜ invoke>")
            .ok_or(INVALID_DSML)?
            .trim_start();
    }
    if calls.is_empty() {
        return Err(INVALID_DSML.into());
    }
    Ok(calls)
}

fn dsml_name<'a>(text: &'a str, prefix: &str) -> Result<(&'a str, &'a str), String> {
    let (name, rest) = text
        .strip_prefix(prefix)
        .and_then(|text| text.split_once('"'))
        .ok_or(INVALID_DSML)?;
    if name.is_empty()
        || name.len() > 128
        || !name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
    {
        return Err(INVALID_DSML.into());
    }
    Ok((name, rest))
}

fn short_label(text: &str, max_chars: usize) -> String {
    let trimmed = text.trim();
    if trimmed.chars().count() <= max_chars {
        return trimmed.to_owned();
    }
    let kept: String = trimmed.chars().take(max_chars.saturating_sub(1)).collect();
    format!("{kept}…")
}

fn short_path_label(path: &str) -> String {
    let normalized = path.trim().replace('\\', "/");
    let parts: Vec<_> = normalized.split('/').filter(|part| !part.is_empty()).collect();
    let compact = if parts.len() > 2 {
        format!("…/{}/{}", parts[parts.len() - 2], parts[parts.len() - 1])
    } else {
        normalized
    };
    short_label(&compact, 48)
}

async fn run_one(project: &project::Project, name: &str, input: Value) -> (String, bool) {
    if web::is_web_tool(name) {
        return match web::run(name, input).await {
            Ok(value) => {
                let wire = value.to_string();
                if wire.len() <= 24_000 { (wire, false) } else { ("工具输出过大，请缩小范围".into(), true) }
            }
            Err(error) => (json!({"error":error}).to_string(), true),
        };
    }
    let proj = project.clone();
    let tool_name = name.to_owned();
    match tauri::async_runtime::spawn_blocking(move || project::run(&proj, &tool_name, input)).await {
        Ok(Ok(value)) => {
            let wire = value.to_string();
            if wire.len() <= 24_000 { (wire, false) } else { ("工具输出过大，请缩小目录或行号范围".into(), true) }
        }
        Ok(Err(error)) => (json!({"error":error}).to_string(), true),
        Err(_) => (json!({"error":"本地读取任务异常中断"}).to_string(), true),
    }
}

pub(super) fn describe_tool_call(name: &str, input: &Value) -> String {
    match name {
        "web_search" => {
            let query = input["query"].as_str().map(str::trim).filter(|s| !s.is_empty());
            match query {
                Some(query) => format!("正在联网搜索「{}」…", short_label(query, 32)),
                None => "正在联网搜索…".into(),
            }
        }
        "web_fetch" => {
            let url = input["url"].as_str().map(str::trim).filter(|s| !s.is_empty());
            match url {
                Some(url) => format!("正在读取网页 {}…", short_label(url, 48)),
                None => "正在读取网页…".into(),
            }
        }
        "list_project_files" => {
            let dir = input["directory"].as_str().map(str::trim).filter(|s| !s.is_empty() && *s != ".");
            match dir {
                Some(dir) => format!("正在查看目录 {}…", short_path_label(dir)),
                None => "正在查看项目目录…".into(),
            }
        }
        "search_project" => {
            let query = input["query"].as_str().map(str::trim).filter(|s| !s.is_empty());
            let dir = input["directory"].as_str().map(str::trim).filter(|s| !s.is_empty() && *s != ".");
            match (query, dir) {
                (Some(query), Some(dir)) => format!("正在搜索「{}」（{}）…", short_label(query, 28), short_path_label(dir)),
                (Some(query), None) => format!("正在搜索「{}」…", short_label(query, 32)),
                _ => "正在搜索项目代码…".into(),
            }
        }
        "read_project_file" => {
            let path = input["path"].as_str().map(str::trim).filter(|s| !s.is_empty());
            match path {
                Some(path) => format!("正在读取 {}…", short_path_label(path)),
                None => "正在读取文件…".into(),
            }
        }
        "query_project_history" => {
            let op = input["operation"].as_str().unwrap_or("");
            let path = input["path"].as_str().map(str::trim).filter(|s| !s.is_empty());
            match (op, path) {
                ("status", _) => "正在查询版本控制状态…".into(),
                ("log", Some(path)) => format!("正在查看 {} 的版本历史…", short_path_label(path)),
                ("log", None) => "正在查看项目提交历史…".into(),
                ("show", _) => {
                    let rev = input["revision"].as_str().map(str::trim).filter(|s| !s.is_empty()).unwrap_or("");
                    format!("正在读取版本 {} 的改动…", short_label(rev, 24))
                }
                ("diff", Some(path)) => format!("正在对比 {} 的版本差异…", short_path_label(path)),
                ("diff", None) => "正在对比版本差异…".into(),
                ("blame", Some(path)) => format!("正在追溯 {} 的逐行修改来源…", short_path_label(path)),
                ("blame", None) => "正在追溯代码修改来源…".into(),
                ("file", Some(path)) => format!("正在读取 {} 的历史版本…", short_path_label(path)),
                ("file", None) => "正在读取历史版本文件…".into(),
                _ => "正在查询项目版本历史…".into(),
            }
        }
        _ => format!("正在执行工具 {}…", short_label(name, 32)),
    }
}

fn index(value: &Value) -> Result<usize, String> {
    value
        .as_u64()
        .filter(|index| *index < MAX_TOOL_INDEX as u64)
        .map(|index| index as usize)
        .ok_or_else(|| "渠道返回的内容区块序号无效".into())
}
