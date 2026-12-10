use crate::flatten::display;
use serde_json::{Map, Value};
use std::io::Write;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportInfo {
    pub path: String,
    pub rows: usize,
    pub bytes: u64,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportOptions {
    #[serde(default)]
    pub delimiter: String,
    #[serde(default)]
    pub encoding: String,
    #[serde(default)]
    pub bom: bool,
    #[serde(default)]
    pub null_value: String,
    #[serde(default)]
    pub columns: Vec<String>,
    #[serde(default)]
    pub row_indexes: Option<Vec<usize>>,
}

impl Default for ExportOptions {
    fn default() -> Self {
        Self {
            delimiter: ",".to_string(),
            encoding: "utf8".to_string(),
            bom: true,
            null_value: String::new(),
            columns: Vec::new(),
            row_indexes: None,
        }
    }
}

fn cell(row: &Map<String, Value>, key: &str, null_value: &str) -> String {
    match row.get(key) {
        None | Some(Value::Null) => null_value.to_string(),
        Some(value) => {
            let text = display(value);
            if text.is_empty() {
                null_value.to_string()
            } else {
                text
            }
        }
    }
}

/// 按列、按行索引导出，并支持分隔符、编码、空值占位。
pub fn write_csv_selected(
    path: &str,
    rows: &[&Map<String, Value>],
    options: &ExportOptions,
) -> Result<ExportInfo, String> {
    let delimiter = match options.delimiter.as_str() {
        ";" => b';',
        "\t" | "tab" => b'\t',
        _ => b',',
    };

    let mut buffer: Vec<u8> = Vec::new();
    {
        let mut writer = csv::WriterBuilder::new()
            .delimiter(delimiter)
            .from_writer(&mut buffer);
        writer
            .write_record(&options.columns)
            .map_err(|e| format!("Failed to write header: {}", e))?;
        for row in rows {
            let record: Vec<String> = options
                .columns
                .iter()
                .map(|key| cell(row, key, &options.null_value))
                .collect();
            writer
                .write_record(&record)
                .map_err(|e| format!("Failed to write row: {}", e))?;
        }
        writer.flush().map_err(|e| format!("Write failed: {}", e))?;
    }

    let bytes = if options.encoding.eq_ignore_ascii_case("gbk") {
        let text = String::from_utf8_lossy(&buffer);
        let encoded = encoding_rs::GBK.encode(&text);
        encoded.0.into_owned()
    } else {
        let mut output = Vec::with_capacity(buffer.len() + 3);
        if options.bom {
            output.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
        }
        output.extend_from_slice(&buffer);
        output
    };

    std::fs::write(path, &bytes).map_err(|e| format!("Cannot write file: {}", e))?;
    Ok(ExportInfo {
        path: path.to_string(),
        rows: rows.len(),
        bytes: bytes.len() as u64,
    })
}

pub fn write_json_selected(
    path: &str,
    rows: &[&Map<String, Value>],
    options: &ExportOptions,
) -> Result<ExportInfo, String> {
    let mut list: Vec<Map<String, Value>> = Vec::with_capacity(rows.len());
    for row in rows {
        let mut item = Map::new();
        for key in &options.columns {
            let value = match row.get(key) {
                None | Some(Value::Null) => Value::String(options.null_value.clone()),
                Some(value) => {
                    let text = display(value);
                    if text.is_empty() {
                        Value::String(options.null_value.clone())
                    } else {
                        value.clone()
                    }
                }
            };
            item.insert(key.clone(), value);
        }
        list.push(item);
    }

    let text = serde_json::to_string_pretty(&list).map_err(|e| format!("Serialize failed: {}", e))?;
    std::fs::write(path, text).map_err(|e| format!("Cannot write file: {}", e))?;
    let bytes = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    Ok(ExportInfo {
        path: path.to_string(),
        rows: rows.len(),
        bytes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn rows() -> Vec<Map<String, Value>> {
        vec![
            json!({"id": 1, "name": "张三", "note": null})
                .as_object()
                .unwrap()
                .clone(),
            json!({"id": 2, "name": "Li, Si", "note": "x"})
                .as_object()
                .unwrap()
                .clone(),
        ]
    }

    #[test]
    fn csv_semicolon_gbk_null() {
        let data = rows();
        let refs: Vec<&Map<String, Value>> = data.iter().collect();
        let options = ExportOptions {
            delimiter: ";".to_string(),
            encoding: "gbk".to_string(),
            bom: false,
            null_value: "NULL".to_string(),
            columns: vec!["id".to_string(), "name".to_string(), "note".to_string()],
            row_indexes: None,
        };
        let path = std::env::temp_dir().join("ats-export-test.csv");
        let info = write_csv_selected(path.to_str().unwrap(), &refs, &options).unwrap();
        assert_eq!(info.rows, 2);

        let bytes = std::fs::read(&path).unwrap();
        let text = encoding_rs::GBK.decode(&bytes).0.into_owned();
        assert!(text.contains("id;name;note"));
        assert!(text.contains("1;张三;NULL"));
        assert!(text.contains("2;Li, Si;x"));
    }

    #[test]
    fn csv_comma_utf8_bom() {
        let data = rows();
        let refs: Vec<&Map<String, Value>> = vec![&data[1]];
        let options = ExportOptions {
            delimiter: ",".to_string(),
            encoding: "utf8".to_string(),
            bom: true,
            null_value: String::new(),
            columns: vec!["id".to_string(), "name".to_string()],
            row_indexes: None,
        };
        let path = std::env::temp_dir().join("ats-export-test2.csv");
        let info = write_csv_selected(path.to_str().unwrap(), &refs, &options).unwrap();
        assert_eq!(info.rows, 1);

        let bytes = std::fs::read(&path).unwrap();
        assert_eq!(&bytes[0..3], &[0xEF, 0xBB, 0xBF]);
        let text = String::from_utf8(bytes[3..].to_vec()).unwrap();
        assert!(text.contains("id,name"));
        assert!(text.contains("\"Li, Si\""));
    }
}

pub fn write_csv(
    path: &str,
    columns: &[String],
    rows: &[Map<String, Value>],
) -> Result<ExportInfo, String> {
    let file = std::fs::File::create(path).map_err(|e| format!("Cannot write file: {}", e))?;
    let mut writer = std::io::BufWriter::new(file);
    // UTF-8 BOM so Excel opens Chinese text without mojibake
    writer
        .write_all(b"\xEF\xBB\xBF")
        .map_err(|e| format!("Write failed: {}", e))?;

    let mut csv_writer = csv::WriterBuilder::new().from_writer(writer);
    csv_writer
        .write_record(columns)
        .map_err(|e| format!("Failed to write header: {}", e))?;

    for row in rows {
        let record: Vec<String> = columns
            .iter()
            .map(|col| row.get(col).map(display).unwrap_or_default())
            .collect();
        csv_writer
            .write_record(&record)
            .map_err(|e| format!("Failed to write row: {}", e))?;
    }

    csv_writer.flush().map_err(|e| format!("Write failed: {}", e))?;
    drop(csv_writer);

    let bytes = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    Ok(ExportInfo {
        path: path.to_string(),
        rows: rows.len(),
        bytes,
    })
}

pub fn write_json(
    path: &str,
    columns: &[String],
    rows: &[Map<String, Value>],
) -> Result<ExportInfo, String> {
    let mut list: Vec<Map<String, Value>> = Vec::with_capacity(rows.len());
    for row in rows {
        let mut item = Map::new();
        for col in columns {
            item.insert(
                col.clone(),
                row.get(col).cloned().unwrap_or(Value::String(String::new())),
            );
        }
        list.push(item);
    }

    let text = serde_json::to_string_pretty(&list).map_err(|e| format!("Serialize failed: {}", e))?;
    std::fs::write(path, text).map_err(|e| format!("Cannot write file: {}", e))?;

    let bytes = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    Ok(ExportInfo {
        path: path.to_string(),
        rows: rows.len(),
        bytes,
    })
}
