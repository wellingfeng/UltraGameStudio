use base64::{engine::general_purpose, Engine as _};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::io::{Read, Write};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use url::Url;

pub(super) const WEB_SEARCH: &str = "web_search";
pub(super) const WEB_FETCH: &str = "web_fetch";

const USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const MAX_BODY_BYTES: usize = 4 * 1024 * 1024;
const MAX_WIRE_BYTES: usize = 22_500;
const MAX_REDIRECTS: usize = 5;

pub(super) fn is_web_tool(name: &str) -> bool {
    matches!(name, WEB_SEARCH | WEB_FETCH)
}

pub(super) fn tool_specs() -> Vec<(&'static str, &'static str, Value, Value)> {
    vec![
        (
            WEB_SEARCH,
            "联网搜索网页，返回标题、URL 和摘要。查 GitHub 提交/issue/PR 或技术资料时可先搜关键词，正文细节再用 web_fetch 读取核实并附来源链接。",
            json!({
                "query": {"type":"string", "description":"搜索关键词，1 到 400 字节；可用中英文或加 site:github.com 等限定词"},
                "max_results": {"type":"integer", "minimum":1, "maximum":15, "description":"最多返回多少条结果，默认 8"}
            }),
            json!(["query"]),
        ),
        (
            WEB_FETCH,
            "用 HTTP GET 读取任意公开网页或只读 API（自动跟随最多 5 次重定向），HTML 提取可读正文与主要链接，JSON 输出紧凑 JSON。支持 GitHub 网页、.diff/.patch、https://api.github.com/ 接口（Contents 文件接口自动解 base64 为文件原文）。长内容用 offset 和 max_chars 分页。",
            json!({
                "url": {"type":"string", "description":"http:// 或 https:// 网址；不带 scheme 时按 https:// 处理"},
                "offset": {"type":"integer", "minimum":0, "description":"从第几个字符开始读取（按字符计），分页时填上次返回的 next_offset，默认 0"},
                "max_chars": {"type":"integer", "minimum":500, "maximum":20000, "description":"本次最多返回多少个字符，默认 12000"},
                "raw": {"type":"boolean", "description":"为 true 时直接返回原始 HTML/原文不做正文提取，默认 false"}
            }),
            json!(["url"]),
        ),
    ]
}

pub(super) async fn run(name: &str, args: Value) -> Result<Value, String> {
    match name {
        WEB_SEARCH => search(args).await,
        WEB_FETCH => fetch(args).await,
        _ => Err(format!("不支持的联网工具 {name}")),
    }
}

fn client() -> Result<&'static reqwest::Client, String> {
    static CLIENT: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .connect_timeout(Duration::from_secs(12))
                .timeout(Duration::from_secs(28))
                .user_agent(USER_AGENT)
                .build()
                .map_err(|_| "无法初始化联网客户端".to_string())
        })
        .as_ref()
        .map_err(Clone::clone)
}

fn truncate_chars(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.to_owned();
    }
    let mut out: String = text.chars().take(max_chars.saturating_sub(1)).collect();
    out.push('…');
    out
}

fn slice_chars(text: &str, offset: usize, count: usize) -> (&str, usize) {
    let mut start = text.len();
    let mut end = text.len();
    let mut seen = 0usize;
    for (idx, ch) in text.char_indices() {
        if seen == offset {
            start = idx;
        }
        if seen == offset.saturating_add(count) {
            end = idx;
            break;
        }
        seen += 1;
        let _ = ch;
    }
    if offset >= seen {
        return ("", 0);
    }
    if end == text.len() && offset + count < seen {
        end = text.len();
    }
    let taken = text[start..end].chars().count();
    (&text[start..end], taken)
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct SearchItem {
    title: String,
    url: String,
    snippet: String,
}

struct SearchHit {
    item: SearchItem,
    engine: &'static str,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SearchArgs {
    query: String,
    max_results: Option<usize>,
}

async fn search(args: Value) -> Result<Value, String> {
    let args: SearchArgs = serde_json::from_value(args)
        .map_err(|_| "web_search 参数无效，需要 query（string），可选 max_results".to_string())?;
    let query = args.query.trim();
    if query.is_empty() || query.len() > 400 {
        return Err("web_search 的 query 长度需为 1 到 400 字节".into());
    }
    let max_results = args.max_results.unwrap_or(8).clamp(1, 15);
    let (ddg, bing, baidu) = futures_util::future::join3(
        tokio::time::timeout(Duration::from_secs(15), search_ddg(query)),
        tokio::time::timeout(Duration::from_secs(15), search_bing(query)),
        tokio::time::timeout(Duration::from_secs(15), search_baidu(query)),
    )
    .await;

    let mut hits: Vec<SearchHit> = Vec::new();
    let mut seen_urls = HashSet::new();
    let mut seen_titles = HashSet::new();
    let mut engines = Vec::new();
    let mut errors = Vec::new();

    for (engine, outcome) in [("duckduckgo", ddg), ("bing", bing), ("baidu", baidu)] {
        let items = match outcome {
            Ok(Ok(items)) => items,
            Ok(Err(error)) => {
                errors.push(format!("{engine}: {error}"));
                Vec::new()
            }
            Err(_) => {
                errors.push(format!("{engine}: 请求超时"));
                Vec::new()
            }
        };
        let mut contributed = false;
        for item in items {
            if !item.title.is_empty() && item.url.len() <= 2048 {
                let url_key = dedup_url_key(&item.url);
                let title_key = item.title.trim().to_lowercase();
                if seen_urls.contains(&url_key) || seen_titles.contains(&title_key) {
                    continue;
                }
                seen_urls.insert(url_key);
                seen_titles.insert(title_key);
                contributed = true;
                hits.push(SearchHit { item, engine });
            }
        }
        if contributed {
            engines.push(engine);
        }
    }

    let results: Vec<Value> = hits
        .into_iter()
        .take(max_results)
        .map(|hit| {
            json!({
                "title": hit.item.title,
                "url": hit.item.url,
                "snippet": truncate_chars(&hit.item.snippet, 360),
                "engine": hit.engine,
            })
        })
        .collect();
    let mut value = json!({
        "query": query,
        "engines": engines,
        "results": results,
        "note": "摘要可能不完整；引用关键事实前用 web_fetch 打开 url 核实，并在回答对应结论后用 Markdown 链接注明来源。",
    });
    if results.is_empty() {
        value["warning"] = json!(format!(
            "本次搜索没有拿到结果（{}）。可换更短关键词重试，或用 web_fetch 直接读取已知网址 / https://api.github.com/search/... 只读接口。",
            if errors.is_empty() { "引擎返回空结果".to_owned() } else { errors.join("; ") }
        ));
    }
    Ok(value)
}

fn dedup_url_key(raw: &str) -> String {
    let no_frag = raw.split('#').next().unwrap_or(raw).trim();
    let trimmed = no_frag.trim_end_matches('/');
    if let Ok(url) = Url::parse(trimmed) {
        let host = url.host_str().unwrap_or("").to_ascii_lowercase();
        let path = url.path().trim_end_matches('/');
        let query = url.query().unwrap_or("");
        return format!("{}://{}{}?{}", url.scheme(), host, path, query);
    }
    trimmed.to_owned()
}

fn http_url(raw: &str) -> Option<Url> {
    let url = Url::parse(raw.trim()).ok()?;
    matches!(url.scheme(), "http" | "https").then_some(url)
}

fn normalize_search_href(href: &str, base: &str) -> String {
    let trimmed = href.trim();
    if trimmed.is_empty() || trimmed.starts_with("javascript:") || trimmed.starts_with("mailto:") {
        return String::new();
    }
    let absolute = if let Some(rest) = trimmed.strip_prefix("//") {
        format!("https://{rest}")
    } else if let Ok(base_url) = Url::parse(base) {
        match base_url.join(trimmed) {
            Ok(url) => url.to_string(),
            Err(_) => return String::new(),
        }
    } else {
        trimmed.to_owned()
    };
    if let Some(url) = http_url(&absolute) {
        let host = url.host_str().unwrap_or("").to_ascii_lowercase();
        if host.ends_with("duckduckgo.com") && url.path().starts_with("/l/") {
            for (key, value) in url.query_pairs() {
                if key == "uddg" && http_url(&value).is_some() {
                    return value.into_owned();
                }
            }
        }
        return url.to_string();
    }
    String::new()
}

async fn search_ddg(query: &str) -> Result<Vec<SearchItem>, String> {
    let body = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("q", query)
        .finish();
    let response = client()?
        .post("https://lite.duckduckgo.com/lite/")
        .header("Content-Type", "application/x-www-form-urlencoded")
        .header("Referer", "https://lite.duckduckgo.com/")
        .header("Accept", "text/html")
        .body(body)
        .send()
        .await
        .map_err(|e| format!("DuckDuckGo 请求失败：{}", e.without_url()))?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("DuckDuckGo HTTP {}", status.as_u16()));
    }
    let ct = header_text(&response, reqwest::header::CONTENT_TYPE);
    let (bytes, _) = read_limited(response, 2 * 1024 * 1024).await?;
    let html = decode_html(&bytes, &ct);
    if html.contains("bots use DuckDuckGo") {
        return Err("DuckDuckGo 触发了人机验证".into());
    }
    Ok(parse_ddg(&html))
}

async fn search_bing(query: &str) -> Result<Vec<SearchItem>, String> {
    let mut url = Url::parse("https://www.bing.com/search").unwrap();
    url.query_pairs_mut()
        .append_pair("q", query)
        .append_pair("ensearch", "1")
        .append_pair("mkt", "en-US")
        .append_pair("setlang", "en-US")
        .append_pair("count", "20");
    let response = client()?
        .get(url)
        .header("Accept", "text/html")
        .header("Accept-Language", "en-US,en;q=0.9,zh-CN;q=0.8")
        .send()
        .await
        .map_err(|e| format!("Bing 请求失败：{}", e.without_url()))?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("Bing HTTP {}", status.as_u16()));
    }
    let ct = header_text(&response, reqwest::header::CONTENT_TYPE);
    let (bytes, _) = read_limited(response, 3 * 1024 * 1024).await?;
    Ok(parse_bing(&decode_html(&bytes, &ct)))
}

async fn search_baidu(query: &str) -> Result<Vec<SearchItem>, String> {
    let mut url = Url::parse("https://www.baidu.com/s").unwrap();
    url.query_pairs_mut().append_pair("wd", query);
    let response = client()?
        .get(url)
        .header("Accept", "text/html")
        .header("Accept-Language", "zh-CN,zh;q=0.9")
        .send()
        .await
        .map_err(|e| format!("百度请求失败：{}", e.without_url()))?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("百度 HTTP {}", status.as_u16()));
    }
    let ct = header_text(&response, reqwest::header::CONTENT_TYPE);
    let (bytes, _) = read_limited(response, 3 * 1024 * 1024).await?;
    Ok(parse_baidu(&decode_html(&bytes, &ct)))
}

fn header_text(response: &reqwest::Response, name: reqwest::header::HeaderName) -> String {
    response
        .headers()
        .get(name)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_owned()
}

fn parse_ddg(html: &str) -> Vec<SearchItem> {
    if html.contains("bots use DuckDuckGo") {
        return Vec::new();
    }
    let lower = html.to_ascii_lowercase();
    let mut items = Vec::new();
    let mut cursor = 0usize;
    while let Some(lt) = find_next_open_tag(&lower, cursor, "a") {
        let Some(tag) = parse_tag(html, lt) else {
            cursor = lt + 2;
            continue;
        };
        cursor = tag.end;
        if tag.closing || !tag.class_contains("result-link") {
            continue;
        }
        let Some((_, close_lt, close_end)) = element_bounds(&lower, lt, "a") else { continue };
        let title = clean_text(&html[tag.end..close_lt]);
        let url = normalize_search_href(tag.attr("href").unwrap_or(""), "https://lite.duckduckgo.com/lite/");
        let snippet = snippet_after_class(html, &lower, close_end, "result-snippet", 4000);
        cursor = close_end;
        if !title.is_empty() && http_url(&url).is_some() {
            items.push(SearchItem { title: truncate_chars(&title, 200), url, snippet });
        }
        if items.len() >= 15 {
            break;
        }
    }
    items
}

fn decode_bing_href(href: &str) -> Option<String> {
    let url = if href.starts_with('/') {
        Url::parse("https://www.bing.com").ok()?.join(href).ok()?
    } else {
        Url::parse(href).ok()?
    };
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    if host.ends_with("bing.com") {
        for (key, value) in url.query_pairs() {
            if key == "u" {
                if let Some(encoded) = value.strip_prefix("a1") {
                    if let Ok(bytes) = general_purpose::URL_SAFE_NO_PAD.decode(encoded.as_bytes()) {
                        if let Ok(decoded) = String::from_utf8(bytes) {
                            if http_url(&decoded).is_some() {
                                return Some(decoded);
                            }
                        }
                    }
                    let padded = format!("{:=<width$}", encoded, width = (encoded.len() + 3) / 4 * 4);
                    if let Ok(bytes) = general_purpose::URL_SAFE.decode(padded.as_bytes()) {
                        if let Ok(decoded) = String::from_utf8(bytes) {
                            if http_url(&decoded).is_some() {
                                return Some(decoded);
                            }
                        }
                    }
                }
            }
        }
        return None;
    }
    http_url(&url.to_string()).map(|u| u.to_string())
}

fn parse_bing(html: &str) -> Vec<SearchItem> {
    let lower = html.to_ascii_lowercase();
    let mut items = Vec::new();
    let mut cursor = 0usize;
    while let Some(lt) = find_next_open_tag(&lower, cursor, "li") {
        let Some(tag) = parse_tag(html, lt) else {
            cursor = lt + 2;
            continue;
        };
        if tag.closing || !tag.class_contains("b_algo") {
            cursor = tag.end;
            continue;
        }
        let Some((_, close_lt, close_end)) = element_bounds(&lower, lt, "li") else {
            cursor = tag.end;
            continue;
        };
        cursor = close_end;
        let block = &html[lt..close_lt];
        let block_lower = &lower[lt..close_lt];
        let mut found: Option<(String, String)> = None;
        let mut h2_cursor = 0usize;
        while let Some(h2_lt) = find_next_open_tag(block_lower, h2_cursor, "h2") {
            let Some((_, h2_close, h2_end)) = element_bounds(block_lower, h2_lt, "h2") else { break };
            h2_cursor = h2_end;
            if let Some(a_lt) = find_next_open_tag(&block_lower[h2_lt..h2_close], 0, "a").map(|p| p + h2_lt) {
                if let (Some(a_tag), Some((cs, cl, _))) = (parse_tag(block, a_lt), element_bounds(block_lower, a_lt, "a")) {
                    let href = a_tag.attr("href").unwrap_or("");
                    if let Some(url) = decode_bing_href(href) {
                        let title = clean_text(&block[cs..cl]);
                        if !title.is_empty() {
                            found = Some((title, url));
                            break;
                        }
                    }
                }
            }
        }
        if let Some((title, url)) = found {
            let snippet = find_next_open_tag(block_lower, 0, "p")
                .and_then(|p_lt| element_bounds(block_lower, p_lt, "p").map(|(cs, cl, _)| clean_text(&block[cs..cl])))
                .unwrap_or_default();
            items.push(SearchItem { title: truncate_chars(&title, 200), url, snippet });
        }
        if items.len() >= 15 {
            break;
        }
    }
    items
}

fn parse_baidu(html: &str) -> Vec<SearchItem> {
    let lower = html.to_ascii_lowercase();
    let mut items = Vec::new();
    let mut cursor = 0usize;
    while let Some(h3_lt) = find_next_open_tag(&lower, cursor, "h3") {
        let Some((_, h3_close, h3_end)) = element_bounds(&lower, h3_lt, "h3") else {
            cursor = h3_lt + 3;
            continue;
        };
        cursor = h3_end;
        let block_lower = &lower[h3_lt..h3_close];
        let Some(a_rel) = find_next_open_tag(block_lower, 0, "a") else { continue };
        let a_lt = h3_lt + a_rel;
        let Some(a_tag) = parse_tag(html, a_lt) else { continue };
        let Some((cs, cl, _)) = element_bounds(&lower, a_lt, "a") else { continue };
        let url = normalize_search_href(a_tag.attr("href").unwrap_or(""), "https://www.baidu.com/");
        let title = clean_text(&html[cs..cl]);
        if title.is_empty() || http_url(&url).is_none() {
            continue;
        }
        let snippet = snippet_after_class(html, &lower, h3_end, "c-abstract", 5000);
        let snippet = if snippet.is_empty() {
            snippet_after_class(html, &lower, h3_end, "content-right", 5000)
        } else {
            snippet
        };
        items.push(SearchItem { title: truncate_chars(&title, 200), url, snippet });
        if items.len() >= 15 {
            break;
        }
    }
    items
}

struct Tag {
    name: String,
    closing: bool,
    end: usize,
    attrs: Vec<(String, String)>,
}

impl Tag {
    fn attr(&self, name: &str) -> Option<&str> {
        self.attrs
            .iter()
            .find(|(key, _)| key.eq_ignore_ascii_case(name))
            .map(|(_, value)| value.as_str())
    }

    fn class_contains(&self, class_name: &str) -> bool {
        self.attr("class")
            .is_some_and(|value| value.split_whitespace().any(|part| part.eq_ignore_ascii_case(class_name)))
    }
}

fn tag_end(html: &str, lt: usize) -> Option<usize> {
    let bytes = html.as_bytes();
    let mut quote = 0u8;
    let mut i = lt + 1;
    while i < bytes.len() {
        let b = bytes[i];
        if quote != 0 {
            if b == quote {
                quote = 0;
            }
        } else if b == b'"' || b == b'\'' {
            quote = b;
        } else if b == b'>' {
            return Some(i);
        }
        i += 1;
    }
    None
}

fn find_next_open_tag(lower: &str, mut from: usize, name: &str) -> Option<usize> {
    while from < lower.len() {
        let pos = lower[from..].find('<').map(|p| from + p)?;
        if lower[pos..].starts_with("<!--") {
            from = lower[pos + 4..].find("-->").map(|e| pos + 4 + e + 3).unwrap_or(lower.len());
            continue;
        }
        if let Some(rest) = lower[pos + 1..].strip_prefix(name) {
            if rest.as_bytes().first().is_none_or(|b| *b == b'>' || *b == b'/' || b.is_ascii_whitespace()) {
                return Some(pos);
            }
        }
        from = pos + 1;
    }
    None
}

fn find_close_tag(lower: &str, from: usize, name: &str) -> Option<(usize, usize)> {
    let pattern = format!("</{name}");
    let mut cursor = from;
    while let Some(rel) = lower[cursor..].find(&pattern) {
        let lt = cursor + rel;
        let after = lt + pattern.len();
        let next = lower.as_bytes().get(after).copied();
        if next.is_none_or(|b| b == b'>' || b.is_ascii_whitespace()) {
            if let Some(end) = tag_end(lower, lt) {
                return Some((lt, end + 1));
            }
        }
        cursor = lt + 2;
    }
    None
}

fn element_bounds(lower: &str, lt: usize, name: &str) -> Option<(usize, usize, usize)> {
    let open_end = tag_end(lower, lt)? + 1;
    if lower[lt..open_end].trim_end_matches('>').trim_end().ends_with('/') {
        return Some((open_end, open_end, open_end));
    }
    let mut depth = 1usize;
    let mut cursor = open_end;
    loop {
        match (find_next_open_tag(lower, cursor, name), find_close_tag(lower, cursor, name)) {
            (_, None) => return None,
            (Some(o), Some((c, _))) if o < c => {
                let oe = tag_end(lower, o)? + 1;
                if !lower[o..oe].trim_end_matches('>').trim_end().ends_with('/') {
                    depth += 1;
                }
                cursor = oe;
            }
            (_, Some((c, ce))) => {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    return Some((open_end, c, ce));
                }
                cursor = ce;
            }
        }
    }
}

fn parse_tag(html: &str, lt: usize) -> Option<Tag> {
    if html.get(lt..)?.starts_with("<!--") {
        return None;
    }
    let end = tag_end(html, lt)?;
    let mut s = html[lt + 1..end].trim();
    let mut closing = false;
    if let Some(rest) = s.strip_prefix('/') {
        closing = true;
        s = rest.trim_start();
    }
    let name_end = s.find(|c: char| c.is_ascii_whitespace() || c == '/').unwrap_or(s.len());
    if name_end == 0 {
        return None;
    }
    let name = s[..name_end].to_ascii_lowercase();
    if !name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b':') {
        return None;
    }
    let mut rest = &s[name_end..];
    let mut attrs = Vec::new();
    while !rest.is_empty() {
        rest = rest.trim_start_matches(|c: char| c.is_ascii_whitespace());
        if rest.is_empty() || rest.starts_with('/') {
            break;
        }
        let key_end = rest
            .find(|c: char| c.is_ascii_whitespace() || c == '=' || c == '/')
            .unwrap_or(rest.len());
        if key_end == 0 {
            rest = &rest[1..];
            continue;
        }
        let key = rest[..key_end].to_ascii_lowercase();
        rest = rest[key_end..].trim_start_matches(|c: char| c.is_ascii_whitespace());
        let mut value = String::new();
        if let Some(after_eq) = rest.strip_prefix('=') {
            let v = after_eq.trim_start_matches(|c: char| c.is_ascii_whitespace());
            if let Some(q) = v.chars().next().filter(|c| *c == '"' || *c == '\'') {
                let after_q = &v[q.len_utf8()..];
                if let Some(close) = after_q.find(q) {
                    value = after_q[..close].to_owned();
                    rest = &after_q[close + q.len_utf8()..];
                } else {
                    value = after_q.to_owned();
                    rest = "";
                }
            } else {
                let vend = v.find(|c: char| c.is_ascii_whitespace()).unwrap_or(v.len());
                value = v[..vend].to_owned();
                rest = &v[vend..];
            }
        }
        attrs.push((key, decode_entities(&value)));
    }
    Some(Tag { name, closing, end: end + 1, attrs })
}

fn snippet_after_class(html: &str, lower: &str, from: usize, cls: &str, max_scan: usize) -> String {
    let limit = from.saturating_add(max_scan).min(lower.len());
    let mut cursor = from;
    while cursor < limit {
        let Some(rel) = lower[cursor..limit].find('<') else { break };
        let lt = cursor + rel;
        let Some(tag) = parse_tag(html, lt) else {
            cursor = lt + 2;
            continue;
        };
        if !tag.closing && matches!(tag.name.as_str(), "div" | "td" | "span" | "p") && tag.class_contains(cls) {
            if let Some((cs, cl, _)) = element_bounds(lower, lt, &tag.name) {
                return clean_text(&html[cs..cl]);
            }
        }
        cursor = tag.end.max(lt + 1);
    }
    String::new()
}

fn clean_text(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let bytes = raw.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'<' {
            if raw[i..].to_ascii_lowercase().starts_with("<!--") {
                i = raw[i + 4..].find("-->").map(|e| i + 4 + e + 3).unwrap_or(raw.len());
                continue;
            }
            match tag_end(raw, i) {
                Some(end) => i = end + 1,
                None => break,
            }
            continue;
        }
        let ch = raw[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    decode_entities(&out).split_whitespace().collect::<Vec<_>>().join(" ")
}

fn decode_entities(text: &str) -> String {
    if !text.contains('&') {
        return text.to_owned();
    }
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        let after = &rest[amp + 1..];
        let semi = after.find(';').filter(|pos| *pos <= 32);
        let Some(semi) = semi else {
            out.push('&');
            rest = after;
            continue;
        };
        let entity = &after[..semi];
        let decoded = if let Some(hex) = entity.strip_prefix("#x").or_else(|| entity.strip_prefix("#X")) {
            u32::from_str_radix(hex, 16).ok().and_then(char::from_u32)
        } else if let Some(dec) = entity.strip_prefix('#') {
            dec.parse::<u32>().ok().and_then(char::from_u32)
        } else {
            match entity {
                "amp" => Some('&'),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "quot" => Some('"'),
                "apos" => Some('\''),
                "nbsp" | "ensp" | "emsp" | "thinsp" => Some(' '),
                "ndash" => Some('–'),
                "mdash" => Some('—'),
                "hellip" => Some('…'),
                "ldquo" => Some('“'),
                "rdquo" => Some('”'),
                "lsquo" => Some('‘'),
                "rsquo" => Some('’'),
                "bull" => Some('•'),
                "middot" => Some('·'),
                "copy" => Some('©'),
                "reg" => Some('®'),
                "trade" => Some('™'),
                "times" => Some('×'),
                "divide" => Some('÷'),
                "plusmn" => Some('±'),
                "deg" => Some('°'),
                "rarr" => Some('→'),
                "larr" => Some('←'),
                "harr" => Some('↔'),
                "laquo" => Some('«'),
                "raquo" => Some('»'),
                "sect" => Some('§'),
                "para" => Some('¶'),
                "alpha" => Some('α'),
                "beta" => Some('β'),
                "gamma" => Some('γ'),
                "delta" => Some('δ'),
                "pi" => Some('π'),
                "mu" => Some('μ'),
                "omega" => Some('ω'),
                "sum" => Some('∑'),
                "infin" => Some('∞'),
                "ne" => Some('≠'),
                "le" => Some('≤'),
                "ge" => Some('≥'),
                _ => None,
            }
        };
        match decoded {
            Some(ch) if !ch.is_control() || ch == '\n' || ch == '\t' => out.push(ch),
            _ => {
                out.push_str(&after[..=semi]);
            }
        }
        rest = &after[semi + 1..];
    }
    out.push_str(rest);
    out
}

struct PageText {
    title: Option<String>,
    text: String,
    links: Vec<Value>,
}

fn is_block_tag(name: &str) -> bool {
    matches!(
        name,
        "p" | "div" | "li" | "tr" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "section" | "article"
            | "pre" | "ul" | "ol" | "table" | "blockquote" | "header" | "footer" | "main" | "nav"
            | "aside" | "figure" | "figcaption" | "dl" | "dd" | "dt" | "hr" | "br"
    )
}

fn html_to_text_and_links(html: &str, base: &Url) -> PageText {
    let lower = html.to_ascii_lowercase();
    let title = find_next_open_tag(&lower, 0, "title")
        .and_then(|lt| element_bounds(&lower, lt, "title").map(|(cs, cl, _)| clean_text(&html[cs..cl])))
        .filter(|t| !t.is_empty())
        .map(|t| truncate_chars(&t, 200));

    let mut out = String::with_capacity(html.len().min(256 * 1024));
    let mut links = Vec::new();
    let mut seen_links = HashSet::new();
    let mut pos = 0usize;

    while pos < html.len() {
        let Some(rel) = html[pos..].find('<') else {
            push_text_chunk(&mut out, &html[pos..]);
            break;
        };
        let lt = pos + rel;
        if lt > pos {
            push_text_chunk(&mut out, &html[pos..lt]);
        }
        if lower[lt..].starts_with("<!--") {
            pos = lower[lt + 4..].find("-->").map(|e| lt + 4 + e + 3).unwrap_or(html.len());
            out.push('\n');
            continue;
        }
        let Some(tag) = parse_tag(html, lt) else {
            out.push('<');
            pos = lt + 1;
            continue;
        };
        if tag.closing {
            if is_block_tag(&tag.name) {
                out.push('\n');
            }
            pos = tag.end;
            continue;
        }
        if matches!(tag.name.as_str(), "script" | "style" | "noscript" | "svg" | "template" | "iframe" | "object" | "head") {
            pos = element_bounds(&lower, lt, &tag.name).map(|(_, _, ce)| ce).unwrap_or(tag.end);
            out.push('\n');
            continue;
        }
        if tag.name == "a" {
            if let Some(href) = tag.attr("href") {
                if links.len() < 40 {
                    if let Ok(abs) = base.join(href.trim()) {
                        if matches!(abs.scheme(), "http" | "https") {
                            let url_str = abs.to_string();
                            let key = url_str.clone();
                            if !seen_links.contains(&key) {
                                seen_links.insert(key);
                                let link_text = element_bounds(&lower, lt, "a")
                                    .map(|(cs, cl, _)| clean_text(&html[cs..cl]))
                                    .unwrap_or_default();
                                let label = if link_text.is_empty() {
                                    truncate_chars(&url_str, 120)
                                } else {
                                    truncate_chars(&link_text, 120)
                                };
                                links.push(json!({"text": label, "url": truncate_chars(&url_str, 600)}));
                            }
                        }
                    }
                }
            }
        }
        if is_block_tag(&tag.name) {
            out.push('\n');
        } else if tag.name == "td" || tag.name == "th" {
            out.push(' ');
        }
        pos = tag.end;
    }

    let text = out
        .lines()
        .map(|line| line.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>()
        .join("\n");
    PageText { title, text, links }
}

fn push_text_chunk(out: &mut String, raw: &str) {
    if raw.trim().is_empty() {
        if out.ends_with('\n') || out.is_empty() {
            return;
        }
        out.push(' ');
        return;
    }
    let decoded = decode_entities(raw);
    let collapsed = decoded.split_whitespace().collect::<Vec<_>>().join(" ");
    if !collapsed.is_empty() {
        out.push_str(&collapsed);
        out.push(' ');
    }
}

fn looks_like_html(text: &str) -> bool {
    let head = text.trim_start().get(..512).unwrap_or_else(|| text.trim_start()).to_ascii_lowercase();
    head.starts_with("<!doctype html") || head.starts_with("<html") || head.contains("<head") || head.contains("<body")
}

fn charset_from_content_type(ct: &str) -> Option<String> {
    let lower = ct.to_ascii_lowercase();
    let idx = lower.find("charset=")?;
    let rest = ct[idx + "charset=".len()..].trim_start();
    let token = rest
        .split(|c: char| c == ';' || c.is_ascii_whitespace() || c == '"' || c == '\'')
        .next()
        .unwrap_or("")
        .trim_matches(['"', '\'']);
    (!token.is_empty()).then(|| token.to_owned())
}

fn charset_from_meta(bytes: &[u8]) -> Option<String> {
    let head: String = bytes.iter().take(4096).map(|b| (*b as char).to_ascii_lowercase()).collect();
    let idx = head.find("charset=")?;
    let rest = &head[idx + 8..];
    let token = rest
        .trim_start_matches(['"', '\'', ' '])
        .split(|c: char| c == ';' || c.is_ascii_whitespace() || c == '>' || c == '"' || c == '\'')
        .next()
        .unwrap_or("");
    (!token.is_empty()).then(|| token.to_owned())
}

fn decode_html(bytes: &[u8], content_type: &str) -> String {
    let label = charset_from_content_type(content_type).or_else(|| charset_from_meta(bytes));
    let encoding = label
        .as_deref()
        .and_then(|l| encoding_rs::Encoding::for_label(l.as_bytes()))
        .unwrap_or(encoding_rs::UTF_8);
    encoding.decode(bytes).0.into_owned()
}

async fn read_limited(mut response: reqwest::Response, cap: usize) -> Result<(Vec<u8>, bool), String> {
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| format!("读取响应失败：{}", e.without_url()))?
    {
        if bytes.len() + chunk.len() > cap {
            bytes.extend_from_slice(&chunk[..cap - bytes.len()]);
            return Ok((bytes, true));
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok((bytes, false))
}

fn validate_web_url(url: &Url) -> Result<(), String> {
    if !matches!(url.scheme(), "http" | "https") {
        return Err("web_fetch 仅支持 http:// 或 https:// 网址".into());
    }
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    if host.is_empty() {
        return Err("网址缺少主机名".into());
    }
    if matches!(host.as_str(), "metadata.google.internal" | "metadata" | "0.0.0.0") {
        return Err("禁止访问云元数据地址".into());
    }
    match url.host() {
        Some(url::Host::Ipv4(ip)) if ip.is_link_local() || ip.is_unspecified() => {
            Err("禁止访问链路本地或元数据地址".into())
        }
        _ => Ok(()),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FetchArgs {
    url: String,
    offset: Option<usize>,
    max_chars: Option<usize>,
    raw: Option<bool>,
}

fn parse_fetch_url(input: &str) -> Result<Url, String> {
    let trimmed = input.trim().trim_matches('"').trim_matches('\'');
    if trimmed.is_empty() || trimmed.len() > 8192 || trimmed.contains('\0') {
        return Err("web_fetch 的 url 无效".into());
    }
    let lower = trimmed.to_ascii_lowercase();
    let candidate = if lower.starts_with("http://") || lower.starts_with("https://") {
        trimmed.to_owned()
    } else if trimmed.contains("://") {
        return Err("web_fetch 仅支持 http:// 或 https:// 网址".into());
    } else {
        format!("https://{trimmed}")
    };
    let url = Url::parse(&candidate).map_err(|_| "web_fetch 网址格式无效".to_string())?;
    validate_web_url(&url)?;
    Ok(url)
}

async fn fetch(args: Value) -> Result<Value, String> {
    let args: FetchArgs = serde_json::from_value(args)
        .map_err(|_| "web_fetch 参数无效，需要 url（string），可选 offset、max_chars、raw".to_string())?;
    let initial = parse_fetch_url(&args.url)?;
    let offset = args.offset.unwrap_or(0);
    let max_chars = args.max_chars.unwrap_or(12000).clamp(500, 20000);
    let raw_mode = args.raw.unwrap_or(false);

    let client = client()?;
    let mut current = initial;
    let mut auth_token: Option<String> = None;
    let mut tried_auth = false;
    let mut used_auth = false;
    let mut redirects = 0usize;

    let (status, content_type, body_bytes, body_capped, final_url) = loop {
        let host = current.host_str().unwrap_or("").to_ascii_lowercase();
        let is_api = host == "api.github.com";
        let mut req = client
            .get(current.clone())
            .header("Accept", if is_api {
                "application/vnd.github+json, application/json;q=0.9, */*;q=0.8"
            } else {
                "text/html, application/xhtml+xml, application/json;q=0.9, */*;q=0.8"
            })
            .header("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8");
        if is_api {
            req = req.header("X-GitHub-Api-Version", "2022-11-28");
        }
        if let Some(token) = auth_token.as_deref() {
            req = req.bearer_auth(token);
            used_auth = true;
        }
        let response = req
            .send()
            .await
            .map_err(|e| format!("读取网页失败：{}", e.without_url()))?;
        let status = response.status().as_u16();
        if matches!(status, 301 | 302 | 303 | 307 | 308) {
            if redirects >= MAX_REDIRECTS {
                return Err("网页重定向次数过多（超过 5 次）".into());
            }
            let location = response
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| "网页返回重定向但缺少 Location".to_string())?;
            let next = current
                .join(location)
                .map_err(|_| "网页重定向地址无效".to_string())?;
            validate_web_url(&next)?;
            redirects += 1;
            current = next;
            auth_token = None;
            continue;
        }

        let is_github_host = matches!(host.as_str(), "github.com" | "api.github.com");
        if is_github_host && matches!(status, 401 | 403 | 404) && !tried_auth {
            tried_auth = true;
            if let Some(token) = github_token().await {
                auth_token = Some(token);
                continue;
            }
        }

        let content_type = header_text(&response, reqwest::header::CONTENT_TYPE);
        let final_url = response.url().clone();
        let (bytes, capped) = read_limited(response, MAX_BODY_BYTES).await?;
        break (status, content_type, bytes, capped, final_url);
    };

    let ct_lower = content_type.to_ascii_lowercase();
    let decoded = decode_html(&body_bytes, &content_type);
    let mut note_extra: Option<String> = None;
    let (text, title, links) = if raw_mode {
        (decoded, None, Vec::new())
    } else if let Some(file_text) = decode_github_contents_json(&decoded) {
        note_extra = Some("已从 GitHub Contents API 解码文件原文（UTF-8）；内容较长时用 next_offset 继续分页。".into());
        (file_text, None, Vec::new())
    } else if ct_lower.contains("json") || decoded.trim_start().starts_with('{') || decoded.trim_start().starts_with('[') {
        match serde_json::from_str::<Value>(&decoded) {
            Ok(value) => (value.to_string(), None, Vec::new()),
            Err(_) => (decoded, None, Vec::new()),
        }
    } else if ct_lower.contains("html") || looks_like_html(&decoded) {
        let parsed = html_to_text_and_links(&decoded, &final_url);
        (parsed.text, parsed.title, parsed.links)
    } else {
        (decoded, None, Vec::new())
    };

    let total_chars = text.chars().count();
    let shown_links: Vec<Value> = if offset == 0 {
        links.into_iter().take(20).collect()
    } else {
        Vec::new()
    };

    let mut budget_chars = max_chars.min(total_chars.saturating_sub(offset));
    loop {
        let (chunk, taken) = slice_chars(&text, offset, budget_chars);
        let next_offset = (offset + taken < total_chars).then_some(offset + taken);
        let mut value = json!({
            "url": final_url.to_string(),
            "status": status,
            "content_type": content_type,
            "total_chars": total_chars,
            "offset": offset,
            "text": chunk,
            "next_offset": next_offset,
            "body_truncated": body_capped,
        });
        if let Some(title) = title.as_deref().filter(|t| !t.is_empty()) {
            value["title"] = json!(title);
        }
        if !shown_links.is_empty() {
            value["links"] = json!(shown_links);
        }

        let mut note = String::new();
        if status >= 400 {
            value["error"] = json!(format!("HTTP {status}"));
            let is_github_host = matches!(final_url.host_str(), Some("github.com" | "api.github.com"));
            if is_github_host && status == 404 {
                note.push_str(if tried_auth {
                    if used_auth {
                        "GitHub 返回 404：已尝试本机 git 凭据仍失败，可能是私有仓库但凭据无访问权限、分支/路径拼错或目标不存在。"
                    } else {
                        "GitHub 返回 404（匿名访问，本机 git 无可用 github.com 凭据）。私有仓库（例如 EpicGames/UnrealEngine）匿名访问会返回 404，也可能是分支或路径不存在。可改用公开资料、本地仓库或用 web_search 找公开镜像/issue。"
                    }
                } else {
                    "GitHub 返回 404，目标不存在或不可匿名访问。"
                });
            } else if is_github_host && status == 403 {
                note.push_str("GitHub 返回 403：可能是 api.github.com 匿名速率限制（共享出口 IP 每小时 60 次额度易耗尽）或私有资源权限不足。若 text 提示 rate limit，请改用 github.com 网页链接（如 https://github.com/<owner>/<repo>/commits/<branch>）用 web_fetch 抓取，或用 web_search 检索；无需反复重试同一 API 地址。");
            } else if is_github_host && status == 401 {
                note.push_str("GitHub 返回 401：需要有效凭据才能读取该资源。");
            } else {
                note.push_str("目标返回 HTTP 错误状态，text 中可能有对方返回的说明。");
            }
        } else if let Some(next) = next_offset {
            note.push_str(&format!("内容未读完：下次调用 web_fetch 时传 offset={next} 继续读取。"));
        }
        if let Some(extra) = note_extra.as_deref() {
            if !note.is_empty() {
                note.push(' ');
            }
            note.push_str(extra);
        }
        if !note.is_empty() {
            value["note"] = json!(note);
        }

        if value.to_string().len() <= MAX_WIRE_BYTES || budget_chars <= 200 {
            return Ok(value);
        }
        budget_chars = (budget_chars * 3) / 4;
    }
}

fn decode_github_contents_json(text: &str) -> Option<String> {
    let value: Value = serde_json::from_str(text).ok()?;
    if value.get("type").and_then(Value::as_str) == Some("file")
        && value.get("encoding").and_then(Value::as_str) == Some("base64")
    {
        let raw = value.get("content")?.as_str()?;
        let compact: String = raw.chars().filter(|c| !c.is_whitespace()).collect();
        let bytes = general_purpose::STANDARD.decode(compact.as_bytes()).ok()?;
        return Some(String::from_utf8_lossy(&bytes).into_owned());
    }
    None
}

fn github_token_sync() -> Option<String> {
    static CACHE: OnceLock<Mutex<Option<(Instant, Option<String>)>>> = OnceLock::new();
    let cache = CACHE.get_or_init(Default::default);
    if let Ok(guard) = cache.lock() {
        if let Some((at, token)) = guard.as_ref() {
            if at.elapsed() < Duration::from_secs(600) {
                return token.clone();
            }
        }
    }
    let token = query_github_token();
    if let Ok(mut guard) = cache.lock() {
        *guard = Some((Instant::now(), token.clone()));
    }
    token
}

async fn github_token() -> Option<String> {
    tokio::task::spawn_blocking(github_token_sync).await.ok().flatten()
}

fn query_github_token() -> Option<String> {
    use std::process::Stdio;
    let mut cmd = crate::new_spawn_command("git");
    crate::hide_console(&mut cmd);
    cmd.args(["-c", "credential.interactive=false", "credential", "fill"])
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "Never")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = cmd.spawn().ok()?;
    let mut stdout = child.stdout.take()?;
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(b"protocol=https\nhost=github.com\n\n");
    }
    let reader = std::thread::spawn(move || {
        let mut text = String::new();
        let _ = stdout.read_to_string(&mut text);
        text
    });
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                if !status.success() {
                    let _ = reader.join();
                    return None;
                }
                break;
            }
            Ok(None) => {
                if start.elapsed() > Duration::from_secs(4) {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = reader.join();
                    return None;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = reader.join();
                return None;
            }
        }
    }
    let text = reader.join().unwrap_or_default();
    for line in text.lines() {
        if let Some(value) = line.strip_prefix("password=") {
            let token = value.trim();
            if !token.is_empty() {
                return Some(token.to_owned());
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn entities_and_char_refs_decode() {
        assert_eq!(decode_entities("a &amp; b &lt;tag&gt; &#x4F60;&#22909; &quot;ok&quot;"), "a & b <tag> 你好 \"ok\"");
        assert_eq!(decode_entities("a&nbsp;&nbsp;b&#x27;"), "a  b'");
    }

    #[test]
    fn parses_ddg_mixed_quotes_and_bot_page() {
        let html = r#"<html><body>
        <tr><td><a rel="nofollow" href="https://duckduckgo.com/l/?uddg=https%3A%2F%2Fgithub.com%2Ffoo%2Fbar%2Fissues%2F42&amp;rut=x" class='result-link'>Issue &#x27;Stale&#x27; 修复</a></td></tr>
        <tr><td class='result-snippet'>主干已在 <b>PR #9</b> 中合并 &amp; 验证</td></tr>
        <tr><td><a rel="nofollow" href="https://docs.rs/reqwest" class='result-link'>docs.rs</a></td></tr>
        </body></html>"#;
        let items = parse_ddg(html);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].url, "https://github.com/foo/bar/issues/42");
        assert_eq!(items[0].title, "Issue 'Stale' 修复");
        assert!(items[0].snippet.contains("主干已在 PR #9 中合并 & 验证"), "{:?}", items[0]);
        assert_eq!(items[1].url, "https://docs.rs/reqwest");
        assert!(parse_ddg("bots use DuckDuckGo too").is_empty());
    }

    #[test]
    fn parses_bing_ck_links_and_baidu_links() {
        let encoded = general_purpose::URL_SAFE_NO_PAD.encode(b"https://docs.rs/reqwest/latest");
        let bing = format!(
            r#"<html><body><ol id="b_results"><li class="b_algo"><h2><a href="https://www.bing.com/ck/a?!&amp;&amp;p=abc&amp;u=a1{encoded}&amp;ntb=1">reqwest 文档</a></h2><p>Rust HTTP 客户端</p></li></ol></body></html>"#
        );
        let items = parse_bing(&bing);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].url, "https://docs.rs/reqwest/latest");
        assert_eq!(items[0].title, "reqwest 文档");
        assert_eq!(items[0].snippet, "Rust HTTP 客户端");

        let baidu = r#"<html><body><div class="result"><h3 class="t"><a href="http://www.baidu.com/link?url=xyz">虚幻引擎主干修复</a></h3><div class="c-abstract">某版本已合并该修复。</div></div></body></html>"#;
        let b_items = parse_baidu(baidu);
        assert_eq!(b_items.len(), 1);
        assert_eq!(b_items[0].url, "http://www.baidu.com/link?url=xyz");
        assert_eq!(b_items[0].snippet, "某版本已合并该修复。");
    }

    #[test]
    fn html_to_text_skips_scripts_and_collects_links() {
        let base = Url::parse("https://example.com/dir/page").unwrap();
        let html = r#"<html><head><title>示例页</title><style>body{color:red}</style><script>alert(1)</script></head>
        <body><h1>标题</h1><p>第一段 &amp; 说明</p><p>链接 <a href="sub/a.html">详情页</a> 结束</p></body></html>"#;
        let page = html_to_text_and_links(html, &base);
        assert_eq!(page.title.as_deref(), Some("示例页"));
        assert!(!page.text.contains("alert"), "{}", page.text);
        assert!(page.text.contains("标题"));
        assert!(page.text.contains("第一段 & 说明"));
        assert_eq!(page.links[0]["url"], "https://example.com/dir/sub/a.html");
        assert_eq!(page.links[0]["text"], "详情页");
    }

    #[test]
    fn validates_urls_and_decodes_github_contents() {
        assert!(parse_fetch_url("file:///C:/Windows/win.ini").is_err());
        assert!(parse_fetch_url("ftp://example.com/x").is_err());
        assert!(parse_fetch_url("http://169.254.169.254/latest/meta-data").is_err());
        assert!(parse_fetch_url("http://127.0.0.1:8080/test").is_ok());
        assert_eq!(parse_fetch_url("example.com/a").unwrap().as_str(), "https://example.com/a");

        let payload = json!({
            "type":"file", "encoding":"base64",
            "content": general_purpose::STANDARD.encode("fn main() { println!(\"hi\"); }\n")
        });
        assert_eq!(decode_github_contents_json(&payload.to_string()).as_deref(), Some("fn main() { println!(\"hi\"); }\n"));
    }

    #[test]
    fn slice_chars_handles_multibyte_offsets() {
        let text = "甲乙丙丁戊己";
        assert_eq!(slice_chars(text, 2, 3), ("丙丁戊", 3));
        assert_eq!(slice_chars(text, 6, 3), ("", 0));
        assert_eq!(slice_chars(text, 4, 10), ("戊己", 2));
    }

    #[test]
    #[ignore]
    fn live_search_and_fetch_github() {
        tauri::async_runtime::block_on(async {
            let found = run(WEB_SEARCH, json!({"query":"reqwest rust github","max_results":5})).await.unwrap();
            assert!(found["results"].as_array().unwrap().len() > 0, "{found}");
            let fetched = run(WEB_FETCH, json!({"url":"https://api.github.com/repos/octocat/Hello-World/commits?per_page=1"})).await.unwrap();
            let status = fetched["status"].as_u64().unwrap_or(0);
            if status == 200 {
                assert!(fetched["text"].as_str().unwrap().contains("sha"), "{fetched}");
            } else {
                assert!(fetched["text"].as_str().unwrap().contains("rate limit"), "{fetched}");
                assert!(fetched["note"].as_str().unwrap().contains("github.com"), "{fetched}");
            }
            let page = run(WEB_FETCH, json!({"url":"https://github.com/octocat/Hello-World/commits"})).await.unwrap();
            assert_eq!(page["status"], 200, "{page}");
            assert!(page["text"].as_str().unwrap().len() > 100, "{page}");
        });
    }
}
