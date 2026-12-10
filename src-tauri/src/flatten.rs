use serde_json::{Map, Value};
use std::collections::HashMap;

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ColumnDef {
    pub key: String,
    pub title: String,
    pub kind: String,
}

pub struct Analysis {
    pub columns: Vec<ColumnDef>,
    pub rows: Vec<Map<String, Value>>,
}

/// Flatten every element of the response array into a 2D table.
/// - nested object -> `a.b.c`
/// - array of objects -> `a[].b`, multiple values per row joined with `; `
/// - array of scalars -> single column, joined with `; `
pub fn analyze_rows(items: &[&Value]) -> Analysis {
    let mut columns: Vec<ColumnDef> = Vec::new();
    let mut index: HashMap<String, usize> = HashMap::new();
    let mut rows: Vec<Map<String, Value>> = Vec::with_capacity(items.len());

    for item in items {
        let mut cells = Map::new();
        match *item {
            Value::Object(map) => flatten_object(map, "", &mut cells),
            other => {
                cells.insert("value".to_string(), scalar(other));
            }
        }

        for (key, value) in cells.iter() {
            let kind = kind_of(value).to_string();
            match index.get(key) {
                Some(pos) => {
                    if columns[*pos].kind == "null" && kind != "null" {
                        columns[*pos].kind = kind;
                    }
                }
                None => {
                    index.insert(key.clone(), columns.len());
                    columns.push(ColumnDef {
                        key: key.clone(),
                        title: key.clone(),
                        kind,
                    });
                }
            }
        }

        rows.push(cells);
    }

    Analysis { columns, rows }
}

fn flatten_object(map: &Map<String, Value>, prefix: &str, out: &mut Map<String, Value>) {
    for (key, value) in map {
        let full = if prefix.is_empty() {
            key.clone()
        } else {
            format!("{}.{}", prefix, key)
        };
        flatten_into(full, value, out);
    }
}

fn flatten_into(key: String, value: &Value, out: &mut Map<String, Value>) {
    match value {
        Value::Object(map) => flatten_object(map, &key, out),
        Value::Array(items) => flatten_array(&key, items, out),
        other => {
            out.insert(key, scalar(other));
        }
    }
}

fn flatten_array(key: &str, items: &[Value], out: &mut Map<String, Value>) {
    if items.is_empty() {
        out.insert(key.to_string(), Value::String(String::new()));
        return;
    }

    let mut order: Vec<String> = Vec::new();
    let mut grouped: HashMap<String, Vec<Value>> = HashMap::new();
    let mut scalars: Vec<Value> = Vec::new();

    for item in items {
        match item {
            Value::Object(map) => {
                for (k, v) in map {
                    if !grouped.contains_key(k) {
                        order.push(k.clone());
                    }
                    grouped.entry(k.clone()).or_default().push(v.clone());
                }
            }
            other => scalars.push(other.clone()),
        }
    }

    for k in order {
        if let Some(values) = grouped.get(&k) {
            out.insert(format!("{}[].{}", key, k), join_values(values));
        }
    }

    if !scalars.is_empty() {
        out.insert(key.to_string(), join_values(&scalars));
    }
}

fn join_values(values: &[Value]) -> Value {
    let parts: Vec<String> = values
        .iter()
        .filter(|v| !v.is_null())
        .map(display)
        .filter(|s| !s.is_empty())
        .collect();
    Value::String(parts.join("; "))
}

pub fn display(value: &Value) -> String {
    match value {
        Value::String(s) => s.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

fn scalar(value: &Value) -> Value {
    match value {
        Value::Null => Value::String(String::new()),
        other => other.clone(),
    }
}

fn kind_of(value: &Value) -> &'static str {
    match value {
        Value::Number(_) => "number",
        Value::Bool(_) => "boolean",
        Value::String(s) => {
            let t = s.trim();
            if !t.is_empty() && t.parse::<f64>().is_ok() {
                "number"
            } else {
                "string"
            }
        }
        Value::Object(_) => "object",
        Value::Array(_) => "array",
        Value::Null => "null",
    }
}
