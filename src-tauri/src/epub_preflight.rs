// SPDX-License-Identifier: MPL-2.0
//! Structural and rights preflight for untrusted EPUB bytes.
//!
//! Mirrors `src/lib/epub-validation.ts` and must never accept an archive that
//! validator rejects. The archive is read from its central directory without
//! extracting content; only the 20-byte `mimetype` entry is inflated, into a
//! fixed buffer. Anything two ZIP parsers could read differently is refused.
//!
//! Some refusals are intentionally stricter than the TypeScript validator, even
//! though ordinary tools can produce such archives:
//! - bytes before the first record or after the end record, and gaps between
//!   records, which can hide content from one parser but not another;
//! - ZIP64 fields, which no publication within the size limits needs;
//! - control characters in entry names.

use crate::library_store::MAX_BOOK_BYTES;
use flate2::{Crc, Decompress, FlushDecompress, Status};
use std::collections::HashSet;

const MAX_ENTRIES: usize = 5000;
const MAX_ENTRY_BYTES: u32 = 32 * 1024 * 1024;
const MAX_EXPANDED_BYTES: u64 = 200 * 1024 * 1024;
const MIMETYPE: &[u8] = b"application/epub+zip";
/// Output window for inflating one entry; it never scales with a declaration.
const INFLATE_WINDOW: usize = 8 * 1024;

const END_SIGNATURE: &[u8] = b"PK\x05\x06";
const END_LENGTH: usize = 22;
const CENTRAL_SIGNATURE: u32 = 0x0201_4b50;
const LOCAL_SIGNATURE: u32 = 0x0403_4b50;
const DESCRIPTOR_SIGNATURE: u32 = 0x0807_4b50;
const LOCAL_LENGTH: usize = 30;

/// Encrypted, strong-encryption and masked-header general purpose bits.
const FLAGS_ENCRYPTION: u16 = 0x2041;
/// Deflate level (bits 1-2), data descriptor (3), UTF-8 names (11) and the
/// reserved "enhanced deflating" bit (4). Some publisher tools set bit 4 on
/// every entry; readers ignore it, because the method field alone selects the
/// decoder, so it cannot make two parsers disagree.
const FLAGS_SUPPORTED: u16 = 0x081e;
const FLAG_DESCRIPTOR: u16 = 0x0008;
const FLAG_UTF8: u16 = 0x0800;
const METHOD_STORED: u16 = 0;
const METHOD_DEFLATED: u16 = 8;

/// Upper half of code page 437, the ZIP name encoding without the UTF-8 flag.
const CP437_HIGH: [char; 128] = [
    'Ç', 'ü', 'é', 'â', 'ä', 'à', 'å', 'ç', 'ê', 'ë', 'è', 'ï', 'î', 'ì', 'Ä', 'Å', 'É', 'æ', 'Æ',
    'ô', 'ö', 'ò', 'û', 'ù', 'ÿ', 'Ö', 'Ü', '¢', '£', '¥', '₧', 'ƒ', 'á', 'í', 'ó', 'ú', 'ñ', 'Ñ',
    'ª', 'º', '¿', '⌐', '¬', '½', '¼', '¡', '«', '»', '░', '▒', '▓', '│', '┤', '╡', '╢', '╖', '╕',
    '╣', '║', '╗', '╝', '╜', '╛', '┐', '└', '┴', '┬', '├', '─', '┼', '╞', '╟', '╚', '╔', '╩', '╦',
    '╠', '═', '╬', '╧', '╨', '╤', '╥', '╙', '╘', '╒', '╓', '╫', '╪', '┘', '┌', '█', '▄', '▌', '▐',
    '▀', 'α', 'ß', 'Γ', 'π', 'Σ', 'σ', 'µ', 'τ', 'Φ', 'Θ', 'Ω', 'δ', '∞', 'φ', 'ε', '∩', '≡', '±',
    '≥', '≤', '⌠', '⌡', '÷', '≈', '°', '∙', '·', '√', 'ⁿ', '²', '■', ' ',
];

/// Why publication bytes were refused.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Rejection {
    /// Not a ZIP archive, an unsupported ZIP feature, or an ambiguous layout.
    Malformed,
    /// Encrypted entry or rights-management file.
    Protected,
    /// Unsafe, undecodable or duplicate entry name.
    UnsafePath,
    /// File, entry count or expanded size over the bounds.
    Limits,
    /// A readable archive that is not an EPUB publication.
    NotEpub,
}

/// Header fields that the central and local records of one entry must share.
#[derive(Clone, Copy)]
struct Header {
    flags: u16,
    method: u16,
    crc: u32,
    compressed: u32,
    expanded: u32,
}

struct Entry<'a> {
    header: Header,
    raw_name: &'a [u8],
    /// The name the TypeScript reader sees.
    name: String,
    /// The header name, when a Unicode path field replaces it with another.
    header_name: Option<String>,
    /// Bytes behind `name`: the Unicode path field if present, else the header.
    name_bytes: &'a [u8],
    external_attributes: u32,
    local_offset: usize,
}

/// Accept only bytes that are a supported, unprotected EPUB archive.
///
/// # Errors
///
/// Returns the first [`Rejection`] found. No input panics, and no allocation
/// depends on a declared size.
pub(crate) fn validate_epub(bytes: &[u8]) -> Result<(), Rejection> {
    if bytes.len() > MAX_BOOK_BYTES {
        return Err(Rejection::Limits);
    }
    let directory = locate_directory(bytes)?;
    let mut entries = read_directory(bytes, &directory)?;
    check_names_and_sizes(&entries)?;
    // Records must tile the space before the directory, so no byte can hide a
    // second local header that a streaming parser would read instead.
    entries.sort_unstable_by_key(|entry| entry.local_offset);
    let mut expected_offset = 0;
    let mut mimetype_found = false;
    for (index, entry) in entries.iter().enumerate() {
        if entry.local_offset != expected_offset {
            return Err(Rejection::Malformed);
        }
        let next_offset = entries
            .get(index + 1)
            .map_or(directory.offset, |next| next.local_offset);
        let data = entry_data(bytes, entry, next_offset)?;
        if entry.name == "mimetype" {
            check_mimetype(entry, data)?;
            mimetype_found = true;
        } else if entry.header.method == METHOD_DEFLATED {
            // A stored entry's size was already tied to its data by `check_header`.
            inflate_declared(data, entry.header.expanded, None).1?;
        }
        expected_offset = next_offset;
    }
    let has_container = entries.iter().any(|e| e.name == "META-INF/container.xml");
    if expected_offset != directory.offset || !mimetype_found || !has_container {
        return Err(Rejection::NotEpub);
    }
    Ok(())
}

/// Inflate one named entry of an archive, refusing one that declares more than
/// `max_bytes`.
///
/// Meant for bytes that [`validate_epub`] already accepted: it walks the same
/// central directory and local record checks, then reads only the requested
/// entry, so the inflated size is the declared one and never exceeds the bound.
/// `Ok(None)` means the archive has no entry of that exact name.
///
/// # Errors
///
/// Returns [`Rejection::Limits`] when the entry declares more than `max_bytes`,
/// and the structural [`Rejection`] when the archive or the entry is malformed.
pub(crate) fn read_entry(
    bytes: &[u8],
    name: &str,
    max_bytes: usize,
) -> Result<Option<Vec<u8>>, Rejection> {
    let directory = locate_directory(bytes)?;
    let mut entries = read_directory(bytes, &directory)?;
    // Each record ends where the next one starts, as in `validate_epub`.
    entries.sort_unstable_by_key(|entry| entry.local_offset);
    let Some((index, entry)) = entries
        .iter()
        .enumerate()
        .find(|(_, entry)| entry.name == name)
    else {
        return Ok(None);
    };
    let expanded = usize::try_from(entry.header.expanded).map_err(|_| Rejection::Limits)?;
    if expanded > max_bytes {
        return Err(Rejection::Limits);
    }
    let next_offset = entries
        .get(index + 1)
        .map_or(directory.offset, |next| next.local_offset);
    let data = entry_data(bytes, entry, next_offset)?;
    if entry.header.method == METHOD_STORED {
        return Ok(Some(data.to_vec()));
    }
    let mut inflated = Vec::with_capacity(expanded);
    inflate_declared(data, entry.header.expanded, Some(&mut inflated)).1?;
    Ok(Some(inflated))
}

struct Directory {
    offset: usize,
    size: usize,
    count: usize,
}

/// Find the single end record. Other parsers take the last signature, so it
/// must also be the only position whose comment reaches the end of the file.
fn locate_directory(bytes: &[u8]) -> Result<Directory, Rejection> {
    let latest = bytes
        .len()
        .checked_sub(END_LENGTH)
        .ok_or(Rejection::Malformed)?;
    let earliest = latest.saturating_sub(usize::from(u16::MAX));
    let is_signature = |at: &usize| slice(bytes, *at, 4) == Ok(END_SIGNATURE);
    let reaches_end = |at: &usize| {
        u16_at(bytes, at + 20).map(|comment| at + END_LENGTH + usize::from(comment))
            == Ok(bytes.len())
    };
    let mut candidates = (earliest..=latest).rev().filter(is_signature);
    let end = candidates
        .next()
        .filter(reaches_end)
        .ok_or(Rejection::Malformed)?;
    if candidates.any(|at| reaches_end(&at)) {
        return Err(Rejection::Malformed);
    }
    let disks = (u16_at(bytes, end + 4)?, u16_at(bytes, end + 6)?);
    let (on_disk, total) = (u16_at(bytes, end + 8)?, u16_at(bytes, end + 10)?);
    let size = usize_at(bytes, end + 12)?;
    let offset = usize_at(bytes, end + 16)?;
    // A saturated (ZIP64) value can never satisfy the adjacency check below.
    if disks != (0, 0)
        || on_disk != total
        || total == u16::MAX
        || offset.checked_add(size) != Some(end)
    {
        return Err(Rejection::Malformed);
    }
    let count = usize::from(total);
    if count > MAX_ENTRIES {
        return Err(Rejection::Limits);
    }
    Ok(Directory {
        offset,
        size,
        count,
    })
}

/// Read exactly the declared records, which must fill the directory.
fn read_directory<'a>(bytes: &'a [u8], directory: &Directory) -> Result<Vec<Entry<'a>>, Rejection> {
    let records = slice(bytes, directory.offset, directory.size)?;
    let mut entries = Vec::with_capacity(directory.count);
    let mut at = 0;
    for _ in 0..directory.count {
        let (entry, length) = read_record(slice(records, at, records.len() - at)?)?;
        entries.push(entry);
        at += length;
    }
    if at != records.len() {
        return Err(Rejection::Malformed);
    }
    Ok(entries)
}

/// Parse one central directory record and return its total length.
fn read_record(record: &[u8]) -> Result<(Entry<'_>, usize), Rejection> {
    if u32_at(record, 0)? != CENTRAL_SIGNATURE {
        return Err(Rejection::Malformed);
    }
    let header = Header {
        flags: u16_at(record, 8)?,
        method: u16_at(record, 10)?,
        crc: u32_at(record, 16)?,
        compressed: u32_at(record, 20)?,
        expanded: u32_at(record, 24)?,
    };
    let name_length = usize::from(u16_at(record, 28)?);
    let extra_length = usize::from(u16_at(record, 30)?);
    let comment_length = usize::from(u16_at(record, 32)?);
    let raw_name = slice(record, 46, name_length)?;
    let extra = slice(record, 46 + name_length, extra_length)?;
    let length = 46 + name_length + extra_length + comment_length;
    check_header(header)?;
    if u16_at(record, 34)? != 0 || length > record.len() {
        return Err(Rejection::Malformed);
    }
    let fields = check_extra(extra, raw_name)?;
    let flagged = header.flags & FLAG_UTF8 != 0;
    let name_bytes = fields.unicode_path.unwrap_or(raw_name);
    let renamed = name_bytes != raw_name;
    // The TypeScript reader ignores the field on a UTF-8 flagged entry.
    if renamed && flagged {
        return Err(Rejection::Malformed);
    }
    let name = decode_name(name_bytes, flagged || fields.unicode_path.is_some())?;
    // zip.js reads a Unix mode from this field, which can make it a directory.
    if fields.has_unix_data && name == "mimetype" {
        return Err(Rejection::NotEpub);
    }
    let entry = Entry {
        header,
        raw_name,
        name,
        header_name: renamed.then(|| decode_name(raw_name, false)).transpose()?,
        name_bytes,
        external_attributes: u32_at(record, 38)?,
        local_offset: usize_at(record, 42)?,
    };
    Ok((entry, length))
}

fn check_header(header: Header) -> Result<(), Rejection> {
    if header.flags & FLAGS_ENCRYPTION != 0 {
        return Err(Rejection::Protected);
    }
    let supported = header.flags & !FLAGS_SUPPORTED == 0
        && match header.method {
            METHOD_STORED => header.compressed == header.expanded,
            method => method == METHOD_DEFLATED,
        }
        && header.compressed != u32::MAX;
    supported.then_some(()).ok_or(Rejection::Malformed)
}

/// The extra field content that affects how an entry is read.
#[derive(Default)]
struct ExtraFields<'a> {
    unicode_path: Option<&'a [u8]>,
    has_unix_data: bool,
}

/// Refuse extra fields that change how an entry is read, or that make the
/// TypeScript parser throw, and collect those the caller must apply.
fn check_extra<'a>(mut extra: &'a [u8], raw_name: &[u8]) -> Result<ExtraFields<'a>, Rejection> {
    let mut fields = ExtraFields::default();
    // Fewer than four trailing bytes are alignment padding.
    while extra.len() >= 4 {
        let id = u16_at(extra, 0)?;
        let length = usize::from(u16_at(extra, 2)?);
        let data = slice(extra, 4, length)?;
        match id {
            // AES encryption.
            0x9901 => return Err(Rejection::Protected),
            // ZIP64, and the ASi field other extractors use to redefine entry types.
            0x0001 | 0x756e => return Err(Rejection::Malformed),
            // Extended timestamp and Unicode comment have mandatory leading bytes.
            0x5455 if data.is_empty() => return Err(Rejection::Malformed),
            0x6375 if data.len() < 5 => return Err(Rejection::Malformed),
            0x7855 => fields.has_unix_data |= !data.is_empty(),
            // Unicode path: the CRC ties it to the header name, and a second
            // field would leave the effective name to parser choice.
            0x7075 => {
                let mut crc = Crc::new();
                crc.update(raw_name);
                if data.first() != Some(&1)
                    || u32_at(data, 1)? != crc.sum()
                    || fields.unicode_path.is_some()
                {
                    return Err(Rejection::Malformed);
                }
                fields.unicode_path = data.get(5..);
            }
            _ => {}
        }
        extra = slice(extra, 4 + length, extra.len() - 4 - length)?;
    }
    Ok(fields)
}

/// Decode a name exactly as the TypeScript reader does, so that path and
/// duplicate checks compare the same strings.
fn decode_name(raw: &[u8], utf8: bool) -> Result<String, Rejection> {
    if raw.is_empty() || raw.iter().any(u8::is_ascii_control) {
        return Err(Rejection::UnsafePath);
    }
    if utf8 {
        let name = std::str::from_utf8(raw).map_err(|_| Rejection::UnsafePath)?;
        // A leading byte order mark would be stripped by the TypeScript decoder.
        if name.starts_with('\u{feff}') {
            return Err(Rejection::UnsafePath);
        }
        return Ok(name.to_owned());
    }
    raw.iter()
        .map(|&byte| match byte.checked_sub(0x80) {
            None => Ok(char::from(byte)),
            Some(high) => CP437_HIGH
                .get(usize::from(high))
                .copied()
                .ok_or(Rejection::UnsafePath),
        })
        .collect()
}

fn check_names_and_sizes(entries: &[Entry<'_>]) -> Result<(), Rejection> {
    let mut seen = HashSet::with_capacity(entries.len());
    let mut seen_headers = HashSet::with_capacity(entries.len());
    let mut total = 0_u64;
    for entry in entries {
        // Parsers that ignore Unicode path fields see the header names.
        if !seen.insert(entry.name.as_str()) || !seen_headers.insert(entry.raw_name) {
            return Err(Rejection::UnsafePath);
        }
        check_path(&entry.name)?;
        if let Some(header_name) = &entry.header_name {
            check_path(header_name)?;
        }
        total += u64::from(entry.header.expanded);
        if entry.header.expanded > MAX_ENTRY_BYTES || total > MAX_EXPANDED_BYTES {
            return Err(Rejection::Limits);
        }
    }
    Ok(())
}

fn check_path(name: &str) -> Result<(), Rejection> {
    if name.starts_with('/') || name.contains('\\') || name.split('/').any(|part| part == "..") {
        return Err(Rejection::UnsafePath);
    }
    let file = name.rsplit('/').next().unwrap_or(name);
    let protected = ["encryption.xml", "rights.xml", "license.lcpl"]
        .iter()
        .any(|protected| file.eq_ignore_ascii_case(protected));
    (!protected).then_some(()).ok_or(Rejection::Protected)
}

/// Check that the local record agrees with the central one and ends exactly at
/// `next_offset`, then return the entry's compressed data.
fn entry_data<'a>(
    bytes: &'a [u8],
    entry: &Entry<'_>,
    next_offset: usize,
) -> Result<&'a [u8], Rejection> {
    let record = next_offset
        .checked_sub(entry.local_offset)
        .ok_or(Rejection::Malformed)
        .and_then(|length| slice(bytes, entry.local_offset, length))?;
    let central = entry.header;
    let described = central.flags & FLAG_DESCRIPTOR != 0;
    // With a data descriptor the local values may be left as zero.
    let agrees = |local: u32, value: u32| local == value || (described && local == 0);
    let name_length = usize::from(u16_at(record, 26)?);
    let extra_length = usize::from(u16_at(record, 28)?);
    let data_start = LOCAL_LENGTH + name_length + extra_length;
    if u32_at(record, 0)? != LOCAL_SIGNATURE
        || u16_at(record, 6)? != central.flags
        || u16_at(record, 8)? != central.method
        || !agrees(u32_at(record, 14)?, central.crc)
        || !agrees(u32_at(record, 18)?, central.compressed)
        || !agrees(u32_at(record, 22)?, central.expanded)
        || slice(record, LOCAL_LENGTH, name_length)? != entry.raw_name
    {
        return Err(Rejection::Malformed);
    }
    let local_extra = slice(record, LOCAL_LENGTH + name_length, extra_length)?;
    // A local Unicode path field may be absent, but must not name anything else.
    if check_extra(local_extra, entry.raw_name)?
        .unicode_path
        .is_some_and(|path| path != entry.name_bytes)
    {
        return Err(Rejection::Malformed);
    }
    let compressed = usize::try_from(central.compressed).map_err(|_| Rejection::Malformed)?;
    let data = slice(record, data_start, compressed)?;
    let trailer = slice(
        record,
        data_start + compressed,
        record.len() - data_start - compressed,
    )?;
    check_descriptor(trailer, central, described)?;
    Ok(data)
}

/// The bytes after the data are either nothing or one matching descriptor,
/// with or without its optional signature.
fn check_descriptor(trailer: &[u8], central: Header, described: bool) -> Result<(), Rejection> {
    let fields = match (described, trailer.len()) {
        (false, 0) => return Ok(()),
        (true, 12) => trailer,
        (true, 16) if u32_at(trailer, 0)? == DESCRIPTOR_SIGNATURE => slice(trailer, 4, 12)?,
        _ => return Err(Rejection::Malformed),
    };
    let values = [u32_at(fields, 0)?, u32_at(fields, 4)?, u32_at(fields, 8)?];
    (values == [central.crc, central.compressed, central.expanded])
        .then_some(())
        .ok_or(Rejection::Malformed)
}

/// Inflate one deflated entry through a fixed window and require that it
/// produces exactly `declared` bytes from exactly all of `data`.
///
/// The window is clipped to one byte past the declaration, so an entry that
/// overruns is halted at byte `declared + 1` and no allocation or work
/// follows the declared size. Returns the bytes produced alongside the verdict.
///
/// With a `sink`, the produced bytes are appended to it as they are inflated, so
/// the sink never holds more than `declared + 1` bytes; its content is meaningful
/// only when the verdict is `Ok`.
fn inflate_declared(
    data: &[u8],
    declared: u32,
    mut sink: Option<&mut Vec<u8>>,
) -> (u64, Result<(), Rejection>) {
    let declared = u64::from(declared);
    let mut window = [0_u8; INFLATE_WINDOW];
    let mut inflater = Decompress::new(false);
    loop {
        let (consumed, before) = (inflater.total_in(), inflater.total_out());
        let room = usize::try_from(declared + 1 - before)
            .map_or(INFLATE_WINDOW, |r| r.min(INFLATE_WINDOW));
        let input = usize::try_from(consumed).ok().and_then(|at| data.get(at..));
        let (Some(input), Some(output)) = (input, window.get_mut(..room)) else {
            return (before, Err(Rejection::Malformed));
        };
        let status = inflater.decompress(input, output, FlushDecompress::None);
        let produced = inflater.total_out();
        if produced > declared {
            return (produced, Err(Rejection::Malformed));
        }
        let fresh = usize::try_from(produced - before)
            .ok()
            .and_then(|n| window.get(..n));
        if let (Some(sink), Some(fresh)) = (sink.as_deref_mut(), fresh) {
            sink.extend_from_slice(fresh);
        }
        let progressed = inflater.total_in() != consumed || produced != before;
        match status {
            Ok(Status::StreamEnd) => {
                let exact =
                    usize::try_from(inflater.total_in()) == Ok(data.len()) && produced == declared;
                return (produced, exact.then_some(()).ok_or(Rejection::Malformed));
            }
            Ok(_) if progressed => {}
            // A corrupt stream, or input that ran out before the stream ended.
            _ => return (produced, Err(Rejection::Malformed)),
        }
    }
}

/// The only entry whose content is read: inflation stops at a fixed buffer.
fn check_mimetype(entry: &Entry<'_>, data: &[u8]) -> Result<(), Rejection> {
    let attributes = entry.external_attributes;
    let is_directory = attributes & 0x10 != 0 || (attributes >> 16) & 0o170_000 == 0o040_000;
    let matches = if entry.header.method == METHOD_STORED {
        data == MIMETYPE
    } else {
        let mut output = [0_u8; MIMETYPE.len() + 1];
        let mut inflater = Decompress::new(false);
        let status = inflater.decompress(data, &mut output, FlushDecompress::Finish);
        matches!(status, Ok(Status::StreamEnd))
            && usize::try_from(inflater.total_in()) == Ok(data.len())
            && usize::try_from(inflater.total_out()) == Ok(MIMETYPE.len())
            && output.starts_with(MIMETYPE)
    };
    let declared = usize::try_from(entry.header.expanded) == Ok(MIMETYPE.len());
    (matches && declared && !is_directory)
        .then_some(())
        .ok_or(Rejection::NotEpub)
}

fn slice(bytes: &[u8], start: usize, length: usize) -> Result<&[u8], Rejection> {
    start
        .checked_add(length)
        .and_then(|end| bytes.get(start..end))
        .ok_or(Rejection::Malformed)
}

fn u16_at(bytes: &[u8], at: usize) -> Result<u16, Rejection> {
    bytes
        .get(at..)
        .and_then(<[u8]>::first_chunk)
        .map(|chunk| u16::from_le_bytes(*chunk))
        .ok_or(Rejection::Malformed)
}

fn u32_at(bytes: &[u8], at: usize) -> Result<u32, Rejection> {
    bytes
        .get(at..)
        .and_then(<[u8]>::first_chunk)
        .map(|chunk| u32::from_le_bytes(*chunk))
        .ok_or(Rejection::Malformed)
}

fn usize_at(bytes: &[u8], at: usize) -> Result<usize, Rejection> {
    usize::try_from(u32_at(bytes, at)?).map_err(|_| Rejection::Malformed)
}

#[cfg(test)]
pub(crate) mod test_support {
    //! Minimal ZIP writer so each test controls every header byte it asserts on.

    pub(crate) const STORED: u16 = 0;
    pub(crate) const DEFLATED: u16 = 8;
    pub(crate) const UTF8: u16 = 0x0800;
    pub(crate) const DESCRIPTOR: u16 = 0x0008;

    #[derive(Clone)]
    pub(crate) struct TestEntry {
        pub name: Vec<u8>,
        pub payload: Vec<u8>,
        pub method: u16,
        pub flags: u16,
        pub expanded: u32,
        pub signed_descriptor: bool,
        pub central_extra: Vec<u8>,
        pub local_extra: Vec<u8>,
        pub external: u32,
    }

    pub(crate) fn stored(name: &str, data: &[u8]) -> TestEntry {
        TestEntry {
            name: name.as_bytes().to_vec(),
            payload: data.to_vec(),
            method: STORED,
            flags: 0,
            expanded: data.len() as u32,
            signed_descriptor: true,
            central_extra: Vec::new(),
            local_extra: Vec::new(),
            external: 0,
        }
    }

    pub(crate) fn deflated(name: &str, data: &[u8]) -> TestEntry {
        let mut encoder =
            flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::default());
        std::io::Write::write_all(&mut encoder, data).expect("deflate");
        TestEntry {
            payload: encoder.finish().expect("deflate"),
            method: DEFLATED,
            ..stored(name, data)
        }
    }

    fn crc(entry: &TestEntry) -> u32 {
        // The preflight never checks content checksums, only header agreement.
        let mut crc = flate2::Crc::new();
        crc.update(&entry.payload);
        crc.sum()
    }

    fn push(out: &mut Vec<u8>, values: &[u16]) {
        values
            .iter()
            .for_each(|value| out.extend_from_slice(&value.to_le_bytes()));
    }

    fn push_long(out: &mut Vec<u8>, values: &[u32]) {
        values
            .iter()
            .for_each(|value| out.extend_from_slice(&value.to_le_bytes()));
    }

    pub(crate) fn zip(entries: &[TestEntry], comment: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        let mut central = Vec::new();
        for entry in entries {
            let offset = out.len() as u32;
            let sizes = [crc(entry), entry.payload.len() as u32, entry.expanded];
            let descriptor = entry.flags & DESCRIPTOR != 0;
            push_long(&mut out, &[0x0403_4b50]);
            push(&mut out, &[20, entry.flags, entry.method, 0, 0x21]);
            push_long(&mut out, if descriptor { &[0, 0, 0] } else { &sizes });
            push(
                &mut out,
                &[entry.name.len() as u16, entry.local_extra.len() as u16],
            );
            out.extend_from_slice(&entry.name);
            out.extend_from_slice(&entry.local_extra);
            out.extend_from_slice(&entry.payload);
            if descriptor {
                if entry.signed_descriptor {
                    push_long(&mut out, &[0x0807_4b50]);
                }
                push_long(&mut out, &sizes);
            }
            push_long(&mut central, &[0x0201_4b50]);
            push(&mut central, &[20, 20, entry.flags, entry.method, 0, 0x21]);
            push_long(&mut central, &sizes);
            let lengths = [entry.name.len() as u16, entry.central_extra.len() as u16];
            push(&mut central, &[lengths[0], lengths[1], 0, 0, 0]);
            push_long(&mut central, &[entry.external, offset]);
            central.extend_from_slice(&entry.name);
            central.extend_from_slice(&entry.central_extra);
        }
        let (start, size) = (out.len() as u32, central.len() as u32);
        out.extend_from_slice(&central);
        push_long(&mut out, &[0x0605_4b50]);
        push(
            &mut out,
            &[0, 0, entries.len() as u16, entries.len() as u16],
        );
        push_long(&mut out, &[size, start]);
        push(&mut out, &[comment.len() as u16]);
        out.extend_from_slice(comment);
        out
    }

    pub(crate) fn epub_entries() -> Vec<TestEntry> {
        vec![
            stored("mimetype", b"application/epub+zip"),
            deflated("META-INF/container.xml", b"<container/>"),
        ]
    }

    /// A distinct, valid publication per label.
    pub(crate) fn minimal_epub(label: &str) -> Vec<u8> {
        let mut entries = epub_entries();
        entries.push(stored("OEBPS/label.txt", label.as_bytes()));
        zip(&entries, b"")
    }
}

#[cfg(test)]
mod tests {
    use super::test_support::*;
    use super::*;

    const SMOKE: &[u8] = include_bytes!("../../tests/fixtures/native-smoke/minima-smoke.epub");

    fn with(entry: TestEntry) -> Vec<u8> {
        let mut entries = epub_entries();
        entries.push(entry);
        zip(&entries, b"")
    }

    fn edited(index: usize, edit: impl FnOnce(&mut TestEntry)) -> Vec<u8> {
        let mut entries = epub_entries();
        edit(&mut entries[index]);
        zip(&entries, b"")
    }

    fn extra(id: u16, data: &[u8]) -> Vec<u8> {
        let mut out = id.to_le_bytes().to_vec();
        out.extend_from_slice(&(data.len() as u16).to_le_bytes());
        out.extend_from_slice(data);
        out
    }

    fn unicode_path(crc_of: &[u8], name: &[u8]) -> Vec<u8> {
        let mut crc = flate2::Crc::new();
        crc.update(crc_of);
        let mut data = vec![1];
        data.extend_from_slice(&crc.sum().to_le_bytes());
        data.extend_from_slice(name);
        extra(0x7075, &data)
    }

    fn position(bytes: &[u8], signature: &[u8], nth: usize) -> usize {
        (0..bytes.len())
            .filter(|&at| bytes[at..].starts_with(signature))
            .nth(nth)
            .expect("signature")
    }

    /// Patch one byte relative to the nth occurrence of a header signature.
    fn patched(signature: &[u8], nth: usize, field: usize, value: u8) -> Vec<u8> {
        let mut bytes = zip(&epub_entries(), b"");
        let at = position(&bytes, signature, nth) + field;
        bytes[at] = value;
        bytes
    }

    const LOCAL: &[u8] = b"PK\x03\x04";
    const CENTRAL: &[u8] = b"PK\x01\x02";
    const END: &[u8] = b"PK\x05\x06";

    #[test]
    fn accepts_ordinary_epub_variants() {
        let descriptor = |signed| {
            let mut entries = epub_entries();
            for entry in &mut entries[1..] {
                entry.flags = DESCRIPTOR;
                entry.signed_descriptor = signed;
            }
            zip(&entries, b"")
        };
        let mut utf8 = stored("OEBPS/capitolo-è.xhtml", b"x");
        utf8.flags = UTF8;
        let unflagged = stored("OEBPS/é.xhtml", b"x");
        let mut unicode = unflagged.clone();
        unicode.central_extra = unicode_path(&unicode.name, &unicode.name);
        let mut aligned = stored("OEBPS/a", b"x");
        aligned.local_extra = vec![0; 3];
        let mut timestamped = stored("OEBPS/t", b"x");
        timestamped.central_extra = extra(0x5455, &[1, 0, 0, 0, 0]);
        let cases = [
            ("repository fixture", SMOKE.to_vec()),
            ("minimal", zip(&epub_entries(), b"")),
            ("signed descriptors", descriptor(true)),
            ("unsigned descriptors", descriptor(false)),
            ("utf-8 name", with(utf8)),
            ("unflagged raw name", with(unflagged)),
            ("info-zip unicode path", with(unicode)),
            ("alignment padding", with(aligned)),
            ("timestamp extra", with(timestamped)),
            // Publisher tools set bit 4 on every entry, the stored mimetype too.
            ("reserved deflate bit", {
                let mut entries = epub_entries();
                entries.iter_mut().for_each(|e| e.flags = UTF8 | 0x0016);
                zip(&entries, b"")
            }),
            ("directory entry", with(stored("OEBPS/", b""))),
            ("archive comment", zip(&epub_entries(), b"made by a tool")),
            (
                "deflated mimetype",
                edited(0, |e| *e = deflated("mimetype", b"application/epub+zip")),
            ),
        ];
        for (label, bytes) in cases {
            assert_eq!(validate_epub(&bytes), Ok(()), "{label}");
        }
    }

    #[test]
    fn rejects_hostile_and_ambiguous_archives() {
        use Rejection::*;
        let duplicate_cp437 = {
            let mut flagged = stored("é", b"x");
            flagged.flags = UTF8;
            let mut raw = stored("x", b"x");
            raw.name = vec![0x82];
            let mut entries = epub_entries();
            entries.extend([flagged, raw]);
            zip(&entries, b"")
        };
        let named = |name: &str| with(stored(name, b"x"));
        let central_extra = |data: Vec<u8>| edited(1, |e| e.central_extra = data);
        let mut prefixed = vec![0; 8];
        prefixed.extend(zip(&epub_entries(), b""));
        let mut trailing = zip(&epub_entries(), b"");
        trailing.push(0);
        let inner_end = zip(&[], b"");
        let cases = [
            (
                "not a zip",
                b"downloadable publication bytes".to_vec(),
                Malformed,
            ),
            ("empty", Vec::new(), Malformed),
            ("oversized file", vec![0; MAX_BOOK_BYTES + 1], Limits),
            (
                "second end record",
                zip(&epub_entries(), &inner_end),
                Malformed,
            ),
            ("prepended data", prefixed, Malformed),
            ("appended data", trailing, Malformed),
            ("disk number", patched(END, 0, 4, 1), Malformed),
            ("zip64 count", patched(END, 0, 11, 0xff), Malformed),
            ("central signature", patched(CENTRAL, 1, 0, b'X'), Malformed),
            ("local name", patched(LOCAL, 1, 30, b'X'), Malformed),
            ("local flags", patched(LOCAL, 1, 7, 8), Malformed),
            ("local method", patched(LOCAL, 1, 8, 0), Malformed),
            ("local size", patched(LOCAL, 1, 22, 99), Malformed),
            ("local offset", patched(CENTRAL, 1, 42, 0), Malformed),
            ("zip64 extra", central_extra(extra(1, &[0; 8])), Malformed),
            (
                "aes extra",
                central_extra(extra(0x9901, &[0; 7])),
                Protected,
            ),
            (
                "unix mode extra",
                central_extra(extra(0x756e, &[0; 8])),
                Malformed,
            ),
            (
                "empty timestamp",
                central_extra(extra(0x5455, &[])),
                Malformed,
            ),
            (
                "short comment extra",
                central_extra(extra(0x6375, &[1])),
                Malformed,
            ),
            ("overrun extra", central_extra(vec![9, 9, 9, 0]), Malformed),
            (
                "required entry renamed away",
                central_extra(unicode_path(b"META-INF/container.xml", b"other")),
                NotEpub,
            ),
            (
                "stale unicode path",
                central_extra(unicode_path(b"other", b"META-INF/container.xml")),
                Malformed,
            ),
            ("encrypted flag", edited(1, |e| e.flags = 1), Protected),
            (
                "strong encryption flag",
                edited(1, |e| e.flags = 0x40),
                Protected,
            ),
            ("unknown flag", edited(1, |e| e.flags = 0x20), Malformed),
            ("unknown method", edited(1, |e| e.method = 12), Malformed),
            ("stored size lie", edited(0, |e| e.expanded = 21), Malformed),
            (
                "encryption.xml",
                named("META-INF/encryption.xml"),
                Protected,
            ),
            ("rights.xml", named("META-INF/Rights.XML"), Protected),
            ("license", named("license.lcpl"), Protected),
            ("absolute", named("/etc/x"), UnsafePath),
            ("backslash", named("a\\b"), UnsafePath),
            ("traversal", named("a/../b"), UnsafePath),
            ("control byte", named("a\u{1}"), UnsafePath),
            ("empty name", named(""), UnsafePath),
            ("duplicate", named("mimetype"), UnsafePath),
            ("duplicate across encodings", duplicate_cp437, UnsafePath),
            (
                "invalid utf-8",
                edited(1, |e| {
                    e.flags = UTF8;
                    e.name = vec![0xff];
                }),
                UnsafePath,
            ),
            (
                "byte order mark",
                edited(1, |e| {
                    e.flags = UTF8;
                    e.name = "\u{feff}x".into();
                }),
                UnsafePath,
            ),
            (
                "entry limit",
                edited(1, |e| e.expanded = MAX_ENTRY_BYTES + 1),
                Limits,
            ),
            ("missing mimetype", zip(&epub_entries()[1..], b""), NotEpub),
            ("missing container", zip(&epub_entries()[..1], b""), NotEpub),
            (
                "wrong mimetype",
                edited(0, |e| *e = stored("mimetype", b"application/epub+zi!")),
                NotEpub,
            ),
            (
                "mimetype lying size",
                edited(0, |e| {
                    *e = deflated("mimetype", &[b'a'; 4096]);
                    e.expanded = 20;
                }),
                NotEpub,
            ),
            (
                "mimetype trailing junk",
                edited(0, |e| {
                    *e = deflated("mimetype", b"application/epub+zip");
                    e.payload.push(0);
                }),
                NotEpub,
            ),
            ("dos directory", edited(0, |e| e.external = 0x10), NotEpub),
            (
                "unix directory",
                edited(0, |e| e.external = 0o040_000 << 16),
                NotEpub,
            ),
        ];
        for (label, bytes, expected) in cases {
            assert_eq!(validate_epub(&bytes), Err(expected), "{label}");
        }
    }

    /// An unflagged entry whose Unicode path field renames it centrally.
    fn renamed(header: &str, name: &[u8]) -> TestEntry {
        let mut entry = stored(header, b"x");
        entry.central_extra = unicode_path(header.as_bytes(), name);
        entry
    }

    fn appended(added: impl IntoIterator<Item = TestEntry>) -> Vec<u8> {
        let mut entries = epub_entries();
        entries.extend(added);
        zip(&entries, b"")
    }

    #[test]
    fn decodes_the_last_cp437_byte_as_a_plain_space() {
        assert_eq!(decode_name(&[0xff], false), Ok(" ".to_owned()));
        assert_eq!(decode_name(&[0x80, 0xfe], false), Ok("Ç■".to_owned()));
        let mut raw = stored("x", b"x");
        raw.name = vec![0xff];
        assert_eq!(
            validate_epub(&appended([stored(" ", b"x"), raw])),
            Err(Rejection::UnsafePath)
        );
    }

    #[test]
    fn refuses_the_unix_extra_that_turns_mimetype_into_a_directory() {
        let directory_mode = extra(0x7855, &[2, 0, 0, 0xed, 0x41]);
        let on_mimetype = edited(0, |e| e.central_extra = directory_mode.clone());
        assert_eq!(validate_epub(&on_mimetype), Err(Rejection::NotEpub));
        let elsewhere = edited(1, |e| e.central_extra = directory_mode.clone());
        assert_eq!(validate_epub(&elsewhere), Ok(()));
        let empty = edited(0, |e| e.central_extra = extra(0x7855, &[]));
        assert_eq!(validate_epub(&empty), Ok(()));
    }

    #[test]
    fn follows_a_valid_unicode_path_rename() {
        let mut both = renamed("OEBPS/a", "OEBPS/à".as_bytes());
        both.local_extra = both.central_extra.clone();
        for bytes in [appended([renamed("OEBPS/a", b"OEBPS/b")]), appended([both])] {
            assert_eq!(validate_epub(&bytes), Ok(()));
        }
    }

    #[test]
    fn checks_renamed_entries_under_both_names() {
        use Rejection::*;
        let local_extra = |name: &[u8]| {
            let mut entry = renamed("OEBPS/a", b"OEBPS/b");
            entry.local_extra = unicode_path(b"OEBPS/a", name);
            appended([entry])
        };
        let mut local_only = stored("OEBPS/a", b"x");
        local_only.local_extra = unicode_path(b"OEBPS/a", b"OEBPS/b");
        let mut flagged = renamed("OEBPS/a", b"OEBPS/b");
        flagged.flags = UTF8;
        let mut twice = renamed("OEBPS/a", b"OEBPS/b");
        twice.central_extra.extend(twice.central_extra.clone());
        let cases = [
            (
                "to protected",
                appended([renamed("a", b"META-INF/encryption.xml")]),
                Protected,
            ),
            (
                "from protected",
                appended([renamed("META-INF/rights.xml", b"a")]),
                Protected,
            ),
            (
                "to traversal",
                appended([renamed("a", b"../a")]),
                UnsafePath,
            ),
            (
                "from traversal",
                appended([renamed("../a", b"a")]),
                UnsafePath,
            ),
            (
                "to duplicate",
                appended([renamed("a", b"mimetype")]),
                UnsafePath,
            ),
            (
                "shared header name",
                appended([renamed("a", b"b"), renamed("a", b"c")]),
                UnsafePath,
            ),
            (
                "invalid utf-8",
                appended([renamed("a", &[0xff])]),
                UnsafePath,
            ),
            ("local restates header", local_extra(b"OEBPS/a"), Malformed),
            (
                "local renames differently",
                local_extra(b"OEBPS/c"),
                Malformed,
            ),
            ("local rename only", appended([local_only]), Malformed),
            ("rename with utf-8 flag", appended([flagged]), Malformed),
            ("two path fields", appended([twice]), Malformed),
        ];
        for (label, bytes, expected) in cases {
            assert_eq!(validate_epub(&bytes), Err(expected), "{label}");
        }
    }

    #[test]
    fn enforces_entry_count_and_total_expanded_limits() {
        let mut entries = epub_entries();
        entries.extend((0..4998).map(|i| stored(&format!("f{i}"), b"")));
        assert_eq!(validate_epub(&zip(&entries, b"")), Ok(()));
        entries.push(stored("one-too-many", b""));
        assert_eq!(validate_epub(&zip(&entries, b"")), Err(Rejection::Limits));

        let mut entries = epub_entries();
        for i in 0..7 {
            let mut entry = deflated(&format!("big{i}"), b"x");
            entry.expanded = MAX_ENTRY_BYTES;
            entries.push(entry);
        }
        assert_eq!(validate_epub(&zip(&entries, b"")), Err(Rejection::Limits));
    }

    #[test]
    fn survives_every_truncation_and_single_byte_corruption() {
        let mut descriptors = epub_entries();
        descriptors[1].flags = DESCRIPTOR;
        for bytes in [SMOKE.to_vec(), zip(&descriptors, b"c")] {
            for end in 0..bytes.len() {
                assert!(validate_epub(&bytes[..end]).is_err(), "truncated at {end}");
            }
            for at in 0..bytes.len() {
                for value in [0, 1, 0x7f, 0xff] {
                    let mut corrupt = bytes.clone();
                    corrupt[at] = value;
                    let _ = validate_epub(&corrupt);
                }
            }
        }
    }

    /// Deflate entry whose payload and declared size are chosen independently.
    fn deflated_declaring(name: &str, data: &[u8], declared: u32) -> TestEntry {
        let mut entry = deflated(name, data);
        entry.expanded = declared;
        entry
    }

    /// A deflated entry of `length` zero bytes that reuses a precompressed
    /// payload, so a bound-sized fixture stays cheap to build.
    fn zeros(name: &str, length: u32, payload: &[u8]) -> TestEntry {
        TestEntry {
            payload: payload.to_vec(),
            method: DEFLATED,
            expanded: length,
            ..stored(name, b"")
        }
    }

    fn deflate_zeros(length: u32) -> Vec<u8> {
        deflated("z", &vec![0; length as usize]).payload
    }

    #[test]
    fn refuses_a_non_mimetype_entry_whose_inflated_size_differs_from_its_declaration() {
        let overrun = with(deflated_declaring("OEBPS/a", &[7; 11], 10));
        let underrun = with(deflated_declaring("OEBPS/a", &[7; 9], 10));
        let exact = with(deflated_declaring("OEBPS/a", &[7; 10], 10));
        assert_eq!(validate_epub(&overrun), Err(Rejection::Malformed));
        assert_eq!(validate_epub(&underrun), Err(Rejection::Malformed));
        assert_eq!(validate_epub(&exact), Ok(()));
    }

    #[test]
    fn halts_inflation_at_the_first_byte_past_the_declaration() {
        let bomb = deflate_zeros(8 * 1024 * 1024);
        assert_eq!(
            inflate_declared(&bomb, 10, None),
            (11, Err(Rejection::Malformed))
        );
    }

    #[test]
    fn refuses_a_gigantic_declaration_in_a_tiny_archive_without_inflating() {
        let started = std::time::Instant::now();
        let bytes = with(deflated_declaring("OEBPS/a", b"x", u32::MAX));
        assert_eq!(validate_epub(&bytes), Err(Rejection::Limits));
        assert!(started.elapsed().as_millis() < 1000);
    }

    /// A publication padded with stored entries to exactly `target` bytes.
    fn padded_to(target: usize) -> Vec<u8> {
        let first = 20 * 1024 * 1024;
        let build = |second: usize| {
            let mut entries = epub_entries();
            entries.push(stored("pad1", &vec![1; first]));
            entries.push(stored("pad2", &vec![2; second]));
            zip(&entries, b"")
        };
        let base = build(0).len();
        build(target - base)
    }

    #[test]
    fn enforces_the_file_size_bound_at_limit_minus_one_limit_and_plus_one() {
        let limit = MAX_BOOK_BYTES;
        for (length, expected) in [
            (limit - 1, Ok(())),
            (limit, Ok(())),
            (limit + 1, Err(Rejection::Limits)),
        ] {
            let bytes = padded_to(length);
            assert_eq!(bytes.len(), length);
            assert_eq!(validate_epub(&bytes), expected, "{length}");
        }
    }

    #[test]
    fn enforces_the_entry_count_bound_at_limit_minus_one_limit_and_plus_one() {
        for (count, expected) in [
            (MAX_ENTRIES - 1, Ok(())),
            (MAX_ENTRIES, Ok(())),
            (MAX_ENTRIES + 1, Err(Rejection::Limits)),
        ] {
            let mut entries = epub_entries();
            entries.extend((0..count - 2).map(|i| stored(&format!("f{i}"), b"")));
            assert_eq!(validate_epub(&zip(&entries, b"")), expected, "{count}");
        }
    }

    #[test]
    fn enforces_the_entry_size_bound_at_limit_minus_one_limit_and_plus_one() {
        let limit = MAX_ENTRY_BYTES;
        let payload = deflate_zeros(limit);
        let shorter = deflate_zeros(limit - 1);
        for (length, expected) in [
            (limit - 1, Ok(())),
            (limit, Ok(())),
            (limit + 1, Err(Rejection::Limits)),
        ] {
            let data = if length < limit { &shorter } else { &payload };
            let bytes = with(zeros("OEBPS/big", length, data));
            assert_eq!(validate_epub(&bytes), expected, "{length}");
        }
    }

    #[test]
    fn enforces_the_total_expanded_bound_at_limit_minus_one_limit_and_plus_one() {
        let full = deflate_zeros(MAX_ENTRY_BYTES);
        let whole = (MAX_EXPANDED_BYTES / u64::from(MAX_ENTRY_BYTES)) as usize;
        let fixed: u64 = epub_entries().iter().map(|e| u64::from(e.expanded)).sum();
        let used = fixed + whole as u64 * u64::from(MAX_ENTRY_BYTES);
        let tail_at_limit = (MAX_EXPANDED_BYTES - used) as u32;
        for (tail, expected) in [
            (tail_at_limit - 1, Ok(())),
            (tail_at_limit, Ok(())),
            (tail_at_limit + 1, Err(Rejection::Limits)),
        ] {
            let mut entries = epub_entries();
            entries.extend((0..whole).map(|i| zeros(&format!("b{i}"), MAX_ENTRY_BYTES, &full)));
            entries.push(zeros("tail", tail, &deflate_zeros(tail)));
            assert_eq!(validate_epub(&zip(&entries, b"")), expected, "{tail}");
        }
    }

    #[test]
    fn refuses_many_small_declarations_summing_past_the_total_without_inflating() {
        let mut entries = epub_entries();
        let share = 1024 * 1024;
        let count = (MAX_EXPANDED_BYTES / u64::from(share)) as usize;
        entries.extend((0..count).map(|i| deflated_declaring(&format!("s{i}"), b"x", share)));
        entries.push(deflated_declaring("last", b"x", 1));
        assert_eq!(validate_epub(&zip(&entries, b"")), Err(Rejection::Limits));
    }

    fn epub_with_package(version: &str) -> Vec<u8> {
        let package = format!("<package version=\"{version}\"/>");
        with(deflated("OEBPS/content.opf", package.as_bytes()))
    }

    #[test]
    fn accepts_the_supported_corpus_quickly() {
        let mut flagged = stored("OEBPS/capitolo-è/日本.xhtml", "ü".as_bytes());
        flagged.flags = UTF8;
        let mut described = deflated("OEBPS/a/b/c/d/deep.xhtml", b"<p/>");
        described.flags = DESCRIPTOR;
        let corpus = [
            ("epub2", epub_with_package("2.0")),
            ("epub3", epub_with_package("3.0")),
            ("stored", with(stored("OEBPS/s.xhtml", b"<p/>"))),
            ("deflated", with(deflated("OEBPS/d.xhtml", &[b'x'; 5000]))),
            ("unicode", with(flagged)),
            ("nested", with(stored("a/b/c/d/e/f.xhtml", b"x"))),
            ("descriptor", with(described)),
            ("directory entry", with(stored("OEBPS/", b""))),
        ];
        for (label, bytes) in corpus {
            let started = std::time::Instant::now();
            assert_eq!(validate_epub(&bytes), Ok(()), "{label}");
            assert!(started.elapsed().as_millis() < 1000, "{label}");
        }
    }

    #[test]
    fn refuses_the_unsupported_corpus_with_a_typed_error_quickly() {
        use Rejection::*;
        let mut junk_first = minimal_epub("a");
        junk_first.splice(0..0, *b"junk");
        let whole = minimal_epub("a");
        let end = position(&whole, b"PK\x05\x06", 0);
        let directory = position(&whole, b"PK\x01\x02", 0);
        let mut truncated = whole[..directory + 20].to_vec();
        truncated.extend_from_slice(&whole[end..]);
        let corpus = [
            ("traversal", with(stored("../evil", b"x")), UnsafePath),
            ("absolute", with(stored("/etc/passwd", b"x")), UnsafePath),
            ("duplicate", with(stored("mimetype", b"x")), UnsafePath),
            ("junk first", junk_first, Malformed),
            ("encrypted", edited(1, |e| e.flags = 1), Protected),
            (
                "drm",
                with(stored("META-INF/encryption.xml", b"x")),
                Protected,
            ),
            ("truncated directory", truncated, Malformed),
        ];
        for (label, bytes, expected) in corpus {
            let started = std::time::Instant::now();
            assert_eq!(validate_epub(&bytes), Err(expected), "{label}");
            assert!(started.elapsed().as_millis() < 1000, "{label}");
        }
    }

    #[test]
    fn reads_one_named_entry_stored_or_deflated_and_reports_a_missing_one() {
        let mut entries = epub_entries();
        entries.push(stored("OEBPS/a.txt", b"plain"));
        entries.push(deflated("OEBPS/b.txt", &[b'z'; 5000]));
        let bytes = zip(&entries, b"");
        assert_eq!(validate_epub(&bytes), Ok(()));
        assert_eq!(
            read_entry(&bytes, "OEBPS/a.txt", 64),
            Ok(Some(b"plain".to_vec()))
        );
        assert_eq!(
            read_entry(&bytes, "OEBPS/b.txt", 5000),
            Ok(Some(vec![b'z'; 5000]))
        );
        assert_eq!(
            read_entry(&bytes, "META-INF/container.xml", 64),
            Ok(Some(b"<container/>".to_vec()))
        );
        assert_eq!(read_entry(&bytes, "OEBPS/none.txt", 64), Ok(None));
    }

    #[test]
    fn refuses_to_read_an_entry_that_declares_more_than_the_bound() {
        let bytes = with(deflated("OEBPS/b.txt", &[b'z'; 5000]));
        assert_eq!(
            read_entry(&bytes, "OEBPS/b.txt", 4999),
            Err(Rejection::Limits)
        );
    }

    #[test]
    fn a_deflated_entry_that_overruns_its_declaration_is_not_returned() {
        let bytes = with(deflated_declaring("OEBPS/a", &[7; 11], 10));
        assert_eq!(read_entry(&bytes, "OEBPS/a", 64), Err(Rejection::Malformed));
    }
}
