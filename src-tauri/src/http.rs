use crate::flatten::{self, ColumnDef};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::time::Instant;

#[derive(Clone, Deserialize)]
pub struct Kv {
    #[serde(default)]
    pub key: String,
    #[serde(default)]
    pub value: String,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RequestSpec {
    pub method: String,
    pub url: String,
    #[serde(default)]
    pub query: Vec<Kv>,
    #[serde(default)]
    pub headers: Vec<Kv>,
    #[serde(default)]
    pub body: Option<String>,
    #[serde(default)]
    pub max_rows: Option<usize>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct HeaderPair {
    pub name: String,
    pub value: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchResult {
    pub status: u16,
    pub elapsed_ms: u64,
    pub bytes: usize,
    pub content_type: String,
    pub headers: Vec<HeaderPair>,
    pub columns: Vec<ColumnDef>,
    pub rows: Vec<serde_json::Map<String, Value>>,
    pub total_rows: usize,
    pub returned_rows: usize,
    pub root: String,
    pub wrapper_key: Option<String>,
    pub raw_preview: String,
    pub note: String,
}

pub struct RawResponse {
    pub result: FetchResult,
    pub all_rows: Vec<serde_json::Map<String, Value>>,
    pub all_columns: Vec<ColumnDef>,
    pub raw_text: String,
    pub source: String,
}

const CONTAINER_KEYS: [&str; 9] = [
    "data", "items", "list", "records", "rows", "result", "results", "content", "payload",
];

pub async fn execute(client: &reqwest::Client, spec: &RequestSpec) -> Result<RawResponse, String> {
    let url = spec.url.trim();
    if url.is_empty() {
        return Err("URL is required".into());
    }

    let method = reqwest::Method::from_bytes(spec.method.trim().to_uppercase().as_bytes())
        .map_err(|_| format!("Unsupported method: {}", spec.method))?;

    let started = Instant::now();

    let query: Vec<(String, String)> = spec
        .query
        .iter()
        .filter(|p| !p.key.trim().is_empty())
        .map(|p| (p.key.trim().to_string(), p.value.clone()))
        .collect();

    let mut target = reqwest::Url::parse(url).map_err(|e| format!("Invalid URL: {}", e))?;
    if !query.is_empty() {
        let encoded =
            serde_urlencoded::to_string(&query).map_err(|e| format!("Invalid query: {}", e))?;
        // 保留逗号与方括号，避免 sid=1,2 被编码成 %2C 后部分接口不识别
        let encoded = encoded
            .replace("%2C", ",")
            .replace("%2c", ",")
            .replace("%5B", "[")
            .replace("%5D", "]");
        let merged = match target.query() {
            Some(existing) if !existing.is_empty() => format!("{}&{}", existing, encoded),
            _ => encoded,
        };
        target.set_query(Some(&merged));
    }

    let mut request = client.request(method, target);

    let mut has_content_type = false;
    for header in &spec.headers {
        let name = header.key.trim();
        if name.is_empty() {
            continue;
        }
        if name.eq_ignore_ascii_case("content-type") {
            has_content_type = true;
        }
        let header_name = reqwest::header::HeaderName::from_bytes(name.as_bytes())
            .map_err(|_| format!("Invalid header name: {}", name))?;
        let header_value = reqwest::header::HeaderValue::from_str(header.value.trim())
            .map_err(|_| format!("Invalid value for header {}", name))?;
        request = request.header(header_name, header_value);
    }

    if let Some(body) = &spec.body {
        if !body.trim().is_empty() {
            if !has_content_type {
                request = request.header(reqwest::header::CONTENT_TYPE, "application/json");
            }
            request = request.body(body.clone());
        }
    }

    let response = request
        .send()
        .await
        .map_err(|e| format!("Request failed: {}", e))?;

    let status = response.status().as_u16();
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
        .to_string();

    let headers: Vec<HeaderPair> = response
        .headers()
        .iter()
        .map(|(name, value)| HeaderPair {
            name: name.as_str().to_string(),
            value: value.to_str().unwrap_or_default().to_string(),
        })
        .collect();

    let raw = response
        .bytes()
        .await
        .map_err(|e| format!("Failed to read response: {}", e))?;
    let bytes = raw.len();
    let text = decode(&raw, &content_type);
    let elapsed_ms = started.elapsed().as_millis() as u64;

    let preview: String = text.chars().take(2000).collect();

    let root_value: Value = serde_json::from_str(&text).map_err(|e| {
        format!(
            "Response is not valid JSON: {}\n\n{}",
            e,
            text.chars().take(400).collect::<String>()
        )
    })?;

    let (items, root, wrapper_key) = pick_rows(&root_value);
    let total_rows = items.len();
    let analysis = flatten::analyze_rows(&items);

    let max_rows = spec.max_rows.unwrap_or(500);
    let returned_rows = total_rows.min(max_rows);
    let all_rows = analysis.rows;
    let all_columns = analysis.columns;

    // 行数多时字段会爆炸（不同记录结构不一致），按非空覆盖率取前 N 列
    const MAX_COLUMNS: usize = 60;
    let mut columns = all_columns.clone();
    let mut column_note = String::new();
    if columns.len() > MAX_COLUMNS {
        let mut ranked: Vec<(usize, usize)> = columns
            .iter()
            .enumerate()
            .map(|(index, column)| (index, count_filled(&all_rows, &column.key)))
            .collect();
        ranked.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
        let keep: std::collections::HashSet<usize> =
            ranked.iter().take(MAX_COLUMNS).map(|(i, _)| *i).collect();
        columns = columns
            .into_iter()
            .enumerate()
            .filter(|(index, _)| keep.contains(index))
            .map(|(_, column)| column)
            .collect();
        column_note = format!(
            "Showing {} of {} fields by coverage; export keeps all",
            MAX_COLUMNS,
            all_columns.len()
        );
    }

    let rows: Vec<serde_json::Map<String, Value>> =
        all_rows.iter().take(returned_rows).cloned().collect();

    let row_note = if total_rows == 0 {
        "Response is an empty array".to_string()
    } else if total_rows > returned_rows {
        format!(
            "Showing first {} rows; export writes all {} rows",
            returned_rows, total_rows
        )
    } else {
        String::new()
    };

    let note = [column_note, row_note]
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" · ");

    Ok(RawResponse {
        result: FetchResult {
            status,
            elapsed_ms,
            bytes,
            content_type,
            headers,
            columns,
            rows,
            total_rows,
            returned_rows,
            root,
            wrapper_key,
            raw_preview: preview,
            note,
        },
        all_rows,
        all_columns,
        raw_text: text,
        source: url.to_string(),
    })
}

fn count_filled(rows: &[serde_json::Map<String, Value>], key: &str) -> usize {
    rows.iter()
        .filter(|row| {
            row.get(key)
                .map(|value| !matches!(value, Value::String(s) if s.is_empty()))
                .unwrap_or(false)
        })
        .count()
}

fn decode(bytes: &[u8], content_type: &str) -> String {
    let lower = content_type.to_lowercase();
    let encoding = if lower.contains("charset=gb") || lower.contains("charset=\"gb") {
        encoding_rs::GBK
    } else {
        encoding_rs::UTF_8
    };
    let (text, _, _) = encoding.decode(bytes);
    text.into_owned()
}

fn pick_rows(value: &Value) -> (Vec<&Value>, String, Option<String>) {
    match value {
        Value::Array(items) => (items.iter().collect(), "array".to_string(), None),
        Value::Object(map) => {
            for key in CONTAINER_KEYS {
                if let Some(child) = map.get(key) {
                    if let Some(found) = descend(child, key) {
                        return found;
                    }
                }
            }
            for (key, child) in map {
                if CONTAINER_KEYS.iter().any(|known| *known == key) {
                    continue;
                }
                if let Some(found) = descend(child, key) {
                    return found;
                }
            }
            (vec![value], "object".to_string(), None)
        }
        other => (vec![other], "scalar".to_string(), None),
    }
}

/// 递归下钻，处理 `{ data: { list: [...] } }` 这类多层包裹
fn descend<'a>(value: &'a Value, hint: &str) -> Option<(Vec<&'a Value>, String, Option<String>)> {
    match value {
        Value::Array(items) => {
            if items.is_empty() {
                None
            } else {
                Some((
                    items.iter().collect(),
                    "wrapper".to_string(),
                    Some(hint.to_string()),
                ))
            }
        }
        Value::Object(map) => {
            for key in CONTAINER_KEYS {
                if let Some(child) = map.get(key) {
                    if let Some((rows, _, _)) = descend(child, key) {
                        return Some((
                            rows,
                            "wrapper".to_string(),
                            Some(format!("{}.{}", hint, key)),
                        ));
                    }
                }
            }
            for (key, child) in map {
                if CONTAINER_KEYS.iter().any(|known| *known == key) {
                    continue;
                }
                if let Some((rows, _, _)) = descend(child, key) {
                    return Some((
                        rows,
                        "wrapper".to_string(),
                        Some(format!("{}.{}", hint, key)),
                    ));
                }
            }
            None
        }
        _ => None,
    }
}
