use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{HashSet, VecDeque};
use std::fs::{self, File, OpenOptions};
use std::io::Read;
use std::path::{Component, Path, PathBuf};

use super::web;

#[path = "temporary_chat_vcs.rs"]
mod vcs;

const LIST: &str = "list_project_files";
const SEARCH: &str = "search_project";
const READ: &str = "read_project_file";
const MAX_FILE_BYTES: usize = 2 * 1024 * 1024;

#[derive(Clone)]
pub(super) struct Project {
    root: PathBuf,
    engine: Option<PathBuf>,
    extras: Vec<PathBuf>,
    has_workspace: bool,
}

impl Project {
    pub(super) fn new(root: PathBuf) -> Self {
        let engine = if root.join("Engine").exists() {
            None
        } else {
            crate::project_first_root_file_with_ext(&root, "uproject")
                .and_then(|project| crate::project_run::source_engine(&root, &project))
                .and_then(|path| path.canonicalize().ok())
        };
        Self { root, engine, extras: Vec::new(), has_workspace: true }
    }

    pub(super) fn standalone() -> Self {
        let root = std::env::current_dir()
            .ok()
            .filter(|path| path.is_dir())
            .unwrap_or_else(std::env::temp_dir);
        let root = root.canonicalize().unwrap_or(root);
        let mut project = Self::new(root);
        project.has_workspace = false;
        project
    }

    /// 授权随手聊额外访问的文件或目录（例如拖进输入框的外部文件）。
    pub(super) fn with_extra_paths(mut self, paths: &[String]) -> Self {
        let mut extras = Vec::new();
        for raw in paths {
            let trimmed = raw.trim().trim_matches('"');
            if trimmed.is_empty() || trimmed.len() > 4096 || trimmed.contains('\0') {
                continue;
            }
            let path = Path::new(trimmed);
            if !path.is_absolute() {
                continue;
            }
            let Ok(canonical) = path.canonicalize() else { continue };
            if canonical == self.root || canonical.starts_with(&self.root) {
                continue;
            }
            if self.engine.as_deref().is_some_and(|engine| canonical == engine || canonical.starts_with(engine)) {
                continue;
            }
            if !canonical.is_dir() && !canonical.is_file() {
                continue;
            }
            if !extras.iter().any(|existing| existing == &canonical) {
                extras.push(canonical);
            }
            if extras.len() >= 64 {
                break;
            }
        }
        self.extras = extras;
        self
    }

    pub(super) fn root(&self) -> &Path {
        &self.root
    }

    pub(super) fn has_workspace(&self) -> bool {
        self.has_workspace
    }

    pub(super) fn has_linked_engine(&self) -> bool {
        self.engine.is_some()
    }

    pub(super) fn linked_engine(&self) -> Option<&Path> {
        self.engine.as_deref()
    }

    pub(super) fn extra_dirs(&self) -> Vec<PathBuf> {
        self.extras
            .iter()
            .map(|path| {
                if path.is_dir() {
                    path.clone()
                } else {
                    path.parent().map(Path::to_path_buf).unwrap_or_else(|| path.clone())
                }
            })
            .collect()
    }

    fn resolve(&self, input: &str) -> Result<PathBuf, String> {
        let trimmed = input.trim().trim_matches('"').trim();
        if trimmed.is_empty() || trimmed == "." {
            return Ok(self.root.clone());
        }
        if trimmed.len() > 4096 || trimmed.contains('\0') {
            return Err("路径过长或包含非法字符".into());
        }
        let path = Path::new(trimmed);
        if path.is_absolute() {
            return fs::canonicalize(path).map_err(|_| format!("路径不存在或不可读：{trimmed}"));
        }
        if trimmed.contains(':') {
            return Err("相对路径不能包含盘符或流名，请改用完整绝对路径".into());
        }
        let mut components = path.components().peekable();
        while matches!(components.peek(), Some(Component::CurDir)) {
            components.next();
        }
        if let Some(engine) = self.engine.as_deref() {
            if matches!(components.peek(), Some(Component::Normal(name)) if name.eq_ignore_ascii_case("Engine")) {
                components.next();
                let rest: PathBuf = components.map(|c| c.as_os_str()).collect();
                return fs::canonicalize(engine.join(rest)).map_err(|_| format!("路径不存在或不可读：{trimmed}"));
            }
        }
        fs::canonicalize(self.root.join(path)).map_err(|_| format!("路径不存在或不可读：{trimmed}"))
    }

    fn display_marker(&self, path: &Path) -> String {
        if let Some(engine) = self.engine.as_deref() {
            if let Ok(relative) = path.strip_prefix(engine) {
                if relative.as_os_str().is_empty() {
                    return "Engine".into();
                }
                return format!("Engine/{}", relative.to_string_lossy().replace('\\', "/"));
            }
        }
        if let Ok(relative) = path.strip_prefix(&self.root) {
            if !relative.as_os_str().is_empty() {
                return relative.to_string_lossy().replace('\\', "/");
            }
        }
        crate::project_path_display(path)
    }
}

pub(super) fn definitions(protocol: super::ChatProtocol) -> Value {
    use super::ChatProtocol;
    let directory = json!({"type":"string", "description":"相对路径或本机任意绝对路径，省略或用 . 表示当前项目根目录（无项目时为默认基准目录）"});
    let tools = vec![
        (
            LIST,
            "列出目录下的文件和子目录，可传任意本机绝对路径（不限当前项目目录）。",
            json!({"directory":directory, "offset":{"type":"integer","minimum":0}}),
            json!([]),
        ),
        (
            SEARCH,
            "按字面关键词搜索目录内文件名或文本内容，忽略大小写，返回路径和行号。directory 支持任意本机绝对路径。默认跳过 node_modules/target 等生成目录，可传 include_generated=true 包含。",
            json!({"directory":directory, "query":{"type":"string"}, "mode":{"type":"string","enum":["filename","content","both"],"description":"按文件名、文本内容或两者搜索，默认两者都搜"}, "include_generated":{"type":"boolean","description":"是否包含 node_modules/target 等生成目录，默认 false"}}),
            json!(["query"]),
        ),
        (
            READ,
            "按行读取本机文件文本，带行号。支持相对路径和任意绝对路径（如 D:/...、C:/...），不限项目目录。",
            json!({"path":{"type":"string"}, "start_line":{"type":"integer","minimum":1}, "end_line":{"type":"integer","minimum":1}}),
            json!(["path"]),
        ),
        (
            vcs::HISTORY,
            "只读查询 Git / Perforce 版本历史：status 工作区状态、log 提交或文件修订历史、show 提交/CL详情、diff 版本对比、blame 逐行修改来源、file 历史版本文件内容。path 可传任意本地仓库或文件绝对路径。全部只读，不修改文件或仓库。",
            vcs::properties(),
            json!(["operation"]),
        ),
    ];
    let all_tools: Vec<_> = tools.into_iter().chain(web::tool_specs()).collect();
    let declarations: Vec<_> = all_tools.into_iter().map(|(name, description, properties, required)| {
        let schema = json!({"type":"object", "properties":properties, "required":required, "additionalProperties":false});
        match protocol {
            ChatProtocol::Anthropic => json!({"name":name,"description":description,"input_schema":schema}),
            ChatProtocol::OpenAi => json!({"type":"function","function":{"name":name,"description":description,"parameters":schema}}),
            ChatProtocol::Gemini => json!({"name":name,"description":description,"parametersJsonSchema":schema}),
        }
    }).collect();
    if protocol == ChatProtocol::Gemini {
        json!([{"functionDeclarations":declarations}])
    } else {
        Value::Array(declarations)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ListArgs {
    directory: Option<String>,
    offset: Option<usize>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SearchArgs {
    directory: Option<String>,
    query: String,
    #[serde(default)]
    mode: SearchMode,
    #[serde(default)]
    include_generated: bool,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "lowercase")]
enum SearchMode {
    Filename,
    Content,
    #[default]
    Both,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReadArgs {
    path: String,
    start_line: Option<usize>,
    end_line: Option<usize>,
}

pub(super) fn run(project: &Project, name: &str, args: Value) -> Result<Value, String> {
    fn parse<T: serde::de::DeserializeOwned>(args: Value) -> Result<T, String> {
        serde_json::from_value(args).map_err(|_| "工具参数无效".into())
    }
    match name {
        LIST => list(project, parse(args)?),
        SEARCH => search(project, parse(args)?),
        READ => read(project, parse(args)?),
        vcs::HISTORY => vcs::run(project, args),
        _ => Err(format!("随手聊不支持工具 {name}（仅开放读取与联网查询，禁止任何修改）")),
    }
}

fn generated_directory(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "node_modules"
            | "target"
            | "binaries"
            | "deriveddatacache"
            | "intermediate"
            | "saved"
            | "library"
            | ".godot"
    )
}

fn open_file(path: &Path) -> Option<File> {
    let file = OpenOptions::new().read(true).open(path).ok()?;
    if !file.metadata().ok()?.is_file() {
        return None;
    }
    Some(file)
}

fn text_sample(path: &Path, limit: usize) -> Option<(Option<String>, bool, usize)> {
    let mut bytes = Vec::new();
    open_file(path)?
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    let truncated = bytes.len() > limit;
    bytes.truncate(limit);
    let size = bytes.len();
    let text = (crate::has_utf16_bom(&bytes) || !crate::probably_binary(&bytes))
        .then(|| crate::decode_preview_text(bytes))
        .flatten();
    Some((text, truncated, size))
}

fn entries(path: &Path) -> Result<Vec<(PathBuf, bool)>, String> {
    Ok(fs::read_dir(path)
        .map_err(|_| "目录不存在或不可读")?
        .filter_map(|entry| {
            let entry = entry.ok()?;
            let metadata = fs::metadata(entry.path()).ok()?;
            (metadata.is_dir() || metadata.is_file()).then(|| (entry.path(), metadata.is_dir()))
        })
        .collect())
}

fn list(project: &Project, args: ListArgs) -> Result<Value, String> {
    let dir = project.resolve(args.directory.as_deref().unwrap_or("."))?;
    if !dir.is_dir() {
        return Err("目标路径不是目录".into());
    }
    let offset = args.offset.unwrap_or(0);
    let engine = (dir == project.root && project.has_linked_engine()).then(|| ("Engine".into(), true));
    let files = entries(&dir)?.into_iter().map(|(path, directory)| (project.display_marker(&path), directory));
    let mut items: Vec<_> = engine.into_iter().chain(files).take(25001).collect();
    let capped = items.len() > 25000;
    items.truncate(25000);
    items.sort_unstable();
    let page: Vec<_> = items.iter().skip(offset).take(100).map(|(path, directory)| {
        json!({"path":path, "directory":directory})
    }).collect();
    let next = offset.saturating_add(page.len());
    Ok(
        json!({"entries":page, "next_offset":(next < items.len()).then_some(next), "scan_truncated":capped}),
    )
}

fn read(project: &Project, args: ReadArgs) -> Result<Value, String> {
    let path = project.resolve(&args.path)?;
    let start = args.start_line.unwrap_or(1);
    let end = args.end_line.unwrap_or(start.saturating_add(199));
    if start == 0 || end < start {
        return Err("行号范围无效".into());
    }
    let (Some(text), capped, _) = text_sample(&path, MAX_FILE_BYTES).ok_or("文件不存在或不可读")?
    else {
        return Err("文件不是可读取的文本".into());
    };
    let lines = text.lines().enumerate().skip(start - 1);
    let mut output = String::new();
    let mut next = None;
    let mut clipped_line = false;
    for (index, line) in lines {
        let number = index + 1;
        if number > end || number - start >= 200 || output.len() + 40 >= 12000 {
            next = Some(number);
            break;
        }
        let max = 12000 - output.len() - 40;
        clipped_line |= line.len() > max;
        output.push_str(&format!("{number}: {}\n", clip(line, max)));
    }
    Ok(
        json!({"path":project.display_marker(&path), "text":output,
        "next_line":next, "file_prefix_only":capped, "line_clipped":clipped_line}),
    )
}

fn clip(text: &str, max: usize) -> &str {
    let mut end = text.len().min(max);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

fn probably_binary_extension(name: &str) -> bool {
    let Some((_, ext)) = name.rsplit_once('.') else {
        return false;
    };
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "uasset"
            | "umap"
            | "ubulk"
            | "uptnl"
            | "uexp"
            | "pak"
            | "utoc"
            | "ucas"
            | "png"
            | "jpg"
            | "jpeg"
            | "gif"
            | "bmp"
            | "webp"
            | "ico"
            | "tga"
            | "dds"
            | "exr"
            | "hdr"
            | "psd"
            | "fbx"
            | "obj"
            | "glb"
            | "gltf"
            | "wav"
            | "ogg"
            | "mp3"
            | "flac"
            | "mp4"
            | "mov"
            | "avi"
            | "webm"
            | "dll"
            | "exe"
            | "pdb"
            | "lib"
            | "so"
            | "dylib"
            | "a"
            | "o"
            | "zip"
            | "7z"
            | "rar"
            | "tar"
            | "gz"
            | "ttf"
            | "otf"
            | "woff"
            | "woff2"
            | "pdf"
            | "pyc"
            | "class"
            | "jar"
            | "wasm"
    )
}

fn contains_ignore_case(haystack: &str, needle_lower: &str, ascii_needle: bool) -> bool {
    if !ascii_needle {
        return haystack.to_lowercase().contains(needle_lower);
    }
    let hay = haystack.as_bytes();
    let needle = needle_lower.as_bytes();
    if needle.is_empty() {
        return true;
    }
    if hay.len() < needle.len() {
        return false;
    }
    hay.windows(needle.len())
        .any(|window| window.iter().zip(needle).all(|(a, b)| a.to_ascii_lowercase() == *b))
}

fn search(project: &Project, args: SearchArgs) -> Result<Value, String> {
    let query = args.query.trim().to_lowercase();
    if query.is_empty() || query.len() > 256 {
        return Err("请输入 1 到 256 字节的搜索词".into());
    }
    let ascii_query = query.is_ascii();
    let dir = project.resolve(args.directory.as_deref().unwrap_or("."))?;
    if !dir.is_dir() {
        return Err("搜索目标不是目录".into());
    }
    let mut folders = VecDeque::new();
    if dir == project.root {
        if let Some(engine) = project.engine.as_deref() {
            folders.push_back(engine.to_path_buf());
        }
    }
    folders.push_front(dir);
    let mut seen_dirs = HashSet::new();
    let mut hits = Vec::new();
    let mut visited = 0;
    let mut remaining = 32 * 1024 * 1024;
    let mut truncated = false;
    'search: while let Some(folder) = folders.pop_front() {
        let Ok(canonical) = fs::canonicalize(&folder) else { continue };
        if !seen_dirs.insert(canonical.clone()) {
            continue;
        }
        let Ok(dir_entries) = entries(&canonical) else { continue };
        for (path, directory) in dir_entries {
            visited += 1;
            if visited > 25000 || remaining == 0 || hits.len() >= 40 {
                truncated = true;
                break 'search;
            }
            let name = path.file_name().unwrap_or_default().to_string_lossy();
            if directory {
                if args.include_generated || !generated_directory(&name) {
                    folders.push_back(path);
                }
                continue;
            }
            let marker = project.display_marker(&path);
            if !matches!(args.mode, SearchMode::Content)
                && contains_ignore_case(&name, &query, ascii_query)
            {
                hits.push(json!({"path":marker}));
            }
            if matches!(args.mode, SearchMode::Filename)
                || name.ends_with(['.', ' '])
                || probably_binary_extension(&name)
            {
                continue;
            }
            let Some((text, capped, size)) = text_sample(&path, remaining.min(256 * 1024))
            else {
                continue;
            };
            remaining -= size;
            let Some(text) = text else { continue };
            truncated |= capped;
            for (index, line) in text.lines().enumerate() {
                if hits.len() >= 40 {
                    truncated = true;
                    break 'search;
                }
                if contains_ignore_case(line, &query, ascii_query) {
                    hits.push(json!({"path":marker, "line":index + 1, "text":clip(line, 240)}));
                }
            }
        }
    }
    Ok(json!({"matches":hits, "truncated":truncated}))
}
