pub mod export;
pub mod flatten;
pub mod http;

use futures::stream::StreamExt;
use http::{FetchResult, RequestSpec};
use serde_json::Value;
use std::collections::HashSet;
use std::sync::Mutex;
use std::time::Instant;
use tauri::Manager;

pub struct LastData {
    pub columns: Vec<flatten::ColumnDef>,
    pub rows: Vec<serde_json::Map<String, serde_json::Value>>,
    pub raw: String,
    pub source: String,
}

pub struct AppState {
    pub client: reqwest::Client,
    pub last: Mutex<Option<LastData>>,
}

const BATCH_CONCURRENCY: usize = 4;
const MAX_IMAGE_BYTES: usize = 5 * 1024 * 1024;

#[tauri::command]
async fn fetch_api(
    state: tauri::State<'_, AppState>,
    spec: RequestSpec,
) -> Result<FetchResult, String> {
    let response = http::execute(&state.client, &spec).await?;

    let columns = response.all_columns;
    let mut guard = state
        .last
        .lock()
        .map_err(|_| "Internal state error".to_string())?;
    *guard = Some(LastData {
        columns,
        rows: response.all_rows,
        raw: response.raw_text,
        source: response.source,
    });

    Ok(response.result)
}

/// 一个参数对应多个值：逐个发请求，再把所有结果行合并成一张表。
#[tauri::command]
async fn fetch_batch(
    state: tauri::State<'_, AppState>,
    spec: RequestSpec,
    param: String,
    values: Vec<String>,
) -> Result<FetchResult, String> {
    let param = param.trim().to_string();
    let values: Vec<String> = values
        .into_iter()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .collect();

    if param.is_empty() {
        return Err("Batch parameter name is required".into());
    }
    if values.is_empty() {
        return Err("Batch values are empty".into());
    }

    let started = Instant::now();
    let client = state.client.clone();

    let tasks = values.iter().cloned().map(|value| {
        let mut single = spec.clone();
        let mut replaced = false;
        for item in single.query.iter_mut() {
            if item.key.trim() == param {
                item.value = value.clone();
                replaced = true;
                break;
            }
        }
        if !replaced {
            single.query.push(http::Kv {
                key: param.clone(),
                value: value.clone(),
            });
        }
        let client = client.clone();
        async move { (value, http::execute(&client, &single).await) }
    });

    let mut results: Vec<(String, Result<http::RawResponse, String>)> = futures::stream::iter(tasks)
        .buffer_unordered(BATCH_CONCURRENCY)
        .collect()
        .await;

    results.sort_by_key(|(value, _)| {
        values
            .iter()
            .position(|item| item == value)
            .unwrap_or(usize::MAX)
    });

    let mut columns: Vec<flatten::ColumnDef> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut all_rows: Vec<serde_json::Map<String, Value>> = Vec::new();
    let mut bytes = 0usize;
    let mut preview = String::new();
    let mut failures: Vec<String> = Vec::new();
    let mut succeeded = 0usize;

    for (value, result) in results {
        match result {
            Ok(response) => {
                succeeded += 1;
                bytes += response.result.bytes;
                if preview.len() < 1500 {
                    preview.push_str(&format!("// {} = {}\n", param, value));
                    preview.push_str(&response.result.raw_preview);
                    preview.push('\n');
                }
                for column in response.result.columns {
                    if seen.insert(column.key.clone()) {
                        columns.push(column);
                    }
                }
                for mut row in response.all_rows {
                    row.insert(param.clone(), Value::String(value.clone()));
                    all_rows.push(row);
                }
            }
            Err(error) => failures.push(format!("{}: {}", value, error)),
        }
    }

    if succeeded == 0 {
        return Err(format!(
            "All {} requests failed:\n{}",
            values.len(),
            failures.join("\n")
        ));
    }

    if seen.insert(param.clone()) {
        columns.insert(
            0,
            flatten::ColumnDef {
                key: param.clone(),
                title: param.clone(),
                kind: "string".to_string(),
            },
        );
    }

    let total_rows = all_rows.len();
    let max_rows = spec.max_rows.unwrap_or(500);
    let returned_rows = total_rows.min(max_rows);
    let rows: Vec<serde_json::Map<String, Value>> =
        all_rows.iter().take(returned_rows).cloned().collect();

    let mut note = format!("Merged {} of {} requests", succeeded, values.len());
    if !failures.is_empty() {
        note.push_str(&format!("; {} failed", failures.len()));
    }
    if total_rows > returned_rows {
        note.push_str(&format!(
            "; showing first {} rows, export writes all {}",
            returned_rows, total_rows
        ));
    }

    let result = FetchResult {
        status: 200,
        elapsed_ms: started.elapsed().as_millis() as u64,
        bytes,
        content_type: "application/json (merged)".to_string(),
        headers: Vec::new(),
        columns: columns.clone(),
        rows,
        total_rows,
        returned_rows,
        root: "batch".to_string(),
        wrapper_key: None,
        raw_preview: preview,
        note,
    };

    let mut guard = state
        .last
        .lock()
        .map_err(|_| "Internal state error".to_string())?;
    *guard = Some(LastData {
        columns,
        rows: all_rows,
        raw: result.raw_preview.clone(),
        source: param,
    });

    Ok(result)
}

/// 返回最近一次响应的完整原始文本，供 Raw 视图使用。
#[tauri::command]
fn get_raw(state: tauri::State<'_, AppState>) -> Result<String, String> {
    let guard = state
        .last
        .lock()
        .map_err(|_| "Internal state error".to_string())?;
    let data = guard
        .as_ref()
        .ok_or_else(|| "Nothing to show - send a request first".to_string())?;
    Ok(data.raw.clone())
}

/// 通过 Rust 侧下载图片并转成 data URL，绕开 WebView 的请求限制。
#[tauri::command]
async fn fetch_image(state: tauri::State<'_, AppState>, url: String) -> Result<String, String> {
    let parsed = reqwest::Url::parse(&url).map_err(|e| format!("Bad URL: {}", e))?;
    let origin = format!(
        "{}://{}/",
        parsed.scheme(),
        parsed.host_str().unwrap_or_default()
    );

    let response = state
        .client
        .get(&url)
        .header(
            reqwest::header::USER_AGENT,
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
        )
        .header(reqwest::header::REFERER, origin)
        .header(
            reqwest::header::ACCEPT,
            "image/avif,image/webp,image/png,image/*,*/*;q=0.8",
        )
        .send()
        .await
        .map_err(|e| format!("Request failed: {}", e))?;

    let status = response.status();
    if !status.is_success() {
        return Err(format!("HTTP {}", status.as_u16()));
    }

    if let Some(length) = response.content_length() {
        if length > MAX_IMAGE_BYTES as u64 {
            return Err(format!(
                "Image too large ({:.1} MB)",
                length as f64 / 1_048_576.0
            ));
        }
    }

    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
        .to_string();

    let bytes = response
        .bytes()
        .await
        .map_err(|e| format!("Read failed: {}", e))?;

    if bytes.len() > MAX_IMAGE_BYTES {
        return Err(format!(
            "Image too large ({:.1} MB)",
            bytes.len() as f64 / 1_048_576.0
        ));
    }

    let mime = if content_type.starts_with("image/") {
        content_type
            .split(';')
            .next()
            .unwrap_or("image/jpeg")
            .trim()
            .to_string()
    } else if content_type.is_empty() || content_type.starts_with("application/octet-stream") {
        guess_image_mime(&url).to_string()
    } else {
        return Err(format!("Not an image ({})", content_type));
    };

    use base64::Engine;
    let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(format!("data:{};base64,{}", mime, encoded))
}

/// 服务端没给 content-type 时，按扩展名推断 MIME。
fn guess_image_mime(url: &str) -> &'static str {
    let lower = url.to_lowercase();
    if lower.contains(".png") {
        "image/png"
    } else if lower.contains(".gif") {
        "image/gif"
    } else if lower.contains(".webp") {
        "image/webp"
    } else if lower.contains(".bmp") {
        "image/bmp"
    } else if lower.contains(".svg") {
        "image/svg+xml"
    } else if lower.contains(".avif") {
        "image/avif"
    } else {
        "image/jpeg"
    }
}

/// 把文本写到指定路径（用于导出原始响应）。
#[tauri::command]
fn save_text(path: String, content: String) -> Result<u64, String> {
    std::fs::write(&path, content).map_err(|e| format!("Cannot write file: {}", e))?;
    Ok(std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0))
}

/// 按页码参数逐页拉取，直到空页或页满为止，合并成一张表。
#[tauri::command]
async fn fetch_pages(
    state: tauri::State<'_, AppState>,
    spec: RequestSpec,
    page_param: String,
    page_size_param: Option<String>,
    max_pages: Option<usize>,
) -> Result<FetchResult, String> {
    let page_param = page_param.trim().to_string();
    if page_param.is_empty() {
        return Err("Page parameter name is required".into());
    }

    let page_size_param = page_size_param.unwrap_or_default().trim().to_string();
    let limit = max_pages.unwrap_or(20).clamp(1, 100);

    let page_size: Option<usize> = if page_size_param.is_empty() {
        None
    } else {
        spec.query
            .iter()
            .find(|item| item.key.trim() == page_size_param)
            .and_then(|item| item.value.trim().parse().ok())
    };

    let started = Instant::now();
    let client = state.client.clone();
    let mut columns: Vec<flatten::ColumnDef> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut all_rows: Vec<serde_json::Map<String, Value>> = Vec::new();
    let mut bytes = 0usize;
    let mut preview = String::new();
    let mut pages = 0usize;

    for page in 1..=limit {
        let mut single = spec.clone();
        let mut replaced = false;
        for item in single.query.iter_mut() {
            if item.key.trim() == page_param {
                item.value = page.to_string();
                replaced = true;
                break;
            }
        }
        if !replaced {
            single.query.push(http::Kv {
                key: page_param.clone(),
                value: page.to_string(),
            });
        }

        let response = http::execute(&client, &single).await?;
        let count = response.all_rows.len();
        if count == 0 {
            break;
        }

        pages += 1;
        bytes += response.result.bytes;
        if preview.len() < 1200 {
            preview.push_str(&format!("// page {}\n", page));
            preview.push_str(&response.result.raw_preview);
            preview.push('\n');
        }

        let page_columns = response.result.columns;
        let page_rows = response.all_rows;

        for column in page_columns {
            if seen.insert(column.key.clone()) {
                columns.push(column);
            }
        }
        all_rows.extend(page_rows);

        if let Some(size) = page_size {
            if count < size {
                break;
            }
        }
    }

    if pages == 0 {
        return Err("No rows returned for the first page".into());
    }

    let total_rows = all_rows.len();
    let max_rows = spec.max_rows.unwrap_or(500);
    let returned_rows = total_rows.min(max_rows);
    let rows: Vec<serde_json::Map<String, Value>> =
        all_rows.iter().take(returned_rows).cloned().collect();

    let mut note = format!("Fetched {} pages, {} rows", pages, total_rows);
    if total_rows > returned_rows {
        note.push_str(&format!(
            "; showing first {}, export writes all",
            returned_rows
        ));
    }

    let result = FetchResult {
        status: 200,
        elapsed_ms: started.elapsed().as_millis() as u64,
        bytes,
        content_type: "application/json (paged)".to_string(),
        headers: Vec::new(),
        columns: columns.clone(),
        rows,
        total_rows,
        returned_rows,
        root: "paged".to_string(),
        wrapper_key: None,
        raw_preview: preview,
        note,
    };

    let mut guard = state
        .last
        .lock()
        .map_err(|_| "Internal state error".to_string())?;
    *guard = Some(LastData {
        columns,
        rows: all_rows,
        raw: result.raw_preview.clone(),
        source: page_param,
    });

    Ok(result)
}

/// 按当前视图（可见列 + 筛选后的行）导出，支持分隔符 / 编码 / 空值占位。
#[tauri::command]
fn export_view(
    state: tauri::State<'_, AppState>,
    path: String,
    format: String,
    options: export::ExportOptions,
) -> Result<export::ExportInfo, String> {
    let guard = state
        .last
        .lock()
        .map_err(|_| "Internal state error".to_string())?;
    let data = guard
        .as_ref()
        .ok_or_else(|| "Nothing to export - send a request first".to_string())?;

    let rows: Vec<&serde_json::Map<String, Value>> = match &options.row_indexes {
        Some(indexes) => indexes
            .iter()
            .filter_map(|index| data.rows.get(*index))
            .collect(),
        None => data.rows.iter().collect(),
    };

    if format.eq_ignore_ascii_case("json") {
        export::write_json_selected(&path, &rows, &options)
    } else {
        export::write_csv_selected(&path, &rows, &options)
    }
}

#[tauri::command]
fn export_last(
    state: tauri::State<'_, AppState>,
    path: String,
    format: String,
) -> Result<export::ExportInfo, String> {
    let guard = state
        .last
        .lock()
        .map_err(|_| "Internal state error".to_string())?;
    let data = guard
        .as_ref()
        .ok_or_else(|| "Nothing to export - send a request first".to_string())?;

    let columns: Vec<String> = data.columns.iter().map(|c| c.key.clone()).collect();
    if format.eq_ignore_ascii_case("json") {
        export::write_json(&path, &columns, &data.rows)
    } else {
        export::write_csv(&path, &columns, &data.rows)
    }
}

#[cfg(windows)]
fn set_caption_color(window: &tauri::WebviewWindow, background: u32, foreground: u32) {
    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmSetWindowAttribute(
            hwnd: isize,
            attribute: u32,
            value: *const core::ffi::c_void,
            size: u32,
        ) -> i32;
    }
    #[link(name = "user32")]
    extern "system" {
        fn SetWindowPos(
            hwnd: isize,
            insert_after: isize,
            x: i32,
            y: i32,
            width: i32,
            height: i32,
            flags: u32,
        ) -> i32;
    }
    const DWMWA_BORDER_COLOR: u32 = 34;
    const DWMWA_CAPTION_COLOR: u32 = 35;
    const DWMWA_TEXT_COLOR: u32 = 36;
    const SWP_NOSIZE: u32 = 0x0001;
    const SWP_NOMOVE: u32 = 0x0002;
    const SWP_NOZORDER: u32 = 0x0004;
    const SWP_NOACTIVATE: u32 = 0x0010;
    const SWP_FRAMECHANGED: u32 = 0x0020;

    if let Ok(hwnd) = window.hwnd() {
        let handle = hwnd.0 as isize;
        unsafe {
            let _ = DwmSetWindowAttribute(
                handle,
                DWMWA_CAPTION_COLOR,
                &background as *const u32 as *const _,
                4,
            );
            let _ = DwmSetWindowAttribute(
                handle,
                DWMWA_BORDER_COLOR,
                &background as *const u32 as *const _,
                4,
            );
            let _ = DwmSetWindowAttribute(
                handle,
                DWMWA_TEXT_COLOR,
                &foreground as *const u32 as *const _,
                4,
            );
            // 触发 DWM 重新绘制标题栏，否则属性改了但不刷新
            SetWindowPos(
                handle,
                0,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            );
        }
    }
}

#[tauri::command]
fn set_theme(window: tauri::WebviewWindow, dark: bool) -> Result<(), String> {
    let theme = if dark {
        tauri::Theme::Dark
    } else {
        tauri::Theme::Light
    };
    window.set_theme(Some(theme)).map_err(|e| e.to_string())?;

    #[cfg(windows)]
    {
        if dark {
            set_caption_color(&window, 0x001C1C1C, 0x00E6E6E6);
        } else {
            set_caption_color(&window, 0x00F5F5F5, 0x001F1F1F);
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (window, dark);
    }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let client = reqwest::Client::builder()
        .user_agent("ApiTableStudio/0.1")
        .connect_timeout(std::time::Duration::from_secs(15))
        .timeout(std::time::Duration::from_secs(90))
        .build()
        .expect("failed to build http client");

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            #[cfg(windows)]
            if let Some(window) = app.get_webview_window("main") {
                set_caption_color(&window, 0x00F5F5F5, 0x001F1F1F);
            }
            Ok(())
        })
        .manage(AppState {
            client,
            last: Mutex::new(None),
        })
        .invoke_handler(tauri::generate_handler![
            fetch_api,
            fetch_batch,
            fetch_pages,
            fetch_image,
            get_raw,
            save_text,
            set_theme,
            export_view,
            export_last
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}