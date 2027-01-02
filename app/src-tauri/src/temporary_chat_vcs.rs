use serde::Deserialize;
use serde_json::{json, Value};
use std::path::Path;
use std::time::Duration;

use super::Project;

pub(super) const HISTORY: &str = "query_project_history";
const PAGE_TEXT_BYTES: usize = 7_500;
const MAX_PAGE_LINES: usize = 200;
const PROBE_TIMEOUT: Duration = Duration::from_secs(6);
const GIT_TIMEOUT: Duration = Duration::from_secs(25);
const P4_TIMEOUT: Duration = Duration::from_secs(25);

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct HistoryArgs {
    operation: String,
    path: Option<String>,
    revision: Option<String>,
    from_revision: Option<String>,
    to_revision: Option<String>,
    limit: Option<usize>,
    start_line: Option<usize>,
    end_line: Option<usize>,
}

pub(super) fn properties() -> Value {
    json!({
        "operation": {
            "type": "string",
            "enum": ["status", "log", "show", "diff", "blame", "file"],
            "description": "查询类型：status=工作区未提交状态与分支/P4已打开文件；log=提交历史或文件修订记录；show=单次提交/CL详情与改动；diff=版本差异对比；blame=逐行追溯最后修改它的提交/CL和作者；file=读取指定历史版本的文件文本"
        },
        "path": {
            "type": "string",
            "description": "相对路径或任意本机绝对路径（不限当前项目目录），支持文件或目录。blame 和 file 必填；status/log/diff 省略时查整个项目目录；P4 的 show 不支持 path 过滤"
        },
        "revision": {
            "type": "string",
            "description": "Git 提交号/分支/tag/引用（如 HEAD~3）。show 和 file 必填；blame 可选（指定追溯到哪个版本为止）；P4 填数字版本号（如 3，指文件第几版）或 #版本号 / @变更单号，P4 show 只接受纯数字 CL 号"
        },
        "from_revision": {
            "type": "string",
            "description": "diff 起始版本：Git 引用（如 HEAD、HEAD~5、v1.0），P4 填 #版本号 或 @变更单号。省略时 Git 默认与 HEAD 比（含已暂存+未暂存），P4 默认与本地 have 版本比"
        },
        "to_revision": {
            "type": "string",
            "description": "diff 目标版本：需与 from_revision 一起提供，比较 from_revision 到 to_revision 两个版本的差异（Git 提交间比较 / P4 diff2）"
        },
        "limit": {
            "type": "integer", "minimum": 1, "maximum": 50,
            "description": "仅 log 使用：最多返回多少条提交/变更记录，默认 20，上限 50"
        },
        "start_line": {
            "type": "integer", "minimum": 1,
            "description": "file / blame 使用的起始行号（1 起，默认 1）"
        },
        "end_line": {
            "type": "integer", "minimum": 1,
            "description": "file / blame 使用的结束行号（含，单次最多返回约 200 行或 7.5KB）"
        }
    })
}

fn opt_text(value: &Option<String>) -> Option<&str> {
    value.as_deref().map(str::trim).filter(|s| !s.is_empty())
}

fn clip_end(text: &str, max: usize) -> usize {
    let mut end = text.len().min(max);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    end
}

fn clip(text: &str, max: usize) -> &str {
    &text[..clip_end(text, max)]
}

fn fit_output(value: &mut Value) {
    const MAX_WIRE: usize = 22_500;
    if value.to_string().len() <= MAX_WIRE {
        return;
    }
    let mut text = value["text"].as_str().unwrap_or("").to_owned();
    while !text.is_empty() && value.to_string().len() > MAX_WIRE {
        let next = clip_end(&text, text.len() * 3 / 4);
        text.truncate(next);
        value["text"] = json!(text);
        value["truncated"] = json!(true);
    }
    if value["truncated"] == true {
        value["note"] = json!("输出过长已截断，请把 path 缩小到具体文件、降低 limit 或分段查询");
    }
}

fn binary_like(text: &str) -> bool {
    text.as_bytes()[..text.len().min(8192)].contains(&0)
}

fn run_git_raw(cwd: &Path, sub: &[String], timeout: Duration) -> Result<(bool, String, String), String> {
    let mut full: Vec<String> = [
        "--no-pager",
        "--no-optional-locks",
        "-c",
        "core.quotepath=false",
        "-c",
        "core.fsmonitor=false",
        "-c",
        "i18n.logOutputEncoding=utf-8",
    ]
    .into_iter()
    .map(str::to_string)
    .collect();
    full.extend(sub.iter().cloned());
    let output = crate::run_workspace_status_command_owned_with_timeout(cwd, "git", &full, timeout)
        .map_err(|e| format!("无法启动 git：{e}"))?;
    let err = if output.timed_out { "git 查询超时".into() } else { output.stderr };
    Ok((output.success && !output.timed_out, output.stdout, err))
}

fn run_p4_raw(cwd: &Path, sub: &[String]) -> Result<(bool, String, String), String> {
    let output = crate::run_workspace_status_command_owned_with_timeout(cwd, "p4", sub, P4_TIMEOUT)
        .map_err(|e| format!("无法启动 p4：{e}"))?;
    let err = if output.timed_out { "p4 查询超时".into() } else { output.stderr };
    Ok((output.success && !output.timed_out, output.stdout, err))
}

fn collect_text(vcs: &str, result: (bool, String, String)) -> Result<String, String> {
    let (success, stdout, stderr) = result;
    if stderr == "git 查询超时" || stderr == "p4 查询超时" {
        return Err("版本查询超时，请缩小 path、limit 或行号范围后重试".into());
    }
    let err_trim = stderr.trim();
    if !stdout.trim().is_empty() {
        return Ok(stdout);
    }
    let lower = err_trim.to_ascii_lowercase();
    if vcs == "p4" && (lower.contains("file(s) not opened") || lower.contains("not opened on this client")) {
        // P4 在没有已打开文件差异时也返回退出码 0，说明只写在 stderr。
        return Ok(format!("{err_trim}\n（没有已打开编辑的差异；如需对比未打开文件，请指定具体文件 path 或 from_revision）"));
    }
    if success && err_trim.is_empty() {
        return Ok(String::new());
    }
    let detail = if err_trim.is_empty() { "命令返回失败".to_string() } else { clip(err_trim, 600).to_string() };
    Err(format!("{vcs} 只读查询失败：{detail}"))
}

fn git_rev(raw: Option<&str>, field: &str, forbid_colon: bool) -> Result<String, String> {
    let Some(rev) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Err(format!("缺少必填参数 {field}"));
    };
    if rev.len() > 200
        || rev.starts_with('-')
        || rev.starts_with(':')
        || rev.chars().any(|c| c.is_whitespace() || c.is_control())
        || (forbid_colon && rev.contains(':'))
    {
        return Err(format!("{field} 版本参数无效或包含不允许的字符"));
    }
    Ok(rev.to_string())
}

fn p4_rev_suffix(raw: Option<&str>) -> Result<String, String> {
    let Some(rev) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Err("缺少必填参数 revision（P4 填数字版本号如 3、#版本号 或 @变更单号）".into());
    };
    let token_ok = |s: &str| !s.is_empty() && !s.starts_with('-') && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.' || c == '-');
    if let Some(rest) = rev.strip_prefix('#') {
        return if token_ok(rest) { Ok(format!("#{rest}")) } else { Err("P4 #版本号格式无效".into()) };
    }
    if let Some(rest) = rev.strip_prefix('@') {
        return if token_ok(rest) { Ok(format!("@{rest}")) } else { Err("P4 @变更单号格式无效".into()) };
    }
    if rev.len() <= 20 && rev.bytes().all(|b| b.is_ascii_digit()) {
        return Ok(format!("#{rev}"));
    }
    Err("P4 版本参数请填数字版本号（如 3）或 #版本号 / @变更单号（如 @12345）".into())
}

fn p4_changelist(raw: Option<&str>) -> Result<String, String> {
    let Some(cl) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Err("P4 show 需要 revision 指定纯数字变更单号（CL 号）".into());
    };
    if cl.len() > 20 || !cl.bytes().all(|b| b.is_ascii_digit()) {
        return Err("P4 show 的 revision 必须是纯数字变更单号（CL 号）".into());
    }
    Ok(cl.to_string())
}

fn p4_spec(resolved: &Path, recursive_dir: bool) -> String {
    let base = crate::project_path_display(resolved).replace('\\', "/");
    if recursive_dir && resolved.is_dir() {
        format!("{}/...", base.trim_end_matches('/'))
    } else {
        base
    }
}

fn git_pathspec(resolved: &Path, has_path: bool) -> Option<String> {
    if !has_path {
        return Some(".".into());
    }
    Some(crate::project_path_display(resolved).replace('\\', "/"))
}

fn push_git_tail(args: &mut Vec<String>, pathspec: Option<&str>) {
    if let Some(spec) = pathspec {
        args.push("--".into());
        args.push(spec.to_string());
    }
}

fn paged_lines(meta: Value, text: &str, first_line_of_text: usize, start: usize, end_limit: usize, numbered: bool) -> Value {
    let mut output = String::new();
    let mut next = None;
    let mut count = 0usize;
    for (index, line) in text.lines().enumerate() {
        let number = first_line_of_text + index;
        if number < start {
            continue;
        }
        if number > end_limit || count >= MAX_PAGE_LINES || output.len() + 32 >= PAGE_TEXT_BYTES {
            next = Some(number);
            break;
        }
        if numbered {
            output.push_str(&format!("{number}: "));
        }
        let max = PAGE_TEXT_BYTES.saturating_sub(output.len() + 8);
        output.push_str(clip(line, max));
        output.push('\n');
        count += 1;
    }
    let mut value = meta;
    value["text"] = json!(output);
    value["next_line"] = json!(next);
    value["truncated"] = json!(next.is_some());
    value
}

fn text_result(vcs: &str, op: &str, text: String, note: Option<&str>) -> Value {
    let empty = text.trim().is_empty();
    let mut value = json!({
        "vcs": vcs,
        "operation": op,
        "text": text,
        "truncated": false,
    });
    if empty {
        value["note"] = json!("查询结果为空（工作区干净、没有差异或范围内无历史记录）");
    } else if let Some(note) = note {
        value["note"] = json!(note);
    }
    value
}

fn start_default(args: &HistoryArgs) -> usize {
    args.start_line.unwrap_or(1)
}

fn end_default(args: &HistoryArgs) -> usize {
    args.end_line.unwrap_or(usize::MAX)
}

pub(super) fn run(project: &Project, args: Value) -> Result<Value, String> {
    let args: HistoryArgs = serde_json::from_value(args)
        .map_err(|_| "query_project_history 参数无效，请按工具 schema 填写 operation 等字段".to_string())?;
    let op = args.operation.as_str();
    if !matches!(op, "status" | "log" | "show" | "diff" | "blame" | "file") {
        return Err("operation 仅支持 status / log / show / diff / blame / file（全部为只读查询）".into());
    }
    if matches!(op, "blame" | "file") && opt_text(&args.path).is_none() {
        return Err(format!("{op} 操作必须提供 path（具体文件路径）"));
    }
    let limit = args.limit.unwrap_or(20).clamp(1, 50);
    let start_line = start_default(&args);
    if start_line == 0 {
        return Err("start_line 必须从 1 开始".into());
    }
    if let Some(end) = args.end_line {
        if end < start_line {
            return Err("end_line 不能小于 start_line".into());
        }
    }

    let has_path = opt_text(&args.path).is_some();
    let resolved = project.resolve(opt_text(&args.path).unwrap_or("."))?;
    let root = if resolved.is_dir() {
        resolved.clone()
    } else {
        resolved.parent().map(Path::to_path_buf).unwrap_or_else(|| resolved.clone())
    };

    if is_git_repo(&root) {
        let mut out = run_git_op(project, op, &root, &resolved, has_path, &args, limit)?;
        fit_output(&mut out);
        Ok(out)
    } else if let Some(info) = p4_client_info(&root) {
        let mut out = run_p4_op(project, op, &root, &resolved, has_path, &args, limit, &info)?;
        fit_output(&mut out);
        Ok(out)
    } else {
        Err("当前项目目录不在可用的 Git 仓库或 Perforce（P4）工作区内，无法查询版本历史".into())
    }
}

fn is_git_repo(cwd: &Path) -> bool {
    let sub = vec!["rev-parse".to_string(), "--is-inside-work-tree".to_string()];
    matches!(run_git_raw(cwd, &sub, PROBE_TIMEOUT), Ok((true, out, _)) if out.trim() == "true")
}

fn p4_client_info(cwd: &Path) -> Option<String> {
    let sub = vec!["info".to_string()];
    match run_p4_raw(cwd, &sub) {
        Ok((true, out, _)) if out.contains("Client name:") || out.contains("Server address:") => Some(out),
        _ => None,
    }
}

fn p4_workspace_summary(info: &str) -> String {
    info.lines()
        .filter(|line| {
            ["Client name:", "User name:", "Client root:", "Server address:"]
                .iter()
                .any(|prefix| line.starts_with(prefix))
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn run_git_op(project: &Project, op: &str, root: &Path, resolved: &Path, has_path: bool, args: &HistoryArgs, limit: usize) -> Result<Value, String> {
    let pathspec = git_pathspec(resolved, has_path);
    match op {
        "status" => {
            let mut sub: Vec<String> = ["status", "--short", "--branch", "--untracked-files=normal"]
                .into_iter().map(str::to_string).collect();
            push_git_tail(&mut sub, pathspec.as_deref());
            let text = collect_text("git", run_git_raw(root, &sub, GIT_TIMEOUT)?)?;
            Ok(text_result("git", op, text, None))
        }
        "log" => {
            if args.from_revision.is_some() || args.to_revision.is_some() {
                return Err("log 请用 revision 指定起点或区间（如 HEAD~20 或 A..B），不使用 from_revision/to_revision".into());
            }
            let mut sub: Vec<String> = [
                "log", "--no-color", "--date=format:%Y-%m-%d %H:%M",
                "--pretty=format:%h | %ad | %an | %s", "-n",
            ].into_iter().map(str::to_string).collect();
            sub.push(limit.to_string());
            if opt_text(&args.revision).is_some() {
                sub.push(git_rev(opt_text(&args.revision), "revision", false)?);
            }
            push_git_tail(&mut sub, pathspec.as_deref());
            let text = collect_text("git", run_git_raw(root, &sub, GIT_TIMEOUT)?)?;
            Ok(text_result("git", op, text, None))
        }
        "show" => {
            let rev = git_rev(opt_text(&args.revision), "revision", false)?;
            let mut sub: Vec<String> = [
                "show", "--no-color", "--no-ext-diff", "--no-textconv", "--first-parent", "-m",
                "--format=fuller", "--date=format:%Y-%m-%d %H:%M",
            ].into_iter().map(str::to_string).collect();
            sub.push(rev);
            push_git_tail(&mut sub, pathspec.as_deref());
            let text = collect_text("git", run_git_raw(root, &sub, GIT_TIMEOUT)?)?;
            Ok(text_result("git", op, text, None))
        }
        "diff" => {
            let from = opt_text(&args.from_revision);
            let to = opt_text(&args.to_revision);
            if to.is_some() && from.is_none() {
                return Err("指定 to_revision 时必须同时指定 from_revision".into());
            }
            if let (Some(f), Some(t)) = (from, to) {
                let mut sub: Vec<String> = ["diff", "--no-color", "--no-ext-diff", "--no-textconv"]
                    .into_iter().map(str::to_string).collect();
                sub.push(git_rev(Some(f), "from_revision", false)?);
                sub.push(git_rev(Some(t), "to_revision", false)?);
                push_git_tail(&mut sub, pathspec.as_deref());
                let text = collect_text("git", run_git_raw(root, &sub, GIT_TIMEOUT)?)?;
                return Ok(text_result("git", op, text, Some(&format!("{f} 与 {t} 的差异"))));
            }
            if let Some(f) = from {
                let mut sub: Vec<String> = ["diff", "--no-color", "--no-ext-diff", "--no-textconv"]
                    .into_iter().map(str::to_string).collect();
                sub.push(git_rev(Some(f), "from_revision", false)?);
                push_git_tail(&mut sub, pathspec.as_deref());
                let text = collect_text("git", run_git_raw(root, &sub, GIT_TIMEOUT)?)?;
                return Ok(text_result("git", op, text, Some(&format!("{f} 与当前工作区的差异"))));
            }
            let mut head_sub: Vec<String> = ["diff", "--no-color", "--no-ext-diff", "--no-textconv", "HEAD"]
                .into_iter().map(str::to_string).collect();
            push_git_tail(&mut head_sub, pathspec.as_deref());
            if let Ok(text) = collect_text("git", run_git_raw(root, &head_sub, GIT_TIMEOUT)?) {
                return Ok(text_result("git", op, text, Some("HEAD 与当前工作区的差异（含已暂存和未暂存）")));
            }
            // 仓库还没有任何提交（unborn HEAD）时退回工作区与索引对比。
            let mut sub: Vec<String> = ["diff", "--no-color", "--no-ext-diff", "--no-textconv"]
                .into_iter().map(str::to_string).collect();
            push_git_tail(&mut sub, pathspec.as_deref());
            let text = collect_text("git", run_git_raw(root, &sub, GIT_TIMEOUT)?)?;
            Ok(text_result("git", op, text, Some("仓库尚无提交，仅显示未暂存改动")))
        }
        "blame" => {
            if resolved.is_dir() {
                return Err("blame 的 path 必须是具体文件".into());
            }
            let start = start_default(args);
            let git_end = args.end_line.map_or(start.saturating_add(499), |e| e.saturating_add(1)).min(start.saturating_add(9999));
            let mut sub: Vec<String> = vec!["blame".into(), "--date=short".into()];
            if opt_text(&args.revision).is_some() {
                sub.push(git_rev(opt_text(&args.revision), "revision", false)?);
            }
            sub.push("-L".into());
            sub.push(format!("{start},{git_end}"));
            push_git_tail(&mut sub, pathspec.as_deref());
            let text = collect_text("git", run_git_raw(root, &sub, GIT_TIMEOUT)?)?;
            Ok(paged_lines(
                json!({"vcs":"git", "operation":"blame", "path":project.display_marker(resolved)}),
                &text, start, start, end_default(args), false,
            ))
        }
        "file" => {
            let rev = git_rev(opt_text(&args.revision), "revision", true)?;
            let dir = if resolved.is_dir() {
                resolved.to_path_buf()
            } else {
                resolved.parent().unwrap_or(root).to_path_buf()
            };
            let prefix_sub = vec!["rev-parse".to_string(), "--show-prefix".to_string()];
            let prefix_out = collect_text("git", run_git_raw(&dir, &prefix_sub, PROBE_TIMEOUT)?)?;
            let mut prefix = prefix_out.trim().replace('\\', "/");
            if !prefix.is_empty() && !prefix.ends_with('/') {
                prefix.push('/');
            }
            let repo_rel = if resolved.is_dir() {
                prefix.trim_end_matches('/').to_string()
            } else {
                let name = resolved.file_name().unwrap_or_default().to_string_lossy().replace('\\', "/");
                format!("{prefix}{name}")
            };
            let sub = vec!["show".to_string(), "--no-color".to_string(), format!("{rev}:{repo_rel}")];
            let text = collect_text("git", run_git_raw(root, &sub, GIT_TIMEOUT)?)?;
            if binary_like(&text) {
                return Err("该历史版本文件是二进制内容，不支持作为文本读取".into());
            }
            Ok(paged_lines(
                json!({"vcs":"git", "operation":"file", "path":project.display_marker(resolved), "revision":rev}),
                &text, 1, start_default(args), end_default(args), true,
            ))
        }
        _ => Err("不支持的版本查询操作".into()),
    }
}

fn run_p4_op(project: &Project, op: &str, root: &Path, resolved: &Path, has_path: bool, args: &HistoryArgs, limit: usize, info: &str) -> Result<Value, String> {
    match op {
        "status" => {
            let mut sub = vec!["opened".to_string()];
            if has_path {
                sub.push(p4_spec(resolved, true));
            }
            let text = collect_text("p4", run_p4_raw(root, &sub)?)?;
            let mut value = text_result("p4", op, text, Some("P4 opened 列出已打开文件；未打开但被本地修改的文件请用 diff 查看"));
            let workspace = p4_workspace_summary(info);
            if !workspace.is_empty() {
                value["workspace"] = json!(workspace);
            }
            Ok(value)
        }
        "log" => {
            if args.from_revision.is_some() || args.to_revision.is_some() {
                return Err("P4 log 不使用 from_revision/to_revision；查单文件历史给 path，查版本差异请用 diff".into());
            }
            if has_path && resolved.is_file() {
                let mut spec = p4_spec(resolved, false);
                if opt_text(&args.revision).is_some() {
                    spec.push_str(&p4_rev_suffix(opt_text(&args.revision))?);
                }
                let sub = vec!["filelog".into(), "-l".into(), "-m".into(), limit.to_string(), spec];
                let text = collect_text("p4", run_p4_raw(root, &sub)?)?;
                return Ok(text_result("p4", op, text, Some("p4 filelog：该文件的修订历史")));
            }
            if opt_text(&args.revision).is_some() {
                return Err("P4 按目录/项目查 log 不支持 revision 参数，请对具体文件 path 查询文件修订记录".into());
            }
            let sub = vec![
                "changes".into(), "-l".into(), "-m".into(), limit.to_string(),
                "-s".into(), "submitted".into(), p4_spec(resolved, true),
            ];
            let text = collect_text("p4", run_p4_raw(root, &sub)?)?;
            Ok(text_result("p4", op, text, Some("p4 changes：目录下已提交的变更列表（CL）")))
        }
        "show" => {
            if has_path {
                return Err("P4 show 查看整个变更单，不支持 path 过滤；查单文件版本差异请用 diff 并指定 path、from_revision、to_revision".into());
            }
            let cl = p4_changelist(opt_text(&args.revision))?;
            let sub = vec!["describe".into(), "-du".into(), cl];
            let text = collect_text("p4", run_p4_raw(root, &sub)?)?;
            Ok(text_result("p4", op, text, Some("p4 describe -du 输出含 unified diff，截断时可用 diff 查单文件")))
        }
        "diff" => {
            let from = opt_text(&args.from_revision);
            let to = opt_text(&args.to_revision);
            if to.is_some() && from.is_none() {
                return Err("指定 to_revision 时必须同时指定 from_revision".into());
            }
            let base = p4_spec(resolved, true);
            if let (Some(f), Some(t)) = (from, to) {
                let spec_from = format!("{base}{}", p4_rev_suffix(Some(f))?);
                let spec_to = format!("{base}{}", p4_rev_suffix(Some(t))?);
                let sub = vec!["diff2".into(), "-du".into(), spec_from, spec_to];
                let text = collect_text("p4", run_p4_raw(root, &sub)?)?;
                return Ok(text_result("p4", op, text, Some(&format!("{f} 与 {t} 的 depot 版本差异（p4 diff2）"))));
            }
            if let Some(f) = from {
                let spec = format!("{base}{}", p4_rev_suffix(Some(f))?);
                let sub = vec!["diff".into(), "-du".into(), "-m".into(), "50".into(), spec];
                let text = collect_text("p4", run_p4_raw(root, &sub)?)?;
                return Ok(text_result("p4", op, text, Some(&format!("depot 版本 {f} 与本地工作区的差异（最多 50 个文件）"))));
            }
            let mut sub = vec!["diff".into(), "-du".into(), "-m".into(), "50".into()];
            if resolved.is_file() {
                sub.push("-f".into());
            }
            sub.push(base);
            let text = collect_text("p4", run_p4_raw(root, &sub)?)?;
            Ok(text_result("p4", op, text, Some("本地 have 版本与工作区差异（默认对比已打开文件，单文件含未打开改动，最多 50 个文件）")))
        }
        "blame" => {
            if resolved.is_dir() {
                return Err("blame 的 path 必须是具体文件".into());
            }
            let mut spec = p4_spec(resolved, false);
            if opt_text(&args.revision).is_some() {
                spec.push_str(&p4_rev_suffix(opt_text(&args.revision))?);
            }
            let sub = vec!["annotate".into(), "-c".into(), "-q".into(), spec];
            let text = collect_text("p4", run_p4_raw(root, &sub)?)?;
            Ok(paged_lines(
                json!({"vcs":"p4", "operation":"blame", "path":project.display_marker(resolved), "format":"每行前缀为引入该行的 CL 号"}),
                &text, 1, start_default(args), end_default(args), false,
            ))
        }
        "file" => {
            if resolved.is_dir() {
                return Err("file 的 path 必须是具体文件".into());
            }
            let spec = format!("{}{}", p4_spec(resolved, false), p4_rev_suffix(opt_text(&args.revision))?);
            let sub = vec!["print".into(), "-q".into(), spec];
            let text = collect_text("p4", run_p4_raw(root, &sub)?)?;
            if binary_like(&text) {
                return Err("该历史版本文件是二进制内容，不支持作为文本读取".into());
            }
            Ok(paged_lines(
                json!({"vcs":"p4", "operation":"file", "path":project.display_marker(resolved), "revision":args.revision.as_deref()}),
                &text, 1, start_default(args), end_default(args), true,
            ))
        }
        _ => Err("不支持的版本查询操作".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn p4_revision_parsing_rejects_flags_and_shell_metacharacters() {
        assert_eq!(p4_rev_suffix(Some("3")).unwrap(), "#3");
        assert_eq!(p4_rev_suffix(Some("#12")).unwrap(), "#12");
        assert_eq!(p4_rev_suffix(Some("@4567")).unwrap(), "@4567");
        assert!(p4_rev_suffix(Some("rel-1.2")).is_err());
        for bad in ["--output=x", "-o", "3;del x", "a b", "#-1", "@-1", ""] {
            assert!(p4_rev_suffix(Some(bad)).is_err(), "{bad}");
        }
        assert!(p4_rev_suffix(None).is_err());
        assert_eq!(p4_changelist(Some("987654")).unwrap(), "987654");
        for bad in ["#3", "@123", "-1", "12a", "--force", ""] {
            assert!(p4_changelist(Some(bad)).is_err(), "{bad}");
        }
    }

    #[test]
    fn p4_stderr_only_results_are_not_swallowed_as_clean() {
        let not_opened = collect_text("p4", (true, String::new(), "a.cpp - file(s) not opened on this client.".into())).unwrap();
        assert!(not_opened.contains("file(s) not opened"));
        let missing = collect_text("p4", (true, String::new(), "a.cpp - file(s) not on client.".into()));
        assert!(missing.is_err());
        assert!(collect_text("git", (false, String::new(), "fatal: bad revision 'zzz'".into())).is_err());
        assert_eq!(collect_text("git", (true, String::new(), String::new())).unwrap(), "");
    }

    #[test]
    fn fit_output_keeps_wire_under_tool_budget_with_multibyte_escaping() {
        let raw: String = (0..4000).map(|_| "\"中文\n").collect();
        let mut value = json!({"text": raw, "truncated": false});
        fit_output(&mut value);
        assert_eq!(value["truncated"], true);
        assert!(value["note"].as_str().is_some());
        assert!(value.to_string().len() <= 22_500);
    }
}
