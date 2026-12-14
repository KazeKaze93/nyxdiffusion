//! A Wallpaper Engine scene wallpaper made from a picture and its depth map (ROADMAP 6c): a zip
//! holding one folder laid out as Wallpaper Engine's own editor lays out a scene before it is
//! published, so Wallpaper Engine opens it as it is: `project.json` (type "scene"), `scene.json`
//! with one image layer per depth band and camera parallax on, and for each layer
//! `models/<layer>.json`, `materials/<layer>.json` and the layer itself as
//! `materials/<layer>.png` with its `.tex-json` import settings. Wallpaper Engine turns each PNG
//! into its own texture file (`.tex`) beside it the first time it loads the scene, as it does
//! for a project its editor made; no `.tex` and no compiled `scene.pkg` is written here.
//!
//! The picture is cut by depth as Motion cuts it: each layer holds its band and what lies behind
//! it, the part a nearer layer covers filled from around it, so a near layer moving with the
//! mouse uncovers a likely background and not a hole. The farthest layer covers the whole frame
//! and does not move (parallax depth 0, which turns parallax off for a layer), so no edge of the
//! frame is ever uncovered; nearer layers move more, the nearest of a picture whose depth spans
//! the whole range as much as Wallpaper Engine's own default layer (1).

use std::io::Write;

use serde_json::{json, Value};

use crate::cv::{self, Mat};
use crate::pictures::{self, Pixels};

/// The longest side of the scene, in pixels: a larger picture is made smaller, a smaller one is
/// kept at its size.
pub const LONGEST: u32 = 3840;
/// The most layers a picture is cut into.
pub const MOST_LAYERS: usize = 4;
/// The least share of the picture a depth band needs to be a layer of its own; a thinner band
/// (such as the thin ring a soft edge between far and near leaves in the bands between) joins
/// the band behind it.
const LEAST_SHARE: f64 = 0.01;
/// How far a layer's edge fades, in depth.
const EDGE: f32 = 0.02;
/// The longest side of the preview, in pixels.
const PREVIEW_SIDE: u32 = 512;
/// The name of the preview inside the package.
pub const PREVIEW: &str = "preview.jpg";
pub const NO_DEPTH: &str = "The depth of this picture is not worked out: there is no depth reader on this computer. The video wallpaper needs none.";

/// One layer of the scene: its file name (no extension), its pixels (RGBA) and its parallax depth.
pub struct Layer {
    pub name: String,
    pub rgba: Pixels,
    pub parallax: f64,
}

/// The size of the scene for a picture of `width` by `height`.
pub fn scene_size(width: u32, height: u32) -> (u32, u32) {
    let own = width.max(height).max(1);
    if own <= LONGEST {
        return (width.max(1), height.max(1));
    }
    let scale = f64::from(LONGEST) / f64::from(own);
    ((f64::from(width) * scale).round().max(1.0) as u32, (f64::from(height) * scale).round().max(1.0) as u32)
}

/// The depth bands the picture is cut into, farthest first, as (low, high): evenly spaced over
/// 0..1, a band too thin to be a layer joined to the one behind it (the farthest band used
/// takes in whatever is behind it). The first starts at 0 and the last ends at 1; one band when
/// the depth is flat.
pub fn bands(depth: &[f32]) -> Vec<(f32, f32)> {
    let mut counts = [0usize; MOST_LAYERS];
    for d in depth {
        counts[((d.clamp(0.0, 1.0) * MOST_LAYERS as f32) as usize).min(MOST_LAYERS - 1)] += 1;
    }
    let least = (depth.len() as f64 * LEAST_SHARE).max(1.0);
    let mut lows: Vec<f32> = (0..MOST_LAYERS).filter(|k| counts[*k] as f64 >= least).map(|k| k as f32 / MOST_LAYERS as f32).collect();
    match lows.first_mut() {
        Some(first) => *first = 0.0,
        None => lows.push(0.0),
    }
    lows.iter().enumerate().map(|(j, low)| (*low, lows.get(j + 1).copied().unwrap_or(1.0))).collect()
}

/// The parallax depth of each band: 0 for the farthest, then by how far its middle is in front
/// of the farthest's, 1 for a band at the near end when the farthest is at the far end.
pub fn parallax(bands: &[(f32, f32)]) -> Vec<f64> {
    let middle = |band: &(f32, f32)| f64::from(band.0 + band.1) / 2.0;
    let Some(farthest) = bands.first().map(middle) else { return Vec::new() };
    let span = 1.0 - 1.0 / MOST_LAYERS as f64;
    bands.iter().map(|band| (((middle(band) - farthest) / span).clamp(0.0, 1.0) * 1000.0).round() / 1000.0).collect()
}

/// The layers of `picture` (RGB) cut by `depth` (0..1, near bright, any size), farthest first, at
/// the scene's size.
pub fn layers(picture: &Pixels, depth: &Mat) -> Vec<Layer> {
    let (w, h) = scene_size(picture.width, picture.height);
    let (w, h) = (w as usize, h as usize);
    let source = Mat { w: picture.width as usize, h: picture.height as usize, c: 3, data: picture.data.iter().map(|v| f32::from(*v) / 255.0).collect() };
    let rgb = if (source.w, source.h) == (w, h) { source } else { cv::resize_area(&source, w, h) };
    let sized = if (depth.w, depth.h) == (w, h) { depth.clone() } else { cv::resize_linear(depth, w, h) };
    let soft = cv::gaussian(&sized, (w.max(h) as f64 / 600.0).max(0.6));
    let bands = bands(&soft.data);
    let amounts = parallax(&bands);
    let last = bands.len() - 1;
    bands
        .iter()
        .zip(amounts)
        .enumerate()
        .map(|(j, (&(low, high), amount))| {
            // Kept: this band and all behind it; what is nearer is filled from them.
            let colours = if j < last {
                let known: Vec<f32> = soft.data.iter().map(|d| (((high - d) / EDGE) + 0.5).clamp(0.0, 1.0)).collect();
                crate::motion::fill(&rgb, &known)
            } else {
                rgb.clone()
            };
            let mut data = Vec::with_capacity(w * h * 4);
            for i in 0..w * h {
                for k in 0..3 {
                    data.push(byte(colours.data[i * 3 + k]));
                }
                // The farthest layer covers the frame; a nearer one shows from its band on.
                data.push(if j == 0 { 255 } else { byte((((soft.data[i] - low) / EDGE) + 0.5).clamp(0.0, 1.0)) });
            }
            Layer { name: format!("layer{}", j + 1), rgba: Pixels::new(w as u32, h as u32, 4, data), parallax: amount }
        })
        .collect()
}

fn byte(value: f32) -> u8 {
    (value.clamp(0.0, 1.0) * 255.0).round() as u8
}

/// Numbers as Wallpaper Engine writes them in a scene: in one string, apart by spaces.
fn numbers(values: &[f64]) -> String {
    values.iter().map(|value| format!("{value:.5}")).collect::<Vec<_>>().join(" ")
}

/// The `project.json` of a scene wallpaper.
pub fn project(title: &str) -> Value {
    json!({
        "description": "Made with NyxDiffusion.",
        "file": "scene.json",
        "preview": PREVIEW,
        "tags": [],
        "title": title,
        "type": "scene",
        "version": 0,
    })
}

/// The `scene.json`: an orthographic scene of the picture's size with camera parallax on, the
/// layers (name, parallax depth) drawn in order, the first behind.
pub fn scene(width: u32, height: u32, layers: &[(String, f64)]) -> Value {
    let (w, h) = (f64::from(width), f64::from(height));
    let objects: Vec<Value> = layers
        .iter()
        .enumerate()
        .map(|(j, (name, amount))| {
            json!({
                "angles": numbers(&[0.0, 0.0, 0.0]),
                "id": j + 1,
                "image": format!("models/{name}.json"),
                "name": name,
                "origin": numbers(&[w / 2.0, h / 2.0, 0.0]),
                "parallaxDepth": numbers(&[*amount, *amount]),
                "scale": numbers(&[1.0, 1.0, 1.0]),
                "size": numbers(&[w, h]),
                "visible": true,
            })
        })
        .collect();
    json!({
        "camera": {"center": numbers(&[0.0, 0.0, 0.0]), "eye": numbers(&[0.0, 0.0, 1.0]), "up": numbers(&[0.0, 1.0, 0.0])},
        "general": {
            "ambientcolor": numbers(&[0.3, 0.3, 0.3]),
            "bloom": false,
            "cameraparallax": true,
            "cameraparallaxamount": 0.5,
            "cameraparallaxdelay": 0.1,
            "cameraparallaxmouseinfluence": 0.5,
            "clearcolor": numbers(&[0.0, 0.0, 0.0]),
            "clearenabled": true,
            "orthogonalprojection": {"height": height, "width": width},
            "skylightcolor": numbers(&[0.3, 0.3, 0.3]),
        },
        "objects": objects,
        "version": 5,
    })
}

/// A layer's model: its material and its size.
pub fn model(name: &str, width: u32, height: u32) -> Value {
    json!({"height": height, "material": format!("materials/{name}.json"), "width": width})
}

/// A layer's material: its picture drawn as it is, see-through where it is.
pub fn material(name: &str) -> Value {
    json!({"passes": [{
        "blending": "translucent",
        "combos": {},
        "cullmode": "nocull",
        "depthtest": "disabled",
        "depthwrite": "disabled",
        "shader": "genericimage4",
        "textures": [name],
    }]})
}

/// How Wallpaper Engine imports a layer's PNG: full colour, any size, not repeated at the edges.
pub fn texture() -> Value {
    json!({"clampuvs": true, "format": "rgba8888", "nonpoweroftwo": true})
}

/// The package as zip bytes: one folder, `folder`, with the project, the scene, the preview and
/// each layer's model, material, PNG and import settings.
pub fn package(picture: &Pixels, depth: &Mat, title: &str, folder: &str) -> Result<Vec<u8>, String> {
    if picture.channels != 3 || picture.width == 0 || picture.height == 0 || depth.c != 1 || depth.w == 0 || depth.h == 0 {
        return Err("The wallpaper could not be made.".into());
    }
    let layers = layers(picture, depth);
    let (width, height) = (layers[0].rgba.width, layers[0].rgba.height);
    let listed: Vec<(String, f64)> = layers.iter().map(|layer| (layer.name.clone(), layer.parallax)).collect();
    let text = |value: &Value| serde_json::to_vec_pretty(value).map_err(|error| error.to_string());
    let mut files: Vec<(String, Vec<u8>)> = vec![
        ("project.json".into(), text(&project(title))?),
        ("scene.json".into(), text(&scene(width, height, &listed))?),
        (PREVIEW.into(), pictures::jpeg(&pictures::thumbnail(picture, PREVIEW_SIDE), 90)),
    ];
    for layer in &layers {
        let name = &layer.name;
        files.push((format!("models/{name}.json"), text(&model(name, width, height))?));
        files.push((format!("materials/{name}.json"), text(&material(name))?));
        files.push((format!("materials/{name}.tex-json"), text(&texture())?));
        files.push((format!("materials/{name}.png"), pictures::png(&layer.rgba, &[])));
    }
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let stored = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    for (name, data) in files {
        zip.start_file(format!("{folder}/{name}"), stored).map_err(|error| error.to_string())?;
        zip.write_all(&data).map_err(|error| error.to_string())?;
    }
    Ok(zip.finish().map_err(|error| error.to_string())?.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    /// A picture `w` x `h`: a gradient, with a box `near` (x0, y0, x1, y1) in front at depth 0.9
    /// over a far ground at 0.1.
    fn picture(w: usize, h: usize, near: (usize, usize, usize, usize)) -> (Pixels, Mat) {
        let mut data = Vec::with_capacity(w * h * 3);
        let mut depth = Mat::filled(w, h, 1, 0.1);
        for y in 0..h {
            for x in 0..w {
                let inside = x >= near.0 && x < near.2 && y >= near.1 && y < near.3;
                if inside {
                    data.extend_from_slice(&[230, 20, 20]);
                    depth.data[y * w + x] = 0.9;
                } else {
                    data.extend_from_slice(&[20, (y * 255 / h.max(1)) as u8, 200]);
                }
            }
        }
        (Pixels::new(w as u32, h as u32, 3, data), depth)
    }

    fn unzip(data: &[u8]) -> std::collections::BTreeMap<String, Vec<u8>> {
        let mut archive = zip::ZipArchive::new(std::io::Cursor::new(data)).unwrap();
        let mut files = std::collections::BTreeMap::new();
        for i in 0..archive.len() {
            let mut file = archive.by_index(i).unwrap();
            let mut bytes = Vec::new();
            file.read_to_end(&mut bytes).unwrap();
            files.insert(file.name().unwrap().to_string(), bytes);
        }
        files
    }

    fn json_of(bytes: &[u8]) -> Value {
        serde_json::from_slice(bytes).unwrap()
    }

    fn rgba(bytes: &[u8]) -> image::RgbaImage {
        let decoded = image::load_from_memory(bytes).unwrap();
        assert_eq!(decoded.color(), image::ColorType::Rgba8);
        decoded.into_rgba8()
    }

    #[test]
    fn the_scene_is_as_large_as_the_picture_up_to_the_longest_side() {
        assert_eq!(scene_size(1344, 1728), (1344, 1728));
        assert_eq!(scene_size(3840, 2160), (3840, 2160));
        assert_eq!(scene_size(7680, 4320), (3840, 2160));
        assert_eq!(scene_size(2000, 8000), (960, 3840));
        assert_eq!(scene_size(8000, 1), (3840, 1));
        assert_eq!(scene_size(0, 0), (1, 1));
    }

    #[test]
    fn the_depth_is_cut_into_bands_that_are_used() {
        // Flat: one band over all of it.
        assert_eq!(bands(&[0.5; 100]), vec![(0.0, 1.0)]);
        assert_eq!(bands(&[]), vec![(0.0, 1.0)]);
        // Far and near: the empty bands between join the one behind.
        let mut two = vec![0.1f32; 500];
        two.extend(vec![0.9f32; 500]);
        assert_eq!(bands(&two), vec![(0.0, 0.75), (0.75, 1.0)]);
        // Every band used: four, evenly spaced; 1.0 and beyond fall in the last, below 0 in the first.
        let all = [0.1f32, 0.3, 0.6, 1.0, 1.5, -0.2];
        assert_eq!(bands(&all), vec![(0.0, 0.25), (0.25, 0.5), (0.5, 0.75), (0.75, 1.0)]);
        // A band edge itself belongs to the band above it.
        assert_eq!(bands(&[0.0, 0.25]), vec![(0.0, 0.25), (0.25, 1.0)]);
        // The farthest band used takes in what is behind it.
        assert_eq!(bands(&[0.6, 0.9]), vec![(0.0, 0.75), (0.75, 1.0)]);
        assert_eq!(bands(&[1.0; 10]), vec![(0.0, 1.0)]);
        // Too thin at the back: the few far pixels join the band in front of them.
        let mut far = vec![0.6f32; 991];
        far.extend([0.1f32; 9]);
        assert_eq!(bands(&far), vec![(0.0, 1.0)]);
        // A band thinner than its least share joins the one behind: 9 pixels in 1000 are too few.
        let mut thin = vec![0.1f32; 991];
        thin.extend([0.9f32; 9]);
        assert_eq!(bands(&thin), vec![(0.0, 1.0)]);
        // Ten in 1000 are enough.
        thin[0] = 0.9;
        assert_eq!(bands(&thin), vec![(0.0, 0.75), (0.75, 1.0)]);
    }

    #[test]
    fn the_farthest_layer_stays_and_nearer_ones_move_more() {
        assert_eq!(parallax(&[(0.0, 1.0)]), vec![0.0]);
        assert_eq!(parallax(&[]), Vec::<f64>::new());
        assert_eq!(parallax(&[(0.0, 0.25), (0.25, 0.5), (0.5, 0.75), (0.75, 1.0)]), vec![0.0, 0.333, 0.667, 1.0]);
        // Far and near only: the near band's middle is 0.5 in front of the far one's 0.375.
        assert_eq!(parallax(&[(0.0, 0.75), (0.75, 1.0)]), vec![0.0, 0.667]);
        // A picture whose depth spans little moves little.
        assert_eq!(parallax(&[(0.0, 0.5), (0.5, 0.75)]), vec![0.0, 0.5]);
    }

    #[test]
    fn a_near_box_becomes_its_own_layer_over_a_filled_back() {
        let (picture, depth) = picture(64, 48, (24, 16, 40, 32));
        let layers = layers(&picture, &depth);
        assert_eq!(layers.len(), 2);
        assert_eq!((layers[0].name.as_str(), layers[1].name.as_str()), ("layer1", "layer2"));
        assert_eq!((layers[0].parallax, layers[1].parallax), (0.0, 0.667));
        let at = |layer: &Layer, x: usize, y: usize| layer.rgba.data[(y * 64 + x) * 4..(y * 64 + x) * 4 + 4].to_vec();
        // The back covers the whole frame; where the box was, it shows the ground around it.
        assert!(layers[0].rgba.data.chunks(4).all(|pixel| pixel[3] == 255));
        let filled = at(&layers[0], 32, 24);
        assert!(filled[0] < 60 && filled[2] > 150, "{filled:?}");
        // The back keeps the ground as it is away from the box.
        assert_eq!(at(&layers[0], 2, 2)[..3], picture.data[(2 * 64 + 2) * 3..(2 * 64 + 2) * 3 + 3]);
        // The near layer: the box as it is, see-through away from it.
        assert_eq!(at(&layers[1], 32, 24), vec![230, 20, 20, 255]);
        assert_eq!(at(&layers[1], 2, 2)[3], 0);
        assert_eq!(at(&layers[1], 60, 44)[3], 0);
    }

    #[test]
    fn the_nearest_layer_keeps_its_colours_up_to_the_nearest_depth() {
        // The box at depth 1, the nearest a depth map gives: shown as it is, nothing filled over it.
        let (picture, mut depth) = picture(64, 48, (24, 16, 40, 32));
        for d in depth.data.iter_mut() {
            if *d > 0.5 {
                *d = 1.0;
            }
        }
        let layers = layers(&picture, &depth);
        let near = layers.last().unwrap();
        for (x, y) in [(26, 18), (32, 24), (37, 29)] {
            assert_eq!(near.rgba.data[(y * 64 + x) * 4..(y * 64 + x) * 4 + 4], [230, 20, 20, 255], "{x} {y}");
        }
    }

    #[test]
    fn a_picture_larger_than_the_longest_side_is_made_smaller() {
        let (picture, depth) = picture(3900, 20, (1900, 0, 2400, 20));
        let layers = layers(&picture, &depth);
        assert_eq!(layers.len(), 2);
        assert!(layers.iter().all(|layer| (layer.rgba.width, layer.rgba.height) == (3840, 20)));
        // The box, a little narrower, still where it was: its middle in front, its sides far.
        let near = &layers[1].rgba;
        assert_eq!(near.data[(10 * 3840 + 2120) * 4..(10 * 3840 + 2120) * 4 + 4], [230, 20, 20, 255]);
        assert_eq!(near.data[(10 * 3840 + 1700) * 4 + 3], 0);
        assert_eq!(near.data[(10 * 3840 + 2500) * 4 + 3], 0);
    }

    #[test]
    fn a_flat_picture_is_one_layer_that_stays() {
        let (picture, _) = picture(20, 10, (0, 0, 0, 0));
        let layers = layers(&picture, &Mat::filled(20, 10, 1, 0.5));
        assert_eq!(layers.len(), 1);
        assert_eq!(layers[0].parallax, 0.0);
        // As it is: nothing is filled when nothing is in front.
        let colours: Vec<u8> = layers[0].rgba.data.chunks(4).flat_map(|pixel| pixel[..3].to_vec()).collect();
        assert_eq!(colours, picture.data);
    }

    #[test]
    fn a_depth_map_of_another_size_is_fitted_to_the_picture() {
        let (picture, _) = picture(80, 40, (0, 0, 0, 0));
        // The right half near, on a depth map a quarter of the size.
        let mut depth = Mat::filled(20, 10, 1, 0.1);
        for y in 0..10 {
            for x in 10..20 {
                depth.data[y * 20 + x] = 0.9;
            }
        }
        let layers = layers(&picture, &depth);
        // Stretched, the step between far and near passes through the bands between: a layer each.
        assert_eq!(layers.len(), 4);
        let near = layers.last().unwrap();
        assert_eq!((near.rgba.width, near.rgba.height), (80, 40));
        assert_eq!(near.rgba.data[(20 * 80 + 70) * 4 + 3], 255);
        assert_eq!(near.rgba.data[(20 * 80 + 10) * 4 + 3], 0);
        assert!(layers.iter().all(|layer| (layer.rgba.width, layer.rgba.height) == (80, 40)));
    }

    #[test]
    fn the_json_is_what_wallpaper_engine_reads() {
        let project = project("Lighthouse");
        assert_eq!((project["type"].as_str(), project["file"].as_str(), project["preview"].as_str()), (Some("scene"), Some("scene.json"), Some(PREVIEW)));
        assert_eq!(project["title"], "Lighthouse");
        let scene = scene(1920, 1080, &[("layer1".into(), 0.0), ("layer2".into(), 0.6667)]);
        assert_eq!(scene["general"]["orthogonalprojection"], json!({"height": 1080, "width": 1920}));
        assert_eq!(scene["general"]["cameraparallax"], true);
        // Mouse influence 0 would turn parallax off in a 2D scene.
        assert!(scene["general"]["cameraparallaxmouseinfluence"].as_f64().unwrap() > 0.0);
        let objects = scene["objects"].as_array().unwrap();
        assert_eq!(objects.len(), 2);
        assert_eq!(objects[0]["id"], 1);
        assert_eq!(objects[1]["id"], 2);
        assert_eq!(objects[0]["image"], "models/layer1.json");
        assert_eq!(objects[1]["name"], "layer2");
        assert_eq!(objects[0]["origin"], "960.00000 540.00000 0.00000");
        assert_eq!(objects[0]["size"], "1920.00000 1080.00000");
        assert_eq!(objects[0]["parallaxDepth"], "0.00000 0.00000");
        assert_eq!(objects[1]["parallaxDepth"], "0.66670 0.66670");
        assert_eq!(objects[1]["scale"], "1.00000 1.00000 1.00000");
        // An odd size: the middle is on a half pixel.
        assert_eq!(super::scene(5, 3, &[("layer1".into(), 0.0)])["objects"][0]["origin"], "2.50000 1.50000 0.00000");
        assert_eq!(model("layer2", 1920, 1080), json!({"height": 1080, "material": "materials/layer2.json", "width": 1920}));
        let material = material("layer2");
        assert_eq!(material["passes"][0]["textures"], json!(["layer2"]));
        assert_eq!(material["passes"][0]["blending"], "translucent");
        assert_eq!(texture()["format"], "rgba8888");
        assert_eq!(texture()["nonpoweroftwo"], true);
    }

    #[test]
    fn the_package_is_one_folder_of_a_scene_project() {
        let (picture, depth) = picture(64, 48, (24, 16, 40, 32));
        let data = package(&picture, &depth, "Lighthouse", "scene-wallpaper-7").unwrap();
        let files = unzip(&data);
        let mut names: Vec<&str> = files.keys().map(String::as_str).collect();
        names.sort_unstable();
        let mut wanted = vec!["scene-wallpaper-7/project.json", "scene-wallpaper-7/scene.json", "scene-wallpaper-7/preview.jpg"];
        for layer in ["layer1", "layer2"] {
            for (folder, end) in [("models", ".json"), ("materials", ".json"), ("materials", ".tex-json"), ("materials", ".png")] {
                wanted.push(Box::leak(format!("scene-wallpaper-7/{folder}/{layer}{end}").into_boxed_str()));
            }
        }
        wanted.sort_unstable();
        assert_eq!(names, wanted);
        let at = |name: &str| files[&format!("scene-wallpaper-7/{name}")].clone();
        let project = json_of(&at("project.json"));
        assert_eq!((project["type"].as_str(), project["title"].as_str()), (Some("scene"), Some("Lighthouse")));
        // Every file the scene names is in the folder, and every layer is the scene's size.
        let scene = json_of(&at("scene.json"));
        assert_eq!(project["file"].as_str().map(&at), Some(at("scene.json")));
        for object in scene["objects"].as_array().unwrap() {
            let model = json_of(&at(object["image"].as_str().unwrap()));
            let material = json_of(&at(model["material"].as_str().unwrap()));
            let texture = material["passes"][0]["textures"][0].as_str().unwrap().to_string();
            let layer = rgba(&at(&format!("materials/{texture}.png")));
            assert_eq!(layer.dimensions(), (64, 48));
            assert_eq!((model["width"].as_u64(), model["height"].as_u64()), (Some(64), Some(48)));
            json_of(&at(&format!("materials/{texture}.tex-json")));
        }
        assert_eq!(scene["general"]["orthogonalprojection"], json!({"height": 48, "width": 64}));
        let preview = image::load_from_memory(&at("preview.jpg")).unwrap();
        assert_eq!(image::guess_format(&at("preview.jpg")).unwrap(), image::ImageFormat::Jpeg);
        assert_eq!((preview.width(), preview.height()), (64, 48));
        // The near layer is see-through around the box.
        let near = rgba(&at("materials/layer2.png"));
        assert_eq!(near.get_pixel(2, 2)[3], 0);
        assert_eq!(near.get_pixel(32, 24).0, [230, 20, 20, 255]);
    }

    #[test]
    fn the_preview_is_small() {
        let (picture, depth) = picture(1200, 600, (0, 0, 0, 0));
        let files = unzip(&package(&picture, &depth, "x", "f").unwrap());
        let preview = image::load_from_memory(&files["f/preview.jpg"]).unwrap();
        assert_eq!((preview.width(), preview.height()), (512, 256));
    }

    #[test]
    fn what_cannot_be_a_scene_is_refused() {
        let (picture, depth) = picture(8, 8, (0, 0, 0, 0));
        let grey = Pixels::new(8, 8, 1, vec![0; 64]);
        assert!(package(&grey, &depth, "x", "f").is_err());
        assert!(package(&Pixels::new(0, 0, 3, Vec::new()), &depth, "x", "f").is_err());
        assert!(package(&picture, &Mat::new(0, 0, 1), "x", "f").is_err());
        assert!(package(&picture, &Mat::new(8, 8, 3), "x", "f").is_err());
        assert!(package(&picture, &depth, "x", "f").is_ok());
    }
}
