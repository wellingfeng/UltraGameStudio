//! Forward Gemini CLI generation to Kuro, and collect gateway usage per invocation.
use std::collections::{BTreeMap, HashMap};
use std::io::{BufRead, BufReader, Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::{engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD}, Engine as _};
use image::{codecs::jpeg::JpegEncoder, DynamicImage, Rgb, RgbImage};
use serde_json::{json, Value};
use tiny_http::{Header, Method, Request, Response, Server};

const INLINE_IMAGE_JPEG_QUALITY: u8 = 85;

pub(crate) struct KuroGeminiProxy {
    pub base_url: String,
    pub token: String,
    stopped: Arc<AtomicBool>,
}

impl Drop for KuroGeminiProxy {
    fn drop(&mut self) {
        self.stopped.store(true, Ordering::Release);
    }
}

pub(crate) fn is_kuro_gateway(base: &str) -> bool {
    let Ok(url) = url::Url::parse(base) else {
        return false;
    };
    url.scheme() == "https"
        && url.host_str() == Some("ai-gateway.kurogames.com")
        && url.port_or_known_default() == Some(443)
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none()
        && matches!(url.path(), "" | "/" | "/v1" | "/v1/")
}

impl KuroGeminiProxy {
    pub(crate) fn start(
        api_key: String,
        selected_model: Option<String>,
        on_usage: impl Fn(&Value) + Send + Sync + 'static,
    ) -> Result<Self, String> {
        let server =
            Server::http("127.0.0.1:0").map_err(|e| format!("启动 Gemini 协议适配失败：{e}"))?;
        let addr = server
            .server_addr()
            .to_ip()
            .ok_or("无法读取 Gemini 协议适配端口")?;
        let mut secret = [0u8; 32];
        getrandom::getrandom(&mut secret).map_err(|e| format!("生成本地鉴权令牌失败：{e}"))?;
        let token = URL_SAFE_NO_PAD.encode(secret);
        let stopped = Arc::new(AtomicBool::new(false));
        let thread_stopped = Arc::clone(&stopped);
        let thread_token = token.clone();
        let usage = Arc::new(Mutex::new(GatewayUsage::default()));
        let on_usage = Arc::new(on_usage);
        std::thread::Builder::new()
            .name("ugs-gemini-kuro-proxy".into())
            .spawn(move || {
                while !thread_stopped.load(Ordering::Acquire) {
                    match server.recv_timeout(Duration::from_millis(200)) {
                        Ok(Some(request)) => {
                            let token = thread_token.clone();
                            let api_key = api_key.clone();
                            let selected_model = selected_model.clone();
                            let usage = Arc::clone(&usage);
                            let on_usage = Arc::clone(&on_usage);
                            std::thread::spawn(move || {
                                handle_request(
                                    request,
                                    &token,
                                    &api_key,
                                    addr.port(),
                                    selected_model.as_deref(),
                                    |request, body| request.send_bytes(body),
                                    |report| {
                                        if let Ok(mut total) = usage.lock() {
                                            total.add(report);
                                            on_usage(&total.as_cli_usage());
                                        }
                                    },
                                )
                            });
                        }
                        Ok(None) => {}
                        Err(_) => break,
                    }
                }
            })
            .map_err(|e| format!("启动 Gemini 协议适配线程失败：{e}"))?;
        Ok(Self {
            base_url: format!("http://127.0.0.1:{}", addr.port()),
            token,
            stopped,
        })
    }
}

fn respond_error(request: Request, status: u16, message: &str) {
    respond_json(request, status, &gemini_error(status, message));
}

fn gemini_error(status: u16, message: &str) -> Value {
    json!({"error":{"code":status,"message":message,"status":"UPSTREAM_ERROR"}})
}

fn respond_json(request: Request, status: u16, body: &Value) {
    let mut response = Response::from_string(body.to_string()).with_status_code(status);
    if let Ok(header) = Header::from_bytes(&b"Content-Type"[..], &b"application/json"[..]) {
        response.add_header(header);
    }
    let _ = request.respond(response);
}

fn header<'a>(request: &'a Request, name: &str) -> Option<&'a str> {
    request
        .headers()
        .iter()
        .find(|h| h.field.as_str().as_str().eq_ignore_ascii_case(name))
        .map(|h| h.value.as_str())
}

fn upstream_request(api_key: &str, model: &str, stream: bool, native: bool) -> ureq::Request {
    let accept = if stream {
        "text/event-stream"
    } else {
        "application/json"
    };
    let path = if native {
        let operation = if stream { "streamGenerateContent?alt=sse" } else { "generateContent" };
        format!("/v1beta/models/{model}:{operation}")
    } else {
        "/v1/chat/completions".into()
    };
    let request = ureq::AgentBuilder::new().redirects(0).build()
        .post(&format!("https://ai-gateway.kurogames.com{path}"))
        .set("content-type", "application/json")
        .set("accept", accept);
    if native {
        request.set("x-goog-api-key", api_key)
    } else {
        request.set("authorization", &format!("Bearer {api_key}"))
    }
}

fn valid_model(model: &str) -> bool {
    !model.is_empty()
        && model.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"-_.".contains(&byte))
}

fn handle_request(
    mut request: Request,
    token: &str,
    api_key: &str,
    port: u16,
    selected_model: Option<&str>,
    post: impl FnOnce(ureq::Request, &[u8]) -> Result<ureq::Response, ureq::Error>,
    on_usage: impl FnOnce(GatewayUsage),
) {
    let host = format!("127.0.0.1:{port}");
    let authorized = header(&request, "x-goog-api-key") == Some(token)
        || header(&request, "authorization").and_then(|h| h.strip_prefix("Bearer ")) == Some(token);
    if !authorized
        || header(&request, "host") != Some(host.as_str())
        || !request.remote_addr().is_some_and(|a| a.ip().is_loopback())
    {
        respond_error(request, 403, "本地 Gemini 协议适配鉴权失败");
        return;
    }
    let path = request.url().split('?').next().unwrap_or("");
    let target = path
        .strip_prefix("/v1beta/models/")
        .or_else(|| path.strip_prefix("/v1/models/"))
        .and_then(|p| p.split_once(':'))
        .filter(|(model, _)| valid_model(model));
    let (model, stream) = match target {
        Some((model, "streamGenerateContent")) => (model.to_owned(), true),
        // CLI utilities use Google's built-in model aliases. Keep those
        // requests on the model selected for this Kuro channel.
        Some((model, "generateContent")) => (selected_model.unwrap_or(model).to_owned(), false),
        _ => {
            respond_error(request, 404, "本地 Gemini 协议适配不支持此接口");
            return;
        }
    };
    if request.method() != &Method::Post {
        respond_error(request, 405, "请求方法不受支持");
        return;
    }
    if !valid_model(&model) {
        respond_error(request, 400, "Gemini 模型标识无效");
        return;
    }
    let mut bytes = Vec::new();
    if request
        .as_reader()
        .take(64 * 1024 * 1024 + 1)
        .read_to_end(&mut bytes)
        .is_err()
        || bytes.len() > 64 * 1024 * 1024
    {
        respond_error(request, 413, "Gemini 请求过大或无法读取");
        return;
    }
    let mut body = match parse_gemini_request(&mut bytes) {
        Ok(body) => body,
        Err(_) => {
            respond_error(request, 400, "Gemini 请求不是有效 JSON");
            return;
        }
    };
    // The shared Kuro catalog can also contain other models configured for this CLI.
    let native = model.to_ascii_lowercase().starts_with("gemini-");
    let images_converted = compress_inline_images(&mut body);
    let thinking_normalized = native && normalize_native_thinking_config(&mut body);
    if native {
        let nested = nest_tool_images(&mut body);
        if images_converted || nested || thinking_normalized {
            bytes = body.to_string().into_bytes();
        }
    } else {
        bytes = match gemini_to_openai(&body, &model, stream) {
            Ok(translated) => translated.to_string().into_bytes(),
            Err(error) => {
                respond_error(request, 400, &error);
                return;
            }
        };
    }
    let response = match post(upstream_request(api_key, &model, stream, native), &bytes) {
        Ok(response) => response,
        Err(ureq::Error::Status(status, response)) => {
            let detail = response
                .into_string()
                .unwrap_or_default()
                .replace(api_key, "[隐藏]");
            respond_error(request, status, &format!("Kuro 网关：{detail}"));
            return;
        }
        Err(error) => {
            let detail = error.to_string().replace(api_key, "[隐藏]");
            respond_error(request, 502, &format!("连接 Kuro 网关失败：{detail}"));
            return;
        }
    };
    if !stream {
        match response
            .into_json::<Value>()
            .map_err(|e| format!("读取 Kuro 网关 JSON 响应失败：{e}"))
            .and_then(|body| {
                if native {
                    if let Some(error) = body.get("error") {
                        return Err(format!("Kuro 网关：{error}"));
                    }
                    let usage = GatewayUsage::from_native_chunk(&body);
                    Ok((body, usage))
                } else {
                    translate_completion(body)
                }
            })
        {
            Ok((body, usage)) => {
                if let Some(usage) = usage {
                    on_usage(usage);
                }
                respond_json(request, 200, &body);
            }
            Err(error) => respond_error(request, 502, &error.replace(api_key, "[隐藏]")),
        }
        return;
    }
    if !response
        .header("content-type")
        .unwrap_or("")
        .to_ascii_lowercase()
        .contains("text/event-stream")
    {
        respond_error(request, 502, "Kuro 网关未返回流式响应");
        return;
    }
    respond_stream(request, response, api_key, native, on_usage);
}

fn parse_gemini_request(bytes: &mut [u8]) -> serde_json::Result<Value> {
    let error = match serde_json::from_slice(bytes) {
        Ok(body) => return Ok(body),
        Err(error) => error,
    };

    // The JS CLI can split a surrogate pair while shortening tool output. JSON.stringify
    // escapes the lone half, but serde_json needs complete Unicode characters.
    let mut changed = false;
    let mut offset = 0;
    while offset < bytes.len() {
        if bytes[offset] != b'\\' {
            offset += 1;
            continue;
        }
        let Some(unit) = unicode_escape(&bytes[offset..]) else {
            // Skip ordinary escapes, including literal backslashes before a visible "u".
            offset += 2;
            continue;
        };
        let end = offset + 6;
        match unit {
            0xd800..=0xdbff if matches!(unicode_escape(&bytes[end..]), Some(0xdc00..=0xdfff)) => {
                offset = end + 6;
                continue;
            }
            0xd800..=0xdfff => {
                bytes[offset..end].copy_from_slice(br"\ufffd");
                changed = true;
            }
            _ => {}
        }
        offset = end;
    }
    if changed {
        serde_json::from_slice(bytes)
    } else {
        Err(error)
    }
}

fn unicode_escape(bytes: &[u8]) -> Option<u16> {
    let digits = bytes.strip_prefix(br"\u")?.get(..4)?;
    u16::from_str_radix(std::str::from_utf8(digits).ok()?, 16).ok()
}

fn compress_inline_images(body: &mut Value) -> bool {
    let mut changed = false;
    for turn in body
        .get_mut("contents")
        .and_then(Value::as_array_mut)
        .into_iter()
        .flatten()
    {
        if let Some(parts) = turn.get_mut("parts").and_then(Value::as_array_mut) {
            if compress_parts_images(parts) {
                changed = true;
            }
        }
    }
    changed
}

fn compress_parts_images(parts: &mut [Value]) -> bool {
    let mut changed = false;
    for part in parts {
        if let Some(inline) = part.get_mut("inlineData") {
            if convert_inline_image_to_jpeg(inline) {
                changed = true;
            }
        } else if let Some(nested) = part
            .pointer_mut("/functionResponse/parts")
            .and_then(Value::as_array_mut)
        {
            if compress_parts_images(nested) {
                changed = true;
            }
        }
    }
    changed
}

fn convert_inline_image_to_jpeg(inline: &mut Value) -> bool {
    let mime = inline
        .get("mimeType")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_ascii_lowercase();
    if !mime.starts_with("image/")
        || matches!(
            mime.as_str(),
            "image/jpeg" | "image/jpg" | "image/svg+xml" | "image/gif"
        )
    {
        return false;
    }
    let Some(data) = inline.get("data").and_then(Value::as_str) else {
        return false;
    };
    let Ok(raw) = STANDARD.decode(data) else {
        return false;
    };
    let Some(jpeg) = encode_image_to_jpeg(&raw) else {
        return false;
    };
    if jpeg.len() >= raw.len() {
        return false;
    }
    inline["mimeType"] = Value::String("image/jpeg".into());
    inline["data"] = Value::String(STANDARD.encode(&jpeg));
    true
}

fn encode_image_to_jpeg(raw: &[u8]) -> Option<Vec<u8>> {
    let image = image::load_from_memory(raw).ok()?;
    let rgb = image_to_rgb_on_white(&image);
    let mut jpeg = Vec::new();
    JpegEncoder::new_with_quality(&mut jpeg, INLINE_IMAGE_JPEG_QUALITY)
        .encode_image(&rgb)
        .ok()?;
    Some(jpeg)
}

fn image_to_rgb_on_white(image: &DynamicImage) -> RgbImage {
    if !image.color().has_alpha() {
        return image.to_rgb8();
    }
    let rgba = image.to_rgba8();
    let (width, height) = rgba.dimensions();
    let mut rgb = RgbImage::new(width, height);
    for (x, y, px) in rgba.enumerate_pixels() {
        let [r, g, b, a] = px.0;
        let alpha = u16::from(a);
        let inv = 255u16 - alpha;
        let blend = |c: u8| ((u16::from(c) * alpha + 255u16 * inv + 127) / 255) as u8;
        rgb.put_pixel(x, y, Rgb([blend(r), blend(g), blend(b)]));
    }
    rgb
}

fn nest_tool_images(body: &mut Value) -> bool {
    let mut changed = false;
    for turn in body.get_mut("contents").and_then(Value::as_array_mut).into_iter().flatten() {
        if turn["role"] != "user" {
            continue;
        }
        let Some(parts) = turn["parts"].as_array_mut() else {
            continue;
        };
        let mut index = 0;
        while index + 1 < parts.len() {
            let response = &parts[index]["functionResponse"];
            let is_image = parts[index + 1].pointer("/inlineData/mimeType")
                .and_then(Value::as_str).is_some_and(|mime| mime.starts_with("image/"));
            // The CLI emits images beside the tool response for unfamiliar model aliases.
            // Vertex accepts them inside the response in a turn that contains tool results.
            if is_image && response.is_object() && response.get("parts").is_none_or(Value::is_array) {
                let image = parts.remove(index + 1);
                let response = &mut parts[index]["functionResponse"];
                if let Some(images) = response["parts"].as_array_mut() {
                    images.push(image);
                } else {
                    response["parts"] = json!([image]);
                }
                changed = true;
            } else {
                index += 1;
            }
        }
    }
    changed
}

/// Kuro's newer Gemini models reject `thinkingBudget` and only accept
/// `thinkingLevel` (low / medium / high). `agy` injects `thinkingBudget: -1`
/// from its default custom-model config, so translate budgets before forwarding
/// and leave the model default untouched when the budget means "dynamic".
fn normalize_native_thinking_config(body: &mut Value) -> bool {
    let Some(config) = body
        .pointer_mut("/generationConfig/thinkingConfig")
        .and_then(Value::as_object_mut)
    else {
        return false;
    };
    let mut changed = false;
    if let Some(level) = config.get("thinkingLevel").and_then(Value::as_str) {
        let lower = level.to_ascii_lowercase();
        if lower != level {
            config.insert("thinkingLevel".into(), Value::String(lower));
            changed = true;
        }
    }
    if let Some(budget) = config.remove("thinkingBudget") {
        changed = true;
        if !config.contains_key("thinkingLevel") {
            if let Some(level) = budget.as_i64().filter(|budget| *budget > 0).map(|budget| {
                if budget <= 2048 {
                    "low"
                } else if budget <= 8192 {
                    "medium"
                } else {
                    "high"
                }
            }) {
                config.insert("thinkingLevel".into(), Value::String(level.into()));
            }
        }
    }
    if config.is_empty() {
        if let Some(generation) = body
            .pointer_mut("/generationConfig")
            .and_then(Value::as_object_mut)
        {
            generation.remove("thinkingConfig");
        }
    }
    changed
}

#[derive(Debug)]
struct StreamError {
    status: u16,
    message: String,
}

impl StreamError {
    fn stream(message: impl Into<String>) -> Self {
        Self { status: 502, message: message.into() }
    }

    fn upstream(error: &Value) -> Self {
        let status = error
            .get("code")
            .and_then(Value::as_u64)
            .filter(|code| (400..=599).contains(code))
            .map(|code| code as u16)
            .unwrap_or(502);
        Self { status, message: format!("Kuro 网关流式错误：{error}") }
    }
}

fn respond_stream(
    request: Request,
    response: ureq::Response,
    api_key: &str,
    native: bool,
    on_usage: impl FnOnce(GatewayUsage),
) {
    let mut request = Some(request);
    let mut writer = None;
    let reader = BufReader::new(response.into_reader());
    let mut write_frame = |frame: &str| {
        let starting = request.is_some();
        let writer = writer.get_or_insert_with(|| request.take().unwrap().into_writer());
        if starting {
            writer.write_all(concat!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n",
                "Transfer-Encoding: chunked\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n",
            ).as_bytes())?;
        }
        write_stream_chunk(writer, frame)
    };
    let mut translator = StreamTranslator::default();
    let result: Result<(), StreamError> = if native {
        relay_native_stream(reader, &mut translator.usage, &mut write_frame)
    } else {
        translate_stream(reader, &mut translator, |event| write_frame(&format!("data: {event}\n\n")))
            .map_err(StreamError::stream)
    };
    if let Some(usage) = translator.usage {
        on_usage(usage);
    }
    if let Some(mut writer) = writer {
        if let Err(error) = result {
            let error = gemini_error(error.status, &error.message.replace(api_key, "[隐藏]"));
            // Gemini's SDK checks for an inline JSON error before parsing SSE.
            let _ = write_stream_chunk(&mut writer, &error.to_string());
        }
        let _ = writer.write_all(b"0\r\n\r\n");
        let _ = writer.flush();
    } else if let (Some(request), Err(error)) = (request, result) {
        respond_error(request, error.status, &error.message.replace(api_key, "[隐藏]"));
    }
}

fn write_stream_chunk(writer: &mut impl Write, data: &str) -> std::io::Result<()> {
    write!(writer, "{:x}\r\n{data}\r\n", data.len())?;
    writer.flush()
}

fn relay_native_stream(
    mut reader: impl BufRead,
    usage: &mut Option<GatewayUsage>,
    mut emit: impl FnMut(&str) -> std::io::Result<()>,
) -> Result<(), StreamError> {
    let mut line = String::new();
    let mut data = Vec::new();
    let mut raw = String::new();
    let mut finished = false;
    while reader
        .read_line(&mut line)
        .map_err(|error| StreamError::stream(error.to_string()))?
        > 0
    {
        let content = line.trim_end_matches(['\r', '\n']);
        if let Some(value) = content.strip_prefix("data:") {
            data.push(value.strip_prefix(' ').unwrap_or(value).to_owned());
        } else {
            if !content.is_empty()
                && !content.starts_with("event:")
                && !content.starts_with("id:")
                && !content.starts_with("retry:")
                && !content.starts_with(':')
            {
                if !raw.is_empty() {
                    raw.push('\n');
                }
                raw.push_str(content);
            }
            if content.is_empty() && !data.is_empty() {
                if emit_native_payload(data.join("\n").as_str(), usage, &mut finished, &mut emit)? {
                    data.clear();
                    break;
                }
                data.clear();
            }
        }
        line.clear();
    }
    if !data.is_empty() && !finished {
        emit_native_payload(data.join("\n").as_str(), usage, &mut finished, &mut emit)?;
    }
    if !finished {
        if let Ok(value) = serde_json::from_str::<Value>(raw.trim()) {
            if let Some(error) = value.get("error") {
                return Err(StreamError::upstream(error));
            }
        }
        return Err(StreamError::stream("Kuro 网关 Gemini 流提前中断"));
    }
    Ok(())
}

fn emit_native_payload(
    payload: &str,
    usage: &mut Option<GatewayUsage>,
    finished: &mut bool,
    emit: &mut impl FnMut(&str) -> std::io::Result<()>,
) -> Result<bool, StreamError> {
    if payload == "[DONE]" {
        return Ok(true);
    }
    let event: Value = serde_json::from_str(payload).map_err(|error| {
        StreamError::stream(format!("Kuro 网关返回无效的 Gemini 流式数据：{error}"))
    })?;
    if let Some(error) = event.get("error") {
        return Err(StreamError::upstream(error));
    }
    if let Some(incoming) = GatewayUsage::from_native_chunk(&event) {
        usage.get_or_insert_with(GatewayUsage::default).merge(incoming);
    }
    *finished |= event["candidates"].as_array().is_some_and(|candidates| {
        candidates.iter().any(|candidate| candidate["finishReason"].is_string())
    }) || event.pointer("/promptFeedback/blockReason").is_some_and(Value::is_string);
    let frame = format!("data: {payload}\n\n");
    emit(&frame).map_err(|error| StreamError::stream(error.to_string()))?;
    Ok(false)
}

fn gemini_to_openai(body: &Value, model: &str, stream: bool) -> Result<Value, String> {
    let mut system = body
        .pointer("/systemInstruction/parts")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|p| p.get("text").and_then(Value::as_str))
        .collect::<Vec<_>>()
        .join("\n");
    let config = &body["generationConfig"];
    let mut result = json!({"model":model,"stream":stream});
    if stream {
        result["stream_options"] = json!({"include_usage":true});
    }
    if config["responseMimeType"] == "application/json" {
        system.push_str("\n\nReturn only valid JSON without Markdown.");
        if let Some(schema) = config.get("responseJsonSchema").or_else(|| config.get("responseSchema")) {
            // The gateway can accept response_format without enforcing it.
            system.push_str(&format!(" Follow this JSON schema: {schema}"));
            result["response_format"] = json!({
                "type":"json_schema",
                "json_schema":{"name":"gemini_response","schema":schema}
            });
        } else {
            result["response_format"] = json!({"type":"json_object"});
        }
    }
    let mut messages = Vec::new();
    if !system.is_empty() {
        messages.push(json!({"role":"system","content":system}));
    }
    let mut pending: HashMap<String, Vec<String>> = HashMap::new();
    let mut next_id = 0usize;
    for content in body
        .get("contents")
        .and_then(Value::as_array)
        .ok_or("Gemini 请求缺少 contents")?
    {
        let role = content
            .get("role")
            .and_then(Value::as_str)
            .unwrap_or("user");
        let parts = content
            .get("parts")
            .and_then(Value::as_array)
            .ok_or("Gemini 消息缺少 parts")?;
        let mut blocks = Vec::new();
        let mut tool_calls = Vec::new();
        let mut tool_results = Vec::new();
        for part in parts {
            if part.get("thought").and_then(Value::as_bool) == Some(true) {
                continue;
            }
            if let Some(text) = part.get("text").and_then(Value::as_str) {
                blocks.push(json!({"type":"text","text":text}));
            } else if let Some(inline) = part.get("inlineData") {
                let mime = inline.get("mimeType").and_then(Value::as_str).unwrap_or("");
                let data = inline.get("data").and_then(Value::as_str).unwrap_or("");
                if !mime.starts_with("image/") || data.is_empty() {
                    return Err("暂不支持此 Gemini 多模态内容".into());
                }
                blocks.push(json!({"type":"image_url","image_url":{"url":format!("data:{mime};base64,{data}")}}));
            } else if let Some(call) = part.get("functionCall") {
                let name = call
                    .get("name")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .ok_or("工具调用缺少名称")?;
                next_id += 1;
                let id = call
                    .get("id")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned)
                    .unwrap_or_else(|| format!("call_ugs_{next_id}"));
                pending.entry(name.into()).or_default().push(id.clone());
                tool_calls.push(json!({"id":id,"type":"function","function":{"name":name,"arguments":call.get("args").cloned().unwrap_or_else(|| json!({})).to_string()}}));
            } else if let Some(response) = part.get("functionResponse") {
                let name = response.get("name").and_then(Value::as_str).unwrap_or("");
                let id = response
                    .get("id")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
                    .or_else(|| {
                        pending.get_mut(name).and_then(|ids| {
                            if ids.is_empty() {
                                None
                            } else {
                                Some(ids.remove(0))
                            }
                        })
                    })
                    .ok_or("工具结果缺少对应的调用 ID")?;
                if let Some(ids) = pending.get_mut(name) {
                    ids.retain(|pending_id| pending_id != &id);
                }
                let value = response.get("response").cloned().unwrap_or(Value::Null);
                let output = value
                    .get("output")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
                    .unwrap_or_else(|| value.to_string());
                tool_results.push(json!({"role":"tool","tool_call_id":id,"content":output}));
            } else if part.get("thoughtSignature").is_none() {
                return Err("暂不支持此 Gemini 消息内容".into());
            }
        }
        if role == "model" {
            let text = blocks
                .iter()
                .filter_map(|b| b.get("text").and_then(Value::as_str))
                .collect::<Vec<_>>()
                .join("");
            let mut message = json!({"role":"assistant","content":if text.is_empty() { Value::Null } else { Value::String(text) }});
            if !tool_calls.is_empty() {
                message["tool_calls"] = Value::Array(tool_calls);
            }
            messages.push(message);
        } else {
            messages.extend(tool_results);
            if !blocks.is_empty() {
                let text_only = blocks
                    .iter()
                    .all(|b| b.get("type").and_then(Value::as_str) == Some("text"));
                let value = if text_only {
                    Value::String(
                        blocks
                            .iter()
                            .filter_map(|b| b.get("text").and_then(Value::as_str))
                            .collect::<Vec<_>>()
                            .join("\n"),
                    )
                } else {
                    Value::Array(blocks)
                };
                messages.push(json!({"role":"user","content":value}));
            }
        }
    }
    result["messages"] = Value::Array(messages);
    let mut tools = Vec::new();
    for group in body
        .get("tools")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        if let Some(declarations) = group.get("functionDeclarations").and_then(Value::as_array) {
            for declaration in declarations {
                let name = declaration
                    .get("name")
                    .and_then(Value::as_str)
                    .ok_or("工具定义缺少名称")?;
                let parameters = declaration
                    .get("parametersJsonSchema")
                    .or_else(|| declaration.get("parameters"))
                    .cloned()
                    .unwrap_or_else(|| json!({"type":"object","properties":{}}));
                let mut function = json!({"name":name,"parameters":parameters});
                if let Some(description) = declaration.get("description") {
                    function["description"] = description.clone();
                }
                tools.push(json!({"type":"function","function":function}));
            }
        } else {
            return Err("Kuro 网关不支持此 Gemini 工具类型".into());
        }
    }
    if !tools.is_empty() {
        result["tools"] = Value::Array(tools);
    }
    for (from, to) in [
        ("temperature", "temperature"),
        ("topP", "top_p"),
        ("maxOutputTokens", "max_tokens"),
        ("stopSequences", "stop"),
    ] {
        if let Some(value) = body.pointer(&format!("/generationConfig/{from}")) {
            result[to] = value.clone();
        }
    }
    if let Some(level) = body
        .pointer("/generationConfig/thinkingConfig/thinkingLevel")
        .and_then(Value::as_str)
    {
        result["reasoning_effort"] = Value::String(level.to_ascii_lowercase());
    }
    if let Some(mode) = body
        .pointer("/toolConfig/functionCallingConfig/mode")
        .and_then(Value::as_str)
    {
        match mode {
            "NONE" => result["tool_choice"] = json!("none"),
            "ANY" => result["tool_choice"] = json!("required"),
            _ => {}
        }
    }
    Ok(result)
}

#[derive(Default)]
struct ToolDelta {
    id: String,
    name: String,
    arguments: String,
}

#[derive(Default)]
struct StreamTranslator {
    tools: BTreeMap<u64, ToolDelta>,
    finish: Option<String>,
    emitted: bool,
    usage: Option<GatewayUsage>,
}

#[derive(Default)]
struct GatewayUsage {
    input: Option<u64>,
    output: Option<u64>,
    total: Option<u64>,
    cached: Option<u64>,
    cache_creation: Option<u64>,
    last_input: Option<u64>,
    cost_usd: Option<f64>,
}

impl GatewayUsage {
    fn from_native_chunk(chunk: &Value) -> Option<Self> {
        let usage = &chunk["usageMetadata"];
        let input = usage["promptTokenCount"].as_u64();
        let thoughts = usage["thoughtsTokenCount"].as_u64();
        let output = usage["candidatesTokenCount"].as_u64()
            .map(|count| count.saturating_add(thoughts.unwrap_or(0)))
            .or(thoughts);
        let total = usage["totalTokenCount"].as_u64();
        let cached = usage["cachedContentTokenCount"].as_u64();
        let cost_usd = [&usage["total_cost_usd"], &usage["cost_usd"], &chunk["total_cost_usd"], &chunk["cost_usd"]]
            .into_iter().filter_map(Value::as_f64).find(|cost| *cost >= 0.0 && cost.is_finite());
        if [input, output, total, cached].iter().all(Option::is_none) && cost_usd.is_none() {
            return None;
        }
        Some(Self { input, output, total, cached, cache_creation: None, last_input: input.filter(|n| *n > 0), cost_usd })
    }

    fn from_chunk(chunk: &Value) -> Option<Self> {
        let usage = &chunk["usage"];
        let raw_input = usage["prompt_tokens"].as_u64().or_else(|| usage["input_tokens"].as_u64());
        let output = usage["completion_tokens"].as_u64().or_else(|| usage["output_tokens"].as_u64());
        let total = usage["total_tokens"].as_u64();
        let cached = usage.pointer("/prompt_tokens_details/cached_tokens").and_then(Value::as_u64)
            .or_else(|| usage.pointer("/input_tokens_details/cached_tokens").and_then(Value::as_u64))
            .or_else(|| usage["cached_input_tokens"].as_u64())
            .or_else(|| usage["cache_read_input_tokens"].as_u64())
            .or_else(|| usage["prompt_cache_hit_tokens"].as_u64());
        let cache_creation = usage["cache_creation_input_tokens"].as_u64()
            .or_else(|| usage.pointer("/prompt_tokens_details/cache_creation_input_tokens").and_then(Value::as_u64));
        // Only fold cache tokens in when total confirms they were excluded from input.
        let cache_sum = cached.unwrap_or(0).saturating_add(cache_creation.unwrap_or(0));
        let input = match (raw_input, output, total) {
            (Some(inp), Some(out_tok), Some(tot))
                if cache_sum > 0 && inp.saturating_add(out_tok).saturating_add(cache_sum) == tot =>
            {
                Some(inp.saturating_add(cache_sum))
            }
            _ => raw_input,
        };
        let cost_usd = [&usage["cost_usd"], &usage["total_cost_usd"], &chunk["cost_usd"], &chunk["total_cost_usd"]]
            .into_iter().filter_map(Value::as_f64).find(|value| *value >= 0.0 && value.is_finite());
        if [input, output, total, cached, cache_creation].iter().all(Option::is_none) && cost_usd.is_none() {
            return None;
        }
        Some(Self { input, output, total, cached, cache_creation, last_input: input.filter(|n| *n > 0), cost_usd })
    }

    fn merge(&mut self, next: Self) {
        self.input = next.input.or(self.input);
        self.output = next.output.or(self.output);
        self.total = next.total.or(self.total);
        self.cached = next.cached.or(self.cached);
        self.cache_creation = next.cache_creation.or(self.cache_creation);
        self.last_input = next.last_input.or(self.last_input);
        self.cost_usd = next.cost_usd.or(self.cost_usd);
    }

    fn add(&mut self, next: Self) {
        fn add_count(current: &mut Option<u64>, value: Option<u64>) {
            if let Some(value) = value {
                *current = Some(current.unwrap_or(0).saturating_add(value));
            }
        }
        add_count(&mut self.input, next.input);
        add_count(&mut self.output, next.output);
        add_count(&mut self.total, next.total.or_else(|| Some(next.input?.saturating_add(next.output?))));
        add_count(&mut self.cached, next.cached);
        add_count(&mut self.cache_creation, next.cache_creation);
        if let Some(last) = next.last_input.or(next.input).filter(|n| *n > 0) {
            self.last_input = Some(last);
        }
        if let Some(cost) = next.cost_usd {
            self.cost_usd = Some(self.cost_usd.unwrap_or(0.0) + cost);
        }
    }

    fn as_cli_usage(&self) -> Value {
        let mut out = serde_json::Map::new();
        for (key, value) in [
            ("input_tokens", self.input),
            ("output_tokens", self.output),
            ("total_tokens", self.total),
            ("cached_input_tokens", self.cached),
            ("cacheCreationInputTokens", self.cache_creation),
            ("context_input_tokens", self.last_input),
        ] {
            if let Some(value) = value {
                out.insert(key.into(), value.into());
            }
        }
        if let Some(cost) = self.cost_usd {
            out.insert("total_cost_usd".into(), cost.into());
        }
        Value::Object(out)
    }

    fn gemini_metadata(&self) -> Option<Value> {
        let mut metadata = serde_json::Map::new();
        let total = self.total.or_else(|| Some(self.input?.saturating_add(self.output?)));
        for (key, value) in [("promptTokenCount", self.input), ("candidatesTokenCount", self.output), ("totalTokenCount", total), ("cachedContentTokenCount", self.cached)] {
            if let Some(value) = value {
                metadata.insert(key.into(), value.into());
            }
        }
        (!metadata.is_empty()).then_some(Value::Object(metadata))
    }
}

impl StreamTranslator {
    fn accept(&mut self, chunk: &Value) -> Result<Vec<Value>, String> {
        if let Some(error) = chunk.get("error") {
            return Err(format!("Kuro 网关流式错误：{error}"));
        }
        let mut events = Vec::new();
        if let Some(choice) = chunk
            .get("choices")
            .and_then(Value::as_array)
            .and_then(|v| v.first())
        {
            let delta = choice.get("delta").unwrap_or(&choice["message"]);
            for (field, thought) in [("reasoning_content", true), ("content", false)] {
                if let Some(text) = delta
                    .get(field)
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                {
                    let mut part = json!({"text":text});
                    if thought {
                        part["thought"] = json!(true);
                    }
                    events.push(json!({"candidates":[{"index":0,"content":{"role":"model","parts":[part]}}]}));
                    self.emitted = true;
                }
            }
            if let Some(calls) = delta.get("tool_calls").and_then(Value::as_array) {
                for (position, call) in calls.iter().enumerate() {
                    let index = call.get("index").and_then(Value::as_u64).unwrap_or(position as u64);
                    let entry = self.tools.entry(index).or_default();
                    if let Some(id) = call.get("id").and_then(Value::as_str) {
                        entry.id.push_str(id);
                    }
                    if let Some(name) = call.pointer("/function/name").and_then(Value::as_str) {
                        entry.name.push_str(name);
                    }
                    if let Some(args) = call.pointer("/function/arguments").and_then(Value::as_str)
                    {
                        entry.arguments.push_str(args);
                    }
                }
            }
            if let Some(reason) = choice.get("finish_reason").and_then(Value::as_str) {
                self.finish = Some(reason.into());
            }
        }
        if let Some(incoming) = GatewayUsage::from_chunk(chunk) {
            let usage = self.usage.get_or_insert_with(GatewayUsage::default);
            usage.merge(incoming);
            if let Some(metadata) = usage.gemini_metadata() {
                events.push(json!({"usageMetadata":metadata}));
            }
        }
        Ok(events)
    }

    fn finish(&mut self, mut parts: Vec<Value>) -> Result<Value, String> {
        for (index, call) in &self.tools {
            if call.name.is_empty() {
                return Err("Kuro 网关返回了没有名称的工具调用".into());
            }
            let args: Value = serde_json::from_str(if call.arguments.is_empty() {
                "{}"
            } else {
                &call.arguments
            })
            .map_err(|_| "Kuro 网关返回了无效的工具参数".to_string())?;
            let id = if call.id.is_empty() {
                format!("call_ugs_{index}")
            } else {
                call.id.clone()
            };
            parts.push(json!({"functionCall":{"id":id,"name":call.name,"args":args}}));
        }
        if !parts.is_empty() {
            self.emitted = true;
        }
        let finish = match self.finish.as_deref() {
            Some("length") => "MAX_TOKENS",
            Some("content_filter") => "SAFETY",
            _ => "STOP",
        };
        if !self.emitted && self.finish.is_none() {
            return Err("Kuro 网关流未返回有效内容".into());
        }
        Ok(
            json!({"candidates":[{"index":0,"content":{"role":"model","parts":parts},"finishReason":finish}]}),
        )
    }
}

fn translate_completion(body: Value) -> Result<(Value, Option<GatewayUsage>), String> {
    let mut translator = StreamTranslator::default();
    let mut parts = Vec::new();
    for mut event in translator.accept(&body)? {
        if let Some(content) = event
            .pointer_mut("/candidates/0/content/parts")
            .and_then(Value::as_array_mut)
        {
            parts.append(content);
        }
    }
    let mut result = translator.finish(parts)?;
    if let Some(metadata) = translator.usage.as_ref().and_then(GatewayUsage::gemini_metadata) {
        result["usageMetadata"] = metadata;
    }
    Ok((result, translator.usage))
}

fn translate_stream<R: BufRead>(
    mut reader: R,
    translator: &mut StreamTranslator,
    mut emit: impl FnMut(&Value) -> std::io::Result<()>,
) -> Result<(), String> {
    let mut line = String::new();
    let mut data = String::new();
    let mut done = false;
    loop {
        line.clear();
        let count = reader
            .read_line(&mut line)
            .map_err(|e| format!("读取 Kuro 流失败：{e}"))?;
        if count == 0 || line.trim_end_matches(['\r', '\n']).is_empty() {
            if !data.is_empty() {
                if data == "[DONE]" {
                    done = true;
                    break;
                }
                let value: Value = serde_json::from_str(&data)
                    .map_err(|_| "Kuro 网关返回了无效的流式 JSON".to_string())?;
                for event in translator.accept(&value)? {
                    emit(&event).map_err(|e| e.to_string())?;
                }
                data.clear();
            }
            if count == 0 {
                break;
            }
        } else if let Some(value) = line.trim_end_matches(['\r', '\n']).strip_prefix("data:") {
            if !data.is_empty() {
                data.push('\n');
            }
            data.push_str(value.strip_prefix(' ').unwrap_or(value));
        }
    }
    if !done {
        return Err("Kuro 网关流提前中断".into());
    }
    emit(&translator.finish(Vec::new())?).map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn request_with_upstream(
        route: &str,
        input: &str,
        post: impl FnOnce(ureq::Request, Value) -> Result<ureq::Response, ureq::Error> + Send,
    ) -> (u16, String) {
        let server = Server::http("127.0.0.1:0").unwrap();
        let port = server.server_addr().to_ip().unwrap().port();
        std::thread::scope(|scope| {
            let worker = scope.spawn(move || {
                let request = server.recv_timeout(Duration::from_secs(3)).unwrap().unwrap();
                handle_request(
                    request,
                    "proxy-token",
                    "gateway-secret",
                    port,
                    Some("gemini-4-hydrogen"),
                    |request, body| post(request, serde_json::from_slice(body).unwrap()),
                    |_| {},
                );
                // Keep the listener alive while the client consumes the response.
                server
            });
            let result = ureq::AgentBuilder::new()
                .timeout(Duration::from_secs(3))
                .build()
                .post(&format!("http://127.0.0.1:{port}{route}"))
                .set("x-goog-api-key", "proxy-token")
                .send_string(input);
            let _server = worker.join().unwrap();
            let response = match result {
                Ok(response) | Err(ureq::Error::Status(_, response)) => response,
                Err(error) => panic!("本地适配没有返回 HTTP 响应：{error}"),
            };
            (response.status(), response.into_string().unwrap())
        })
    }

    #[test]
    fn handles_non_streaming_json_generation_used_by_loop_detection() {
        let (status, body) = request_with_upstream(
            "/v1beta/models/gemini-3-flash-preview:generateContent",
            &json!({
                "contents":[{"role":"user","parts":[{"text":"x".repeat(512 * 1024)}]}],
                "generationConfig":{
                    "responseMimeType":"application/json",
                    "responseJsonSchema":{"type":"object","properties":{"confidence":{"type":"number"}}}
                }
            }).to_string(),
            |request, body| {
                assert_eq!(request.url(), "https://ai-gateway.kurogames.com/v1beta/models/gemini-4-hydrogen:generateContent");
                assert_eq!(request.header("x-goog-api-key"), Some("gateway-secret"));
                assert_eq!(body["generationConfig"]["responseJsonSchema"]["type"], "object");
                Ok(ureq::Response::new(
                    200,
                    "OK",
                    r#"{"candidates":[{"content":{"parts":[{"text":"{\"confidence\":0.1}"}]},"finishReason":"STOP"}],"usageMetadata":{"totalTokenCount":17}}"#,
                ).unwrap())
            },
        );
        assert_eq!(status, 200, "{body}");
        let result: Value = serde_json::from_str(&body).unwrap();
        assert_eq!(
            result["candidates"][0]["content"]["parts"][0]["text"],
            r#"{"confidence":0.1}"#
        );
        assert_eq!(result["candidates"][0]["finishReason"], "STOP");
        assert_eq!(result["usageMetadata"]["totalTokenCount"], 17);
    }

    #[test]
    fn returns_gateway_stream_error_before_any_candidate_as_http_error() {
        let (status, body) = request_with_upstream(
            "/v1beta/models/gemini-4-hydrogen:streamGenerateContent?alt=sse",
            r#"{"contents":[{"role":"user","parts":[{"text":"hello"}]}]}"#,
            |_, _| {
                Ok(concat!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\n",
                    "data: {\"error\":{\"message\":\"upstream failed: gateway-secret\"}}\n\n",
                ).parse().unwrap())
            },
        );
        assert_eq!(status, 502, "{body}");
        let result: Value = serde_json::from_str(&body).unwrap();
        let message = result["error"]["message"].as_str().unwrap();
        assert!(message.contains("upstream failed"));
        assert!(!message.contains("gateway-secret"));
    }

    #[test]
    fn surfaces_raw_json_stream_error_with_upstream_status() {
        let (status, body) = request_with_upstream(
            "/v1beta/models/gemini-helium:streamGenerateContent?alt=sse",
            r#"{"contents":[{"role":"user","parts":[{"text":"hello"}]}]}"#,
            |_, _| {
                Ok(concat!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\n",
                    "\r\n{\r\n  \"error\": {\r\n    \"code\": 400,\r\n",
                    "    \"message\": \"Thinking budget is not supported for this model (gateway-secret)\",\r\n",
                    "    \"status\": \"INVALID_ARGUMENT\"\r\n  }\r\n}\r\n",
                )
                .parse()
                .unwrap())
            },
        );
        assert_eq!(status, 400, "{body}");
        let result: Value = serde_json::from_str(&body).unwrap();
        let message = result["error"]["message"].as_str().unwrap();
        assert!(message.contains("Thinking budget is not supported"), "{message}");
        assert!(!message.contains("gateway-secret"), "{message}");
        assert!(!message.contains("流提前中断"), "{message}");
    }

    #[test]
    fn normalizes_native_thinking_config_for_kuro_models() {
        let mut dynamic = json!({"generationConfig":{"thinkingConfig":{
            "includeThoughts":true,"thinkingBudget":-1
        }}});
        assert!(normalize_native_thinking_config(&mut dynamic));
        assert_eq!(
            dynamic["generationConfig"]["thinkingConfig"],
            json!({"includeThoughts":true})
        );

        let mut low = json!({"generationConfig":{"thinkingConfig":{
            "includeThoughts":true,"thinkingBudget":1024
        }}});
        assert!(normalize_native_thinking_config(&mut low));
        assert_eq!(
            low["generationConfig"]["thinkingConfig"],
            json!({"includeThoughts":true,"thinkingLevel":"low"})
        );

        let mut high = json!({"generationConfig":{"thinkingConfig":{"thinkingBudget":32768}}});
        assert!(normalize_native_thinking_config(&mut high));
        assert_eq!(
            high["generationConfig"]["thinkingConfig"],
            json!({"thinkingLevel":"high"})
        );

        let mut upper = json!({"generationConfig":{"thinkingConfig":{"thinkingLevel":"HIGH"}}});
        assert!(normalize_native_thinking_config(&mut upper));
        assert_eq!(
            upper["generationConfig"]["thinkingConfig"]["thinkingLevel"],
            "high"
        );

        let mut empty = json!({"generationConfig":{"thinkingConfig":{"thinkingBudget":0}}});
        assert!(normalize_native_thinking_config(&mut empty));
        assert!(empty["generationConfig"].get("thinkingConfig").is_none());
    }

    #[test]
    fn forwards_native_request_without_unsupported_thinking_budget() {
        let input = json!({
            "contents":[{"role":"user","parts":[{"text":"say hi"}]}],
            "generationConfig":{
                "maxOutputTokens":65536,
                "thinkingConfig":{"includeThoughts":true,"thinkingBudget":-1}
            }
        });
        let (status, output) = request_with_upstream(
            "/v1beta/models/gemini-helium:streamGenerateContent?alt=sse",
            &input.to_string(),
            |_request, body| {
                assert!(body["generationConfig"]["thinkingConfig"]
                    .get("thinkingBudget")
                    .is_none());
                assert!(body["generationConfig"]["thinkingConfig"]
                    .get("thinkingLevel")
                    .is_none());
                assert_eq!(
                    body["generationConfig"]["thinkingConfig"]["includeThoughts"],
                    true
                );
                Ok(concat!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\n",
                    "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"hi\"}]},\"finishReason\":\"STOP\"}]}\n\n",
                )
                .parse()
                .unwrap())
            },
        );
        assert_eq!(status, 200, "{output}");
        assert!(output.contains(r#""text":"hi""#), "{output}");
    }

    #[test]
    fn forwards_tool_output_with_unpaired_utf16_surrogates() {
        let (status, body) = request_with_upstream(
            "/v1beta/models/gemini-4-hydrogen:streamGenerateContent?alt=sse",
            r#"{"contents":[
                {"role":"model","parts":[{"functionCall":{"name":"read_file","id":"call_1"}}]},
                {"role":"user","parts":[{"functionResponse":{"name":"read_file","id":"call_1",
                    "response":{"output":"前缀\uD800\n\udc8f\uD83D\uDE00\\udc8f后缀\ud800"}}}]}
            ]}"#,
            |request, body| {
                assert_eq!(request.url(), "https://ai-gateway.kurogames.com/v1beta/models/gemini-4-hydrogen:streamGenerateContent?alt=sse");
                assert_eq!(body["contents"][1]["parts"][0]["functionResponse"]["id"], "call_1");
                assert_eq!(
                    body["contents"][1]["parts"][0]["functionResponse"]["response"]["output"],
                    "前缀\u{fffd}\n\u{fffd}😀\\udc8f后缀\u{fffd}"
                );
                Ok(concat!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\n",
                    "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"ok\"}]},\"finishReason\":\"STOP\"}]}\n\n",
                ).parse().unwrap())
            },
        );
        assert_eq!(status, 200, "{body}");
        assert!(body.contains(r#""text":"ok""#), "{body}");
    }

    #[test]
    fn rejects_malformed_json_even_with_an_unpaired_surrogate() {
        let (status, body) = request_with_upstream(
            "/v1beta/models/gemini-4-hydrogen:streamGenerateContent?alt=sse",
            r#"{"contents":[{"role":"user","parts":[{"text":"\udc8f"}]}],}"#,
            |_, _| panic!("错误的 JSON 不应转发"),
        );
        assert_eq!(status, 400, "{body}");
    }

    #[test]
    fn native_stream_preserves_tool_signatures_images_and_usage() {
        let tool = json!({
            "functionCall":{"id":"read-1","name":"read_file","args":{"file_path":"figure.png"}},
            "thoughtSignature":"opaque-signature"
        });
        let image = json!({"inlineData":{"mimeType":"image/png","data":"dGVzdA=="}});
        let input = json!({"contents":[
            {"role":"user","parts":[{"text":"look"},image.clone()]},
            {"role":"model","parts":[tool.clone()]},
            {"role":"user","parts":[{"functionResponse":{
                "id":"read-1","name":"read_file","response":{"ok":true}
            }},image.clone(),image.clone()]}
        ]});
        let mut expected = input.clone();
        expected["contents"][2]["parts"] = json!([{"functionResponse":{
            "id":"read-1","name":"read_file","response":{"ok":true},"parts":[image.clone(),image]
        }}]);
        let event = json!({"candidates":[{"content":{"parts":[tool]},"finishReason":"STOP"}],
            "usageMetadata":{"promptTokenCount":10,"candidatesTokenCount":3,
                "thoughtsTokenCount":2,"totalTokenCount":15,"cachedContentTokenCount":4}});
        let (status, output) = request_with_upstream(
            "/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse",
            &input.to_string(),
            |request, body| {
                assert_eq!(request.url(), "https://ai-gateway.kurogames.com/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse");
                assert_eq!(request.header("x-goog-api-key"), Some("gateway-secret"));
                assert_eq!(request.header("accept"), Some("text/event-stream"));
                assert_eq!(body, expected);
                Ok(format!("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\n\
                    data: {{\"usageMetadata\":{{\"promptTokenCount\":10}}}}\r\n\r\n\
                    data: {event}\r\n\r\n").parse().unwrap())
            },
        );
        assert_eq!(status, 200, "{output}");
        assert!(output.contains(&format!("data: {event}\n\n")), "{output}");
        let mut usage = None;
        relay_native_stream(output.as_bytes(), &mut usage, |_| Ok(())).unwrap();
        assert_eq!(usage.unwrap().as_cli_usage(), json!({
            "input_tokens":10,"output_tokens":5,"total_tokens":15,
            "cached_input_tokens":4,"context_input_tokens":10
        }));
    }

    fn make_noisy_png(width: u32, height: u32) -> Vec<u8> {
        let img = image::ImageBuffer::from_fn(width, height, |x, y| {
            let v = (x.wrapping_mul(37) ^ y.wrapping_mul(91) ^ (x * y)) as u8;
            image::Rgb([v, v.wrapping_add(x as u8), v.wrapping_add(y as u8)])
        });
        let mut out = std::io::Cursor::new(Vec::new());
        image::DynamicImage::ImageRgb8(img)
            .write_to(&mut out, image::ImageFormat::Png)
            .unwrap();
        out.into_inner()
    }

    #[test]
    fn converts_png_inline_images_to_jpeg_in_user_and_tool_parts() {
        let png = make_noisy_png(256, 256);
        let png_b64 = STANDARD.encode(&png);
        let image = json!({"inlineData":{"mimeType":"image/png","data":png_b64}});
        let input = json!({"contents":[
            {"role":"user","parts":[{"text":"look"},image.clone()]},
            {"role":"user","parts":[{"functionResponse":{
                "id":"read-1","name":"read_file","response":{"ok":true}
            }},image.clone()]}
        ]});
        let (status, output) = request_with_upstream(
            "/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse",
            &input.to_string(),
            |_request, mut body| {
                let user_img = &body["contents"][0]["parts"][1]["inlineData"];
                let tool_img = &body["contents"][1]["parts"][0]["functionResponse"]["parts"][0]["inlineData"];
                assert_eq!(user_img["mimeType"], "image/jpeg");
                assert_eq!(tool_img["mimeType"], "image/jpeg");
                let jpeg_bytes = STANDARD.decode(user_img["data"].as_str().unwrap()).unwrap();
                assert!(jpeg_bytes.starts_with(&[0xff, 0xd8, 0xff]));
                assert!(jpeg_bytes.len() < png.len(), "JPEG 应小于原始 PNG");
                assert_eq!(user_img["data"], tool_img["data"], "相同图片应生成确定性的 JPEG");
                assert!(!compress_inline_images(&mut body), "已是 JPEG 不应重复转换");
                Ok(concat!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\n",
                    "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"ok\"}]},\"finishReason\":\"STOP\"}]}\n\n",
                ).parse().unwrap())
            },
        );
        assert_eq!(status, 200, "{output}");
    }

    #[test]
    fn converts_png_to_jpeg_on_openai_compat_path() {
        let png = make_noisy_png(256, 256);
        let png_b64 = STANDARD.encode(&png);
        let input = json!({"contents":[
            {"role":"user","parts":[
                {"text":"look"},
                {"inlineData":{"mimeType":"image/png","data":png_b64}}
            ]}
        ]});
        let (status, output) = request_with_upstream(
            "/v1beta/models/qwen-flash:streamGenerateContent?alt=sse",
            &input.to_string(),
            |_request, body| {
                let url = body["messages"][0]["content"][1]["image_url"]["url"]
                    .as_str()
                    .unwrap();
                assert!(url.starts_with("data:image/jpeg;base64,"), "{url}");
                Ok(concat!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\n",
                    "data: {\"choices\":[{\"delta\":{\"content\":\"ok\"},\"finish_reason\":\"stop\"}]}\n\n",
                    "data: [DONE]\n\n",
                ).parse().unwrap())
            },
        );
        assert_eq!(status, 200, "{output}");
    }

    #[test]
    fn keeps_jpeg_svg_and_invalid_inline_images_unchanged() {
        let mut body = json!({"contents":[{"role":"user","parts":[
            {"inlineData":{"mimeType":"image/jpeg","data":"YWJj"}},
            {"inlineData":{"mimeType":"image/svg+xml","data":"PHN2Zz48L3N2Zz4="}},
            {"inlineData":{"mimeType":"image/gif","data":"R0lGODlh"}},
            {"inlineData":{"mimeType":"image/png","data":"dGVzdA=="}}
        ]}]});
        assert!(!compress_inline_images(&mut body));
        assert_eq!(body["contents"][0]["parts"][0]["inlineData"]["mimeType"], "image/jpeg");
        assert_eq!(body["contents"][0]["parts"][1]["inlineData"]["mimeType"], "image/svg+xml");
        assert_eq!(body["contents"][0]["parts"][2]["inlineData"]["mimeType"], "image/gif");
        assert_eq!(body["contents"][0]["parts"][3]["inlineData"]["mimeType"], "image/png");
    }

    #[test]
    fn composites_transparent_png_onto_white_background() {
        let img = image::RgbaImage::from_pixel(16, 16, image::Rgba([0, 0, 0, 0]));
        let mut png = std::io::Cursor::new(Vec::new());
        image::DynamicImage::ImageRgba8(img)
            .write_to(&mut png, image::ImageFormat::Png)
            .unwrap();
        let jpeg = encode_image_to_jpeg(png.get_ref()).unwrap();
        let decoded = image::load_from_memory(&jpeg).unwrap().to_rgb8();
        let px = decoded.get_pixel(0, 0).0;
        assert!(px[0] >= 250 && px[1] >= 250 && px[2] >= 250, "透明像素应合成为白色，实际为 {px:?}");
    }

    #[test]
    fn keeps_openai_compatibility_for_other_kuro_models() {
        let (status, body) = request_with_upstream(
            "/v1beta/models/qwen-flash:streamGenerateContent?alt=sse",
            r#"{"contents":[{"role":"user","parts":[{"text":"hello"}]}]}"#,
            |request, body| {
                assert_eq!(request.url(), "https://ai-gateway.kurogames.com/v1/chat/completions");
                assert_eq!(request.header("authorization"), Some("Bearer gateway-secret"));
                assert_eq!(body["model"], "qwen-flash");
                Ok(concat!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\n",
                    "data: {\"choices\":[{\"delta\":{\"content\":\"ok\"},\"finish_reason\":\"stop\"}]}\n\n",
                    "data: [DONE]\n\n",
                ).parse().unwrap())
            },
        );
        assert_eq!(status, 200, "{body}");
        assert!(body.contains(r#""text":"ok""#), "{body}");
    }

    #[test]
    fn forwards_tool_calls_and_results_with_the_same_ids() {
        let input = json!({
            "systemInstruction":{"parts":[{"text":"system"}]},
            "contents":[
                {"role":"user","parts":[{"text":"read it"}]},
                {"role":"model","parts":[{"functionCall":{"id":"call_1","name":"read_file","args":{"file_path":"a.txt"}}}]},
                {"role":"user","parts":[{"functionResponse":{"id":"call_1","name":"read_file","response":{"output":"hello"}}}]}
            ],
            "tools":[{"functionDeclarations":[{"name":"read_file","parametersJsonSchema":{"type":"object"}}]}]
        });
        let output = gemini_to_openai(&input, "gemini-4-hydrogen", true).unwrap();
        assert_eq!(output["model"], "gemini-4-hydrogen");
        assert_eq!(output["messages"][2]["tool_calls"][0]["id"], "call_1");
        assert_eq!(output["messages"][3]["tool_call_id"], "call_1");
        assert_eq!(
            output["tools"][0]["function"]["parameters"]["type"],
            "object"
        );
    }

    #[test]
    fn matches_only_the_known_kuro_gateway() {
        assert!(is_kuro_gateway("https://ai-gateway.kurogames.com"));
        assert!(is_kuro_gateway("https://ai-gateway.kurogames.com/v1/"));
        for base in [
            "https://ai-gateway.kurogames.com.evil.test",
            "http://ai-gateway.kurogames.com",
            "https://ai-gateway.kurogames.com/another",
            "https://generativelanguage.googleapis.com",
        ] {
            assert!(!is_kuro_gateway(base));
        }
    }

    #[test]
    fn streams_text_and_reassembles_fragmented_tool_calls() {
        let data = concat!(
            "data: {\"choices\":[{\"delta\":{\"content\":\"hello\"},\"finish_reason\":null}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_1\",\"function\":{\"name\":\"read_file\",\"arguments\":\"{\\\"file_\"}}]},\"finish_reason\":null}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":\"path\\\":\\\"a.txt\\\"}\"}}]},\"finish_reason\":\"tool_calls\"}]}\n\n",
            "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":10,\"completion_tokens\":3,\"total_tokens\":13,\"prompt_tokens_details\":{\"cached_tokens\":4},\"total_cost_usd\":0.01}}\n\n",
            "data: [DONE]\n\n"
        );
        let mut events = Vec::new();
        let mut translator = StreamTranslator::default();
        translate_stream(data.as_bytes(), &mut translator, |v| {
            events.push(v.clone());
            Ok(())
        })
        .unwrap();
        assert_eq!(
            events[0]["candidates"][0]["content"]["parts"][0]["text"],
            "hello"
        );
        assert_eq!(events[1]["usageMetadata"]["totalTokenCount"], 13);
        assert_eq!(events[1]["usageMetadata"]["cachedContentTokenCount"], 4);
        let mut total = GatewayUsage::default();
        total.add(translator.usage.unwrap());
        total.add(GatewayUsage::from_chunk(&json!({"usage":{"prompt_tokens":20,"completion_tokens":2,"prompt_tokens_details":{"cached_tokens":8}},"cost_usd":0.02})).unwrap());
        assert_eq!(total.as_cli_usage(), json!({"input_tokens":30,"output_tokens":5,"total_tokens":35,"cached_input_tokens":12,"context_input_tokens":20,"total_cost_usd":0.03}));
        assert_eq!(
            events[2]["candidates"][0]["content"]["parts"][0]["functionCall"],
            json!({"id":"call_1","name":"read_file","args":{"file_path":"a.txt"}})
        );
    }

    #[test]
    fn rejects_truncated_stream_and_unsupported_parts() {
        assert!(translate_stream(
            b"data: {\"choices\":[]}\n\n".as_slice(),
            &mut StreamTranslator::default(),
            |_| Ok(())
        )
        .is_err());
        assert!(gemini_to_openai(
            &json!({"contents":[{"role":"user","parts":[{"fileData":{"fileUri":"x"}}]}]}),
            "model",
            true,
        )
        .is_err());
    }

    #[test]
    #[ignore = "需要本机 Gemini CLI 和 Kuro 渠道密钥，手动验证真实网关"]
    fn live_gemini_cli_text_and_tool_round_trip() {
        use std::process::Command;
        let key = std::env::var("UGS_GEMINI_KURO_LIVE_KEY").expect("需要渠道密钥");
        let (sender, receiver) = std::sync::mpsc::channel();
        let proxy = KuroGeminiProxy::start(key, Some("gemini-4-hydrogen".into()), move |usage| { let _ = sender.send(usage.clone()); }).unwrap();
        let home = std::env::var("USERPROFILE").unwrap();
        let binary = std::path::Path::new(&home).join(".bun/bin/gemini.exe");
        let output = Command::new(binary)
            .args([
                "--model",
                "gemini-4-hydrogen",
                "--prompt",
                "必须使用 read_file 工具读取 .editorconfig，然后只报告其中的 end_of_line 值。",
                "--output-format",
                "stream-json",
                "--skip-trust",
                "--approval-mode",
                "yolo",
            ])
            .current_dir(
                std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                    .parent()
                    .unwrap()
                    .parent()
                    .unwrap(),
            )
            .env("GOOGLE_GEMINI_BASE_URL", &proxy.base_url)
            .env("GOOGLE_API_KEY", &proxy.token)
            .env("GEMINI_API_KEY", &proxy.token)
            .output()
            .unwrap();
        let stdout = String::from_utf8_lossy(&output.stdout);
        let stderr = String::from_utf8_lossy(&output.stderr);
        assert!(output.status.success(), "CLI 失败：{stderr}\n{stdout}");
        assert!(
            stdout.contains("\"tool_name\":\"read_file\""),
            "未观察到读取工具：{stdout}"
        );
        assert!(
            stdout.contains("\"status\":\"success\""),
            "未观察到成功结果：{stdout}"
        );
        assert!(
            stdout.to_ascii_lowercase().contains("lf"),
            "未观察到文件内容：{stdout}"
        );
        let reports: Vec<_> = receiver.try_iter().collect();
        assert!(reports.len() >= 2, "工具前后应分别上报用量：{reports:?}");
        let last = reports.last().unwrap();
        assert!(last["input_tokens"].as_u64().unwrap() > reports[0]["input_tokens"].as_u64().unwrap());
        assert!(last["output_tokens"].as_u64().unwrap() > 0);
        eprintln!("Gemini 累计用量：{last}");
    }

    #[test]
    #[ignore = "需要本机 Gemini CLI 和 Kuro 渠道密钥，手动验证真实网关"]
    fn live_gemini_cli_reads_image() {
        use std::process::Command;
        let key = std::env::var("UGS_GEMINI_KURO_LIVE_KEY").expect("需要渠道密钥");
        let proxy = KuroGeminiProxy::start(key, Some("gemini-4-neon".into()), |_| {}).unwrap();
        let home = std::env::var("USERPROFILE").unwrap();
        let output = Command::new(std::path::Path::new(&home).join(".bun/bin/gemini.exe"))
            .args(["--model", "gemini-4-neon", "--prompt", "必须使用 read_file 读取 app/public/vcs/tortoisegit/ReplacedIcon.png 图片，简短描述看到的图案。", "--output-format", "stream-json", "--skip-trust", "--approval-mode", "yolo"])
            .current_dir(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().parent().unwrap())
            .env("GOOGLE_GEMINI_BASE_URL", &proxy.base_url)
            .env("GOOGLE_API_KEY", &proxy.token)
            .env("GEMINI_API_KEY", &proxy.token)
            .output().unwrap();
        let stdout = String::from_utf8_lossy(&output.stdout);
        let stderr = String::from_utf8_lossy(&output.stderr);
        assert!(output.status.success(), "CLI 失败：{stderr}\n{stdout}");
        assert!(
            stdout.contains("\"tool_name\":\"read_file\""),
            "未观察到读取工具：{stdout}"
        );
        assert!(
            stdout.contains("Read image file:"),
            "图片未成功读取：{stdout}"
        );
        assert!(
            stdout.contains("\"status\":\"success\""),
            "未观察到成功结果：{stdout}"
        );
    }
}
