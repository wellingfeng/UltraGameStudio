use std::collections::HashMap;

use serde_json::{json, Map, Value};

const TOKEN_FIELDS: [&str; 4] = [
    "input_tokens",
    "output_tokens",
    "cache_read_input_tokens",
    "cache_creation_input_tokens",
];

fn message_input_tokens(usage: &Map<String, Value>) -> u64 {
    ["input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"]
        .iter()
        .filter_map(|key| usage.get(*key).and_then(Value::as_u64))
        .fold(0u64, u64::saturating_add)
}

fn max_context_window(event: &Value) -> Option<u64> {
    let models = event.get("modelUsage").and_then(Value::as_object)?;
    models
        .values()
        .filter_map(|entry| entry.get("contextWindow").and_then(Value::as_u64))
        .filter(|value| *value > 0)
        .max()
}

/// Read the token counters from a Claude assistant or result event.
pub(crate) fn claude_message_usage(event: &Value) -> Option<Value> {
    let usage = event
        .get("usage")
        .or_else(|| event.pointer("/message/usage"))?;
    if !usage.is_object() {
        return None;
    }
    let has_tokens = TOKEN_FIELDS.iter().any(|key| {
        usage
            .get(*key)
            .and_then(Value::as_u64)
            .is_some_and(|n| n > 0)
    });
    if !has_tokens {
        return None;
    }
    let mut usage = usage.clone();
    if let Some(fields) = usage.as_object_mut() {
        if let Some(cost) = event.get("total_cost_usd").and_then(Value::as_f64) {
            if cost.is_finite() && cost >= 0.0 {
                fields.insert("total_cost_usd".to_string(), json!(cost));
            }
        }
        if let Some(window) = max_context_window(event) {
            fields.insert("context_window_tokens".to_string(), json!(window));
        }
    }
    Some(usage)
}

/// Track distinct model messages, including partial updates and repeated
/// assistant content blocks. A terminal result replaces the running totals
/// while preserving the latest single-step input context size.
#[derive(Default)]
pub(crate) struct ClaudeUsageTracker {
    messages: HashMap<String, Map<String, Value>>,
    current: HashMap<String, String>,
    next_id: u64,
    last_context_input_tokens: Option<u64>,
    last_main_context_input_tokens: Option<u64>,
    context_window_tokens: Option<u64>,
}

impl ClaudeUsageTracker {
    fn current_context_input(&self) -> Option<u64> {
        self.last_main_context_input_tokens
            .or(self.last_context_input_tokens)
            .filter(|n| *n > 0)
    }

    fn attach_context_fields(&self, usage: &mut Map<String, Value>, fallback_to_self: bool) {
        if let Some(context_input) = self.current_context_input().or_else(|| {
            fallback_to_self
                .then(|| message_input_tokens(usage))
                .filter(|n| *n > 0)
        }) {
            usage.insert("context_input_tokens".to_string(), json!(context_input));
        }
        if let Some(window) = self.context_window_tokens.filter(|n| *n > 0) {
            usage.insert("context_window_tokens".to_string(), json!(window));
        }
    }

    fn summed_totals(&self) -> Option<Map<String, Value>> {
        let mut total = Map::new();
        for field in TOKEN_FIELDS {
            let values = self
                .messages
                .values()
                .filter_map(|usage| usage.get(field).and_then(Value::as_u64));
            let (sum, present) = values.fold((0u64, false), |(sum, _), value| {
                (sum.saturating_add(value), true)
            });
            if present {
                total.insert(field.to_string(), json!(sum));
            }
        }
        if total
            .values()
            .any(|value| value.as_u64().is_some_and(|n| n > 0))
        {
            self.attach_context_fields(&mut total, false);
            Some(total)
        } else {
            None
        }
    }

    pub(crate) fn observe(&mut self, event: &Value) -> Option<Value> {
        let kind = event.get("type").and_then(Value::as_str)?;
        if kind == "result" {
            if let Some(window) = max_context_window(event) {
                self.context_window_tokens = Some(window);
            }
            if let Some(mut usage) = claude_message_usage(event) {
                if let Some(fields) = usage.as_object_mut() {
                    // Only fall back to result.usage as context size when we
                    // never saw individual messages (e.g. a single-turn CLI
                    // emitting only a terminal result). Multi-step result.usage
                    // is cumulative across tool loops.
                    let single_step_fallback = self.messages.is_empty();
                    self.attach_context_fields(fields, single_step_fallback);
                }
                return Some(usage);
            }
            // If result.usage is absent/zeroed, keep the tracked totals so
            // cost/contextWindow metadata still lands.
            let mut total = self.summed_totals()?;
            if let Some(cost) = event.get("total_cost_usd").and_then(Value::as_f64) {
                if cost.is_finite() && cost >= 0.0 {
                    total.insert("total_cost_usd".to_string(), json!(cost));
                }
            }
            return Some(Value::Object(total));
        }

        let scope = event
            .get("parent_tool_use_id")
            .and_then(Value::as_str)
            .unwrap_or("");
        let (message, usage, starts_message) = match kind {
            "stream_event" => {
                let inner = event.get("event")?;
                match inner.get("type").and_then(Value::as_str)? {
                    "message_start" => {
                        (inner.get("message"), inner.pointer("/message/usage"), true)
                    }
                    "message_delta" => (None, inner.get("usage"), false),
                    _ => return None,
                }
            }
            "assistant" => (event.get("message"), event.pointer("/message/usage"), false),
            _ => return None,
        };

        let explicit_id = message.and_then(|v| v.get("id")).and_then(Value::as_str);
        let key = if let Some(id) = explicit_id {
            format!("{scope}\0{id}")
        } else if !starts_message {
            self.current.get(scope).cloned().unwrap_or_else(|| {
                self.next_id += 1;
                format!("{scope}\0anonymous:{}", self.next_id)
            })
        } else {
            self.next_id += 1;
            format!("{scope}\0anonymous:{}", self.next_id)
        };
        self.current.insert(scope.to_string(), key.clone());
        let usage = usage?.as_object()?;
        let snapshot = self.messages.entry(key).or_default();
        for field in TOKEN_FIELDS {
            if let Some(count) = usage.get(field).and_then(Value::as_u64) {
                snapshot.insert(field.to_string(), json!(count));
            }
        }
        let step_input = message_input_tokens(snapshot);
        if step_input > 0 {
            self.last_context_input_tokens = Some(step_input);
            if scope.is_empty() {
                self.last_main_context_input_tokens = Some(step_input);
            }
        }

        self.summed_totals().map(Value::Object)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn partial_and_assistant_events_update_live_totals_without_double_counting() {
        let mut tracker = ClaudeUsageTracker::default();
        let first_start = json!({"type":"stream_event","event":{"type":"message_start","message":{"id":"one","usage":{"input_tokens":10,"cache_read_input_tokens":80,"cache_creation_input_tokens":5,"output_tokens":1}}}});
        assert_eq!(
            tracker.observe(&first_start).unwrap(),
            json!({"input_tokens":10,"cache_read_input_tokens":80,"cache_creation_input_tokens":5,"output_tokens":1,"context_input_tokens":95})
        );
        let first_delta = json!({"type":"stream_event","event":{"type":"message_delta","usage":{"output_tokens":20}}});
        assert_eq!(tracker.observe(&first_delta).unwrap()["output_tokens"], 20);
        let first_assistant = json!({"type":"assistant","message":{"id":"one","usage":{"input_tokens":10,"cache_read_input_tokens":80,"cache_creation_input_tokens":5,"output_tokens":20}}});
        tracker.observe(&first_assistant);
        assert_eq!(
            tracker.observe(&first_assistant).unwrap()["output_tokens"],
            20
        );
        let second = json!({"type":"assistant","message":{"id":"two","usage":{"input_tokens":3,"cache_read_input_tokens":90,"cache_creation_input_tokens":2,"output_tokens":7}}});
        assert_eq!(
            tracker.observe(&second).unwrap(),
            json!({"input_tokens":13,"cache_read_input_tokens":170,"cache_creation_input_tokens":7,"output_tokens":27,"context_input_tokens":95})
        );
        let result = json!({"type":"result","total_cost_usd":0.045,"usage":{"input_tokens":14,"cache_read_input_tokens":175,"cache_creation_input_tokens":8,"output_tokens":29}});
        assert_eq!(
            tracker.observe(&result).unwrap(),
            json!({
                "input_tokens": 14,
                "cache_read_input_tokens": 175,
                "cache_creation_input_tokens": 8,
                "output_tokens": 29,
                "total_cost_usd": 0.045,
                "context_input_tokens": 95
            })
        );
    }

    #[test]
    fn tracks_main_context_input_and_model_context_window() {
        let mut tracker = ClaudeUsageTracker::default();
        tracker.observe(&json!({
            "type": "assistant",
            "message": { "id": "m1", "usage": { "input_tokens": 100, "cache_read_input_tokens": 180_000, "cache_creation_input_tokens": 1_000, "output_tokens": 50 } }
        }));
        // A subagent turn must not overwrite the main conversation's context size.
        tracker.observe(&json!({
            "type": "assistant",
            "parent_tool_use_id": "sub_1",
            "message": { "id": "s1", "usage": { "input_tokens": 500, "output_tokens": 20 } }
        }));
        let result = json!({
            "type": "result",
            "total_cost_usd": 0.12,
            "usage": { "input_tokens": 600, "cache_read_input_tokens": 3_000_000, "cache_creation_input_tokens": 1_000, "output_tokens": 70 },
            "modelUsage": { "claude-sonnet-4-6": { "contextWindow": 200_000 } }
        });
        let usage = tracker.observe(&result).unwrap();
        assert_eq!(usage["context_input_tokens"], 181_100);
        assert_eq!(usage["context_window_tokens"], 200_000);
        assert_eq!(usage["total_cost_usd"], 0.12);
    }

    #[test]
    fn ignores_empty_usage_and_keeps_partial_values_across_separate_scopes() {
        let mut tracker = ClaudeUsageTracker::default();
        assert!(tracker.observe(&json!({"type":"stream_event","event":{"type":"message_start","message":{"id":"empty","usage":{"input_tokens":0,"output_tokens":0}}}})).is_none());
        tracker.observe(&json!({"type":"stream_event","parent_tool_use_id":"child","event":{"type":"message_start","message":{"id":"child-message","usage":{"input_tokens":5,"output_tokens":1}}}}));
        tracker.observe(&json!({"type":"stream_event","event":{"type":"message_start","message":{"id":"main-message","usage":{"input_tokens":10,"output_tokens":1}}}}));
        let child_delta = json!({"type":"stream_event","parent_tool_use_id":"child","event":{"type":"message_delta","usage":{"output_tokens":7}}});
        assert_eq!(
            tracker.observe(&child_delta).unwrap(),
            json!({"input_tokens":15,"output_tokens":8,"context_input_tokens":10})
        );
    }
}
