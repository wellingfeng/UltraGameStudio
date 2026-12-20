//! MiniMax Code (`mcode exec --output-format stream-json`) argv and event parser.
//!
//! The event contract is schemaVersion 1 from `@minimax-ai/code-sdk`:
//! `item.updated.contentDelta` streams text, `item.completed` carries the full
//! snapshot, and `exec.completed.result` is the authoritative turn outcome.

use serde_json::{Map, Value};
use std::collections::HashMap;

pub fn permission_policy(permission: Option<&str>) -> &'static str {
    match permission.unwrap_or("full") {
        "readonly" => "off",
        "ask" => "smart",
        _ => "full",
    }
}

/// `mcode exec` argv. The prompt is not included; it travels as JSON on stdin
/// (`{"prompt":"..."}`) so a long chat turn never hits the Windows command-line cap.
pub fn exec_args(
    cwd: Option<&str>,
    model: Option<&str>,
    effort: Option<&str>,
    permission: Option<&str>,
) -> Vec<String> {
    let mut args = vec![
        "exec".to_string(),
        "--output-format=stream-json".to_string(),
        "--input=-".to_string(),
        "--input-format=json".to_string(),
        "--prompt-mode=coding".to_string(),
        format!("--permission={}", permission_policy(permission)),
    ];
    if let Some(model) = nonempty(model) {
        args.push(format!("--model={model}"));
    }
    if let Some(effort) = nonempty(effort) {
        args.push(format!("--effort={effort}"));
    }
    if let Some(cwd) = nonempty(cwd) {
        args.push(format!("--cwd={cwd}"));
    }
    args
}

pub fn stdin_body(prompt: &str) -> String {
    let mut body = serde_json::to_string(&serde_json::json!({ "prompt": prompt }))
        .unwrap_or_else(|_| "{\"prompt\":\"\"}".to_string());
    body.push('\n');
    body
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct McodeStep {
    /// Text to append to the live transcript, including `<think>` markers.
    pub progress: String,
    /// Authoritative final answer when the stream never delivered item text.
    pub output: Option<String>,
    pub error: Option<String>,
    pub usage: Option<Value>,
    pub tool: Option<Value>,
    pub finished: bool,
}

impl Default for McodeStep {
    fn default() -> Self {
        Self {
            progress: String::new(),
            output: None,
            error: None,
            usage: None,
            tool: None,
            finished: false,
        }
    }
}

#[derive(Debug, Default)]
pub struct McodeParser {
    in_think: bool,
    requesting_sent: bool,
    /// Item id → text already emitted, so a later full snapshot is not repeated.
    seen: HashMap<String, String>,
    /// Latest single-step input token count from `turn.completed`, preserved
    /// when `exec.completed` emits a cumulative multi-turn total.
    last_context_input_tokens: Option<u64>,
}

impl McodeParser {
    pub fn push_line(&mut self, line: &str) -> Option<McodeStep> {
        let value: Value = serde_json::from_str(line.trim()).ok()?;
        Some(self.push(&value))
    }

    pub fn push(&mut self, event: &Value) -> McodeStep {
        let kind = event.get("type").and_then(Value::as_str).unwrap_or("");
        match kind {
            "turn.started" => {
                if self.requesting_sent {
                    return McodeStep::default();
                }
                self.requesting_sent = true;
                McodeStep {
                    progress: "⏳ 正在请求模型…\n".to_string(),
                    ..McodeStep::default()
                }
            }
            "item.started" | "item.updated" | "item.completed" => {
                self.on_item(kind, event.get("item").unwrap_or(&Value::Null))
            }
            "turn.completed" => {
                let usage = event.get("usage").and_then(|raw| {
                    let mut parsed = usage_json(raw)?;
                    if let Some(input) = parsed.get("input_tokens").and_then(Value::as_u64) {
                        if input > 0 {
                            self.last_context_input_tokens = Some(input);
                            parsed["context_input_tokens"] = Value::from(input);
                        }
                    }
                    Some(parsed)
                });
                McodeStep {
                    usage,
                    ..McodeStep::default()
                }
            }
            "turn.failed" => {
                let usage = event.get("usage").and_then(|raw| {
                    let mut parsed = usage_json(raw)?;
                    if let Some(input) = self
                        .last_context_input_tokens
                        .or_else(|| parsed.get("input_tokens").and_then(Value::as_u64))
                        .filter(|n| *n > 0)
                    {
                        parsed["context_input_tokens"] = Value::from(input);
                    }
                    Some(parsed)
                });
                McodeStep {
                    error: Some(failure_text(event.get("error"), "MiniMax Code 本轮失败")),
                    usage,
                    finished: true,
                    ..McodeStep::default()
                }
            }
            "exec.completed" => self.on_completed(event.get("result").unwrap_or(&Value::Null)),
            _ => McodeStep::default(),
        }
    }

    fn on_item(&mut self, event_type: &str, item: &Value) -> McodeStep {
        let id = item.get("id").and_then(Value::as_str).unwrap_or("");
        let kind = item.get("type").and_then(Value::as_str).unwrap_or("");
        match kind {
            "agent_message" | "reasoning" => {
                let piece = self.take_text(id, item);
                if piece.is_empty() {
                    return McodeStep::default();
                }
                let mut progress = String::new();
                if kind == "reasoning" {
                    if !self.in_think {
                        progress.push_str("<think>");
                        self.in_think = true;
                    }
                    progress.push_str(&piece);
                    if event_type == "item.completed" && self.in_think {
                        progress.push_str("</think>");
                        self.in_think = false;
                    }
                } else {
                    if self.in_think {
                        progress.push_str("</think>");
                        self.in_think = false;
                    }
                    progress.push_str(&piece);
                }
                McodeStep {
                    progress,
                    ..McodeStep::default()
                }
            }
            "tool_call" if event_type != "item.updated" => McodeStep {
                tool: Some(tool_patch(item, event_type == "item.completed")),
                ..McodeStep::default()
            },
            _ => McodeStep::default(),
        }
    }

    fn on_completed(&mut self, result: &Value) -> McodeStep {
        let mut progress = String::new();
        if self.in_think {
            progress.push_str("</think>");
            self.in_think = false;
        }
        let status = result.get("status").and_then(Value::as_str).unwrap_or("");
        let error = if status != "succeeded" {
            Some(failure_text(
                result.get("error"),
                &format!("MiniMax Code 本轮未成功（{status}）"),
            ))
        } else {
            None
        };
        let output = result.get("output").and_then(output_text);
        let usage = result.get("usage").and_then(|raw| {
            let mut parsed = usage_json(raw)?;
            if let Some(input) = self
                .last_context_input_tokens
                .or_else(|| parsed.get("input_tokens").and_then(Value::as_u64))
                .filter(|n| *n > 0)
            {
                parsed["context_input_tokens"] = Value::from(input);
            }
            Some(parsed)
        });
        McodeStep {
            progress,
            output,
            error,
            usage,
            tool: None,
            finished: true,
        }
    }

    fn take_text(&mut self, id: &str, item: &Value) -> String {
        if let Some(delta) = item.get("contentDelta").and_then(Value::as_str) {
            if !delta.is_empty() {
                self.seen.entry(id.to_string()).or_default().push_str(delta);
                return delta.to_string();
            }
        }
        let Some(content) = item.get("content").and_then(Value::as_str) else {
            return String::new();
        };
        if content.is_empty() {
            return String::new();
        }
        let prev = self.seen.get(id).map(String::as_str).unwrap_or("");
        if let Some(suffix) = content.strip_prefix(prev) {
            if suffix.is_empty() {
                return String::new();
            }
            self.seen.insert(id.to_string(), content.to_string());
            return suffix.to_string();
        }
        self.seen.insert(id.to_string(), content.to_string());
        content.to_string()
    }
}

fn nonempty(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|value| !value.is_empty())
}

fn output_text(value: &Value) -> Option<String> {
    match value {
        Value::String(text) => {
            let trimmed = text.trim();
            (!trimmed.is_empty()).then(|| text.clone())
        }
        Value::Null => None,
        other => Some(other.to_string()),
    }
}

fn failure_text(error: Option<&Value>, fallback: &str) -> String {
    error
        .and_then(|value| value.get("message"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .unwrap_or(fallback)
        .to_string()
}

fn usage_json(usage: &Value) -> Option<Value> {
    let mut out = Map::new();
    let input_raw = usage.get("inputTokens").and_then(Value::as_u64);
    let output = usage.get("outputTokens").and_then(Value::as_u64);
    let total = usage.get("totalTokens").and_then(Value::as_u64);
    let cache_read = usage.get("cacheReadTokens").and_then(Value::as_u64);
    let cache_write = usage.get("cacheWriteTokens").and_then(Value::as_u64);
    // If `totalTokens` matches input + cacheRead + cacheWrite + output (Anthropic
    // style), fold cache tokens into `input_tokens`; otherwise keep `inputTokens`
    // as-is so inclusive OpenAI-style counters are never double-counted.
    let cache_sum = cache_read.unwrap_or(0).saturating_add(cache_write.unwrap_or(0));
    let input = match (input_raw, output, total) {
        (Some(inp), Some(out_tok), Some(tot))
            if cache_sum > 0 && inp.saturating_add(out_tok).saturating_add(cache_sum) == tot =>
        {
            Some(inp.saturating_add(cache_sum))
        }
        _ => input_raw,
    };
    if let Some(count) = input {
        out.insert("input_tokens".to_string(), Value::from(count));
    }
    copy_u64(usage, "outputTokens", &mut out, "output_tokens");
    copy_u64(usage, "totalTokens", &mut out, "total_tokens");
    copy_u64(usage, "reasoningTokens", &mut out, "reasoning_tokens");
    copy_u64(usage, "cacheReadTokens", &mut out, "cached_input_tokens");
    copy_u64(usage, "cacheWriteTokens", &mut out, "cacheCreationInputTokens");
    (!out.is_empty()).then(|| Value::Object(out))
}

fn copy_u64(usage: &Value, from: &str, out: &mut Map<String, Value>, to: &str) {
    if let Some(count) = usage.get(from).and_then(Value::as_u64) {
        out.insert(to.to_string(), Value::from(count));
    }
}

fn tool_patch(item: &Value, done: bool) -> Value {
    let call = item.get("toolCall").cloned().unwrap_or(Value::Null);
    let id = call
        .get("id")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
        .or_else(|| item.get("id").and_then(Value::as_str))
        .unwrap_or("mcode-tool");
    let name = call
        .get("name")
        .and_then(Value::as_str)
        .filter(|name| !name.is_empty())
        .unwrap_or("tool");
    let subject = call.get("input").map(tool_subject).unwrap_or_default();
    serde_json::json!({
        "id": id,
        "name": name,
        "status": if done { "done" } else { "running" },
        "subject": subject,
    })
}

fn tool_subject(input: &Value) -> String {
    let raw = if let Some(text) = input.as_str() {
        text.to_string()
    } else if let Some(object) = input.as_object() {
        for key in ["command", "cmd", "path", "file_path", "filePath", "query", "pattern"] {
            if let Some(text) = object.get(key).and_then(Value::as_str) {
                return truncate(text, 160);
            }
        }
        input.to_string()
    } else if input.is_null() {
        return String::new();
    } else {
        input.to_string()
    };
    truncate(&raw, 160)
}

fn truncate(text: &str, max_chars: usize) -> String {
    let mut out = String::new();
    for (index, ch) in text.chars().enumerate() {
        if index >= max_chars {
            out.push('…');
            break;
        }
        out.push(ch);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exec_args_use_stdin_and_map_permission() {
        let args = exec_args(Some(r"E:\repo"), Some("minimax/MiniMax-M3"), Some("high"), Some("full"));
        assert_eq!(
            args,
            vec![
                "exec",
                "--output-format=stream-json",
                "--input=-",
                "--input-format=json",
                "--prompt-mode=coding",
                "--permission=full",
                "--model=minimax/MiniMax-M3",
                "--effort=high",
                r"--cwd=E:\repo",
            ]
        );
        assert_eq!(permission_policy(Some("readonly")), "off");
        assert_eq!(permission_policy(Some("ask")), "smart");
        assert_eq!(permission_policy(None), "full");
        let body: Value = serde_json::from_str(stdin_body("你好").trim()).unwrap();
        assert_eq!(body["prompt"], "你好");
    }

    #[test]
    fn stream_keeps_deltas_once_and_closes_thinking() {
        let mut parser = McodeParser::default();
        let events = [
            r#"{"type":"turn.started"}"#,
            r#"{"type":"item.updated","item":{"id":"r1","type":"reasoning","contentDelta":"想"}}"#,
            r#"{"type":"item.updated","item":{"id":"a1","type":"agent_message","contentDelta":"你"}}"#,
            r#"{"type":"item.updated","item":{"id":"a1","type":"agent_message","contentDelta":"好"}}"#,
            r#"{"type":"item.completed","item":{"id":"a1","type":"agent_message","content":"你好"}}"#,
            r#"{"type":"item.completed","item":{"id":"c1","type":"tool_call","toolCall":{"id":"call1","name":"bash","input":{"command":"ls"}}}}"#,
            r#"{"type":"exec.completed","result":{"status":"succeeded","output":"你好","usage":{"inputTokens":3,"outputTokens":2,"totalTokens":5}}}"#,
        ];
        let steps: Vec<McodeStep> = events.iter().filter_map(|line| parser.push_line(line)).collect();
        let progress: String = steps.iter().map(|step| step.progress.as_str()).collect();
        assert_eq!(progress, "⏳ 正在请求模型…\n<think>想</think>你好");
        let tool = steps.iter().find_map(|step| step.tool.clone()).unwrap();
        assert_eq!(tool["name"], "bash");
        assert_eq!(tool["status"], "done");
        assert_eq!(tool["subject"], "ls");
        let last = steps.last().unwrap();
        assert!(last.finished);
        assert_eq!(last.output.as_deref(), Some("你好"));
        assert!(last.error.is_none());
        assert_eq!(last.usage.as_ref().unwrap()["input_tokens"], 3);
        assert_eq!(last.usage.as_ref().unwrap()["context_input_tokens"], 3);
    }

    #[test]
    fn preserves_last_step_context_and_folds_exclusive_cache() {
        let mut parser = McodeParser::default();
        let step1 = parser
            .push_line(r#"{"type":"turn.completed","usage":{"inputTokens":2000,"outputTokens":100,"cacheReadTokens":180000,"totalTokens":182100}}"#)
            .unwrap();
        assert_eq!(step1.usage.as_ref().unwrap()["input_tokens"], 182000);
        assert_eq!(step1.usage.as_ref().unwrap()["context_input_tokens"], 182000);
        let done = parser
            .push_line(r#"{"type":"exec.completed","result":{"status":"succeeded","output":"ok","usage":{"inputTokens":4000,"outputTokens":200,"cacheReadTokens":5000000,"totalTokens":5004200}}}"#)
            .unwrap();
        assert_eq!(done.usage.as_ref().unwrap()["input_tokens"], 5004000);
        assert_eq!(done.usage.as_ref().unwrap()["context_input_tokens"], 182000);
    }

    #[test]
    fn failed_turn_is_terminal() {
        let mut parser = McodeParser::default();
        let step = parser
            .push_line(r#"{"type":"turn.failed","error":{"message":"未登录"}}"#)
            .unwrap();
        assert!(step.finished);
        assert_eq!(step.error.as_deref(), Some("未登录"));
    }
}
