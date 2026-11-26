//! Installed font resolution for every Huelith editor and native video output.
//! A requested named face must not silently turn into a generic sans-serif face.
use std::sync::{Mutex, OnceLock};

fn database() -> &'static Mutex<fontdb::Database> {
    static DATABASE: OnceLock<Mutex<fontdb::Database>> = OnceLock::new();
    DATABASE.get_or_init(|| {
        let mut db = fontdb::Database::new();
        db.load_system_fonts();
        Mutex::new(db)
    })
}

fn canonical_name(family: &str) -> &str {
    family.trim().trim_matches(|c: char| c == '\'' || c == '"')
}

fn best_face(db: &fontdb::Database, family: &str, weight: u16, italic: bool) -> Option<fontdb::ID> {
    let name = canonical_name(family);
    if name.is_empty() { return None; }
    db.faces().filter(|face| {
        face.families.iter().any(|(candidate, _)| candidate.eq_ignore_ascii_case(name))
            || face.post_script_name.eq_ignore_ascii_case(name)
    }).min_by_key(|face| {
        // Prefer the user's actual installed family over silently consulting
        // fontdb's CSS generic fallback. Prefer real italic/bold faces when present.
        let style_penalty = if italic {
            if face.style == fontdb::Style::Italic { 0u32 }
            else if face.style == fontdb::Style::Oblique { 1 }
            else { 2000 }
        } else if face.style == fontdb::Style::Normal { 0 } else { 2000 };
        style_penalty + (i32::from(face.weight.0) - i32::from(weight)).unsigned_abs()
    }).map(|face| face.id)
}

pub fn installed_families() -> Vec<String> {
    let Ok(db) = database().lock() else { return Vec::new(); };
    let mut names = std::collections::BTreeSet::new();
    for face in db.faces() {
        for (name, _) in &face.families {
            if !name.trim().is_empty() { names.insert(name.trim().to_owned()); }
        }
    }
    names.into_iter().collect()
}

/// Refresh after the user installs a font while Huelith is running.
pub fn refresh_installed_families() -> Vec<String> {
    if let Ok(mut db) = database().lock() {
        let mut updated = fontdb::Database::new();
        updated.load_system_fonts();
        *db = updated;
    }
    installed_families()
}

/// Load one exact installed face, preserving its collection index. The browser
/// only receives bytes for a font explicitly selected by the user.
pub fn font_bytes(family: &str, weight: u16, italic: bool) -> Result<(Vec<u8>, u32), String> {
    let db = database().lock().map_err(|_| "System font catalog unavailable".to_string())?;
    let id = best_face(&db, family, weight, italic)
        .ok_or_else(|| format!("Font '{family}' is not installed. Install it, then refresh fonts."))?;
    let (bytes, collection_index) = db.with_face_data(id, |data, index| (data.to_vec(), index))
        .ok_or_else(|| format!("Unable to read installed font '{family}'"))?;
    // Native font files can be huge, particularly variable CJK fonts. Never
    // transfer unbounded font data across the WebView IPC bridge.
    if bytes.len() > 32 * 1024 * 1024 {
        return Err(format!("Font '{family}' exceeds the 32 MiB live font limit"));
    }
    Ok((bytes, collection_index))
}

#[cfg(test)]
pub fn has_exact_family(family: &str) -> bool {
    database().lock().ok().is_some_and(|db| best_face(&db, family, 400, false).is_some())
}

#[cfg(test)]
mod tests {
    #[test]
    fn missing_fonts_cannot_resolve_to_sans_serif() {
        assert!(!super::has_exact_family("HUELITH_FONT_THAT_CANNOT_EXIST_000000"));
    }
    #[test]
    fn catalog_provides_sanitized_names() {
        assert!(super::installed_families().iter().all(|s| !s.trim().is_empty()));
    }
}
