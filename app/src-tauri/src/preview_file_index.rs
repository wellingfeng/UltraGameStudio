//! Fast bare-filename index for file preview and chip existence checks.
//!
//! Chat links often carry only a bare file name (`ShadowDepthRendering.cpp`), while
//! the file lives in a sibling source root such as an engine directory listed in
//! `projectSettings.folders`. Walking `cwd` synchronously on every miss scans tens
//! of thousands of build/content directories and never finds the file. This module
//! maintains an incremental in-memory name index over `cwd` plus linked folders,
//! backed by a compact on-disk snapshot, and never runs an unbounded DFS on the
//! caller thread.

use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex, Once, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const SNAPSHOT_MAGIC: &str = "UGSNAMEIDX3";
const SNAPSHOT_MAX_BYTES: u64 = 16 * 1024 * 1024;
const SNAPSHOT_CANDIDATES_PER_NAME: usize = 3;
const MAX_INDEX_DIRS: usize = 120_000;
const SCAN_TIME_LIMIT: Duration = Duration::from_secs(30);
const COLD_LOOKUP_BUDGET: Duration = Duration::from_millis(800);
const MAX_EXTRA_DATA_ROOTS: usize = 6;
const LOOKUP_POLL_INTERVAL: Duration = Duration::from_millis(4);
const REFRESH_INTERVAL_MS: u64 = 5 * 60 * 1000;
const WORKSPACE_CONFIG_CACHE_TTL: Duration = Duration::from_secs(30);
const MAX_CANDIDATES_PER_NAME: usize = 16;
const MAX_EXISTS_PROBES: usize = 8;

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn lock_unpoison<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

pub(crate) fn normalize_key(path: &Path) -> String {
    let raw = path.to_string_lossy().replace('\\', "/");
    let stripped = raw.strip_prefix("//?/").unwrap_or(&raw);
    let trimmed = stripped.trim_end_matches('/');
    let base = if trimmed.is_empty() && !stripped.is_empty() {
        "/"
    } else {
        trimmed
    };
    if cfg!(windows) {
        base.to_ascii_lowercase()
    } else {
        base.to_string()
    }
}

fn path_is_within(child: &Path, parent_key: &str) -> bool {
    let child_key = normalize_key(child);
    if child_key == parent_key {
        return true;
    }
    let prefix = if parent_key.ends_with('/') {
        parent_key.to_string()
    } else {
        format!("{parent_key}/")
    };
    child_key.starts_with(&prefix)
}

fn should_skip_dir_name(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        ".git"
            | ".hg"
            | ".svn"
            | ".vs"
            | ".idea"
            | ".next"
            | ".nuxt"
            | ".turbo"
            | ".vite"
            | "node_modules"
            | "target"
            | "dist"
            | "out"
            | "coverage"
            | "__pycache__"
            | "intermediate"
            | "obj"
            | "saved"
            | "deriveddatacache"
            | "binaries"
            | ".ultragamestudio"
    )
}

fn is_deferred_content_dir(name: &str) -> bool {
    name.eq_ignore_ascii_case("content")
}

fn is_bulk_source_subdir(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "thirdparty" | "third_party" | "programs"
    )
}

fn is_priority_code_dir(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "source"
            | "src"
            | "shaders"
            | "csharpscript"
            | "app"
            | "packages"
            | "backend"
            | "private"
            | "public"
            | "classes"
    )
}

fn ext_is_indexable(ext: &str) -> bool {
    matches!(
        ext,
        // code & markup
        "ts" | "tsx" | "mts" | "cts" | "js" | "jsx" | "mjs" | "cjs" | "json" | "jsonc"
            | "json5" | "map" | "webmanifest" | "ipynb" | "html" | "htm" | "xhtml" | "css"
            | "scss" | "sass" | "less" | "vue" | "svelte" | "astro" | "rs" | "go" | "py"
            | "pyi" | "rb" | "java" | "kt" | "kts" | "c" | "h" | "cc" | "cpp" | "cxx"
            | "hh" | "hpp" | "hxx" | "inl" | "cs" | "fs" | "fsx" | "vb" | "php" | "swift"
            | "scala" | "groovy" | "clj" | "cljs" | "ex" | "exs" | "erl" | "hrl" | "dart"
            | "lua" | "jl" | "nim" | "zig" | "ml" | "mli" | "hs" | "sql" | "graphql"
            | "proto" | "thrift" | "sh" | "bash" | "zsh" | "fish" | "ps1" | "psm1" | "psd1"
            | "bat" | "cmd" | "awk" | "sed" | "toml" | "yaml" | "yml" | "ini" | "cfg"
            | "conf" | "config" | "properties" | "props" | "targets" | "env" | "lock"
            | "xml" | "xsd" | "xsl" | "xslt" | "plist" | "csproj" | "fsproj" | "vbproj"
            | "vcxproj" | "sln" | "csv" | "tsv" | "ndjson" | "jsonl" | "md" | "mdx"
            | "txt" | "text" | "rst" | "adoc" | "markdown" | "usf" | "ush" | "hlsl"
            | "hlsli" | "glsl" | "frag" | "vert" | "wgsl" | "shader" | "compute" | "metal"
            | "uproject" | "uplugin" | "patch" | "diff" | "log" | "def" | "rc" | "cmake"
            | "gradle" | "sbt" | "nimble" | "lproj" | "strings"
        // images, documents, media, 3d models
            | "png" | "apng" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "ico" | "svg"
            | "avif" | "tif" | "tiff" | "pdf" | "docx" | "doc" | "pptx" | "ppt" | "xlsx"
            | "xls" | "xlsm" | "xlsb" | "xltx" | "xltm" | "xlt" | "xla" | "xlam" | "ods" | "et" | "tab"
            | "mp4" | "webm" | "mov" | "mp3" | "wav" | "ogg" | "flac"
            | "glb" | "gltf" | "fbx" | "stl"
    )
}

fn is_indexable_file_name(name: &str) -> bool {
    let Some(dot) = name.rfind('.') else {
        return false;
    };
    if dot + 1 >= name.len() {
        return false;
    }
    let ext = &name[dot + 1..];
    if ext.bytes().any(|b| b.is_ascii_uppercase()) {
        ext_is_indexable(&ext.to_ascii_lowercase())
    } else {
        ext_is_indexable(ext)
    }
}

#[cfg(test)]
fn bare_lookup_name(path: &str, cwd: Option<&str>) -> Option<String> {
    let normalized = path.trim().replace('\\', "/");
    let trimmed = normalized.trim();
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        return None;
    }
    if !trimmed.contains('/') {
        return Some(trimmed.to_string());
    }
    let cwd = cwd?.trim().replace('\\', "/");
    if cwd.trim().is_empty() {
        return None;
    }
    let candidate = Path::new(trimmed);
    let file_name = candidate.file_name()?.to_str()?;
    if file_name.is_empty() {
        return None;
    }
    let direct_child = format!("{}/{}", cwd.trim().trim_end_matches('/'), file_name);
    if normalize_key(Path::new(&direct_child)) == normalize_key(candidate) {
        return Some(file_name.to_string());
    }
    None
}

struct PreviewQuery {
    name_lower: String,
    original_name: String,
    suffixes: Vec<String>,
}

fn build_preview_query(path: &str) -> Option<PreviewQuery> {
    let trimmed = path.trim().trim_matches('"');
    let without_rev = trimmed.split('#').next().unwrap_or(trimmed);
    let mut without_line = without_rev;
    for _ in 0..2 {
        let Some(colon) = without_line.rfind(':') else { break };
        let last_sep = without_line.rfind(['/', '\\']).map(|i| i + 1).unwrap_or(0);
        if colon <= last_sep {
            break;
        }
        let tail = &without_line[colon + 1..];
        if !tail.is_empty() && tail.bytes().all(|b| b.is_ascii_digit()) {
            without_line = &without_line[..colon];
        } else {
            break;
        }
    }
    let normalized = without_line.replace('\\', "/");
    let mut clean = normalized.trim().trim_end_matches('/');
    while let Some(rest) = clean.strip_prefix("./") {
        clean = rest;
    }
    let segments: Vec<&str> = clean.split('/').filter(|s| !s.is_empty()).collect();
    let name = (*segments.last()?).trim();
    if !is_indexable_file_name(name) {
        return None;
    }
    let lower_name = name.to_lowercase();
    let mut suffixes = Vec::new();
    if segments.len() >= 2 {
        for k in (2..=segments.len().min(8)).rev() {
            let raw = segments[segments.len() - k..].join("/");
            let suffix = if cfg!(windows) {
                format!("/{}", raw.to_lowercase())
            } else {
                format!("/{raw}")
            };
            suffixes.push(suffix);
        }
    }
    Some(PreviewQuery {
        name_lower: lower_name,
        original_name: name.to_string(),
        suffixes,
    })
}

fn roots_signature(roots: &[PathBuf]) -> String {
    let keys: Vec<String> = roots.iter().map(|r| normalize_key(r)).collect();
    keys.join("|")
}

fn parse_linked_folders(workspaces: &serde_json::Value, cwd: &str) -> Vec<PathBuf> {
    let Some(items) = workspaces.as_array() else {
        return Vec::new();
    };
    let cwd_key = normalize_key(Path::new(cwd));
    let mut best: Option<(usize, &serde_json::Value)> = None;
    for ws in items {
        let Some(ws_path) = ws.get("path").and_then(|v| v.as_str()) else {
            continue;
        };
        let ws_key = normalize_key(Path::new(ws_path.trim()));
        if ws_key.is_empty() {
            continue;
        }
        let matches = cwd_key == ws_key
            || cwd_key.starts_with(&format!("{}/", ws_key.trim_end_matches('/')));
        if !matches {
            continue;
        }
        let len = ws_key.len();
        if best.map(|(best_len, _)| len > best_len).unwrap_or(true) {
            best = Some((len, ws));
        }
    }

    let mut folders = Vec::new();
    if let Some((_, ws)) = best {
        if let Some(arr) = ws
            .pointer("/metadata/projectSettings/folders")
            .and_then(|v| v.as_array())
        {
            for item in arr {
                if let Some(s) = item.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                    folders.push(PathBuf::from(s));
                }
            }
        }
    }
    folders
}

fn is_data_dir_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "config" | "configs" | "configuration" | "raw" | "table" | "tables" | "basetables"
            | "datatables" | "docs" | "doc" | "documents" | "data" | "design" | "designs" | "excel"
    ) || lower.contains("config")
        || lower.contains("table")
        || lower.contains("spreadsheet")
        || name.contains("配置")
        || name.contains("表格")
        || name.contains("文档")
}

fn is_non_data_root_name(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "client" | "server" | "engine" | "unrealengine" | "source" | "sources" | "content"
            | "tools" | "tool" | "thirdparty" | "third_party" | "external" | "externals"
            | "vendor" | "sdk" | "packages" | "binaries" | "intermediate" | "saved" | "build"
            | "builds" | "dist" | "out" | "target" | "programs"
    )
}

/// Sibling config/table/doc directories outside `cwd` that commonly hold xlsx files.
/// Prefer a `.p4config`-marked client root; without it look only two levels up and
/// only in data-named directories so unrelated sibling projects are never scanned.
fn extra_data_roots_for_cwd(cwd_path: &Path, primary_roots: &[PathBuf]) -> Vec<PathBuf> {
    let mut search_parents: Vec<(PathBuf, bool)> = Vec::new();
    let mut p4_root: Option<PathBuf> = None;
    for ancestor in cwd_path.ancestors().skip(1).take_while(|a| a.parent().is_some()).take(10) {
        if ancestor.join(".p4config").is_file() {
            p4_root = Some(ancestor.to_path_buf());
            break;
        }
    }

    if let Some(root) = p4_root {
        search_parents.push((root, false));
    } else {
        for ancestor in cwd_path.ancestors().skip(1).take_while(|a| a.parent().is_some()).take(2) {
            search_parents.push((ancestor.to_path_buf(), true));
        }
    }

    let mut out: Vec<PathBuf> = Vec::new();
    for (parent, require_data_name) in search_parents {
        let Ok(rd) = fs::read_dir(&parent) else { continue };
        let mut children: Vec<PathBuf> = Vec::new();
        for entry in rd.flatten() {
            let Ok(ft) = entry.file_type() else { continue };
            if !ft.is_dir() || ft.is_symlink() {
                continue;
            }
            let Some(name) = entry.file_name().to_str().map(str::to_string) else { continue };
            if name.starts_with('.') || should_skip_dir_name(&name) {
                continue;
            }
            if require_data_name {
                if !is_data_dir_name(&name) {
                    continue;
                }
            } else if !is_data_dir_name(&name) && is_non_data_root_name(&name) {
                continue;
            }
            let child = entry.path();
            let child_key = normalize_key(&child);
            if path_is_within(cwd_path, &child_key) {
                continue;
            }
            if primary_roots.iter().any(|root| {
                let root_key = normalize_key(root);
                path_is_within(&child, &root_key) || path_is_within(root, &child_key)
            }) {
                continue;
            }
            if out.iter().any(|existing| normalize_key(existing) == child_key) {
                continue;
            }
            children.push(child);
        }
        children.sort_by_key(|path| {
            let name = path.file_name().and_then(|n| n.to_str()).unwrap_or_default();
            (!is_data_dir_name(name), normalize_key(path))
        });
        for child in children {
            if out.len() >= MAX_EXTRA_DATA_ROOTS {
                break;
            }
            out.push(child);
        }
        if out.len() >= MAX_EXTRA_DATA_ROOTS {
            break;
        }
    }
    out
}

fn roots_for_cwd(cwd: &str) -> (Vec<PathBuf>, Vec<PathBuf>) {
    let cwd_path = PathBuf::from(cwd.trim());
    if cwd.trim().is_empty() || !cwd_path.is_dir() {
        return (Vec::new(), Vec::new());
    }

    static CONFIG_CACHE: OnceLock<Mutex<Option<(Instant, serde_json::Value)>>> = OnceLock::new();
    let cache = CONFIG_CACHE.get_or_init(|| Mutex::new(None));

    let mut linked = Vec::new();
    {
        let mut guard = lock_unpoison(cache);
        let fresh = guard
            .as_ref()
            .map(|(at, _)| at.elapsed() < WORKSPACE_CONFIG_CACHE_TTL)
            .unwrap_or(false);
        if !fresh {
            let loaded = crate::storage_paths::global_root()
                .ok()
                .map(|root| root.join("workspaces").join("index.json"))
                .and_then(|p| fs::read_to_string(p).ok())
                .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok());
            match loaded {
                Some(value) => *guard = Some((Instant::now(), value)),
                None if guard.is_none() => {}
                None => {
                    if let Some((at, _)) = guard.as_mut() {
                        *at = Instant::now();
                    }
                }
            }
        }
        if let Some((_, value)) = guard.as_ref() {
            linked = parse_linked_folders(value, cwd.trim());
        }
    }

    let mut all: Vec<PathBuf> = Vec::new();
    let mut seen: Vec<String> = Vec::new();
    for candidate in std::iter::once(cwd_path.clone()).chain(linked.into_iter()) {
        if !candidate.is_dir() {
            continue;
        }
        let key = normalize_key(&candidate);
        if seen.contains(&key) {
            continue;
        }
        seen.push(key);
        all.push(candidate);
    }

    let deduped: Vec<PathBuf> = all
        .iter()
        .filter(|candidate| {
            let key = normalize_key(candidate);
            !all.iter().any(|other| {
                let other_key = normalize_key(other);
                other_key != key && path_is_within(candidate, &other_key)
            })
        })
        .cloned()
        .collect();
    let extra = extra_data_roots_for_cwd(&cwd_path, &deduped);
    (deduped, extra)
}

struct ScanShared {
    high: VecDeque<PathBuf>,
    normal: VecDeque<PathBuf>,
    deferred: VecDeque<PathBuf>,
    active: usize,
    dirs_done: usize,
    phase: u8,
    aborted: bool,
    deadline: Instant,
}

struct NameIndex {
    cwd: PathBuf,
    roots: Vec<PathBuf>,
    extra_root_keys: HashSet<String>,
    entries: Mutex<HashMap<String, Vec<PathBuf>>>,
    scanning: AtomicBool,
    complete: AtomicBool,
    phase1_done: AtomicBool,
    snapshot_once: Once,
    built_at_ms: AtomicU64,
    snapshot_path: Option<PathBuf>,
    snapshot_io_lock: Mutex<()>,
}

impl NameIndex {
    fn new(
        cwd: PathBuf,
        primary_roots: Vec<PathBuf>,
        extra_roots: Vec<PathBuf>,
        snapshot_path: Option<PathBuf>,
    ) -> Self {
        let extra_root_keys: HashSet<String> = extra_roots.iter().map(|r| normalize_key(r)).collect();
        let mut roots = primary_roots;
        for extra in extra_roots {
            if !roots.iter().any(|r| normalize_key(r) == normalize_key(&extra)) {
                roots.push(extra);
            }
        }
        Self {
            cwd,
            roots,
            extra_root_keys,
            entries: Mutex::new(HashMap::new()),
            scanning: AtomicBool::new(false),
            complete: AtomicBool::new(false),
            phase1_done: AtomicBool::new(false),
            snapshot_once: Once::new(),
            built_at_ms: AtomicU64::new(0),
            snapshot_path,
            snapshot_io_lock: Mutex::new(()),
        }
    }

    fn is_stale(&self) -> bool {
        let built = self.built_at_ms.load(Ordering::Acquire);
        if built == 0 {
            return true;
        }
        now_ms().saturating_sub(built) > REFRESH_INTERVAL_MS
    }

    fn insert_batch(&self, batch: Vec<(String, PathBuf)>) {
        if batch.is_empty() {
            return;
        }
        let mut map = lock_unpoison(&self.entries);
        for (key, path) in batch {
            let vec = map.entry(key).or_default();
            if vec.len() < MAX_CANDIDATES_PER_NAME && !vec.contains(&path) {
                vec.push(path);
            }
        }
    }

    fn best_scored_path(
        &self,
        candidates: Vec<PathBuf>,
        original_name: &str,
    ) -> Option<PathBuf> {
        if candidates.is_empty() {
            return None;
        }

        let cwd_key = normalize_key(&self.cwd);
        let mut scored: Vec<((u8, u8, u8, usize, String), PathBuf)> = candidates
            .into_iter()
            .map(|p| {
                let exact_case = if cfg!(windows) {
                    0
                } else {
                    u8::from(p.file_name().and_then(|n| n.to_str()) != Some(original_name))
                };
                let cwd_rank = u8::from(!path_is_within(&p, &cwd_key));
                let lower_str = normalize_key(&p).to_ascii_lowercase();
                let code_rank = if lower_str.contains("/source/")
                    || lower_str.contains("/src/")
                    || lower_str.contains("/shaders/")
                    || lower_str.contains("/csharpscript/")
                {
                    0
                } else {
                    1
                };
                let depth = p.components().count();
                ((exact_case, cwd_rank, code_rank, depth, lower_str), p)
            })
            .collect();
        scored.sort_by(|a, b| a.0.cmp(&b.0));

        let mut probes = 0_usize;
        for (_, path) in scored {
            if probes >= MAX_EXISTS_PROBES {
                break;
            }
            probes += 1;
            if path.is_file() {
                return Some(path);
            }
        }
        None
    }

    #[cfg(test)]
    fn find_existing(&self, lower_name: &str, original_name: &str) -> Option<PathBuf> {
        let candidates = {
            let map = lock_unpoison(&self.entries);
            map.get(lower_name).cloned()
        }?;
        self.best_scored_path(candidates, original_name)
    }

    fn find_for_query(&self, query: &PreviewQuery) -> Option<PathBuf> {
        let candidates = {
            let map = lock_unpoison(&self.entries);
            map.get(&query.name_lower).cloned()
        }?;
        for suffix in &query.suffixes {
            let matching: Vec<PathBuf> = candidates
                .iter()
                .filter(|p| {
                    let key = normalize_key(p);
                    if cfg!(windows) {
                        key.to_lowercase().ends_with(suffix.as_str())
                    } else {
                        key.ends_with(suffix.as_str())
                    }
                })
                .cloned()
                .collect();
            if let Some(hit) = self.best_scored_path(matching, &query.original_name) {
                return Some(hit);
            }
        }
        self.best_scored_path(candidates, &query.original_name)
    }

    fn ensure_snapshot_loaded(&self) {
        self.snapshot_once.call_once(|| {
            let Some(path) = self.snapshot_path.as_ref() else {
                return;
            };
            let Ok(meta) = fs::metadata(path) else {
                return;
            };
            if !meta.is_file() || meta.len() > SNAPSHOT_MAX_BYTES {
                return;
            }
            let Ok(text) = fs::read_to_string(path) else {
                return;
            };
            let mut lines = text.lines();
            let Some(header) = lines.next() else {
                return;
            };
            let mut header_parts = header.splitn(3, '\t');
            let magic = header_parts.next().unwrap_or_default();
            let sig = header_parts.next().unwrap_or_default();
            let saved_at = header_parts
                .next()
                .and_then(|s| s.parse::<u64>().ok())
                .unwrap_or(0);
            if magic != SNAPSHOT_MAGIC || sig != roots_signature(&self.roots) {
                return;
            }

            let mut loaded: HashMap<String, Vec<PathBuf>> = HashMap::new();
            for line in lines {
                let mut parts = line.split('\t');
                let Some(name) = parts.next() else { continue };
                if name.is_empty() {
                    continue;
                }
                let paths: Vec<PathBuf> = parts
                    .take(MAX_CANDIDATES_PER_NAME)
                    .filter_map(|s| {
                        let (idx_s, rel) = s.split_once(':')?;
                        let idx: usize = idx_s.parse().ok()?;
                        if rel.is_empty() {
                            return None;
                        }
                        self.roots.get(idx).map(|root| root.join(rel))
                    })
                    .collect();
                if paths.is_empty() {
                    continue;
                }
                loaded.entry(name.to_string()).or_default().extend(paths);
            }
            if loaded.is_empty() {
                return;
            }
            {
                let mut map = lock_unpoison(&self.entries);
                for (k, v) in loaded {
                    map.entry(k).or_default().extend(v);
                }
            }
            if saved_at > 0 {
                self.built_at_ms.store(saved_at, Ordering::Release);
            }
        });
    }

    fn on_phase1_complete(&self) {
        self.built_at_ms.store(now_ms(), Ordering::Release);
        self.save_snapshot();
        self.phase1_done.store(true, Ordering::Release);
    }

    fn save_snapshot(&self) {
        let _io_guard = lock_unpoison(&self.snapshot_io_lock);
        let Some(path) = self.snapshot_path.as_ref() else {
            return;
        };
        if let Some(parent) = path.parent() {
            if fs::create_dir_all(parent).is_err() {
                return;
            }
        }
        let map = lock_unpoison(&self.entries);
        let budget = (SNAPSHOT_MAX_BYTES as usize).saturating_sub(64);
        let mut out = String::with_capacity(map.len().min(200_000) * 80);
        out.push_str(SNAPSHOT_MAGIC);
        out.push('\t');
        out.push_str(&roots_signature(&self.roots));
        out.push('\t');
        out.push_str(&now_ms().to_string());
        out.push('\n');
        // Rank entries by priority so the snapshot budget always keeps code/source
        // and config files before deferred Content assets (HashMap iteration is random).
        let mut ranked: Vec<(u8, &String, &Vec<PathBuf>)> = Vec::with_capacity(map.len());
        for (name, paths) in map.iter() {
            let mut best_rank = 2u8;
            for p in paths {
                let lower = normalize_key(p);
                let is_third_party = lower.contains("/thirdparty/");
                let r = if is_third_party || lower.contains("/content/") {
                    2
                } else if lower.contains("/source/")
                    || lower.contains("/src/")
                    || lower.contains("/shaders/")
                    || lower.contains("/csharpscript/")
                {
                    0
                } else {
                    1
                };
                if r < best_rank {
                    best_rank = r;
                    if best_rank == 0 {
                        break;
                    }
                }
            }
            ranked.push((best_rank, name, paths));
        }
        ranked.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(b.1)));

        let mut line_buf = String::with_capacity(512);
        // Persist only code and non-Content/non-ThirdParty entries: writing rank 2
        // would inflate the snapshot with asset/third-party names and slow cold load.
        for (rank, name, paths) in ranked {
            if rank >= 2 {
                break;
            }
            line_buf.clear();
            line_buf.push_str(name);
            let mut count = 0usize;
            for p in paths {
                if count >= SNAPSHOT_CANDIDATES_PER_NAME {
                    break;
                }
                let mut matched: Option<(usize, &Path)> = None;
                for (i, root) in self.roots.iter().enumerate() {
                    if let Ok(rel) = p.strip_prefix(root) {
                        matched = Some((i, rel));
                        break;
                    }
                }
                let Some((idx, rel)) = matched else { continue };
                let Some(rel_s) = rel.to_str() else { continue };
                if rel_s.is_empty() || rel_s.contains('\t') || rel_s.contains('\n') || rel_s.contains('\r') {
                    continue;
                }
                line_buf.push('\t');
                if idx < 10 {
                    line_buf.push((b'0' + idx as u8) as char);
                } else {
                    line_buf.push_str(&idx.to_string());
                }
                line_buf.push(':');
                line_buf.push_str(rel_s);
                count += 1;
            }
            if count == 0 {
                continue;
            }
            line_buf.push('\n');
            if out.len() + line_buf.len() > budget {
                break;
            }
            out.push_str(&line_buf);
        }
        drop(map);

        if out.len() <= 32 {
            return;
        }
        let tmp_path = path.with_extension(format!("tmp-{}", std::process::id()));
        if fs::write(&tmp_path, out.as_bytes()).is_ok() {
            let _ = fs::remove_file(path);
            if fs::rename(&tmp_path, path).is_err() {
                let _ = fs::remove_file(&tmp_path);
            }
        }
    }
}

fn worker_loop(
    index: Arc<NameIndex>,
    shared: Arc<(Mutex<ScanShared>, Condvar)>,
    workers_left: Arc<AtomicUsize>,
) {
    loop {
        let dir = {
            let (lock, cv) = &*shared;
            let mut st = lock_unpoison(lock);
            loop {
                if Instant::now() > st.deadline || st.dirs_done >= MAX_INDEX_DIRS {
                    st.aborted = true;
                }
                if st.aborted {
                    st.high.clear();
                    st.normal.clear();
                    st.deferred.clear();
                }
                if let Some(d) = st.high.pop_back() {
                    st.active += 1;
                    break Some((d, true));
                }
                if let Some(d) = st.normal.pop_front() {
                    st.active += 1;
                    break Some((d, false));
                }
                if st.active == 0 {
                    if st.phase == 1 && !st.aborted {
                        st.phase = 2;
                        while let Some(d) = st.deferred.pop_front() {
                            st.normal.push_back(d);
                        }
                        cv.notify_all();
                        drop(st);
                        index.on_phase1_complete();
                        st = lock_unpoison(lock);
                        continue;
                    }
                    break None;
                }
                let (guard, _) = cv
                    .wait_timeout(st, Duration::from_millis(60))
                    .unwrap_or_else(|e| e.into_inner());
                st = guard;
            }
        };
        let Some((dir, in_code_subtree)) = dir else { break };

        let mut batch: Vec<(String, PathBuf)> = Vec::new();
        let mut sub_high: Vec<PathBuf> = Vec::new();
        let mut sub_normal: Vec<PathBuf> = Vec::new();
        let mut sub_deferred: Vec<PathBuf> = Vec::new();
        let defer_content = {
            let (lock, _) = &*shared;
            lock_unpoison(lock).phase == 1
        };

        if let Ok(read_dir) = fs::read_dir(&dir) {
            for entry in read_dir.flatten() {
                let Ok(ft) = entry.file_type() else { continue };
                if ft.is_symlink() {
                    continue;
                }
                let file_name = entry.file_name();
                let Some(name) = file_name.to_str() else { continue };
                if ft.is_dir() {
                    if should_skip_dir_name(name) {
                        continue;
                    }
                    let child = dir.join(name);
                    if defer_content && is_deferred_content_dir(name) {
                        sub_deferred.push(child);
                    } else if (in_code_subtree || is_priority_code_dir(name))
                        && !is_bulk_source_subdir(name)
                    {
                        sub_high.push(child);
                    } else {
                        sub_normal.push(child);
                    }
                } else if ft.is_file() {
                    if !is_indexable_file_name(name)
                        || name.contains('\t')
                        || name.contains('\n')
                        || name.contains('\r')
                    {
                        continue;
                    }
                    batch.push((name.to_lowercase(), entry.path()));
                }
            }
        }

        index.insert_batch(batch);

        {
            let (lock, cv) = &*shared;
            let mut st = lock_unpoison(lock);
            st.dirs_done += 1;
            st.high.extend(sub_high);
            st.normal.extend(sub_normal);
            st.deferred.extend(sub_deferred);
            st.active = st.active.saturating_sub(1);
            cv.notify_all();
        }
    }

    if workers_left.fetch_sub(1, Ordering::SeqCst) == 1 {
        {
            let (lock, cv) = &*shared;
            let _guard = lock_unpoison(lock);
            cv.notify_all();
        }
        // Persist whatever was indexed even when the scan hit its time/dir budget:
        // partial index on disk beats rescanning from scratch on every restart.
        index.built_at_ms.store(now_ms(), Ordering::Release);
        if !lock_unpoison(&index.entries).is_empty() {
            index.save_snapshot();
        }
        index.phase1_done.store(true, Ordering::Release);
        index.complete.store(true, Ordering::Release);
        index.scanning.store(false, Ordering::Release);
    }
}

fn start_scan(index: &Arc<NameIndex>) {
    if index.scanning.swap(true, Ordering::AcqRel) {
        return;
    }
    // Depth-first LIFO for the code lane so workers dive straight into deep Source
    // subtrees instead of enumerating thousands of sibling module dirs level by
    // level; ThirdParty/Programs are demoted to the BFS `normal` lane. Root files
    // are indexed immediately so cwd-level files resolve in the first milliseconds.
    let mut high = VecDeque::new();
    let mut normal = VecDeque::new();
    let mut deferred = VecDeque::new();
    let mut root_files: Vec<(String, PathBuf)> = Vec::new();
    let mut extra_roots: Vec<&PathBuf> = index
        .roots
        .iter()
        .filter(|r| index.extra_root_keys.contains(&normalize_key(r)))
        .collect();
    // LIFO `high` pops from the back: push data-named extra roots last so `Config`
    // lands ahead of generic sibling dirs and behind primary code dirs.
    extra_roots.sort_by_key(|r| {
        r.file_name()
            .and_then(|n| n.to_str())
            .map(is_data_dir_name)
            .unwrap_or(false)
    });
    for root in extra_roots {
        high.push_back(root.clone());
    }
    for root in &index.roots {
        if index.extra_root_keys.contains(&normalize_key(root)) {
            continue;
        }
        let Ok(rd) = fs::read_dir(root) else { continue };
        for entry in rd.flatten() {
            let Ok(ft) = entry.file_type() else { continue };
            if ft.is_symlink() {
                continue;
            }
            let file_name = entry.file_name();
            let Some(name) = file_name.to_str() else { continue };
            if ft.is_file() {
                if is_indexable_file_name(name)
                    && !name.contains('\t')
                    && !name.contains('\n')
                    && !name.contains('\r')
                {
                    root_files.push((name.to_lowercase(), entry.path()));
                }
                continue;
            }
            if !ft.is_dir() || should_skip_dir_name(name) {
                continue;
            }
            let child = root.join(name);
            if is_deferred_content_dir(name) {
                deferred.push_back(child);
            } else if is_priority_code_dir(name) {
                high.push_back(child);
            } else {
                normal.push_back(child);
            }
        }
    }
    index.insert_batch(root_files);

    let shared = Arc::new((
        Mutex::new(ScanShared {
            high,
            normal,
            deferred,
            active: 0,
            dirs_done: 0,
            phase: 1,
            aborted: false,
            deadline: Instant::now() + SCAN_TIME_LIMIT,
        }),
        Condvar::new(),
    ));
    let workers = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
        .clamp(2, 8);
    let workers_left = Arc::new(AtomicUsize::new(workers));

    for i in 0..workers {
        let index_clone = Arc::clone(index);
        let shared_clone = Arc::clone(&shared);
        let workers_left_clone = Arc::clone(&workers_left);
        let spawned = std::thread::Builder::new()
            .name(format!("ugs-preview-idx-{i}"))
            .spawn(move || worker_loop(index_clone, shared_clone, workers_left_clone));
        if spawned.is_err() {
            if workers_left.fetch_sub(1, Ordering::SeqCst) == 1 {
                index.built_at_ms.store(now_ms(), Ordering::Release);
                index.complete.store(true, Ordering::Release);
                index.scanning.store(false, Ordering::Release);
            }
        }
    }
}

fn default_snapshot_path(cwd_key: &str, roots: &[PathBuf]) -> Option<PathBuf> {
    let temp_key = normalize_key(&std::env::temp_dir());
    if roots
        .first()
        .map(|r| path_is_within(r, &temp_key))
        .unwrap_or(false)
    {
        return None;
    }
    let dir = if let Ok(custom) = std::env::var("UGS_PREVIEW_INDEX_CACHE_DIR") {
        let trimmed = custom.trim();
        if !trimmed.is_empty() {
            PathBuf::from(trimmed)
        } else {
            crate::storage_paths::global_root().ok()?.join("tmp").join("preview-name-index")
        }
    } else {
        crate::storage_paths::global_root().ok()?.join("tmp").join("preview-name-index")
    };
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    cwd_key.hash(&mut hasher);
    Some(dir.join(format!("{:016x}.idx", hasher.finish())))
}

fn get_index(cwd: &str) -> Option<Arc<NameIndex>> {
    static INDEXES: OnceLock<Mutex<HashMap<String, Arc<NameIndex>>>> = OnceLock::new();
    static CACHE_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    // Serialize root discovery + index creation so two concurrent cold requests
    // for the same workspace never spawn duplicate scan pools.
    let _create_guard = lock_unpoison(CACHE_LOCK.get_or_init(|| Mutex::new(())));

    let (primary_roots, extra_roots) = roots_for_cwd(cwd);
    if primary_roots.is_empty() {
        return None;
    }
    let mut all_roots = primary_roots.clone();
    for extra in &extra_roots {
        if !all_roots.iter().any(|r| normalize_key(r) == normalize_key(extra)) {
            all_roots.push(extra.clone());
        }
    }
    let roots = all_roots;
    let key = normalize_key(Path::new(cwd.trim()));
    let sig = roots_signature(&roots);
    let registry = INDEXES.get_or_init(|| Mutex::new(HashMap::new()));
    {
        let map = lock_unpoison(registry);
        if let Some(existing) = map.get(&key) {
            if roots_signature(&existing.roots) == sig {
                return Some(Arc::clone(existing));
            }
        }
    }
    let snapshot_path = default_snapshot_path(&key, &roots);
    let index = Arc::new(NameIndex::new(
        primary_roots.first()?.clone(),
        primary_roots,
        extra_roots,
        snapshot_path,
    ));
    let mut map = lock_unpoison(registry);
    if map.len() >= 64 && !map.contains_key(&key) {
        map.retain(|_, v| v.scanning.load(Ordering::Acquire));
        if map.len() >= 64 {
            map.clear();
        }
    }
    map.insert(key, Arc::clone(&index));
    Some(index)
}

pub(crate) fn resolve_for_preview(path: &str, cwd: Option<&str>) -> Option<PathBuf> {
    let cwd_str = cwd?.trim();
    if cwd_str.is_empty() {
        return None;
    }
    let query = build_preview_query(path)?;
    let index = get_index(cwd_str)?;
    index.ensure_snapshot_loaded();

    if let Some(hit) = index.find_for_query(&query) {
        if index.is_stale() {
            start_scan(&index);
        }
        return Some(hit);
    }

    if index.complete.load(Ordering::Acquire) {
        if index.is_stale() {
            start_scan(&index);
        }
        return index.find_for_query(&query);
    }

    start_scan(&index);
    let deadline = Instant::now() + COLD_LOOKUP_BUDGET;
    loop {
        if let Some(hit) = index.find_for_query(&query) {
            return Some(hit);
        }
        if index.complete.load(Ordering::Acquire) || !index.scanning.load(Ordering::Acquire) {
            return index.find_for_query(&query);
        }
        if Instant::now() >= deadline {
            return None;
        }
        std::thread::sleep(LOOKUP_POLL_INTERVAL);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root(label: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "ugs-preview-idx-test-{label}-{}-{}",
            std::process::id(),
            now_ms()
        ))
    }

    #[test]
    fn bare_lookup_accepts_bare_and_cwd_child_only() {
        assert_eq!(bare_lookup_name("Foo.cpp", Some("F:\\Game")), Some("Foo.cpp".to_string()));
        assert_eq!(
            bare_lookup_name("F:\\Game\\Foo.cpp", Some("F:\\Game")),
            Some("Foo.cpp".to_string())
        );
        assert_eq!(bare_lookup_name("F:\\Game\\Sub\\Foo.cpp", Some("F:\\Game")), None);
        assert_eq!(bare_lookup_name("src/Foo.cpp", Some("F:\\Game")), None);
        assert_eq!(bare_lookup_name("   ", Some("F:\\Game")), None);
    }

    #[test]
    fn query_matches_bare_suffix_and_rev_suffix() {
        let bare = build_preview_query("h.画质分级系统.xlsx#13").unwrap();
        assert_eq!(bare.original_name, "h.画质分级系统.xlsx");
        assert!(bare.suffixes.is_empty());

        let depot = build_preview_query("//MoonGame/development/Config/Raw/BaseTables/h.画质分级系统.xlsx").unwrap();
        assert_eq!(depot.name_lower, "h.画质分级系统.xlsx".to_lowercase());
        assert!(depot.suffixes.contains(&"/config/raw/basetables/h.画质分级系统.xlsx".to_string()));

        let line = build_preview_query("src/Foo.cpp:42:3").unwrap();
        assert_eq!(line.original_name, "Foo.cpp");
        assert!(line.suffixes.contains(&"/src/foo.cpp".to_string()));
        assert!(build_preview_query("folder-only").is_none());
    }

    #[test]
    fn extra_data_roots_picks_p4_config_not_client_or_sibling_projects() {
        let base = temp_root("extra-roots");
        let p4_root = base.join("moon_game");
        let cwd = p4_root.join("Client").join("Game");
        let config = p4_root.join("Config");
        let server = p4_root.join("Server");
        let other_project = base.join("other_project").join("Config");
        for d in [&cwd, &config, &server, &other_project] {
            fs::create_dir_all(d).unwrap();
        }
        fs::write(p4_root.join(".p4config"), "P4CLIENT=test\n").unwrap();

        let extra = extra_data_roots_for_cwd(&cwd, std::slice::from_ref(&cwd));
        assert!(extra.contains(&config), "P4 根的 Config 应纳入: {extra:?}");
        assert!(!extra.contains(&server), "Server 代码目录不应纳入: {extra:?}");
        assert!(!extra.contains(&other_project), "兄弟项目不应纳入: {extra:?}");

        let _ = fs::remove_dir_all(base);
    }

    #[test]
    fn suffix_query_finds_file_outside_cwd_in_extra_root() {
        let root = temp_root("suffix-extra");
        let cwd = root.join("Client").join("Game");
        let tables = root.join("Config").join("Raw").join("BaseTables");
        fs::create_dir_all(&cwd).unwrap();
        fs::create_dir_all(&tables).unwrap();
        let file = tables.join("h.画质分级系统.xlsx");
        fs::write(&file, "pk").unwrap();

        let index = NameIndex::new(
            cwd.clone(),
            vec![cwd],
            vec![root.join("Config")],
            None,
        );
        // Scan extra root directly through the same worker lane used by start_scan.
        for entry in fs::read_dir(&tables).unwrap().flatten() {
            let p = entry.path();
            if p.is_file() {
                let name = p.file_name().unwrap().to_str().unwrap().to_lowercase();
                index.insert_batch(vec![(name, p)]);
            }
        }
        let q = build_preview_query("Raw/BaseTables/h.画质分级系统.xlsx").unwrap();
        assert_eq!(index.find_for_query(&q).as_deref(), Some(file.as_path()));
        let bare = build_preview_query("h.画质分级系统.xlsx").unwrap();
        assert_eq!(index.find_for_query(&bare).as_deref(), Some(file.as_path()));

        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn linked_folders_picked_from_longest_matching_workspace() {
        let json: serde_json::Value = serde_json::from_str(
            r#"[
                {"path":"F:\\Project\\moon_game_5.8\\Client\\Game","metadata":{"projectSettings":{"folders":["F:\\Project\\moon_game_5.8\\Client\\Engine"]}}},
                {"path":"F:\\Other","metadata":{"projectSettings":{"folders":["D:\\Other"]}}}
            ]"#,
        )
        .unwrap();
        let folders = parse_linked_folders(&json, "F:\\Project\\moon_game_5.8\\Client\\Game");
        assert_eq!(folders, vec![PathBuf::from("F:\\Project\\moon_game_5.8\\Client\\Engine")]);
    }

    #[test]
    fn index_skips_intermediate_indexes_source_and_defers_content() {
        let root = temp_root("layout");
        let src_dir = root.join("Source").join("Runtime").join("Renderer");
        let inter_dir = root.join("Intermediate").join("Build");
        let content_dir = root.join("Content").join("Python");
        fs::create_dir_all(&src_dir).unwrap();
        fs::create_dir_all(&inter_dir).unwrap();
        fs::create_dir_all(&content_dir).unwrap();
        let src_file = src_dir.join("MoonFooBar.cpp");
        let inter_file = inter_dir.join("SkippedIntermediate.cpp");
        let content_file = content_dir.join("tool_script_xyz.py");
        fs::write(&src_file, "// cpp\n").unwrap();
        fs::write(&inter_file, "skip\n").unwrap();
        fs::write(&content_file, "print(1)\n").unwrap();

        let index = Arc::new(NameIndex::new(root.clone(), vec![root.clone()], Vec::new(), None));
        start_scan(&index);
        let deadline = Instant::now() + Duration::from_secs(5);
        while !index.complete.load(Ordering::Acquire) && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(5));
        }
        assert!(index.complete.load(Ordering::Acquire));

        assert_eq!(
            index.find_existing("moonfoobar.cpp", "MoonFooBar.cpp").as_deref(),
            Some(src_file.as_path())
        );
        assert!(index.find_existing("skippedintermediate.cpp", "SkippedIntermediate.cpp").is_none());
        assert_eq!(
            index.find_existing("tool_script_xyz.py", "tool_script_xyz.py").as_deref(),
            Some(content_file.as_path())
        );

        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn snapshot_roundtrip_serves_without_scanning() {
        let root = temp_root("snap");
        let nested = root.join("Source").join("Deep");
        fs::create_dir_all(&nested).unwrap();
        let file = nested.join("SnapshotHit.h");
        fs::write(&file, "#pragma once\n").unwrap();
        let snap_path = root.join("cache.idx");

        let index = Arc::new(NameIndex::new(
            root.clone(),
            vec![root.clone()],
            Vec::new(),
            Some(snap_path.clone()),
        ));
        start_scan(&index);
        let deadline = Instant::now() + Duration::from_secs(5);
        while !index.complete.load(Ordering::Acquire) && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(5));
        }
        assert!(snap_path.is_file());

        let reloaded = Arc::new(NameIndex::new(
            root.clone(),
            vec![root.clone()],
            Vec::new(),
            Some(snap_path.clone()),
        ));
        reloaded.ensure_snapshot_loaded();
        assert_eq!(
            reloaded.find_existing("snapshothit.h", "SnapshotHit.h").as_deref(),
            Some(file.as_path())
        );
        assert!(!reloaded.complete.load(Ordering::Acquire));

        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn prefers_cwd_candidate_over_linked_root_for_duplicate_name() {
        let root = temp_root("rank");
        let linked = temp_root("rank-linked");
        fs::create_dir_all(&root).unwrap();
        fs::create_dir_all(&linked).unwrap();
        let cwd_file = root.join("dup_name_test.h");
        let linked_file = linked.join("dup_name_test.h");
        fs::write(&cwd_file, "1\n").unwrap();
        fs::write(&linked_file, "2\n").unwrap();

        let index = NameIndex::new(
            root.clone(),
            vec![root.clone(), linked.clone()],
            Vec::new(),
            None,
        );
        index.insert_batch(vec![
            ("dup_name_test.h".to_string(), linked_file),
            ("dup_name_test.h".to_string(), cwd_file.clone()),
        ]);
        assert_eq!(
            index.find_existing("dup_name_test.h", "dup_name_test.h").as_deref(),
            Some(cwd_file.as_path())
        );

        let _ = fs::remove_dir_all(root);
        let _ = fs::remove_dir_all(linked);
    }
}
