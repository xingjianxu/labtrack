use crate::api::{ApiError, ApiResult};
use serde_json::Value;
use std::collections::HashSet;
use uuid::Uuid;

const MAX_DEPTH: usize = 32;
const MAX_BLOCKS: usize = 2000;

#[derive(Debug, Default)]
pub struct Inspection {
    pub text: String,
    pub has_external_media: bool,
    pub referenced_files: HashSet<Uuid>,
    pub media_files: HashSet<Uuid>,
    block_count: usize,
}

impl Inspection {
    pub fn is_effective(&self, owned_files: &HashSet<Uuid>) -> bool {
        !self.text.trim().is_empty()
            || self.has_external_media
            || self.media_files.iter().any(|id| owned_files.contains(id))
    }
}

pub fn inspect_document(blocks: &Value) -> ApiResult<Inspection> {
    inspect_blocks(blocks, false)
}

pub(crate) fn inspect_task_document(blocks: &Value) -> ApiResult<Inspection> {
    inspect_blocks(blocks, true)
}

pub(crate) fn block_text(block: &Value) -> ApiResult<String> {
    let mut info = Inspection::default();
    if let Some(content) = block.get("content") {
        inspect_content(content, 0, &mut info)?;
    }
    Ok(info.text)
}

fn inspect_blocks(blocks: &Value, validate_props: bool) -> ApiResult<Inspection> {
    let items = blocks.as_array().ok_or_else(ApiError::invalid)?;
    let mut info = Inspection::default();
    for item in items {
        inspect_block(item, 0, &mut info, validate_props)?;
    }
    Ok(info)
}

fn parse_api_file_id(url: &str) -> Option<Uuid> {
    let trimmed = url.trim();
    let rest = trimmed.strip_prefix("/api/files/").or_else(|| {
        trimmed
            .find("/api/files/")
            .map(|idx| &trimmed[idx + "/api/files/".len()..])
    })?;
    let id_part = rest.split(['?', '#']).next().unwrap_or(rest);
    Uuid::parse_str(id_part).ok()
}

fn is_external_http_url(url: &str) -> bool {
    let trimmed = url.trim();
    (trimmed.starts_with("https://") || trimmed.starts_with("http://")) && trimmed.len() > 8
}

fn inspect_block(
    block: &Value,
    depth: usize,
    info: &mut Inspection,
    validate_props: bool,
) -> ApiResult<()> {
    if depth > MAX_DEPTH {
        return Err(ApiError::invalid());
    }
    info.block_count += 1;
    if info.block_count > MAX_BLOCKS {
        return Err(ApiError::invalid());
    }
    let obj = block.as_object().ok_or_else(ApiError::invalid)?;
    if validate_props && obj.get("props").is_some_and(|props| !props.is_object()) {
        return Err(ApiError::invalid());
    }
    let block_type = obj
        .get("type")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(ApiError::invalid)?;

    if matches!(block_type, "image" | "video" | "audio" | "file")
        && let Some(url) = obj
            .get("props")
            .and_then(Value::as_object)
            .and_then(|p| p.get("url"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
    {
        if let Some(file_id) = parse_api_file_id(url) {
            info.referenced_files.insert(file_id);
            info.media_files.insert(file_id);
        } else if is_external_http_url(url) {
            info.has_external_media = true;
        }
    }

    info.text.push('\n');
    if let Some(content) = obj.get("content") {
        inspect_content(content, depth + 1, info)?;
    }

    if let Some(children) = obj.get("children") {
        let arr = children.as_array().ok_or_else(ApiError::invalid)?;
        for child in arr {
            inspect_block(child, depth + 1, info, validate_props)?;
        }
    }

    Ok(())
}

fn inspect_content(content: &Value, depth: usize, info: &mut Inspection) -> ApiResult<()> {
    if depth > MAX_DEPTH + 4 {
        return Err(ApiError::invalid());
    }
    match content {
        Value::Null => Ok(()),
        Value::String(s) => {
            info.text.push_str(s);
            Ok(())
        }
        Value::Array(items) => {
            for item in items {
                inspect_inline(item, depth + 1, info)?;
            }
            Ok(())
        }
        Value::Object(map) => {
            // BlockNote tableContent: { type: "tableContent", rows: [ { cells: [ ... ] } ] }
            if let Some(rows) = map.get("rows").and_then(Value::as_array) {
                for row in rows {
                    if let Some(cells) = row.get("cells").and_then(Value::as_array) {
                        for cell in cells {
                            info.text.push('\t');
                            inspect_table_cell(cell, depth + 1, info)?;
                        }
                    }
                }
                return Ok(());
            }
            inspect_inline(content, depth + 1, info)
        }
        _ => Err(ApiError::invalid()),
    }
}

fn inspect_table_cell(cell: &Value, depth: usize, info: &mut Inspection) -> ApiResult<()> {
    match cell {
        Value::Array(items) => {
            for item in items {
                inspect_inline(item, depth + 1, info)?;
            }
            Ok(())
        }
        Value::Object(map) => {
            if let Some(inner) = map.get("content") {
                inspect_content(inner, depth + 1, info)?;
            }
            Ok(())
        }
        Value::String(s) => {
            info.text.push_str(s);
            Ok(())
        }
        Value::Null => Ok(()),
        _ => Err(ApiError::invalid()),
    }
}

fn inspect_inline(item: &Value, depth: usize, info: &mut Inspection) -> ApiResult<()> {
    if depth > MAX_DEPTH + 8 {
        return Err(ApiError::invalid());
    }
    match item {
        Value::String(s) => {
            info.text.push_str(s);
            Ok(())
        }
        Value::Object(map) => {
            if let Some(href) = map.get("href").and_then(Value::as_str)
                && let Some(file_id) = parse_api_file_id(href)
            {
                info.referenced_files.insert(file_id);
            }
            if let Some(s) = map.get("text").and_then(Value::as_str) {
                info.text.push_str(s);
            }
            if let Some(inner) = map.get("content") {
                inspect_content(inner, depth + 1, info)?;
            }
            Ok(())
        }
        _ => Err(ApiError::invalid()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn empty_blocks_tables_and_placeholders_are_not_effective() {
        let empty = HashSet::new();
        for doc in [
            json!([]),
            json!([{"type": "paragraph", "content": []}]),
            json!([{"type": "paragraph", "content": [{"type": "text", "text": "   \n\t  "}]}]),
            json!([{"type": "table", "content": {"type": "tableContent", "rows": [{"cells": [[], [{"type": "text", "text": "  "}]]}]}}]),
            json!([{"type": "table", "content": {"type": "tableContent", "rows": [{"cells": [{"type": "tableCell", "content": []}, {"type": "tableCell", "content": [{"type": "text", "text": " "}]}]}]}}]),
            json!([{"type": "image", "props": {"url": ""}}]),
            json!([{"type": "file", "props": {}}]),
        ] {
            let info = inspect_document(&doc).unwrap();
            assert!(!info.is_effective(&empty), "expected ineffective: {doc}");
        }
    }

    #[test]
    fn nested_text_and_valid_media_blocks_are_effective() {
        let fid = Uuid::new_v4();
        let owned = HashSet::from([fid]);

        let nested = json!([{
            "type": "bulletListItem",
            "content": [],
            "children": [{
                "type": "paragraph",
                "content": [{"type": "text", "text": "实验结果分析"}]
            }]
        }]);
        assert!(
            inspect_document(&nested)
                .unwrap()
                .is_effective(&HashSet::new())
        );

        let non_empty_table = json!([{
            "type": "table",
            "content": {
                "type": "tableContent",
                "rows": [{"cells": [{"type": "tableCell", "content": [{"type": "text", "text": "92.3%"}]}]}]
            }
        }]);
        assert!(
            inspect_document(&non_empty_table)
                .unwrap()
                .is_effective(&HashSet::new())
        );

        let image = json!([{
            "type": "image",
            "props": {"url": format!("/api/files/{fid}")}
        }]);
        let img_info = inspect_document(&image).unwrap();
        assert!(img_info.referenced_files.contains(&fid));
        assert!(!img_info.is_effective(&HashSet::new()));
        assert!(img_info.is_effective(&owned));
    }

    #[test]
    fn invalid_structure_is_rejected() {
        assert!(inspect_document(&json!({"not": "array"})).is_err());
        assert!(inspect_document(&json!([{"no_type": true}])).is_err());
    }
}
