use crate::{
    api::{ApiError, ApiResult},
    meetings::blocks::{block_text, inspect_task_document},
};
use percent_encoding::percent_decode_str;
use serde_json::{Value, json};
use url::Url;

const TEMPLATE: [(&str, &str); 3] = [
    ("summary", "今日主要内容"),
    ("process", "过程记录"),
    ("results", "关键结果"),
];

pub(super) fn template() -> Value {
    let mut blocks = Vec::new();
    for (section, title) in TEMPLATE {
        blocks.push(json!({
            "id": format!("journal-heading-{section}"),
            "type": "heading",
            "props": {"backgroundColor": "default", "textColor": "default", "textAlignment": "left",
                      "level": 2, "isToggleable": false},
            "content": [{"type": "text", "text": title, "styles": {}}],
            "children": [],
        }));
        blocks.push(json!({
            "id": format!("journal-paragraph-{section}"),
            "type": "paragraph",
            "props": {"backgroundColor": "default", "textColor": "default", "textAlignment": "left"},
            "content": [],
            "children": [],
        }));
    }
    Value::Array(blocks)
}

pub(super) fn body_text(blocks: &Value, base: &Url) -> ApiResult<String> {
    inspect_task_document(blocks)?;
    validate_values(blocks, base)?;
    let mut text = Vec::new();
    collect_text(
        blocks.as_array().ok_or_else(ApiError::invalid)?,
        base,
        &mut text,
    )?;
    Ok(text
        .iter()
        .flat_map(|part| part.split_whitespace())
        .collect::<Vec<_>>()
        .join(" "))
}

fn validate_values(value: &Value, base: &Url) -> ApiResult<()> {
    // PostgreSQL JSONB disallows NUL, including in arbitrary extension properties.
    match value {
        Value::Object(fields) => {
            for (key, value) in fields {
                if key.contains('\0') {
                    return Err(ApiError::invalid());
                }
                if key == "href"
                    && let Some(link) = value.as_str()
                {
                    let link = parse_link(link.trim(), base)?;
                    if !matches!(link.scheme(), "http" | "https" | "mailto" | "tel") {
                        return Err(ApiError::invalid());
                    }
                }
                validate_values(value, base)?;
            }
        }
        Value::Array(items) => {
            for item in items {
                validate_values(item, base)?;
            }
        }
        Value::String(s) if s.contains('\0') => return Err(ApiError::invalid()),
        _ => {}
    }
    Ok(())
}

fn collect_text(blocks: &[Value], base: &Url, text: &mut Vec<String>) -> ApiResult<()> {
    for block in blocks {
        let kind = block.get("type").and_then(Value::as_str);
        let content = block_text(block)?;
        let template_heading = kind == Some("heading")
            && block["props"]["level"].as_f64() == Some(2.0)
            && TEMPLATE.iter().any(|(_, title)| content.trim() == *title);
        if !content.trim().is_empty() && !template_heading {
            text.push(content);
        }
        if let Some(label) = media_label(kind)
            && let Some(media) = media_text(block, base, label)?
        {
            text.push(media);
        }
        if let Some(children) = block.get("children").and_then(Value::as_array) {
            collect_text(children, base, text)?;
        }
    }
    Ok(())
}

fn media_label(kind: Option<&str>) -> Option<&'static str> {
    match kind? {
        "image" => Some("图片"),
        "video" => Some("视频"),
        "audio" => Some("音频"),
        "file" => Some("附件"),
        _ => None,
    }
}

fn media_text(block: &Value, base: &Url, label: &str) -> ApiResult<Option<String>> {
    let Some(props) = block.get("props").and_then(Value::as_object) else {
        return Ok(None);
    };
    let link = match props.get("url") {
        None | Some(Value::Null) => return Ok(None),
        Some(Value::String(link)) => link.trim(),
        _ => return Err(ApiError::invalid()),
    };
    if link.is_empty() {
        return Ok(None);
    }
    let (scheme, authority) = link.split_once("://").ok_or_else(ApiError::invalid)?;
    if !(scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https"))
        || authority.starts_with(['/', '\\'])
    {
        return Err(ApiError::invalid());
    }
    parse_link(link, base)?;
    let description = ["caption", "name", "alt"]
        .iter()
        .filter_map(|key| props.get(*key).and_then(Value::as_str))
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    Ok(Some(if description.is_empty() {
        label.to_owned()
    } else {
        description
    }))
}

fn parse_link(link: &str, base: &Url) -> ApiResult<Url> {
    if link.chars().any(char::is_control) {
        return Err(ApiError::invalid());
    }
    let url = base.join(link).map_err(|_| ApiError::invalid())?;
    let local_host = base
        .host_str()
        .zip(url.host_str())
        .is_some_and(|(a, b)| a.trim_end_matches('.') == b.trim_end_matches('.'));
    // The block inspection's UUID heuristic also matches external paths and query strings.
    // Check the resolved destination because journals have no owned file references.
    if local_host {
        let path = percent_decode_str(url.path()).decode_utf8_lossy();
        if path == "/api/files" || path.starts_with("/api/files/") {
            return Err(ApiError::invalid());
        }
    }
    Ok(url)
}

pub(super) fn same_blocks(a: &Value, b: &Value) -> bool {
    fn remove_ids(blocks: &mut Value) {
        if let Some(blocks) = blocks.as_array_mut() {
            for block in blocks.iter_mut().filter_map(Value::as_object_mut) {
                block.remove("id");
                if let Some(children) = block.get_mut("children") {
                    remove_ids(children);
                }
            }
        }
    }
    if a == b {
        return true;
    }
    let mut a = a.clone();
    let mut b = b.clone();
    remove_ids(&mut a);
    remove_ids(&mut b);
    a == b
}
