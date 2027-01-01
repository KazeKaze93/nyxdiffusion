//! The colour profile (ICC) a picture from outside carries: found in its file, and the picture's
//! colours brought by it to sRGB, in which the library, the models and the page take every number.
//! Without that a photo of a phone (Display P3) or of a camera (Adobe RGB) is shown duller than it is.

use std::io::Read;

use moxcms::{ColorProfile, DataColorSpace, Layout, Transform8BitExecutor, TransformOptions};

use crate::pictures::Pixels;

/// A profile larger than this is not read: the largest of printers have a few megabytes.
const LARGEST: u64 = 8 * 1024 * 1024;
/// A profile that moves no colour by more levels than this says sRGB in its own words: the numbers stay.
const SAME: u8 = 2;

/// The profile of a PNG (iCCP), of a JPEG (APP2, perhaps in several parts).
pub fn in_png(data: &[u8]) -> Option<Vec<u8>> {
    let body = crate::png_read::chunk(data, b"iCCP")?;
    let name = body.iter().position(|byte| *byte == 0)?;
    let packed = body.get(name + 1..)?.strip_prefix(b"\0")?;
    let mut profile = Vec::new();
    flate2::read::ZlibDecoder::new(packed).take(LARGEST).read_to_end(&mut profile).ok()?;
    Some(profile)
}

pub fn in_jpeg(data: &[u8]) -> Option<Vec<u8>> {
    let mut parts: Vec<(u8, &[u8])> = Vec::new();
    let mut at = 2;
    while let Some(&[0xFF, marker, high, low]) = data.get(at..at + 4) {
        let length = usize::from(u16::from_be_bytes([high, low]));
        if marker == 0xDA || length < 2 {
            break;
        }
        if marker == 0xE2 {
            if let Some([number, _count, part @ ..]) = data.get(at + 4..at + 2 + length).and_then(|part| part.strip_prefix(b"ICC_PROFILE\0")) {
                parts.push((*number, part));
            }
        }
        at += 2 + length;
    }
    parts.sort_by_key(|(number, _)| *number);
    (!parts.is_empty()).then(|| parts.into_iter().flat_map(|(_, part)| part).copied().collect())
}

/// RGB pixels brought to sRGB by the profile of their file. A profile that is broken, or is of other
/// colours than the pixels have (that of a CMYK picture, whose inks are already turned to RGB),
/// leaves them as they are: no picture is refused for it.
pub fn to_srgb(picture: &mut Pixels, profile: &[u8]) {
    // A profile is a stranger's file: whatever it does to its reader, the picture is taken in.
    let made = std::panic::catch_unwind(|| changed(picture, profile));
    match made {
        Ok(Ok(Some(data))) => picture.data = data,
        Ok(Ok(None)) => {}
        Ok(Err(why)) => eprintln!("NyxDiffusion: the colour profile of a picture was not used: {why}"),
        Err(_) => eprintln!("NyxDiffusion: the colour profile of a picture was not used: it is broken."),
    }
}

/// The pixels in sRGB, or None when they are so already.
fn changed(picture: &Pixels, profile: &[u8]) -> Result<Option<Vec<u8>>, String> {
    let said = |error: moxcms::CmsError| error.to_string();
    let profile = ColorProfile::new_from_slice(profile).map_err(said)?;
    // Exact rather than fast: a fixed point of 13 bits is a level or two off in the shadows.
    let options = TransformOptions { prefer_fixed_point: false, ..Default::default() };
    let pixels = picture.data.as_chunks::<3>().0;
    match profile.color_space {
        DataColorSpace::Rgb => {
            let to = profile.create_transform_8bit(Layout::Rgb, &ColorProfile::new_srgb(), Layout::Rgb, options).map_err(said)?;
            let probe: Vec<u8> = (0..729u32).flat_map(|n| [n / 81, n / 9 % 9, n % 9].map(|step| (step * 255 / 8) as u8)).collect();
            let mut moved = vec![0; probe.len()];
            to.transform(&probe, &mut moved).map_err(said)?;
            if probe.iter().zip(&moved).all(|(own, moved)| own.abs_diff(*moved) <= SAME) {
                return Ok(None);
            }
            in_parts(&picture.data, &*to).map(Some)
        }
        DataColorSpace::Gray => {
            if pixels.iter().any(|[r, g, b]| r != g || g != b) {
                return Err("it is of a grey picture, and this one has colours".into());
            }
            let to = profile.create_transform_8bit(Layout::Gray, &ColorProfile::new_srgb(), Layout::Rgb, options).map_err(said)?;
            let levels: Vec<u8> = (0..=255).collect();
            let mut moved = vec![0; 256 * 3];
            to.transform(&levels, &mut moved).map_err(said)?;
            if levels.iter().zip(moved.chunks(3)).all(|(own, moved)| own.abs_diff(moved[1]) <= SAME) {
                return Ok(None);
            }
            // A grey stays a grey: one of the three.
            Ok(Some(pixels.iter().flat_map(|[grey, _, _]| [moved[usize::from(*grey) * 3 + 1]; 3]).collect()))
        }
        other => Err(format!("it is of {other:?} colours")),
    }
}

/// The transform over all the pixels, on every core.
fn in_parts(data: &[u8], to: &Transform8BitExecutor) -> Result<Vec<u8>, String> {
    let mut out = vec![0; data.len()];
    let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4);
    let part = (data.len() / 3).div_ceil(threads).max(1 << 14) * 3;
    std::thread::scope(|scope| {
        let parts: Vec<_> = data.chunks(part).zip(out.chunks_mut(part)).map(|(from, into)| scope.spawn(move || to.transform(from, into))).collect();
        parts.into_iter().try_for_each(|one| one.join().map_err(|_| "it is broken".to_string())?.map_err(|error| error.to_string()))
    })?;
    Ok(out)
}
