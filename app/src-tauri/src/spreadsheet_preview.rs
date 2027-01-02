use std::collections::{BTreeSet, HashMap};
use std::fs::File;
use std::io::{BufReader, Read};
use std::path::Path;

use calamine::{open_workbook_auto, Data, Dimensions, ExcelDateTime, Reader, SheetType, Sheets};

use crate::{escape_html_text, OfficePreview, OfficePreviewPage};

pub(crate) const DEFAULT_MAX_ROWS: usize = 500;
const MAX_COLS: usize = 120;
const CSV_READ_LIMIT: u64 = 32 * 1024 * 1024;
const CSV_SCAN_RECORD_LIMIT: usize = 200_000;

pub(crate) fn is_spreadsheet_ext(ext: &str) -> bool {
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "xlsx"
            | "xlsm"
            | "xltx"
            | "xltm"
            | "xls"
            | "xlt"
            | "xla"
            | "xlam"
            | "xlsb"
            | "ods"
            | "et"
            | "csv"
            | "tsv"
            | "tab"
    )
}

pub(crate) fn is_delimited_ext(ext: &str) -> bool {
    matches!(ext.to_ascii_lowercase().as_str(), "csv" | "tsv" | "tab")
}

pub(crate) fn preview_spreadsheet(
    path: &Path,
    max_pages: usize,
    page_index: Option<u32>,
    max_rows: usize,
) -> Result<OfficePreview, String> {
    let ext = path
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    let max_rows = max_rows.clamp(1, 2000);
    if is_delimited_ext(&ext) {
        return preview_delimited(path, max_rows);
    }

    let mut workbook = open_workbook_auto(path).map_err(|e| format!("解析电子表格失败：{e}"))?;
    let names: Vec<String> = workbook
        .sheets_metadata()
        .iter()
        .filter(|s| s.typ == SheetType::WorkSheet)
        .map(|s| s.name.clone())
        .collect();
    let page_count = names.len() as u32;

    if let Some(index) = page_index {
        if index == 0 || index as usize > names.len() {
            return Err(format!(
                "工作表序号超出范围：{index}（共 {page_count} 张工作表）"
            ));
        }
        let name = &names[(index - 1) as usize];
        let page = build_sheet_page(&mut workbook, name, index, max_rows, true)?;
        return Ok(OfficePreview {
            kind: "spreadsheet".to_string(),
            page_count,
            pages: vec![page],
            truncated: false,
            page_titles: Some(names),
        });
    }

    let take = max_pages.clamp(1, 200).min(names.len());
    let mut pages = Vec::with_capacity(take);
    for (i, name) in names.iter().take(take).enumerate() {
        pages.push(build_sheet_page(
            &mut workbook,
            name,
            (i + 1) as u32,
            max_rows,
            true,
        )?);
    }
    Ok(OfficePreview {
        kind: "spreadsheet".to_string(),
        page_count,
        truncated: names.len() > pages.len(),
        pages,
        page_titles: Some(names),
    })
}

fn merge_cells_for(workbook: &mut Sheets<BufReader<File>>, name: &str) -> Vec<Dimensions> {
    match workbook {
        Sheets::Xlsx(xlsx) => xlsx
            .worksheet_merge_cells(name)
            .and_then(Result::ok)
            .unwrap_or_default(),
        Sheets::Xls(xls) => xls.worksheet_merge_cells(name).unwrap_or_default(),
        _ => Vec::new(),
    }
}

fn build_sheet_page(
    workbook: &mut Sheets<BufReader<File>>,
    name: &str,
    index: u32,
    max_rows: usize,
    with_formulas: bool,
) -> Result<OfficePreviewPage, String> {
    let range = workbook
        .worksheet_range(name)
        .map_err(|e| format!("读取工作表「{name}」失败：{e}"))?;
    let formula_range = if with_formulas {
        workbook.worksheet_formula(name).ok()
    } else {
        None
    };
    let merges = merge_cells_for(workbook, name);

    let mut values: HashMap<(u32, u32), &Data> = HashMap::new();
    if let Some((start_r, start_c)) = range.start() {
        for (rel_r, rel_c, val) in range.used_cells() {
            if !matches!(val, Data::Empty) {
                values.insert((start_r + rel_r as u32, start_c + rel_c as u32), val);
            }
        }
    }

    let mut formulas: HashMap<(u32, u32), String> = HashMap::new();
    if let Some(fr) = &formula_range {
        if let Some((start_r, start_c)) = fr.start() {
            for (rel_r, rel_c, val) in fr.used_cells() {
                let trimmed = val.trim();
                if !trimmed.is_empty() {
                    let normalized = if let Some(rest) = trimmed.strip_prefix('=') {
                        format!("={rest}")
                    } else {
                        format!("={trimmed}")
                    };
                    formulas.insert((start_r + rel_r as u32, start_c + rel_c as u32), normalized);
                }
            }
        }
    }

    let mut row_set: BTreeSet<u32> = BTreeSet::new();
    let mut min_col = u32::MAX;
    let mut max_col: u32 = 0;
    for (&(r, c), val) in &values {
        if cell_text(val).is_empty() && !formulas.contains_key(&(r, c)) {
            continue;
        }
        row_set.insert(r);
        min_col = min_col.min(c);
        max_col = max_col.max(c);
    }
    for key in formulas.keys() {
        row_set.insert(key.0);
        min_col = min_col.min(key.1);
        max_col = max_col.max(key.1);
    }
    for m in &merges {
        row_set.insert(m.start.0);
        min_col = min_col.min(m.start.1);
        max_col = max_col.max(m.end.1.min(m.start.1.saturating_add(MAX_COLS as u32 - 1)));
    }

    let total_rows = row_set.len() as u32;
    if row_set.is_empty() {
        return Ok(OfficePreviewPage {
            index,
            html: format!(
                "<h2>{}</h2><p class=\"preview-empty\">（空工作表）</p>",
                escape_html_text(name)
            ),
            title: Some(name.to_string()),
            total_rows: Some(0),
            shown_rows: Some(0),
        });
    }

    let col_min = if min_col == u32::MAX { 0 } else { min_col };
    let has_more_cols = max_col > col_min.saturating_add(MAX_COLS as u32 - 1);
    let col_end = max_col.min(col_min.saturating_add(MAX_COLS as u32 - 1));
    let ncols = (col_end - col_min + 1) as usize;

    let all_rows: Vec<u32> = row_set.into_iter().collect();
    let shown_rows = all_rows.len().min(max_rows);
    let rendered_rows = &all_rows[..shown_rows];
    let shown_count = rendered_rows.len() as u32;

    let mut grid: Vec<Vec<GridCell>> = vec![vec![GridCell::default(); ncols]; shown_count as usize];
    for (pr, &abs_r) in rendered_rows.iter().enumerate() {
        for oc in 0..ncols {
            let abs_c = col_min + oc as u32;
            let cell = &mut grid[pr][oc];
            if let Some(val) = values.get(&(abs_r, abs_c)) {
                let (text, class) = format_cell(val);
                cell.text = text;
                cell.class = class;
            }
            if let Some(formula) = formulas.get(&(abs_r, abs_c)) {
                if cell.text.is_empty() {
                    cell.text = formula.clone();
                    cell.class = "formula";
                } else {
                    cell.formula = Some(formula.clone());
                }
            }
        }
    }

    let mut merge_occupied = vec![vec![false; ncols]; shown_count as usize];
    for m in &merges {
        if m.end.0 < m.start.0 || m.end.1 < m.start.1 {
            continue;
        }
        let p0 = rendered_rows.partition_point(|&r| r < m.start.0);
        let p1 = rendered_rows.partition_point(|&r| r <= m.end.0);
        if p0 >= p1 {
            continue;
        }
        let c_start = m.start.1.max(col_min);
        let c_end = m.end.1.min(col_end);
        if c_start > c_end {
            continue;
        }
        let o0 = (c_start - col_min) as usize;
        let o1 = (c_end - col_min) as usize;

        let overlaps = (p0..p1).any(|pr| (o0..=o1).any(|oc| merge_occupied[pr][oc]));
        if overlaps {
            continue;
        }
        for pr in p0..p1 {
            for oc in o0..=o1 {
                merge_occupied[pr][oc] = true;
            }
        }
        if grid[p0][o0].text.is_empty() {
            if let Some(val) = values.get(&(m.start.0, m.start.1)) {
                let (text, class) = format_cell(val);
                grid[p0][o0].text = text;
                grid[p0][o0].class = class;
            }
        }
        grid[p0][o0].rowspan = p1 - p0;
        grid[p0][o0].colspan = o1 - o0 + 1;
        for pr in p0..p1 {
            for oc in o0..=o1 {
                if pr != p0 || oc != o0 {
                    grid[pr][oc].skip = true;
                }
            }
        }
    }

    let mut html = String::new();
    html.push_str("<h2>");
    html.push_str(&escape_html_text(name));
    html.push_str("</h2>\n<table class=\"preview-grid\"><thead><tr><th class=\"preview-row-number preview-corner\"></th>");
    for oc in 0..ncols {
        html.push_str("<th class=\"preview-col-header\" scope=\"col\">");
        html.push_str(&column_letter(col_min + oc as u32));
        html.push_str("</th>");
    }
    html.push_str("</tr></thead><tbody>");

    for (pr, &abs_r) in rendered_rows.iter().enumerate() {
        html.push_str("\n<tr><th class=\"preview-row-number\" scope=\"row\">");
        html.push_str(&(abs_r + 1).to_string());
        html.push_str("</th>");
        for cell in &grid[pr] {
            if cell.skip {
                continue;
            }
            html.push_str("<td");
            if !cell.class.is_empty() {
                html.push_str(" class=\"");
                html.push_str(cell.class);
                html.push('"');
            }
            if let Some(formula) = &cell.formula {
                html.push_str(" title=\"");
                html.push_str(&escape_html_text(formula).replace('"', "&quot;"));
                html.push('"');
            }
            if cell.rowspan > 1 {
                html.push_str(&format!(" rowspan=\"{}\"", cell.rowspan));
            }
            if cell.colspan > 1 {
                html.push_str(&format!(" colspan=\"{}\"", cell.colspan));
            }
            html.push('>');
            html.push_str(&escape_html_text(&cell.text));
            html.push_str("</td>");
        }
        html.push_str("</tr>");
    }
    html.push_str("\n</tbody></table>");

    if has_more_cols || total_rows > shown_count {
        let mut notes = Vec::new();
        if total_rows > shown_count {
            notes.push(format!("仅显示前 {shown_count} 行（非空行共 {total_rows} 行）"));
        }
        if has_more_cols {
            notes.push(format!(
                "列数过多，仅显示到 {} 列",
                column_letter(col_end)
            ));
        }
        html.push_str(&format!(
            "<p class=\"preview-empty\">{}。</p>",
            escape_html_text(&notes.join("；"))
        ));
    }

    Ok(OfficePreviewPage {
        index,
        html,
        title: Some(name.to_string()),
        total_rows: Some(total_rows),
        shown_rows: Some(shown_count),
    })
}

#[derive(Default, Clone)]
struct GridCell {
    text: String,
    class: &'static str,
    formula: Option<String>,
    rowspan: usize,
    colspan: usize,
    skip: bool,
}

fn column_letter(mut col: u32) -> String {
    let mut buf = Vec::new();
    loop {
        buf.push((b'A' + (col % 26) as u8) as char);
        if col < 26 {
            break;
        }
        col = col / 26 - 1;
    }
    buf.iter().rev().collect()
}

fn format_float(v: f64) -> String {
    if v == 0.0 {
        return "0".to_string();
    }
    let abs = v.abs();
    if v.fract() == 0.0 && abs < 1e15 {
        format!("{v:.0}")
    } else if (1e-6..1e15).contains(&abs) {
        let s = format!("{v:.10}");
        let trimmed = s.trim_end_matches('0').trim_end_matches('.');
        trimmed.to_string()
    } else {
        v.to_string()
    }
}

fn format_duration_ms(total_ms: i64) -> String {
    let neg = total_ms < 0;
    let abs_ms = total_ms.unsigned_abs();
    let total_secs = abs_ms / 1000;
    let hours = total_secs / 3600;
    let minutes = (total_secs % 3600) / 60;
    let seconds = total_secs % 60;
    let sign = if neg { "-" } else { "" };
    format!("{sign}{hours:02}:{minutes:02}:{seconds:02}")
}

fn format_iso_duration(value: &str) -> Option<String> {
    let t_pos = value.find('T')?;
    let mut rest = &value[t_pos + 1..];
    let mut seconds: i64 = 0;
    while !rest.is_empty() {
        let idx = rest.find(|c: char| c.is_ascii_alphabetic())?;
        let num: f64 = rest[..idx].parse().ok()?;
        let unit = rest[idx..].chars().next()?;
        match unit {
            'H' => seconds += (num * 3600.0).round() as i64,
            'M' => seconds += (num * 60.0).round() as i64,
            'S' => seconds += num.round() as i64,
            _ => return None,
        }
        rest = &rest[idx + 1..];
    }
    Some(format_duration_ms(seconds * 1000))
}

fn format_datetime(dt: &ExcelDateTime) -> String {
    if dt.is_duration() {
        if let Some(d) = dt.as_duration() {
            return format_duration_ms(d.num_milliseconds());
        }
        return format_duration_ms((dt.as_f64() * 86_400_000.0).round() as i64);
    }
    if let Some(d) = dt.as_datetime() {
        let raw = d.to_string();
        let (date_part, time_part) = raw.split_once(' ').unwrap_or((raw.as_str(), "00:00:00"));
        let time_trimmed = time_part.split('.').next().unwrap_or(time_part);
        if time_trimmed == "00:00:00" {
            return date_part.to_string();
        }
        return format!("{date_part} {time_trimmed}");
    }
    format_float(dt.as_f64())
}

fn format_cell(val: &Data) -> (String, &'static str) {
    match val {
        Data::Int(v) => (v.to_string(), "num"),
        Data::Float(v) => (format_float(*v), "num"),
        Data::String(s) => (s.clone(), ""),
        Data::Bool(b) => (if *b { "TRUE" } else { "FALSE" }.to_string(), "bool"),
        Data::DateTime(dt) => (format_datetime(dt), "date"),
        Data::DateTimeIso(s) => (s.replace('T', " "), "date"),
        Data::DurationIso(s) => (format_iso_duration(s).unwrap_or_else(|| s.clone()), "date"),
        Data::Error(e) => (e.to_string(), "err"),
        Data::Empty => (String::new(), ""),
    }
}

fn cell_text(val: &Data) -> String {
    format_cell(val).0
}

fn decode_csv_bytes(bytes: &[u8]) -> String {
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return String::from_utf8_lossy(&bytes[3..]).into_owned();
    }
    if bytes.starts_with(&[0xFF, 0xFE]) {
        return encoding_rs::UTF_16LE.decode(&bytes[2..]).0.into_owned();
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        return encoding_rs::UTF_16BE.decode(&bytes[2..]).0.into_owned();
    }
    match std::str::from_utf8(bytes) {
        Ok(s) => s.to_string(),
        Err(_) => encoding_rs::GBK.decode(bytes).0.into_owned(),
    }
}

struct ParsedDelimited {
    rows: Vec<(u32, Vec<String>)>,
    non_empty_count: u32,
    scan_capped: bool,
    max_cols: usize,
}

fn parse_delimited_records(
    text: &str,
    delim: u8,
    max_rows: usize,
    scan_record_limit: usize,
) -> ParsedDelimited {
    let bytes = text.as_bytes();
    let mut i = 0usize;
    let mut in_quotes = false;
    let mut field: Vec<u8> = Vec::new();
    let mut row: Vec<String> = Vec::new();
    let mut rows: Vec<(u32, Vec<String>)> = Vec::new();
    let mut record_no: u32 = 0;
    let mut non_empty_count: u32 = 0;
    let mut max_cols: usize = 0;
    let mut records_scanned: usize = 0;
    let mut last_was_record_end = false;

    while i < bytes.len() {
        last_was_record_end = false;
        if in_quotes {
            if bytes[i] == b'"' {
                if i + 1 < bytes.len() && bytes[i + 1] == b'"' {
                    field.push(b'"');
                    i += 2;
                } else {
                    in_quotes = false;
                    i += 1;
                }
            } else {
                field.push(bytes[i]);
                i += 1;
            }
        } else {
            match bytes[i] {
                b'"' if field.is_empty() => {
                    in_quotes = true;
                    i += 1;
                }
                b if b == delim => {
                    row.push(String::from_utf8_lossy(&field).into_owned());
                    field.clear();
                    i += 1;
                }
                b'\r' => {
                    finish_csv_record(
                        &mut row,
                        &mut field,
                        &mut record_no,
                        &mut non_empty_count,
                        &mut max_cols,
                        &mut rows,
                        &mut records_scanned,
                        max_rows,
                    );
                    i += 1;
                    if i < bytes.len() && bytes[i] == b'\n' {
                        i += 1;
                    }
                    last_was_record_end = true;
                }
                b'\n' => {
                    finish_csv_record(
                        &mut row,
                        &mut field,
                        &mut record_no,
                        &mut non_empty_count,
                        &mut max_cols,
                        &mut rows,
                        &mut records_scanned,
                        max_rows,
                    );
                    i += 1;
                    last_was_record_end = true;
                }
                other => {
                    field.push(other);
                    i += 1;
                }
            }
        }
        if records_scanned >= scan_record_limit && !in_quotes {
            break;
        }
    }

    let reached_eof = i >= bytes.len();
    if reached_eof && (!last_was_record_end || !field.is_empty() || !row.is_empty()) {
        finish_csv_record(
            &mut row,
            &mut field,
            &mut record_no,
            &mut non_empty_count,
            &mut max_cols,
            &mut rows,
            &mut records_scanned,
            max_rows,
        );
    }

    let rest_is_blank = if reached_eof {
        true
    } else {
        bytes[i.min(bytes.len())..]
            .iter()
            .all(|b| b.is_ascii_whitespace())
    };

    ParsedDelimited {
        rows,
        non_empty_count,
        scan_capped: records_scanned >= scan_record_limit && !rest_is_blank,
        max_cols,
    }
}

#[allow(clippy::too_many_arguments)]
fn finish_csv_record(
    row: &mut Vec<String>,
    field: &mut Vec<u8>,
    record_no: &mut u32,
    non_empty_count: &mut u32,
    max_cols: &mut usize,
    rows: &mut Vec<(u32, Vec<String>)>,
    records_scanned: &mut usize,
    max_rows: usize,
) {
    row.push(String::from_utf8_lossy(field).into_owned());
    field.clear();
    *record_no = record_no.saturating_add(1);
    *records_scanned += 1;
    let non_blank = row.iter().any(|cell| !cell.trim().is_empty());
    if non_blank {
        *non_empty_count = non_empty_count.saturating_add(1);
        *max_cols = (*max_cols).max(row.len());
        if rows.len() < max_rows {
            rows.push((*record_no, std::mem::take(row)));
        }
    }
    row.clear();
}

fn sniff_delimiter(text: &str, ext: &str) -> u8 {
    if matches!(ext, "tsv" | "tab") {
        return b'\t';
    }
    let mut end = text.len().min(64 * 1024);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    let sample = &text[..end];
    let candidates = [b',', b'\t', b';', b'|'];
    let mut best = b',';
    let mut best_score = 0usize;
    for cand in candidates {
        let parsed = parse_delimited_records(sample, cand, 50, 200);
        let mut counts: HashMap<usize, usize> = HashMap::new();
        for (_, row) in &parsed.rows {
            if row.len() >= 2 {
                *counts.entry(row.len()).or_insert(0) += 1;
            }
        }
        let mut score = 0usize;
        for (cols, count) in counts {
            if count >= 2 || parsed.rows.len() == 1 {
                let s = cols * count * 4 + count;
                score = score.max(s);
            }
        }
        if score > best_score {
            best_score = score;
            best = cand;
        }
    }
    best
}

fn looks_numeric(text: &str) -> bool {
    let t = text.trim();
    if t.is_empty() || t.parse::<f64>().is_err() {
        return false;
    }
    let digits = t.strip_prefix('-').unwrap_or(t);
    if digits.len() > 1 && digits.starts_with('0') && digits.as_bytes()[1].is_ascii_digit() {
        return false;
    }
    true
}

fn preview_delimited(path: &Path, max_rows: usize) -> Result<OfficePreview, String> {
    let file = File::open(path).map_err(|e| format!("打开文件失败：{e}"))?;
    let mut bytes = Vec::new();
    file.take(CSV_READ_LIMIT)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("读取文件失败：{e}"))?;
    let byte_capped = bytes.len() as u64 >= CSV_READ_LIMIT;

    let text = decode_csv_bytes(&bytes);
    let ext = path
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    let delim = sniff_delimiter(&text, &ext);
    let parsed = parse_delimited_records(&text, delim, max_rows, CSV_SCAN_RECORD_LIMIT);

    let title = path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "CSV".to_string());
    let total_rows = parsed.non_empty_count;
    let shown_count = parsed.rows.len() as u32;
    let has_more_cols = parsed.max_cols > MAX_COLS;
    let ncols = parsed.max_cols.min(MAX_COLS).max(1);

    let mut html = String::new();
    html.push_str("<h2>");
    html.push_str(&escape_html_text(&title));
    html.push_str("</h2>\n<table class=\"preview-grid\"><thead><tr><th class=\"preview-row-number preview-corner\"></th>");
    for oc in 0..ncols {
        html.push_str("<th class=\"preview-col-header\" scope=\"col\">");
        html.push_str(&column_letter(oc as u32));
        html.push_str("</th>");
    }
    html.push_str("</tr></thead><tbody>");
    for (record_no, row) in &parsed.rows {
        html.push_str("\n<tr><th class=\"preview-row-number\" scope=\"row\">");
        html.push_str(&record_no.to_string());
        html.push_str("</th>");
        for col in 0..ncols {
            let text = row.get(col).map(String::as_str).unwrap_or("");
            let class = if looks_numeric(text) { "num" } else { "" };
            if class.is_empty() {
                html.push_str("<td>");
            } else {
                html.push_str("<td class=\"");
                html.push_str(class);
                html.push_str("\">");
            }
            html.push_str(&escape_html_text(text));
            html.push_str("</td>");
        }
        html.push_str("</tr>");
    }
    html.push_str("\n</tbody></table>");

    let mut notes = Vec::new();
    if byte_capped {
        notes.push("文件超过 32 MB，仅解析开头部分".to_string());
    }
    if parsed.scan_capped {
        notes.push(format!("记录数超过 {CSV_SCAN_RECORD_LIMIT}，已停止统计后续行"));
    }
    if total_rows > shown_count {
        notes.push(format!(
            "仅显示前 {shown_count} 行（已扫描到 {} 个非空行）",
            total_rows
        ));
    }
    if has_more_cols {
        notes.push(format!("列数过多，仅显示前 {MAX_COLS} 列"));
    }
    if !notes.is_empty() {
        html.push_str(&format!(
            "<p class=\"preview-empty\">{}。</p>",
            escape_html_text(&notes.join("；"))
        ));
    }

    Ok(OfficePreview {
        kind: "spreadsheet".to_string(),
        page_count: 1,
        pages: vec![OfficePreviewPage {
            index: 1,
            html,
            title: Some(title.clone()),
            total_rows: Some(total_rows),
            shown_rows: Some(shown_count),
        }],
        truncated: false,
        page_titles: Some(vec![title]),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::io::Write;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static COUNTER: AtomicUsize = AtomicUsize::new(0);

    fn temp_dir(tag: &str) -> PathBuf {
        let id = COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "ugs-sheet-test-{tag}-{}-{id}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    struct SheetSpec<'a> {
        name: &'a str,
        file: &'a str,
        xml: &'a str,
    }

    fn write_xlsx_fixture(dir: &Path, specs: &[SheetSpec<'_>], shared: Option<&str>) -> PathBuf {
        let path = dir.join("book.xlsx");
        let file = fs::File::create(&path).unwrap();
        let mut zip = zip::ZipWriter::new(file);
        let opts = zip::write::SimpleFileOptions::default();

        let mut content_types = String::from(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">\
             <Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/>\
             <Default Extension=\"xml\" ContentType=\"application/xml\"/>\
             <Override PartName=\"/xl/workbook.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml\"/>\
             <Override PartName=\"/xl/styles.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml\"/>",
        );
        for spec in specs {
            content_types.push_str(&format!(
                "<Override PartName=\"/xl/worksheets/{}\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml\"/>",
                spec.file
            ));
        }
        if shared.is_some() {
            content_types.push_str("<Override PartName=\"/xl/sharedStrings.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml\"/>");
        }
        content_types.push_str("</Types>");
        zip.start_file("[Content_Types].xml", opts).unwrap();
        zip.write_all(content_types.as_bytes()).unwrap();

        zip.start_file("_rels/.rels", opts).unwrap();
        zip.write_all(b"<?xml version=\"1.0\" encoding=\"UTF-8\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"xl/workbook.xml\"/></Relationships>").unwrap();

        let mut sheets_xml = String::new();
        let mut rels_xml = String::from(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">",
        );
        for (i, spec) in specs.iter().enumerate() {
            let rel_id = format!("rId{}", i + 1);
            sheets_xml.push_str(&format!(
                "<sheet name=\"{}\" sheetId=\"{}\" r:id=\"{}\"></sheet>",
                spec.name,
                i + 1,
                rel_id
            ));
            rels_xml.push_str(&format!(
                "<Relationship Id=\"{rel_id}\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet\" Target=\"worksheets/{}\"/>",
                spec.file
            ));
        }
        rels_xml.push_str("<Relationship Id=\"rIdStyles\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles\" Target=\"styles.xml\"/>");
        if shared.is_some() {
            rels_xml.push_str("<Relationship Id=\"rIdShared\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings\" Target=\"sharedStrings.xml\"/>");
        }
        rels_xml.push_str("</Relationships>");

        let workbook_xml = format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?><workbook xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\"><sheets>{sheets_xml}</sheets></workbook>"
        );
        zip.start_file("xl/workbook.xml", opts).unwrap();
        zip.write_all(workbook_xml.as_bytes()).unwrap();
        zip.start_file("xl/_rels/workbook.xml.rels", opts).unwrap();
        zip.write_all(rels_xml.as_bytes()).unwrap();

        zip.start_file("xl/styles.xml", opts).unwrap();
        zip.write_all(b"<?xml version=\"1.0\" encoding=\"UTF-8\"?><styleSheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><fonts count=\"1\"><font/></fonts><fills count=\"1\"><fill/></fills><borders count=\"1\"><border/></borders><cellStyleXfs count=\"1\"><xf/></cellStyleXfs><cellXfs count=\"2\"><xf numFmtId=\"0\"/><xf numFmtId=\"14\" applyNumberFormat=\"1\"/></cellXfs></styleSheet>").unwrap();

        for spec in specs {
            let sheet_xml = format!(
                "<?xml version=\"1.0\" encoding=\"UTF-8\"?><worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\">{}</worksheet>",
                spec.xml
            );
            zip.start_file(format!("xl/worksheets/{}", spec.file), opts)
                .unwrap();
            zip.write_all(sheet_xml.as_bytes()).unwrap();
        }

        if let Some(sst) = shared {
            let sst_xml = format!(
                "<?xml version=\"1.0\" encoding=\"UTF-8\"?><sst xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" count=\"4\" uniqueCount=\"4\">{sst}</sst>"
            );
            zip.start_file("xl/sharedStrings.xml", opts).unwrap();
            zip.write_all(sst_xml.as_bytes()).unwrap();
        }

        zip.finish().unwrap();
        path
    }

    #[test]
    fn spreadsheet_ext_classification() {
        for ext in ["xlsx", "xls", "xlsb", "ods", "xlsm", "xltx", "csv", "tsv", "tab", "et"] {
            assert!(is_spreadsheet_ext(ext), "{ext} should be spreadsheet");
        }
        assert!(!is_spreadsheet_ext("docx"));
        assert!(!is_spreadsheet_ext("pdf"));
        assert!(is_delimited_ext("csv") && is_delimited_ext("tsv") && is_delimited_ext("tab"));
        assert!(!is_delimited_ext("xlsx"));
    }

    #[test]
    fn workbook_uses_declared_order_names_and_lazy_single_sheet() {
        let dir = temp_dir("order");
        let path = write_xlsx_fixture(
            &dir,
            &[
                SheetSpec {
                    name: "设置项定义|SettingDefinition",
                    file: "sheet9.xml",
                    xml: "<sheetData><row r=\"1\"><c r=\"A1\"><v>from9</v></c></row></sheetData>",
                },
                SheetSpec {
                    name: "画质档定义|QualityPreset",
                    file: "sheet2.xml",
                    xml: "<sheetData><row r=\"1\"><c r=\"A1\"><v>from2</v></c></row></sheetData>",
                },
            ],
            None,
        );

        let all = preview_spreadsheet(&path, 50, None, 100).unwrap();
        assert_eq!(all.kind, "spreadsheet");
        assert_eq!(all.page_count, 2);
        assert_eq!(
            all.page_titles.as_ref().unwrap(),
            &vec![
                "设置项定义|SettingDefinition".to_string(),
                "画质档定义|QualityPreset".to_string()
            ]
        );
        assert!(all.pages[0].html.contains("from9"));
        assert!(all.pages[1].html.contains("from2"));

        let single = preview_spreadsheet(&path, 50, Some(2), 100).unwrap();
        assert_eq!(single.pages.len(), 1);
        assert_eq!(single.pages[0].index, 2);
        assert_eq!(single.pages[0].title.as_deref(), Some("画质档定义|QualityPreset"));
        assert!(single.pages[0].html.contains("from2"));
        assert!(!single.pages[0].html.contains("from9"));
        assert_eq!(single.page_count, 2);

        assert!(preview_spreadsheet(&path, 50, Some(0), 100).is_err());
        assert!(preview_spreadsheet(&path, 50, Some(3), 100).is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn workbook_supports_more_than_five_sheets_and_lazy_loads_seventh() {
        let dir = temp_dir("nine");
        let specs_data: Vec<(String, String, String)> = (1..=9)
            .map(|i| {
                (
                    format!("表{i}"),
                    format!("s{i}.xml"),
                    format!("<sheetData><row r=\"1\"><c r=\"A1\" t=\"inlineStr\"><is><t>第{i}张内容</t></is></c></row></sheetData>"),
                )
            })
            .collect();
        let specs: Vec<SheetSpec<'_>> = specs_data
            .iter()
            .map(|(n, f, x)| SheetSpec {
                name: n,
                file: f,
                xml: x,
            })
            .collect();
        let path = write_xlsx_fixture(&dir, &specs, None);

        let first = preview_spreadsheet(&path, 1, Some(1), 500).unwrap();
        assert_eq!(first.page_count, 9);
        assert_eq!(first.page_titles.as_ref().unwrap().len(), 9);
        assert_eq!(first.pages.len(), 1);

        let seventh = preview_spreadsheet(&path, 1, Some(7), 500).unwrap();
        assert!(seventh.pages[0].html.contains("第7张内容"));
        assert!(seventh.pages[0].html.contains("<h2>表7</h2>"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rich_text_sparse_columns_merges_formulas_dates_and_escaping() {
        let dir = temp_dir("grid");
        let path = write_xlsx_fixture(
            &dir,
            &[
                SheetSpec {
                    name: "主表",
                    file: "sheet1.xml",
                    xml: concat!(
                        "<sheetData>",
                        "<row r=\"2\">",
                        "<c r=\"A2\" t=\"s\"><v>0</v></c>",
                        "<c r=\"C2\"><v>12.5</v></c>",
                        "<c r=\"D2\" t=\"b\"><v>1</v></c>",
                        "<c r=\"E2\" s=\"1\"><v>45292</v></c>",
                        "</row>",
                        "<row r=\"3\">",
                        "<c r=\"A3\" t=\"inlineStr\"><is><t>&lt;script&gt;alert(1)&lt;/script&gt;</t></is></c>",
                        "<c r=\"C3\"><f>SUM(C1:C2)</f><v>12.5</v></c>",
                        "<c r=\"D3\"><f>A1*B1</f></c>",
                        "<c r=\"E3\" t=\"e\"><v>#DIV/0!</v></c>",
                        "</row>",
                        "<row r=\"6\"><c r=\"A6\" t=\"s\"><v>1</v></c></row>",
                        "</sheetData>",
                        "<mergeCells count=\"2\">",
                        "<mergeCell ref=\"A6:C6\"/>",
                        "<mergeCell ref=\"B2:B3\"/>",
                        "</mergeCells>"
                    ),
                },
            ],
            Some("<si><r><t>富</t></r><r><t>文本</t></r></si><si><t>合并标题</t></si>"),
        );

        let preview = preview_spreadsheet(&path, 10, Some(1), 500).unwrap();
        let html = &preview.pages[0].html;
        assert_eq!(preview.pages[0].total_rows, Some(3));
        assert_eq!(preview.pages[0].shown_rows, Some(3));

        assert!(html.contains("<th class=\"preview-col-header\" scope=\"col\">A</th>"));
        assert!(html.contains("<th class=\"preview-col-header\" scope=\"col\">B</th>"));
        assert!(html.contains("<th class=\"preview-col-header\" scope=\"col\">C</th>"));
        assert!(html.contains("<th class=\"preview-row-number\" scope=\"row\">2</th>"));
        assert!(html.contains("<th class=\"preview-row-number\" scope=\"row\">6</th>"));
        assert!(!html.contains("scope=\"row\">1</th>"), "空行不应渲染，html={html}");
        assert!(!html.contains("scope=\"row\">4</th>"));

        assert!(html.contains("富文本"), "富文本 runs 应拼接: {html}");
        assert!(html.contains("<td class=\"bool\">TRUE</td>"), "布尔值: {html}");
        assert!(html.contains("<td class=\"date\">2024-01-01</td>"), "日期格式化: {html}");
        assert!(html.contains("title=\"=SUM(C1:C2)\""), "公式 tooltip: {html}");
        assert!(html.contains("<td class=\"formula\">=A1*B1</td>"), "无缓存公式回退: {html}");
        assert!(html.contains("<td class=\"err\">#DIV/0!</td>"), "错误值: {html}");
        assert!(!html.contains("<script>"), "XSS 必须转义");
        assert!(html.contains("&lt;script&gt;alert(1)&lt;/script&gt;"));

        assert!(html.contains("<td rowspan=\"2\"></td>"), "B2:B3 合并 rowspan: {html}");
        assert!(
            html.contains("<td colspan=\"3\">合并标题</td><td></td><td></td></tr>"),
            "A6:C6 合并占 3 列、被覆盖格不重复输出且尾部补齐 2 列: {html}"
        );
        assert!(html.contains("scope=\"row\">3</th>"), "真实第 3 行存在: {html}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn merged_banner_extends_column_window() {
        let dir = temp_dir("merge-banner");
        let path = write_xlsx_fixture(
            &dir,
            &[SheetSpec {
                name: "m",
                file: "sheet1.xml",
                xml: "<sheetData><row r=\"1\"><c r=\"A1\" t=\"inlineStr\"><is><t>横幅</t></is></c></row><row r=\"2\"><c r=\"B2\"><v>7</v></c></row></sheetData><mergeCells count=\"1\"><mergeCell ref=\"A1:D1\"/></mergeCells>",
            }],
            None,
        );
        let preview = preview_spreadsheet(&path, 10, Some(1), 500).unwrap();
        let html = &preview.pages[0].html;
        assert!(html.contains("<td colspan=\"4\">横幅</td></tr>"), "横幅合并撑开列窗口: {html}");
        assert!(html.contains("<th class=\"preview-col-header\" scope=\"col\">D</th>"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn csv_handles_quotes_newlines_encodings_delimiters_and_row_cap() {
        let dir = temp_dir("csv");

        let quoted = dir.join("quoted.csv");
        fs::write(
            &quoted,
            "\u{FEFF}编号,说明,数值\r\n001,\"含,逗号\n和\"\"引号\"\"\",3.1400\r\n002,普通行,10\r\n\r\n",
        )
        .unwrap();
        let p = preview_spreadsheet(&quoted, 50, None, 500).unwrap();
        assert_eq!(p.kind, "spreadsheet");
        assert_eq!(p.page_count, 1);
        let html = &p.pages[0].html;
        assert!(html.contains("001"), "前导零保留: {html}");
        assert!(html.contains("含,逗号\n和\"引号\""), "引号内换行与转义引号: {html}");
        assert!(html.contains("scope=\"row\">1</th>"));
        assert!(html.contains("scope=\"row\">2</th>"));
        assert!(html.contains("scope=\"row\">3</th>"), "空行跳过、行号按记录序号: {html}");
        assert!(html.contains("<td class=\"num\">3.14</td>") || html.contains("<td class=\"num\">3.1400</td>"), "csv 保留原文: {html}");

        let semis = dir.join("semi.csv");
        fs::write(&semis, "a;b;c\n1;2;3\n4;5;6\n").unwrap();
        let p = preview_spreadsheet(&semis, 50, None, 500).unwrap();
        assert!(p.pages[0].html.contains("<th class=\"preview-col-header\" scope=\"col\">C</th>"));

        let tsv = dir.join("tabs.tsv");
        fs::write(&tsv, "a,b\tc\n1,2\t3\n").unwrap();
        let p = preview_spreadsheet(&tsv, 50, None, 500).unwrap();
        assert!(p.pages[0].html.contains("a,b"), "tsv 不按逗号切分: {}", p.pages[0].html);

        let utf16 = dir.join("utf16.csv");
        let mut u16_bytes = vec![0xFF, 0xFE];
        for unit in "名称,值\r\n中文,7\r\n".encode_utf16() {
            u16_bytes.extend_from_slice(&unit.to_le_bytes());
        }
        fs::write(&utf16, &u16_bytes).unwrap();
        let p = preview_spreadsheet(&utf16, 50, None, 500).unwrap();
        assert!(p.pages[0].html.contains("名称") && p.pages[0].html.contains("中文"), "UTF-16LE: {}", p.pages[0].html);

        let gbk = dir.join("gbk.csv");
        let (gbk_bytes, _, _) = encoding_rs::GBK.encode("画质,档位\r\n低,1\r\n高,3\r\n");
        fs::write(&gbk, &gbk_bytes).unwrap();
        let p = preview_spreadsheet(&gbk, 50, None, 500).unwrap();
        assert!(p.pages[0].html.contains("画质") && p.pages[0].html.contains("档位"), "GBK: {}", p.pages[0].html);

        let many = dir.join("many.csv");
        let content = (0..1000).map(|i| format!("row{i},{i}")).collect::<Vec<_>>().join("\n");
        fs::write(&many, content).unwrap();
        let p = preview_spreadsheet(&many, 50, None, 10).unwrap();
        assert_eq!(p.pages[0].shown_rows, Some(10));
        assert_eq!(p.pages[0].total_rows, Some(1000));
        assert!(p.pages[0].html.contains("仅显示前 10 行"));
        assert!(p.pages[0].html.contains(">row9</td>") || p.pages[0].html.contains("row9</td>"));
        assert!(!p.pages[0].html.contains("row10</td>"));

        let xss = dir.join("xss.csv");
        fs::write(&xss, "a,b\n<script>alert(1)</script>,\"<b onclick=\"\"x\"\"></b>\"\n").unwrap();
        let p = preview_spreadsheet(&xss, 50, None, 500).unwrap();
        assert!(!p.pages[0].html.contains("<script>"));
        assert!(!p.pages[0].html.contains("<b "));

        let _ = fs::remove_dir_all(&dir);
    }

    /// Opt-in helper for end-to-end verification with real Excel/ODS/CSV samples
    /// and the live game config workbook. Set `UGS_SHEET_E2E_DIR` and
    /// `UGS_SHEET_E2E_CASES` (JSON array of `{id, path, cwd}`) to run it.
    #[test]
    fn export_e2e_previews_when_requested() {
        let (Ok(out_dir), Ok(cases_path)) = (
            std::env::var("UGS_SHEET_E2E_DIR"),
            std::env::var("UGS_SHEET_E2E_CASES"),
        ) else {
            return;
        };
        let out_path = PathBuf::from(&out_dir);
        fs::create_dir_all(&out_path).unwrap();
        let cache_dir = out_path.join("index-cache");
        std::env::set_var("UGS_PREVIEW_INDEX_CACHE_DIR", &cache_dir);

        let raw = fs::read_to_string(&cases_path).unwrap();
        let cases: serde_json::Value = serde_json::from_str(&raw).unwrap();
        let mut timings = Vec::new();

        for case in cases.as_array().unwrap() {
            let id = case["id"].as_str().unwrap_or("case").to_string();
            let path = case["path"].as_str().unwrap_or("").to_string();
            let cwd = case["cwd"].as_str().map(str::to_string);

            let t0 = std::time::Instant::now();
            let local = crate::preview_local_file_blocking(path.clone(), cwd.clone());
            let local_ms = t0.elapsed().as_millis();
            let local_json = match &local {
                Ok(p) => serde_json::to_value(p).unwrap(),
                Err(e) => serde_json::json!({ "error": e }),
            };
            fs::write(
                out_path.join(format!("{id}.local.json")),
                serde_json::to_string_pretty(&local_json).unwrap(),
            )
            .unwrap();

            let resolved_source = local
                .as_ref()
                .ok()
                .and_then(|p| p.stream_path.clone().or_else(|| Some(p.path.clone())))
                .unwrap_or_else(|| path.clone());
            let t1 = std::time::Instant::now();
            let all = crate::preview_office_document_blocking(
                resolved_source.clone(),
                cwd.clone(),
                Some(200),
                None,
                Some(500),
            );
            let all_ms = t1.elapsed().as_millis();
            let page_count = match &all {
                Ok(p) => {
                    let v = serde_json::to_value(p).unwrap();
                    fs::write(
                        out_path.join(format!("{id}.all.json")),
                        serde_json::to_string_pretty(&v).unwrap(),
                    )
                    .unwrap();
                    p.page_count
                }
                Err(e) => {
                    fs::write(
                        out_path.join(format!("{id}.all.json")),
                        serde_json::json!({ "error": e }).to_string(),
                    )
                    .unwrap();
                    0
                }
            };

            let mut sheet_timings = Vec::new();
            for index in 1..=page_count.min(30) {
                let ts = std::time::Instant::now();
                let one = crate::preview_office_document_blocking(
                    resolved_source.clone(),
                    cwd.clone(),
                    Some(1),
                    Some(index),
                    Some(500),
                );
                sheet_timings.push(serde_json::json!({
                    "index": index,
                    "ok": one.is_ok(),
                    "ms": ts.elapsed().as_millis(),
                }));
                if let Ok(p) = one {
                    fs::write(
                        out_path.join(format!("{id}.sheet{index}.json")),
                        serde_json::to_string_pretty(&serde_json::to_value(&p).unwrap()).unwrap(),
                    )
                    .unwrap();
                }
            }
            timings.push(serde_json::json!({
                "id": id,
                "localMs": local_ms,
                "localOk": local.is_ok(),
                "allMs": all_ms,
                "allOk": all.is_ok(),
                "pageCount": page_count,
                "sheetTimings": sheet_timings,
            }));
        }

        fs::write(
            out_path.join("timings.json"),
            serde_json::to_string_pretty(&serde_json::Value::Array(timings)).unwrap(),
        )
        .unwrap();
    }
}
