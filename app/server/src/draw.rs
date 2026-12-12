//! The part of Pillow's ImageDraw the server draws with, ported from Draw.c so the pixels come
//! out the same: a filled polygon (ImagingDrawPolygon, polygon_generic), a filled ellipse
//! (ellipseNew with its quarter rasterizer) and a line wider than one pixel
//! (ImagingDrawWideLine). The ink is written whole, as hline32 and hline8 write it.

/// A picture being drawn on: `channels` bytes to a pixel, row after row.
pub struct Canvas<'a> {
    pub data: &'a mut [u8],
    pub width: usize,
    pub height: usize,
    pub channels: usize,
}

impl Canvas<'_> {
    /// hline8 / hline32: x0 to x1 of row y, both ends in, cut to the picture.
    fn hline(&mut self, x0: i64, y: i64, x1: i64, ink: &[u8]) {
        if y < 0 || y >= self.height as i64 || x0 >= self.width as i64 || x1 < 0 {
            return;
        }
        let (x0, x1) = (x0.max(0) as usize, x1.min(self.width as i64 - 1) as usize);
        for x in x0..=x1 {
            let at = (y as usize * self.width + x) * self.channels;
            self.data[at..at + self.channels].copy_from_slice(ink);
        }
    }

    fn point(&mut self, x: i64, y: i64, ink: &[u8]) {
        if x >= 0 && y >= 0 && (x as usize) < self.width && (y as usize) < self.height {
            let at = (y as usize * self.width + x as usize) * self.channels;
            self.data[at..at + self.channels].copy_from_slice(ink);
        }
    }
}

/// Draw.c's ROUND_UP and ROUND_DOWN of a float (the half added in float, as the macro does).
fn round_up(value: f32) -> i64 {
    if value >= 0.0 { (value + 0.5).floor() as i64 } else { -((value.abs() + 0.5).floor() as i64) }
}

fn round_down(value: f32) -> i64 {
    if value >= 0.0 { (value - 0.5).ceil() as i64 } else { -((value.abs() - 0.5).ceil() as i64) }
}

/// The same of a double.
fn round_up_64(value: f64) -> i64 {
    if value >= 0.0 { (value + 0.5).floor() as i64 } else { -((value.abs() + 0.5).floor() as i64) }
}

fn round_down_64(value: f64) -> i64 {
    if value >= 0.0 { (value - 0.5).ceil() as i64 } else { -((value.abs() - 0.5).ceil() as i64) }
}

/// An edge of the polygon engine.
#[derive(Clone, Copy)]
struct Edge {
    x0: i64,
    y0: i64,
    xmin: i64,
    ymin: i64,
    xmax: i64,
    ymax: i64,
    dx: f32,
}

/// add_edge.
fn edge(x0: i64, y0: i64, x1: i64, y1: i64) -> Edge {
    Edge {
        x0,
        y0,
        xmin: x0.min(x1),
        xmax: x0.max(x1),
        ymin: y0.min(y1),
        ymax: y0.max(y1),
        dx: if y0 == y1 { 0.0 } else { (x1 - x0) as f32 / (y1 - y0) as f32 },
    }
}

/// polygon_generic without alpha: the scan lines between the edges, filled.
fn fill_edges(canvas: &mut Canvas, edges: &[Edge], ink: &[u8]) {
    let (mut ymin, mut ymax) = (canvas.height as i64 - 1, 0i64);
    let mut table: Vec<Edge> = Vec::new();
    for e in edges {
        ymin = ymin.min(e.ymin);
        ymax = ymax.max(e.ymax);
        if e.ymin == e.ymax {
            canvas.hline(e.xmin, e.ymin, e.xmax, ink);
            continue;
        }
        table.push(*e);
    }
    ymin = ymin.max(0);
    ymax = ymax.min(canvas.height as i64);
    let at = |e: &Edge, y: i64| (y - e.y0) as f32 * e.dx + e.x0 as f32;
    let mut y = ymin;
    while y <= ymax {
        let mut xx: Vec<f32> = Vec::new();
        for (index, current) in table.iter().enumerate() {
            if !(y >= current.ymin && y <= current.ymax) {
                continue;
            }
            xx.push(at(current, y));
            if y == current.ymax && y < ymax {
                // Needed to draw consistent polygons
                xx.push(xx[xx.len() - 1]);
            } else if (y == current.ymin || y == current.ymax) && current.dx != 0.0 {
                // Connect discontiguous corners
                for other in &table[..index] {
                    if (y != other.ymin && y != other.ymax) || other.dx == 0.0 {
                        continue;
                    }
                    let last = xx[xx.len() - 1];
                    if last.round() == at(other, y).round() {
                        let offset = if y == current.ymax { -1 } else { 1 };
                        let adjacent = at(current, y + offset);
                        if y + offset >= other.ymin && y + offset <= other.ymax {
                            let adjacent_other = at(other, y + offset);
                            let slot = xx.len() - 1;
                            if last > adjacent + 1.0 && last > adjacent_other + 1.0 {
                                xx[slot] = (f64::from(adjacent).max(f64::from(adjacent_other)) as f32).round() + 1.0;
                            } else if last < adjacent - 1.0 && last < adjacent_other - 1.0 {
                                xx[slot] = (f64::from(adjacent).min(f64::from(adjacent_other)) as f32).round() - 1.0;
                            }
                            break;
                        }
                    }
                }
            }
        }
        xx.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        let mut k = 1;
        while k < xx.len() {
            canvas.hline(round_up(xx[k - 1]), y, round_down(xx[k]), ink);
            k += 2;
        }
        y += 1;
    }
}

/// `ImageDraw.polygon(points, fill=ink)`: the points truncated to whole pixels as _draw_polygon
/// does, the edges made as ImagingDrawPolygon makes them, filled.
pub fn polygon(canvas: &mut Canvas, points: &[(f64, f64)], ink: &[u8]) {
    let xy: Vec<(i64, i64)> = points.iter().map(|(x, y)| (*x as i64, *y as i64)).collect();
    let count = xy.len();
    if count == 0 {
        return;
    }
    let mut edges: Vec<Edge> = Vec::new();
    for i in 0..count - 1 {
        let ((x0, y0), (x1, y1)) = (xy[i], xy[i + 1]);
        if y0 == y1 && i != 0 && y0 == xy[i - 1].1 {
            // A horizontal line that follows another horizontal line.
            let before = xy[i - 1].0;
            if let Some(last) = edges.last_mut() {
                if x1 > x0 && x0 > before {
                    last.xmax = x1;
                    continue;
                } else if x1 < x0 && x0 < before {
                    last.xmin = x1;
                    continue;
                }
            }
        }
        edges.push(edge(x0, y0, x1, y1));
    }
    if xy[count - 1] != xy[0] {
        edges.push(edge(xy[count - 1].0, xy[count - 1].1, xy[0].0, xy[0].1));
    }
    fill_edges(canvas, &edges, ink);
}

/// quarter_state: a quarter of an ellipse on the grid of step 2.
struct Quarter {
    a2: i64,
    b2: i64,
    a2b2: i64,
    cx: i64,
    cy: i64,
    ex: i64,
    ey: i64,
    finished: bool,
}

impl Quarter {
    fn new(a: i64, b: i64) -> Quarter {
        if a < 0 || b < 0 {
            return Quarter { a2: 0, b2: 0, a2b2: 0, cx: 0, cy: 0, ex: 0, ey: 0, finished: true };
        }
        Quarter { a2: a * a, b2: b * b, a2b2: a * a * b * b, cx: a, cy: b % 2, ex: a % 2, ey: b, finished: false }
    }

    fn delta(&self, x: i64, y: i64) -> i64 {
        (self.a2 * y * y + self.b2 * x * x - self.a2b2).abs()
    }

    fn next(&mut self) -> Option<(i64, i64)> {
        if self.finished {
            return None;
        }
        let found = (self.cx, self.cy);
        if self.cx == self.ex && self.cy == self.ey {
            self.finished = true;
        } else {
            let (mut nx, mut ny) = (self.cx, self.cy + 2);
            let mut ndelta = self.delta(nx, ny);
            if nx > 1 {
                let newdelta = self.delta(self.cx - 2, self.cy + 2);
                if ndelta > newdelta {
                    nx = self.cx - 2;
                    ny = self.cy + 2;
                    ndelta = newdelta;
                }
                let newdelta = self.delta(self.cx - 2, self.cy);
                if ndelta > newdelta {
                    nx = self.cx - 2;
                    ny = self.cy;
                }
            }
            self.cx = nx;
            self.cy = ny;
        }
        Some(found)
    }
}

/// `ImageDraw.ellipse((x0, y0, x1, y1), fill=ink)` of whole-pixel corners: ellipseNew filled
/// (its ring as wide as a + b, so nothing is left inside).
pub fn ellipse(canvas: &mut Canvas, x0: i64, y0: i64, x1: i64, y1: i64, ink: &[u8]) {
    let (a, b) = (x1 - x0, y1 - y0);
    if a < 0 || b < 0 {
        return;
    }
    let width = a + b;
    let leftmost = a % 2;
    let mut outer = Quarter::new(a, b);
    let Some((mut pr, mut py)) = outer.next().filter(|_| width >= 1) else { return };
    let mut inner = Quarter::new(a - 2 * (width - 1), b - 2 * (width - 1));
    let mut pl = leftmost;
    let mut finished = false;
    let hline = |canvas: &mut Canvas, l: i64, y: i64, r: i64| canvas.hline(x0 + (l + a) / 2, y0 + (y + b) / 2, x0 + (r + a) / 2, ink);
    while !finished {
        let (y, l0, r) = (py, pl, pr);
        let mut l = l0;
        let mut next = outer.next();
        while let Some((_, cy)) = next {
            if cy > y {
                break;
            }
            next = outer.next();
        }
        match next {
            None => finished = true,
            Some((cx, cy)) => {
                pr = cx;
                py = cy;
            }
        }
        let mut next = inner.next();
        while let Some((cx, cy)) = next {
            if cy > y {
                break;
            }
            l = cx;
            next = inner.next();
        }
        pl = next.map_or(leftmost, |(cx, _)| cx);
        // The four segments in the order ellipse_next hands them out (its buffer, last first).
        let mut segments: Vec<(i64, i64, i64)> = Vec::new();
        if (l > 0 || l < r) && y > 0 {
            segments.push((if l == 0 { 2 } else { l }, y, r));
        }
        if y > 0 {
            segments.push((-r, y, -l));
        }
        if l > 0 || l < r {
            segments.push((if l == 0 { 2 } else { l }, -y, r));
        }
        segments.push((-r, -y, -l));
        for (sl, sy, sr) in segments.into_iter().rev() {
            hline(canvas, sl, sy, sr);
        }
    }
}

/// `ImageDraw.line([(x0, y0), (x1, y1)], fill=ink, width=width)` of whole pixels, width over 1:
/// ImagingDrawWideLine, a polygon of four corners about the line.
pub fn wide_line(canvas: &mut Canvas, x0: i64, y0: i64, x1: i64, y1: i64, width: i64, ink: &[u8]) {
    let (dx, dy) = (x1 - x0, y1 - y0);
    if dx == 0 && dy == 0 {
        canvas.point(x0, y0, ink);
        return;
    }
    let big = (dx as f64).hypot(dy as f64);
    let small = (width - 1) as f64 / 2.0;
    let ratio_max = round_up_64(small) as f64 / big;
    let ratio_min = round_down_64(small) as f64 / big;
    let dxmin = round_down_64(ratio_min * dy as f64);
    let dxmax = round_down_64(ratio_max * dy as f64);
    let dymin = round_down_64(ratio_min * dx as f64);
    let dymax = round_down_64(ratio_max * dx as f64);
    let corners = [(x0 - dxmin, y0 + dymax), (x1 - dxmin, y1 + dymax), (x1 + dxmax, y1 - dymin), (x0 + dxmax, y0 - dymin)];
    let edges: Vec<Edge> = (0..4).map(|i| edge(corners[i].0, corners[i].1, corners[(i + 1) % 4].0, corners[(i + 1) % 4].1)).collect();
    fill_edges(canvas, &edges, ink);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn drawn(width: usize, height: usize, paint: impl Fn(&mut Canvas)) -> Vec<String> {
        let mut data = vec![0u8; width * height];
        paint(&mut Canvas { data: &mut data, width, height, channels: 1 });
        data.chunks(width).map(|row| row.iter().map(|v| if *v > 0 { '#' } else { '.' }).collect()).collect()
    }

    #[test]
    fn a_square_is_filled_as_pillow_fills_it() {
        let rows = drawn(8, 8, |canvas| polygon(canvas, &[(1.0, 1.0), (5.9, 1.0), (5.9, 4.0), (1.0, 4.0)], &[255]));
        assert_eq!(rows[0], "........");
        assert_eq!(rows[1], ".#####..");
        assert_eq!(rows[4], ".#####..");
        assert_eq!(rows[5], "........");
    }

    #[test]
    fn a_small_dot_is_round() {
        // ImageDraw.ellipse([1, 1, 5, 5], fill=255) on 7 × 7, as Pillow 13 draws it.
        let rows = drawn(7, 7, |canvas| ellipse(canvas, 1, 1, 5, 5, &[255]));
        assert_eq!(rows, [".......", "..###..", ".#####.", ".#####.", ".#####.", "..###..", "......."]);
    }

    #[test]
    fn a_point_is_drawn_where_a_wide_line_has_no_length() {
        let rows = drawn(3, 3, |canvas| wide_line(canvas, 1, 1, 1, 1, 2, &[255]));
        assert_eq!(rows, ["...", ".#.", "..."]);
    }
}
