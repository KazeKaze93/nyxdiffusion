//! One font file of a font's cuts by script. Fontsource gives the fonts that are not Google's only
//! cut (latin, cyrillic, extra...), each cut a TrueType font under the same name, while Letter
//! lists one file for a name: here their glyphs are put into one font.
//!
//! - The first cut gives the font its names, measures and layout tables: its glyphs keep their
//!   numbers, so its kerning and ligatures stay. The other cuts give glyphs and letters only.
//! - A letter that several cuts have is the first one's.
//! - Hinting: the programs glyphs share are the first cut's; a cut that brings others loses the
//!   hinting of its glyphs, or they would run code that is not theirs.

use std::collections::BTreeMap;

const NOT_JOINED: &str = "This font's parts could not be put together.";
type Joined<T> = Result<T, &'static str>;

/// Tables taken from the first cut as they are. Those that count every glyph (vmtx, hdmx, LTSH...)
/// and signatures would be wrong of the whole.
const KEPT: [&[u8; 4]; 12] = [b"OS/2", b"name", b"cvt ", b"fpgm", b"prep", b"gasp", b"GDEF", b"GPOS", b"GSUB", b"BASE", b"kern", b"meta"];

struct Cut<'a>(BTreeMap<[u8; 4], &'a [u8]>);

fn u16_at(data: &[u8], at: usize) -> Joined<u16> {
    data.get(at..at + 2).map(|two| u16::from_be_bytes([two[0], two[1]])).ok_or(NOT_JOINED)
}

fn u32_at(data: &[u8], at: usize) -> Joined<u32> {
    data.get(at..at + 4).map(|four| u32::from_be_bytes([four[0], four[1], four[2], four[3]])).ok_or(NOT_JOINED)
}

fn put_u16(data: &mut [u8], at: usize, value: u16) -> Joined<()> {
    data.get_mut(at..at + 2).ok_or(NOT_JOINED)?.copy_from_slice(&value.to_be_bytes());
    Ok(())
}

impl<'a> Cut<'a> {
    fn read(data: &'a [u8]) -> Joined<Cut<'a>> {
        if !matches!(data.get(..4), Some([0, 1, 0, 0] | b"true")) {
            return Err(NOT_JOINED);
        }
        let mut tables = BTreeMap::new();
        for n in 0..usize::from(u16_at(data, 4)?) {
            let record = 12 + 16 * n;
            let tag: [u8; 4] = data.get(record..record + 4).and_then(|tag| tag.try_into().ok()).ok_or(NOT_JOINED)?;
            let (from, long) = (u32_at(data, record + 8)? as usize, u32_at(data, record + 12)? as usize);
            tables.insert(tag, from.checked_add(long).and_then(|end| data.get(from..end)).ok_or(NOT_JOINED)?);
        }
        Ok(Cut(tables))
    }

    fn table(&self, tag: &[u8; 4]) -> Joined<&'a [u8]> {
        self.0.get(tag).copied().ok_or(NOT_JOINED)
    }

    fn glyphs(&self) -> Joined<usize> {
        u16_at(self.table(b"maxp")?, 4).map(usize::from)
    }

    fn glyph(&self, number: usize) -> Joined<&'a [u8]> {
        let loca = self.table(b"loca")?;
        let (from, to) = if u16_at(self.table(b"head")?, 50)? == 0 {
            (usize::from(u16_at(loca, number * 2)?) * 2, usize::from(u16_at(loca, number * 2 + 2)?) * 2)
        } else {
            (u32_at(loca, number * 4)? as usize, u32_at(loca, number * 4 + 4)? as usize)
        };
        self.table(b"glyf")?.get(from..to).ok_or(NOT_JOINED)
    }

    /// Advance and side bearing.
    fn measure(&self, number: usize) -> Joined<[u8; 4]> {
        let hmtx = self.table(b"hmtx")?;
        let long = usize::from(u16_at(self.table(b"hhea")?, 34)?);
        if long == 0 {
            return Err(NOT_JOINED);
        }
        let advance = u16_at(hmtx, number.min(long - 1) * 4)?.to_be_bytes();
        let bearing = if number < long { u16_at(hmtx, number * 4 + 2)? } else { u16_at(hmtx, long * 4 + (number - long) * 2)? }.to_be_bytes();
        Ok([advance[0], advance[1], bearing[0], bearing[1]])
    }
}

/// A glyph as it stands in the whole font: the parts of a composite one numbered `base` further
/// on, and its hinting left out when it is not `hinted`.
fn moved(glyph: &[u8], base: usize, hinted: bool) -> Joined<Vec<u8>> {
    if glyph.is_empty() {
        return Ok(Vec::new());
    }
    let contours = u16_at(glyph, 0)? as i16;
    if contours >= 0 {
        if hinted {
            return Ok(glyph.to_vec());
        }
        let at = 10 + 2 * contours as usize;
        let skipped = at + 2 + usize::from(u16_at(glyph, at)?);
        let mut made = glyph[..at].to_vec();
        made.extend([0, 0]);
        made.extend(glyph.get(skipped..).ok_or(NOT_JOINED)?);
        return Ok(made);
    }
    let mut made = glyph.to_vec();
    let mut at = 10;
    loop {
        let flags = u16_at(glyph, at)?;
        let number = u16::try_from(usize::from(u16_at(glyph, at + 2)?) + base).map_err(|_| NOT_JOINED)?;
        put_u16(&mut made, at + 2, number)?;
        if !hinted {
            put_u16(&mut made, at, flags & !0x0100)?;
        }
        // ARG_1_AND_2_ARE_WORDS, then a scale, two scales or a two by two.
        at += 4 + if flags & 1 != 0 { 4 } else { 2 };
        at += if flags & 0x08 != 0 { 2 } else if flags & 0x40 != 0 { 4 } else if flags & 0x80 != 0 { 8 } else { 0 };
        if flags & 0x20 == 0 {
            break;
        }
    }
    if !hinted {
        made.truncate(at);
    }
    Ok(made)
}

/// The font of its cuts, or the only cut as it is. Every one a TrueType font of one design.
pub fn join(cuts: &[Vec<u8>]) -> Joined<Vec<u8>> {
    if cuts.iter().any(|cut| ttf_parser::Face::parse(cut, 0).is_err()) {
        return Err(NOT_JOINED);
    }
    if let [only] = cuts {
        return Ok(only.clone());
    }
    let read: Vec<Cut> = cuts.iter().map(|cut| Cut::read(cut)).collect::<Joined<_>>()?;
    let first = read.first().ok_or(NOT_JOINED)?;
    let em = |cut: &Cut| u16_at(cut.table(b"head")?, 18);
    let shared = |cut: &Cut| [b"cvt ", b"fpgm", b"prep"].map(|tag| cut.0.get(tag).map(|table| table.to_vec()));

    let (mut glyf, mut loca, mut hmtx): (Vec<u8>, Vec<u8>, Vec<u8>) = Default::default();
    let mut letters: BTreeMap<u32, u16> = BTreeMap::new();
    let mut maxp = first.table(b"maxp")?.to_vec();
    let mut head = first.table(b"head")?.to_vec();
    let mut hhea = first.table(b"hhea")?.to_vec();
    if maxp.len() < 32 || head.len() < 54 || hhea.len() < 36 {
        return Err(NOT_JOINED);
    }
    let mut base = 0usize;
    for (cut, bytes) in read.iter().zip(cuts) {
        if em(cut)? != em(first)? || cut.0.contains_key(b"fvar") {
            return Err(NOT_JOINED);
        }
        let (count, hinted) = (cut.glyphs()?, shared(cut) == shared(first));
        if base + count > usize::from(u16::MAX) {
            return Err(NOT_JOINED);
        }
        for number in 0..count {
            loca.extend((glyf.len() as u32).to_be_bytes());
            glyf.extend(moved(cut.glyph(number)?, base, hinted)?);
            glyf.resize(glyf.len().next_multiple_of(4), 0);
            hmtx.extend(cut.measure(number)?);
        }
        let face = ttf_parser::Face::parse(bytes, 0).map_err(|_| NOT_JOINED)?;
        for table in face.tables().cmap.into_iter().flat_map(|cmap| cmap.subtables).filter(ttf_parser::cmap::Subtable::is_unicode) {
            table.codepoints(|letter| {
                if let Some(glyph) = table.glyph_index(letter).filter(|glyph| glyph.0 != 0 && usize::from(glyph.0) < count) {
                    letters.entry(letter).or_insert(glyph.0 + base as u16);
                }
            });
        }
        // The most of anything one glyph needs, and the box around them all.
        let (own, box_of, measures) = (cut.table(b"maxp")?, cut.table(b"head")?, cut.table(b"hhea")?);
        for at in (6..32).step_by(2) {
            let most = u16_at(&maxp, at)?.max(u16_at(own, at)?);
            put_u16(&mut maxp, at, most)?;
        }
        for (at, least) in [(36, true), (38, true), (40, false), (42, false)] {
            let (one, other) = (u16_at(&head, at)? as i16, u16_at(box_of, at)? as i16);
            put_u16(&mut head, at, if least { one.min(other) } else { one.max(other) } as u16)?;
        }
        let widest = u16_at(&hhea, 10)?.max(u16_at(measures, 10)?);
        put_u16(&mut hhea, 10, widest)?;
        base += count;
    }
    loca.extend((glyf.len() as u32).to_be_bytes());
    put_u16(&mut maxp, 4, base as u16)?;
    put_u16(&mut hhea, 34, base as u16)?;
    put_u16(&mut head, 50, 1)?;
    head[8..12].fill(0);

    let mut tables: BTreeMap<[u8; 4], Vec<u8>> = KEPT.iter().filter_map(|tag| Some((**tag, first.0.get(*tag)?.to_vec()))).collect();
    // Without the glyphs' names, which counted the first cut's only.
    let mut post = first.table(b"post")?.get(..32).ok_or(NOT_JOINED)?.to_vec();
    post[..4].copy_from_slice(&0x0003_0000u32.to_be_bytes());
    tables.extend([(*b"cmap", cmap(&letters)), (*b"glyf", glyf), (*b"loca", loca), (*b"hmtx", hmtx), (*b"maxp", maxp), (*b"head", head), (*b"hhea", hhea), (*b"post", post)]);
    let made = file(tables);
    ttf_parser::Face::parse(&made, 0).map(|_| ()).map_err(|_| NOT_JOINED)?;
    Ok(made)
}

/// Letters in a row whose glyphs are in a row too: first, last, the first one's glyph.
fn runs(letters: impl Iterator<Item = (u32, u16)>) -> Vec<(u32, u32, u16)> {
    let mut runs: Vec<(u32, u32, u16)> = Vec::new();
    for (letter, glyph) in letters {
        match runs.last_mut() {
            Some((from, to, start)) if *to + 1 == letter && u32::from(*start) + (letter - *from) == u32::from(glyph) => *to = letter,
            _ => runs.push((letter, letter, glyph)),
        }
    }
    runs
}

/// The letters as format 12, and as format 4 for what reads only that, where they fit it.
fn cmap(letters: &BTreeMap<u32, u16>) -> Vec<u8> {
    let all = runs(letters.iter().map(|(letter, glyph)| (*letter, *glyph)));
    let mut long: Vec<u8> = Vec::new();
    long.extend([0, 12, 0, 0]);
    long.extend((16 + 12 * all.len() as u32).to_be_bytes());
    long.extend(0u32.to_be_bytes());
    long.extend((all.len() as u32).to_be_bytes());
    for (from, to, glyph) in &all {
        long.extend(from.to_be_bytes());
        long.extend(to.to_be_bytes());
        long.extend(u32::from(*glyph).to_be_bytes());
    }
    let mut low = runs(letters.range(..0xFFFF).map(|(letter, glyph)| (*letter, *glyph)));
    low.push((0xFFFF, 0xFFFF, 0));
    let size = 16 + 8 * low.len();
    let short = (size <= usize::from(u16::MAX)).then(|| {
        let half = low.len() as u16;
        let (power, range) = (half.ilog2() as u16, 2u16 << half.ilog2());
        let mut made: Vec<u8> = Vec::new();
        for value in [4, size as u16, 0, half * 2, range, power, half * 2 - range] {
            made.extend(value.to_be_bytes());
        }
        low.iter().for_each(|run| made.extend((run.1 as u16).to_be_bytes()));
        made.extend([0, 0]);
        low.iter().for_each(|run| made.extend((run.0 as u16).to_be_bytes()));
        low.iter().for_each(|run| made.extend(run.2.wrapping_sub(run.0 as u16).to_be_bytes()));
        made.resize(size, 0);
        made
    });
    let mut parts: Vec<([u16; 2], Vec<u8>)> = Vec::new();
    parts.extend(short.map(|short| ([3, 1], short)));
    parts.push(([3, 10], long));
    let mut made: Vec<u8> = Vec::new();
    made.extend([0, 0]);
    made.extend((parts.len() as u16).to_be_bytes());
    let mut at = 4 + 8 * parts.len() as u32;
    for (kind, part) in &parts {
        kind.iter().for_each(|one| made.extend(one.to_be_bytes()));
        made.extend(at.to_be_bytes());
        at += part.len() as u32;
    }
    parts.into_iter().for_each(|(_, part)| made.extend(part));
    made
}

fn sum(data: &[u8]) -> u32 {
    data.chunks(4).fold(0, |sum, four| {
        let mut whole = [0; 4];
        whole[..four.len()].copy_from_slice(four);
        sum.wrapping_add(u32::from_be_bytes(whole))
    })
}

fn file(tables: BTreeMap<[u8; 4], Vec<u8>>) -> Vec<u8> {
    let count = tables.len() as u16;
    let (power, range) = (count.ilog2() as u16, 16u16 << count.ilog2());
    let mut made: Vec<u8> = vec![0, 1, 0, 0];
    for value in [count, range, power, count * 16 - range] {
        made.extend(value.to_be_bytes());
    }
    let mut at = 12 + 16 * tables.len();
    let mut head = 0;
    for (tag, table) in &tables {
        if tag == b"head" {
            head = at;
        }
        made.extend(tag);
        for value in [sum(table), at as u32, table.len() as u32] {
            made.extend(value.to_be_bytes());
        }
        at += table.len().next_multiple_of(4);
    }
    for table in tables.values() {
        made.extend(table);
        made.resize(made.len().next_multiple_of(4), 0);
    }
    let whole = 0xB1B0_AFBAu32.wrapping_sub(sum(&made));
    made[head + 8..head + 12].copy_from_slice(&whole.to_be_bytes());
    made
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bundled(name: &str) -> Vec<u8> {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fonts/bundled").join(name);
        std::fs::read(path).expect("a bundled font")
    }

    /// Cuts of one font by script are joined in tests/test_fontsource_rust.py.
    #[test]
    fn a_font_joined_with_itself_draws_the_same() {
        struct Path(Vec<[f32; 4]>);
        impl ttf_parser::OutlineBuilder for Path {
            fn move_to(&mut self, x: f32, y: f32) { self.0.push([0.0, x, y, 0.0]) }
            fn line_to(&mut self, x: f32, y: f32) { self.0.push([1.0, x, y, 0.0]) }
            fn quad_to(&mut self, x1: f32, y1: f32, x: f32, y: f32) { self.0.extend([[2.0, x1, y1, 0.0], [2.0, x, y, 0.0]]) }
            fn curve_to(&mut self, _: f32, _: f32, _: f32, _: f32, x: f32, y: f32) { self.0.push([3.0, x, y, 0.0]) }
            fn close(&mut self) {}
        }
        let font = bundled("BadScript-Regular.ttf");
        let whole = join(&[font.clone(), font.clone()]).unwrap();
        assert_eq!(sum(&whole), 0xB1B0_AFBA, "the sum of a whole font file");
        let (was, now) = (ttf_parser::Face::parse(&font, 0).unwrap(), ttf_parser::Face::parse(&whole, 0).unwrap());
        assert_eq!(now.number_of_glyphs(), 2 * was.number_of_glyphs());
        for number in 0..was.number_of_glyphs() {
            let (one, moved) = (ttf_parser::GlyphId(number), ttf_parser::GlyphId(number + was.number_of_glyphs()));
            let drawn = |face: &ttf_parser::Face, glyph| { let mut path = Path(Vec::new()); face.outline_glyph(glyph, &mut path); (path.0, face.glyph_hor_advance(glyph)) };
            let before = drawn(&was, one);
            assert_eq!(drawn(&now, one), before);
            assert_eq!(drawn(&now, moved), before, "the parts of {number} are its own");
        }
        for letter in "AZaz Жщ,.!".chars() {
            assert_eq!(now.glyph_index(letter), was.glyph_index(letter), "{letter}");
        }
    }

    #[test]
    fn one_cut_stays_as_it_is_and_no_font_is_refused() {
        let font = bundled("Bangers-Regular.ttf");
        assert_eq!(join(std::slice::from_ref(&font)).unwrap(), font);
        assert_eq!(join(&[]), Err(NOT_JOINED));
        assert_eq!(join(&[b"<html>".to_vec()]), Err(NOT_JOINED));
        assert_eq!(join(&[font.clone(), font[..font.len() / 2].to_vec()]), Err(NOT_JOINED));
        assert_eq!(join(&[b"OTTO\0\x01".to_vec(), font]), Err(NOT_JOINED));
    }

    #[test]
    fn letters_in_a_row_make_one_run() {
        assert_eq!(runs([(65, 3), (66, 4), (67, 9), (70, 10)].into_iter()), [(65, 66, 3), (67, 67, 9), (70, 70, 10)]);
        assert!(runs(std::iter::empty()).is_empty());
    }
}
