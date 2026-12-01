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

#[test]
fn retained_forms_resolve_scan_names_in_their_own_or_inherited_resources() {
    let mut doc = Document::load_mem(&source(&["first", "second"])).unwrap();
    let mut image = |bytes: &[u8]| {
        doc.add_object(Stream::new(
            dictionary! {
                "Type" => "XObject", "Subtype" => "Image", "Width" => 5, "Height" => 1,
                "ColorSpace" => "DeviceRGB", "BitsPerComponent" => 8,
            },
            bytes.to_vec(),
        ))
    };
    let kept = b"selected-scan-1";
    let omitted = b"excluded-scan-2";
    let another = b"another-scan--1";
    let first = image(kept);
    let second = image(omitted);
    let detail = image(another);
    let form = doc.add_object(Stream::new(
        dictionary! {
            "Type" => "XObject", "Subtype" => "Form",
            "BBox" => vec![0.into(), 0.into(), 200.into(), 200.into()],
        },
        b"q 200 0 0 200 0 0 cm /Scan1 Do Q".to_vec(),
    ));
    let detail_form = doc.add_object(Stream::new(dictionary! {
        "Type" => "XObject", "Subtype" => "Form",
        "BBox" => vec![0.into(), 0.into(), 200.into(), 200.into()],
        "Resources" => dictionary! { "XObject" => dictionary! { "Scan1" => detail, "Unused" => second }},
    }, b"q 200 0 0 200 0 0 cm /Scan1 Do Q".to_vec()));
    let resources = doc.add_object(dictionary! {
        "XObject" => dictionary! { "Delivery" => form, "Detail" => detail_form, "Scan1" => first, "Scan2" => second },
    });
    let root = page_root(&doc).unwrap();
    doc.get_dictionary_mut(root)
        .unwrap()
        .set("Resources", resources);
    for (&number, &page) in &doc.get_pages() {
        let bytes = if number == 1 {
            b"/Delivery Do q 1 0 0 1 180 180 cm /Detail Do Q".as_slice()
        } else {
            b"q 200 0 0 200 0 0 cm /Scan2 Do Q"
        };
        let content = doc.add_object(Stream::new(dictionary! {}, bytes.to_vec()));
        doc.get_dictionary_mut(page)
            .unwrap()
            .set("Contents", content);
    }
    keep_first_page(&mut doc).unwrap();
    let mut bytes = Vec::new();
    doc.save_to(&mut bytes).unwrap();
    let reopened = Document::load_mem(&bytes).unwrap();
    let images: Vec<_> = reopened
        .objects
        .values()
        .filter_map(|obj| obj.as_stream().ok())
        .filter(|stream| {
            stream.dict.get(b"Subtype").and_then(Object::as_name).ok() == Some(b"Image")
        })
        .map(|stream| stream.decompressed_content().unwrap())
        .collect();
    assert_eq!(images, [kept.as_slice(), another.as_slice()]);
    assert!(!bytes.windows(omitted.len()).any(|window| window == omitted));
}

#[test]
fn named_color_space_remains_available_to_an_inline_scan() {
    let mut doc = Document::load_mem(&source(&["cover", "extra"])).unwrap();
    let root = page_root(&doc).unwrap();
    let spaces = doc.add_object(dictionary! { "BrandRGB" => "DeviceRGB" });
    let resources = doc.add_object(dictionary! { "ColorSpace" => spaces });
    doc.get_dictionary_mut(root)
        .unwrap()
        .set("Resources", resources);
    let data = b"q 200 0 0 200 20 20 cm BI /W 1 /H 1 /BPC 8 /CS /BrandRGB ID \xff\x40\x20 EI Q";
    let content = doc.add_object(Stream::new(dictionary! {}, data.to_vec()));
    let page = doc.get_pages()[&1];
    doc.get_dictionary_mut(page)
        .unwrap()
        .set("Contents", content);
    keep_first_page(&mut doc).unwrap();
    let mut bytes = Vec::new();
    doc.save_to(&mut bytes).unwrap();
    let reopened = Document::load_mem(&bytes).unwrap();
    let page = reopened.get_pages()[&1];
    let resources = reopened
        .get_dictionary(page)
        .unwrap()
        .get_deref(b"Resources", &reopened)
        .unwrap()
        .as_dict()
        .unwrap();
    let colors = resources
        .get_deref(b"ColorSpace", &reopened)
        .unwrap()
        .as_dict()
        .unwrap();
    assert_eq!(
        colors
            .get_deref(b"BrandRGB", &reopened)
            .unwrap()
            .as_name()
            .unwrap(),
        b"DeviceRGB"
    );
    assert!(
        reopened
            .get_page_content(page)
            .windows(data.len())
            .any(|part| part == data)
    );
}
