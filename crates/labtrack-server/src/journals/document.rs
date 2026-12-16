use crate::{
    api::{ApiError, ApiResult},
    meetings::blocks::{block_text, inspect_task_document},
};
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

pub(super) fn body_text(blocks: &Value) -> ApiResult<String> {
    inspect_task_document(blocks)?;
    validate_values(blocks)?;
    let mut text = Vec::new();
    collect_text(blocks.as_array().ok_or_else(ApiError::invalid)?, &mut text)?;
    Ok(text
        .iter()
        .flat_map(|part| part.split_whitespace())
        .collect::<Vec<_>>()
        .join(" "))
}

fn validate_values(value: &Value) -> ApiResult<()> {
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
                    let link = link.trim();
                    if link.chars().any(char::is_control)
                        || Url::parse(link).is_ok_and(|url| {
                            !matches!(url.scheme(), "http" | "https" | "mailto" | "tel")
                        })
                    {
                        return Err(ApiError::invalid());
                    }
                }
                validate_values(value)?;
            }
        }
        Value::Array(items) => {
            for item in items {
                validate_values(item)?;
            }
        }
        Value::String(s) if s.contains('\0') => return Err(ApiError::invalid()),
        _ => {}
    }
    Ok(())
}

fn collect_text(blocks: &[Value], text: &mut Vec<String>) -> ApiResult<()> {
    for block in blocks {
        let kind = block.get("type").and_then(Value::as_str);
        let content = block_text(block)?;
        let template_heading = kind == Some("heading")
            && block
                .get("id")
                .and_then(Value::as_str)
                .and_then(|id| id.strip_prefix("journal-heading-"))
                .is_some_and(|id| {
                    TEMPLATE
                        .iter()
                        .any(|(section, title)| id == *section && content.trim() == *title)
                });
        if !content.trim().is_empty() && !template_heading {
            text.push(content);
        }
        if let Some(label) = media_label(kind)
            && let Some(media) = media_text(block, label)?
        {
            text.push(media);
        }
        if let Some(children) = block.get("children").and_then(Value::as_array) {
            collect_text(children, text)?;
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

fn media_text(block: &Value, label: &str) -> ApiResult<Option<String>> {
    let Some(props) = block.get("props").and_then(Value::as_object) else {
        return Ok(None);
    };
    let Some(link) = props.get("url").and_then(Value::as_str).map(str::trim) else {
        return Ok(None);
    };
    if link.is_empty() {
        return Ok(None);
    }
    // A linked LabTrack file continues to use the owning domain's download authorization.
    if link.chars().any(char::is_control)
        || !(link.starts_with('/')
            || Url::parse(link)
                .is_ok_and(|url| matches!(url.scheme(), "http" | "https") && url.has_host()))
    {
        return Err(ApiError::invalid());
    }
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
