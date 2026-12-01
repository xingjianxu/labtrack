use std::{
    fs::File,
    io::{self, Read, Seek, SeekFrom},
    path::Path,
};

const DOCX: &str = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const PPTX: &str = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const XLSX: &str = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

pub fn supported(mime: &str) -> bool {
    matches!(
        mime,
        "application/pdf"
            | "image/png"
            | "image/jpeg"
            | "image/gif"
            | "image/webp"
            | "application/zip"
            | DOCX
            | PPTX
            | XLSX
    )
}

/// Inspect signatures and end markers; examine ZIP directory names without inflating any entry.
pub fn matches(path: &Path, mime: &str) -> io::Result<bool> {
    let mut file = File::open(path)?;
    let len = file.metadata()?.len();
    let mut head = vec![0; 32.min(len) as usize];
    file.read_exact(&mut head)?;
    let mut tail = vec![0; 1024.min(len) as usize];
    file.seek(SeekFrom::End(-(tail.len() as i64)))?;
    file.read_exact(&mut tail)?;
    let valid = match mime {
        "application/pdf" => {
            head.starts_with(b"%PDF-")
                && head.get(5).is_some_and(u8::is_ascii_digit)
                && head.get(6) == Some(&b'.')
                && head.get(7).is_some_and(u8::is_ascii_digit)
                && tail.trim_ascii_end().ends_with(b"%%EOF")
        }
        "image/png" => {
            head.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR")
                && len >= 45
                && tail.ends_with(b"\0\0\0\0IEND\xaeB`\x82")
        }
        "image/jpeg" => len > 4 && head.starts_with(b"\xff\xd8\xff") && tail.ends_with(b"\xff\xd9"),
        "image/gif" => {
            len >= 14
                && (head.starts_with(b"GIF87a") || head.starts_with(b"GIF89a"))
                && tail.last() == Some(&b';')
        }
        "image/webp" => {
            head.len() >= 16
                && head.starts_with(b"RIFF")
                && &head[8..12] == b"WEBP"
                && matches!(&head[12..16], b"VP8 " | b"VP8L" | b"VP8X")
                && u64::from(u32::from_le_bytes(head[4..8].try_into().unwrap())) + 8 == len
        }
        "application/zip" | DOCX | PPTX | XLSX
            if head.starts_with(b"PK\x03\x04") || head.starts_with(b"PK\x05\x06") =>
        {
            let Ok(zip) = zip::ZipArchive::new(file) else {
                return Ok(false);
            };
            let mut actual = "application/zip";
            if zip.index_for_name("[Content_Types].xml").is_some() {
                for (part, kind) in [
                    ("word/document.xml", DOCX),
                    ("ppt/presentation.xml", PPTX),
                    ("xl/workbook.xml", XLSX),
                ] {
                    if zip.index_for_name(part).is_some() {
                        actual = kind;
                        break;
                    }
                }
            }
            actual == mime
        }
        _ => false,
    };
    Ok(valid)
}
