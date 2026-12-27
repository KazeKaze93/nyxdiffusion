//! The sRGB profile the PDF for print carries, worked out here from the standard's own numbers
//! (IEC 61966-2-1: its primaries brought to D50, its curve): no file of somebody else's is shipped.
//! An ICC profile of version 2.1 for a display, a matrix and one curve for the three channels.

/// The corners of sRGB as XYZ under D50, a colour a row: red, green, blue.
const COLORANTS: [(&[u8; 4], [f64; 3]); 3] = [
    (b"rXYZ", [0.436_065_7, 0.222_488_4, 0.013_916_0]),
    (b"gXYZ", [0.385_147_1, 0.716_873_2, 0.097_076_4]),
    (b"bXYZ", [0.143_066_4, 0.060_607_9, 0.714_096_1]),
];
/// The white all profiles are joined at.
const D50: [f64; 3] = [0.964_202_9, 1.0, 0.824_905_4];
/// How many points the curve has.
const POINTS: u16 = 1024;

fn fixed(value: f64) -> [u8; 4] {
    ((value * 65536.0).round() as i32).to_be_bytes()
}

fn xyz(value: [f64; 3]) -> Vec<u8> {
    [&b"XYZ \0\0\0\0"[..], &fixed(value[0]), &fixed(value[1]), &fixed(value[2])].concat()
}

/// The light a value of sRGB stands for, both 0 to 1.
fn light(value: f64) -> f64 {
    if value <= 0.04045 { value / 12.92 } else { ((value + 0.055) / 1.055).powf(2.4) }
}

fn curve() -> Vec<u8> {
    let mut made = b"curv\0\0\0\0".to_vec();
    made.extend_from_slice(&u32::from(POINTS).to_be_bytes());
    for at in 0..POINTS {
        let value = light(f64::from(at) / f64::from(POINTS - 1));
        made.extend_from_slice(&((value * 65535.0).round() as u16).to_be_bytes());
    }
    made
}

/// Its name, as version 2 writes one: plain letters, then no Unicode and no Mac text.
fn description(name: &str) -> Vec<u8> {
    let mut made = b"desc\0\0\0\0".to_vec();
    made.extend_from_slice(&(name.len() as u32 + 1).to_be_bytes());
    made.extend_from_slice(name.as_bytes());
    made.extend_from_slice(&[0; 1 + 4 + 4 + 2 + 1 + 67]);
    made
}

pub fn profile() -> Vec<u8> {
    let mut tags: Vec<(&[u8; 4], Vec<u8>)> = vec![
        (b"desc", description("sRGB")),
        (b"cprt", b"text\0\0\0\0Made by NyxDiffusion from IEC 61966-2-1. No rights reserved.\0".to_vec()),
        (b"wtpt", xyz(D50)),
    ];
    tags.extend(COLORANTS.iter().map(|(name, value)| (*name, xyz(*value))));
    tags.push((b"rTRC", curve()));
    let named = tags.len() + 2; // green and blue use red's curve
    let mut table = (named as u32).to_be_bytes().to_vec();
    let mut data: Vec<u8> = Vec::new();
    let start = 128 + 4 + named * 12;
    for (name, body) in &tags {
        let place = ((start + data.len()) as u32).to_be_bytes();
        let size = (body.len() as u32).to_be_bytes();
        let shared: &[&[u8; 4]] = if *name == b"rTRC" { &[b"rTRC", b"gTRC", b"bTRC"] } else { &[name] };
        for one in shared {
            table.extend_from_slice(&[&one[..], &place, &size].concat());
        }
        data.extend_from_slice(body);
        data.resize(data.len().next_multiple_of(4), 0);
    }
    let mut head = vec![0u8; 128];
    head[0..4].copy_from_slice(&((start + data.len()) as u32).to_be_bytes());
    head[8..12].copy_from_slice(&[2, 0x10, 0, 0]);
    head[12..24].copy_from_slice(b"mntrRGB XYZ ");
    for (at, part) in [2026u16, 1, 1, 0, 0, 0].into_iter().enumerate() {
        head[24 + at * 2..26 + at * 2].copy_from_slice(&part.to_be_bytes());
    }
    head[36..40].copy_from_slice(b"acsp");
    for (at, value) in D50.into_iter().enumerate() {
        head[68 + at * 4..72 + at * 4].copy_from_slice(&fixed(value));
    }
    [head, table, data].concat()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_profile_is_whole_and_its_white_is_white() {
        let made = profile();
        let number = |at: usize| u32::from_be_bytes(made[at..at + 4].try_into().unwrap()) as usize;
        assert_eq!(number(0), made.len());
        assert_eq!(number(128), 9);
        for tag in 0..9 {
            let (place, size) = (number(132 + tag * 12 + 4), number(132 + tag * 12 + 8));
            assert!(place % 4 == 0 && place + size <= made.len());
        }
        for channel in 0..3 {
            let sum: f64 = COLORANTS.iter().map(|(_, value)| value[channel]).sum();
            assert!((sum - D50[channel]).abs() < 0.0002, "{sum}");
        }
        assert_eq!((light(0.0), light(1.0)), (0.0, 1.0));
    }
}
