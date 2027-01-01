//! The colours under the clear parts of a picture cut out. Nobody sees them, and they are any colour
//! at all: black, white, the background that was taken away. Work that mixes neighbours (a blur, a
//! turn, another size) would bring them over the edge as a fringe, so they are seen to first.

use std::borrow::Cow;

use crate::cv::Mat;
use crate::motion;
use crate::pictures::Pixels;

/// The picture with the colours of what is seen carried on under its clear parts, for work that
/// mixes neighbours and knows no alpha; the picture itself when nothing of it is clear.
pub fn filled<'a>(rgb: &'a Pixels, alpha: Option<&[u8]>) -> Cow<'a, Pixels> {
    let Some(alpha) = alpha.filter(|alpha| alpha.contains(&0) && alpha.iter().any(|level| *level > 0)) else { return Cow::Borrowed(rgb) };
    let (w, h) = (rgb.width as usize, rgb.height as usize);
    // Worked out at half the size: a quarter of the memory, and nobody sees the difference.
    let (nw, nh) = (w.div_ceil(2), h.div_ceil(2));
    let (mut small, mut known) = (Mat::new(nw, nh, 3), vec![0.0f32; nw * nh]);
    for (index, (pixel, level)) in rgb.data.as_chunks::<3>().0.iter().zip(alpha).enumerate() {
        if *level > 0 {
            let at = index / w / 2 * nw + index % w / 2;
            known[at] += 1.0;
            small.data[at * 3..at * 3 + 3].iter_mut().zip(pixel).for_each(|(sum, value)| *sum += f32::from(*value));
        }
    }
    for (sums, count) in small.data.chunks_mut(3).zip(&mut known) {
        if *count > 0.0 {
            sums.iter_mut().for_each(|sum| *sum /= *count);
            *count = 1.0;
        }
    }
    let under = motion::fill(&small, &known);
    let mut out = rgb.clone();
    for (index, pixel) in out.data.as_chunks_mut::<3>().0.iter_mut().enumerate().filter(|(index, _)| alpha[*index] == 0) {
        for (k, value) in pixel.iter_mut().enumerate() {
            *value = motion::sample_up(&under, index % w, index / w, w, h, k).round().clamp(0.0, 255.0) as u8;
        }
    }
    Cow::Owned(out)
}

/// What was made of `filled`, with the colours under its clear parts as they were.
pub fn put_back(mut made: Pixels, rgb: &Pixels, alpha: Option<&[u8]>) -> Pixels {
    if let Some(alpha) = alpha.filter(|_| (made.width, made.height) == (rgb.width, rgb.height)) {
        for ((own, was), level) in made.data.as_chunks_mut::<3>().0.iter_mut().zip(rgb.data.as_chunks::<3>().0).zip(alpha) {
            if *level == 0 {
                *own = *was;
            }
        }
    }
    made
}
