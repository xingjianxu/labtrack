use std::{
    collections::{HashMap, HashSet, hash_map::Entry},
    fs::File,
    io::{Seek, SeekFrom},
    path::Path,
    sync::Arc,
};

use anyhow::{Context, Result, bail, ensure};
use krilla::{
    Document as TextDocument,
    geom::Point,
    page::PageSettings,
    surface::Surface,
    text::{Font, TextDirection},
};
use lopdf::{Dictionary, Document, Object, ObjectId, content::Content, dictionary};
use ttf_parser::Face;

pub(super) struct PdfMaterial {
    pub(super) chapter: String,
    pub(super) title: String,
    pub(super) label: String,
    pub(super) first_page_only: bool,
    pub(super) bytes: Vec<u8>,
}

pub(super) fn validate_source(bytes: &[u8]) -> Result<()> {
    read_source(bytes).map(|_| ())
}

fn page_root(doc: &Document) -> Result<ObjectId> {
    Ok(doc.catalog()?.get(b"Pages")?.as_reference()?)
}

fn read_source(bytes: &[u8]) -> Result<(Document, usize)> {
    let mut doc = Document::load_mem(bytes).context("无法解析 PDF")?;
    ensure!(
        !doc.is_encrypted() && !doc.was_encrypted(),
        "不支持加密 PDF"
    );
    let root = page_root(&doc)?;
    let mut seen = HashSet::new();
    let count = validate_pages(&doc, root, None, &mut seen, false, 0)?;
    ensure!(count > 0, "PDF 没有页面");

    // Carry only this page tree and the objects its pages use. Source document
    // outlines, attachments, open actions, metadata and old revisions are not
    // part of the selected evidence.
    let catalog = doc.trailer.get(b"Root")?.as_reference()?;
    *doc.catalog_mut()? = dictionary! { "Type" => "Catalog", "Pages" => root };
    doc.trailer = dictionary! { "Root" => catalog };
    doc.prune_objects();
    for reference in doc.traverse_objects(|_| {}) {
        ensure!(doc.objects.contains_key(&reference), "PDF 页面对象缺失");
    }
    Ok((doc, count))
}

fn validate_pages(
    doc: &Document,
    id: ObjectId,
    parent: Option<ObjectId>,
    seen: &mut HashSet<ObjectId>,
    inherited_box: bool,
    depth: usize,
) -> Result<usize> {
    ensure!(depth < 128 && seen.insert(id), "PDF 页树无效");
    let node = doc.get_dictionary(id)?;
    let actual_parent = node
        .get(b"Parent")
        .ok()
        .map(Object::as_reference)
        .transpose()?;
    ensure!(actual_parent == parent, "PDF 页面归属无效");
    let has_box = if node.has(b"MediaBox") {
        let rect = node.get_deref(b"MediaBox", doc)?.as_array()?;
        ensure!(rect.len() == 4, "PDF 页面尺寸无效");
        for edge in rect {
            doc.dereference(edge)?.1.as_float()?;
        }
        true
    } else {
        inherited_box
    };
    match node.get_type()? {
        b"Pages" => {
            let mut count = 0;
            for child in node.get_deref(b"Kids", doc)?.as_array()? {
                count += validate_pages(
                    doc,
                    child.as_reference()?,
                    Some(id),
                    seen,
                    has_box,
                    depth + 1,
                )?;
            }
            ensure!(
                node.get_deref(b"Count", doc)?.as_i64()? == count as i64,
                "PDF 页数无效"
            );
            Ok(count)
        }
        b"Page" => {
            ensure!(parent.is_some() && has_box, "PDF 页面缺少尺寸");
            if node.has(b"Contents") {
                let contents = node.get_deref(b"Contents", doc)?;
                let streams = match contents {
                    Object::Array(array) => array.as_slice(),
                    Object::Null => &[],
                    content => std::slice::from_ref(content),
                };
                for stream in streams {
                    let stream = doc.dereference(stream)?.1.as_stream()?;
                    if stream.dict.has(b"Filter") {
                        stream.decompressed_content_with_limit(
                            lopdf::DEFAULT_MAX_DECOMPRESSED_SIZE,
                        )?;
                    }
                }
            }
            Ok(1)
        }
        _ => bail!("PDF 页树类型无效"),
    }
}

pub(super) fn compose(
    subject_name: &str,
    materials: &[PdfMaterial],
    font_path: &Path,
    output: &mut File,
) -> Result<()> {
    ensure!(!materials.is_empty(), "没有可拼接的材料");
    let mut merged = Document::with_version("2.0");
    let root = merged.new_object_id();
    let mut trees = Vec::with_capacity(materials.len() + 1);
    let mut offsets = Vec::with_capacity(materials.len());
    let mut body_pages = 0;
    for material in materials {
        let (mut source, count) = read_source(&material.bytes)?;
        offsets.push(body_pages);
        if material.first_page_only && count > 1 {
            keep_first_page(&mut source)?;
            body_pages += 1;
        } else {
            body_pages += count;
        }
        trees.push(append_tree(&mut merged, source, root)?);
    }
    let (front, front_pages) = front_matter(subject_name, materials, &offsets, font_path)?;
    trees.insert(0, append_tree(&mut merged, front, root)?);
    merged.objects.insert(
        root,
        dictionary! {
            "Type" => "Pages", "Kids" => trees, "Count" => i64::try_from(body_pages + front_pages)?,
        }
        .into(),
    );
    let catalog = merged.add_object(dictionary! { "Type" => "Catalog", "Pages" => root });
    merged.trailer.set("Root", catalog);
    output.seek(SeekFrom::Start(0))?;
    output.set_len(0)?;
    merged.save_to(output)?;
    Ok(())
}

fn keep_first_page(doc: &mut Document) -> Result<()> {
    let mut pages = doc.page_iter();
    let mut child = pages.next().context("PDF 没有页面")?;
    let omitted: HashSet<_> = pages.collect();
    let page = child;
    let mut resources = doc.get_dictionary(page)?.get(b"Resources").ok().cloned();
    let root = page_root(doc)?;
    while child != root {
        let parent = doc.get_dictionary(child)?.get(b"Parent")?.as_reference()?;
        let node = doc.get_dictionary_mut(parent)?;
        let ancestor_resources = node.remove(b"Resources");
        if resources.is_none() {
            resources = ancestor_resources;
        }
        node.set("Kids", vec![Object::Reference(child)]);
        node.set("Count", 1);
        child = parent;
    }
    doc.get_dictionary_mut(page)?.set(
        "Resources",
        resources.unwrap_or_else(|| Dictionary::new().into()),
    );
    // Internal links on the retained page can point to a discarded page.
    // Sever those references before pruning or its content would still ship.
    doc.traverse_objects(|object| {
        if let Object::Reference(id) = object
            && omitted.contains(id)
        {
            *object = Object::Null;
        }
    });
    doc.prune_objects();
    prune_page_resources(doc, page)?;
    doc.prune_objects();
    Ok(())
}

// A resource dictionary is a lookup table. Following every reference in it
// would copy unused scans from other pages. Keep bindings used by drawing
// operators, including those inside nested forms, patterns and appearances.
fn prune_page_resources(doc: &mut Document, page: ObjectId) -> Result<()> {
    let mut tables = Vec::new();
    for object in doc.objects.values_mut() {
        indirect_resource_tables(object, &mut doc.max_id, &mut tables)?;
    }
    doc.objects.extend(tables);
    let scope = doc
        .get_dictionary(page)?
        .get(b"Resources")?
        .as_reference()?;
    let mut usage = ResourceUsage {
        doc,
        tables: HashMap::new(),
        visited: HashSet::new(),
    };
    usage.visit(&page.into(), scope, 0)?;
    for (id, table) in usage.tables {
        doc.objects.insert(id, table.into());
    }
    Ok(())
}

// Give inline tables the same stable identity as indirect tables. Two drawn
// objects sharing a table contribute their bindings to the same result.
fn indirect_resource_tables(
    object: &mut Object,
    max_id: &mut u32,
    tables: &mut Vec<(ObjectId, Object)>,
) -> Result<()> {
    let dict = match object {
        Object::Dictionary(dict) => dict,
        Object::Stream(stream) => &mut stream.dict,
        Object::Array(items) => {
            for item in items {
                indirect_resource_tables(item, max_id, tables)?;
            }
            return Ok(());
        }
        _ => return Ok(()),
    };
    for (name, value) in dict.iter_mut() {
        indirect_resource_tables(value, max_id, tables)?;
        if name == b"Resources" && matches!(value, Object::Dictionary(_)) {
            *max_id = max_id.checked_add(1).context("PDF 对象过多")?;
            let id = (*max_id, 0);
            tables.push((id, std::mem::replace(value, id.into())));
        }
    }
    Ok(())
}

struct ResourceUsage<'a> {
    doc: &'a Document,
    tables: HashMap<ObjectId, Dictionary>,
    visited: HashSet<(ObjectId, ObjectId)>,
}

impl ResourceUsage<'_> {
    fn retain(
        &mut self,
        scope: ObjectId,
        category: &[u8],
        name: &[u8],
        depth: usize,
    ) -> Result<()> {
        let Some(value) = self
            .doc
            .get_dictionary(scope)?
            .get_deref(category, self.doc)
            .ok()
            .and_then(|table| table.as_dict().ok())
            .and_then(|table| table.get(name).ok())
        else {
            return Ok(());
        };
        let table = self.tables.entry(scope).or_default();
        if !table.has(category) {
            table.set(category, Dictionary::new());
        }
        let bindings = table.get_mut(category)?.as_dict_mut()?;
        if !bindings.has(name) {
            bindings.set(name, value.clone());
            self.visit(value, scope, depth + 1)?;
        }
        Ok(())
    }

    fn content(&mut self, bytes: &[u8], scope: ObjectId, depth: usize) -> Result<()> {
        for op in Content::decode_strict(bytes)?.operations {
            let (category, operand): (&[u8], _) = match op.operator.as_str() {
                "Do" => (b"XObject", op.operands.first()),
                "Tf" => (b"Font", op.operands.first()),
                "gs" => (b"ExtGState", op.operands.first()),
                "CS" | "cs" => (b"ColorSpace", op.operands.first()),
                "SCN" | "scn" => (b"Pattern", op.operands.last()),
                "sh" => (b"Shading", op.operands.first()),
                "BDC" | "DP" => (b"Properties", op.operands.get(1)),
                "BI" => {
                    if let Some(Object::Stream(image)) = op.operands.first() {
                        self.color_spaces(&image.dict, scope, depth)?;
                    } else if let Ok(colors) = self
                        .doc
                        .get_dictionary(scope)?
                        .get_deref(b"ColorSpace", self.doc)
                    {
                        // lopdf can skip the dictionary for a filtered or named-colour
                        // inline image. Its original bytes still use this colour scope.
                        for (name, _) in colors.as_dict()?.iter() {
                            self.retain(scope, b"ColorSpace", name, depth)?;
                        }
                    }
                    continue;
                }
                _ => continue,
            };
            if let Some(Object::Name(name)) = operand {
                self.retain(scope, category, name, depth)?;
            }
        }
        Ok(())
    }

    fn color_spaces(&mut self, dict: &Dictionary, scope: ObjectId, depth: usize) -> Result<()> {
        for key in [b"ColorSpace".as_slice(), b"CS"] {
            if let Ok(Object::Name(name)) = dict.get_deref(key, self.doc) {
                self.retain(scope, b"ColorSpace", name, depth)?;
            }
        }
        Ok(())
    }

    fn visit(&mut self, object: &Object, inherited: ObjectId, depth: usize) -> Result<()> {
        ensure!(depth < 256, "PDF 资源嵌套过深");
        let (id, object) = self.doc.dereference(object)?;
        if let Some(id) = id
            && !self.visited.insert((id, inherited))
        {
            return Ok(());
        }
        let dict = match object {
            Object::Dictionary(dict) => dict,
            Object::Stream(stream) => &stream.dict,
            Object::Array(items) => {
                for item in items {
                    self.visit(item, inherited, depth + 1)?;
                }
                return Ok(());
            }
            _ => return Ok(()),
        };
        let mut scope = inherited;
        if let Ok(resources) = dict.get(b"Resources") {
            scope = resources.as_reference()?;
            if let Entry::Vacant(entry) = self.tables.entry(scope) {
                entry.insert(Dictionary::new());
                // Device colour operators and images implicitly consult these.
                for name in [b"DefaultGray".as_slice(), b"DefaultRGB", b"DefaultCMYK"] {
                    self.retain(scope, b"ColorSpace", name, depth)?;
                }
            }
        }
        self.color_spaces(dict, scope, depth)?;
        let subtype = dict
            .get(b"Subtype")
            .and_then(Object::as_name)
            .unwrap_or_default();
        if dict.has_type(b"Page") {
            let data = self.doc.get_page_content_with_limit(
                id.context("PDF 页面无效")?,
                lopdf::DEFAULT_MAX_DECOMPRESSED_SIZE,
            )?;
            self.content(&data, scope, depth)?;
        } else if let Object::Stream(stream) = object
            && (subtype == b"Form"
                || dict.get(b"PatternType").and_then(Object::as_i64).ok() == Some(1))
        {
            self.content(
                &stream.decompressed_content_with_limit(lopdf::DEFAULT_MAX_DECOMPRESSED_SIZE)?,
                scope,
                depth,
            )?;
        } else if subtype == b"Type3" {
            let glyphs = dict.get_deref(b"CharProcs", self.doc)?.as_dict()?;
            for (_, glyph) in glyphs.iter() {
                let stream = self.doc.dereference(glyph)?.1.as_stream()?;
                self.content(
                    &stream
                        .decompressed_content_with_limit(lopdf::DEFAULT_MAX_DECOMPRESSED_SIZE)?,
                    scope,
                    depth,
                )?;
            }
        }
        for (key, value) in dict.iter() {
            if key != b"Resources" && !(key == b"Parent" && dict.has_type(b"Page")) {
                self.visit(value, scope, depth + 1)?;
            }
        }
        Ok(())
    }
}

fn append_tree(merged: &mut Document, mut source: Document, root: ObjectId) -> Result<Object> {
    // Keep the original hierarchy: inherited MediaBox, CropBox, Rotate and
    // Resources continue to resolve at the nearest ancestor.
    source.renumber_objects_with(merged.max_id.checked_add(1).context("PDF 对象过多")?);
    let pages = page_root(&source)?;
    let catalog = source.trailer.get(b"Root")?.as_reference()?;
    source.objects.remove(&catalog);
    source.get_dictionary_mut(pages)?.set("Parent", root);
    merged.max_id = source.max_id;
    merged.objects.append(&mut source.objects);
    Ok(pages.into())
}

const TOC_LINES_PER_PAGE: usize = 29;

fn front_matter(
    name: &str,
    materials: &[PdfMaterial],
    offsets: &[usize],
    font_path: &Path,
) -> Result<(Document, usize)> {
    let data = Arc::new(std::fs::read(font_path).context("无法读取佐证中文字体")?);
    let font = Font::new(data.clone().into(), 0).context("无法加载佐证中文字体")?;
    let face = Face::parse(&data, 0).context("无法读取佐证字体度量")?;
    let mut text_doc = TextDocument::new();
    let a4 = PageSettings::from_wh(595.0, 842.0).expect("valid A4 dimensions");

    let mut page = text_doc.start_page_with(a4.clone());
    let mut surface = page.surface();
    draw(&mut surface, &font, 54.0, 290.0, 32.0, "个人科研佐证");
    for (i, line) in wrap(name, &face, 20.0, 480.0)?.iter().enumerate() {
        draw(
            &mut surface,
            &font,
            54.0,
            355.0 + i as f32 * 30.0,
            20.0,
            line,
        );
    }
    surface.finish();
    page.finish();

    let mut lines = Vec::new();
    for (m, &offset) in materials.iter().zip(offsets) {
        let entry = format!("{}　{}　{}", m.chapter, m.title, m.label);
        for (i, line) in wrap(&entry, &face, 13.0, 438.0)?.into_iter().enumerate() {
            lines.push((line, (i == 0).then_some(offset)));
        }
    }
    let front_pages = 1 + lines.len().div_ceil(TOC_LINES_PER_PAGE);
    for (index, chunk) in lines.chunks(TOC_LINES_PER_PAGE).enumerate() {
        let mut page = text_doc.start_page_with(a4.clone());
        let mut surface = page.surface();
        draw(&mut surface, &font, 54.0, 67.0, 24.0, "目录");
        for (row, (line, offset)) in chunk.iter().enumerate() {
            let y = 114.0 + row as f32 * 23.0;
            draw(&mut surface, &font, 54.0, y, 13.0, line);
            if let Some(offset) = offset {
                draw(
                    &mut surface,
                    &font,
                    508.0,
                    y,
                    13.0,
                    &(front_pages + offset + 1).to_string(),
                );
            }
        }
        draw(
            &mut surface,
            &font,
            285.0,
            803.0,
            11.0,
            &(index + 2).to_string(),
        );
        surface.finish();
        page.finish();
    }
    let bytes = text_doc.finish().context("无法生成佐证封面和目录")?;
    Ok((Document::load_mem(&bytes)?, front_pages))
}

fn wrap(text: &str, face: &Face<'_>, size: f32, width: f32) -> Result<Vec<String>> {
    let mut lines = Vec::new();
    let mut line = String::new();
    let mut advance = 0.0;
    for ch in text.chars() {
        let ch = if ch.is_control() { ' ' } else { ch };
        let glyph = face
            .glyph_index(ch)
            .with_context(|| format!("佐证字体缺少字符 {ch}"))?;
        let dx = f32::from(face.glyph_hor_advance(glyph).context("字体缺少字宽")?) * size
            / f32::from(face.units_per_em());
        if advance + dx > width && !line.is_empty() {
            lines.push(std::mem::take(&mut line));
            advance = 0.0;
        }
        line.push(ch);
        advance += dx;
    }
    lines.push(line);
    Ok(lines)
}

fn draw(surface: &mut Surface<'_>, font: &Font, x: f32, y: f32, size: f32, text: &str) {
    surface.draw_text(
        Point::from_xy(x, y),
        font.clone(),
        size,
        text,
        false,
        TextDirection::Auto,
    );
}

#[cfg(test)]
mod tests;
