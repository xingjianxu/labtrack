use super::*;
use lopdf::{Document, Object, Stream, dictionary};
use std::path::PathBuf;

// The page tree owns the dimensions, rotation and font. Copying just the page
// dictionaries would silently turn these into blank, unrotated pages.
fn source(labels: &[&str]) -> Vec<u8> {
    let mut doc = Document::with_version("1.5");
    let tree = doc.new_object_id();
    let font = doc.add_object(dictionary! {
        "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica",
    });
    let count = doc.add_object(labels.len() as i64);
    let mut kids = Vec::new();
    for label in labels {
        let text = format!("BT /F 14 Tf 20 40 Td ({label}) Tj ET");
        let contents = doc.add_object(Stream::new(dictionary! {}, text.into_bytes()));
        let page = doc.add_object(dictionary! {
            "Type" => "Page", "Parent" => tree, "Contents" => contents,
        });
        kids.push(Object::Reference(page));
    }
    doc.objects.insert(
        tree,
        dictionary! {
            "Type" => "Pages", "Count" => count, "Kids" => kids,
            "MediaBox" => vec![0.into(), 0.into(), 400.into(), 600.into()],
            "CropBox" => vec![10.into(), 10.into(), 390.into(), 590.into()],
            "Rotate" => 90,
            "Resources" => dictionary! { "Font" => dictionary! { "F" => font } },
        }
        .into(),
    );
    let catalog = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => tree });
    doc.trailer.set("Root", catalog);
    let mut bytes = Vec::new();
    doc.save_to(&mut bytes).unwrap();
    bytes
}

#[test]
fn unreadable_or_empty_sources_are_rejected() {
    assert!(validate_source(&source(&["valid"])).is_ok());
    assert!(validate_source(b"%PDF-1.7\nnot a document").is_err());
    assert!(validate_source(&source(&[])).is_err());
    let mut broken = Document::load_mem(&source(&["broken"])).unwrap();
    let page = broken.get_pages()[&1];
    broken
        .get_dictionary_mut(page)
        .unwrap()
        .set("Contents", (9999, 0));
    let mut bytes = Vec::new();
    broken.save_to(&mut bytes).unwrap();
    assert!(validate_source(&bytes).is_err());
}

#[test]
#[ignore = "requires a Chinese font file in LABTRACK_EVIDENCE_FONT_PATH"]
fn cover_toc_material_order_and_first_page_selection() {
    let font = PathBuf::from(std::env::var_os("LABTRACK_EVIDENCE_FONT_PATH").unwrap());
    let materials: Vec<_> = [
        ("立项通知", false, ["notice-one", "notice-two"]),
        ("任务书首页", true, ["task-one", "task-hidden"]),
        ("合同首页", true, ["contract-one", "contract-hidden"]),
    ]
    .into_iter()
    .map(|(label, first_page_only, labels)| PdfMaterial {
        chapter: "主持项目".into(),
        title: "海洋调查".into(),
        label: label.into(),
        first_page_only,
        bytes: source(&labels),
    })
    .collect();
    let mut file = tempfile::NamedTempFile::new().unwrap();
    compose("张敏", &materials, &font, file.as_file_mut()).unwrap();
    let merged = Document::load(file.path()).unwrap();
    assert_eq!(merged.get_pages().len(), 6);
    validate_source(&std::fs::read(file.path()).unwrap()).unwrap();
    let cover = merged.extract_text(&[1]).unwrap();
    assert!(
        cover.contains("个人科研佐证") && cover.contains("张敏"),
        "{cover}"
    );
    let toc = merged.extract_text(&[2]).unwrap();

    assert!(toc.contains("目录"));
    let compact: String = toc.chars().filter(|ch| !ch.is_whitespace()).collect();
    for entry in [
        "主持项目海洋调查立项通知3",
        "主持项目海洋调查任务书首页5",
        "主持项目海洋调查合同首页6",
    ] {
        assert!(compact.contains(entry), "{toc}");
    }
    for (number, expected) in [
        (3, "notice-one"),
        (4, "notice-two"),
        (5, "task-one"),
        (6, "contract-one"),
    ] {
        assert!(merged.extract_text(&[number]).unwrap().contains(expected));
    }
    for obj in merged.objects.values() {
        if let Ok(stream) = obj.as_stream() {
            let decoded = stream.decompressed_content().unwrap_or_default();
            assert!(!String::from_utf8_lossy(&decoded).contains("-hidden"));
        }
    }
}

#[test]
#[ignore = "requires a Chinese font file in LABTRACK_EVIDENCE_FONT_PATH"]
fn two_contents_pages_count_toward_material_start() {
    let font = PathBuf::from(std::env::var_os("LABTRACK_EVIDENCE_FONT_PATH").unwrap());
    let materials: Vec<_> = (1..=30)
        .map(|i| PdfMaterial {
            chapter: "论文".into(),
            title: format!("研究{i}"),
            label: "全文".into(),
            first_page_only: false,
            bytes: source(&[&format!("paper-{i}")]),
        })
        .collect();
    let mut file = tempfile::NamedTempFile::new().unwrap();
    compose("张敏", &materials, &font, file.as_file_mut()).unwrap();
    let doc = Document::load(file.path()).unwrap();
    let toc: String = doc
        .extract_text(&[2, 3])
        .unwrap()
        .chars()
        .filter(|ch| !ch.is_whitespace())
        .collect();
    assert!(
        toc.contains("论文研究1全文4") && toc.contains("论文研究30全文33"),
        "{toc}"
    );
    assert!(doc.extract_text(&[4]).unwrap().contains("paper-1"));
    assert!(doc.extract_text(&[33]).unwrap().contains("paper-30"));
    assert_eq!(doc.get_pages().len(), 33);
}

#[test]
fn broken_page_tree_is_rejected() {
    let mut doc = Document::load_mem(&source(&["sample"])).unwrap();
    let root = doc
        .catalog()
        .unwrap()
        .get(b"Pages")
        .unwrap()
        .as_reference()
        .unwrap();
    doc.get_dictionary_mut(root).unwrap().set("Parent", root);
    let mut bytes = Vec::new();
    doc.save_to(&mut bytes).unwrap();
    assert!(validate_source(&bytes).is_err());
}
