//! NyxDiffusion's own server. It answers the page itself where it can: the page and its files,
//! the themes and the translations. Everything else goes on to the Python engine (the worker),
//! as it is, and its answer comes back as it is. While there is no worker, that is 503.
//!
//! The desktop app runs it inside its own process; `nyxd-serve` runs it alone, in front of an
//! engine started by hand (or the fake host of the end-to-end tests).
//!
//! Only this machine's own page may use it: any web page open in a browser can send requests to
//! 127.0.0.1, so a request naming another host (a DNS name rebound to 127.0.0.1) or coming from
//! another page's origin is refused (guard()). The worker takes requests only with the key this
//! server sends it, so a page cannot go round the server to the worker's port.

pub mod addon_store;
pub mod addons;
pub mod fix_prep;
pub mod pose_regions;
pub mod pyrandom;
pub mod wildcards;
pub mod words;
pub mod adjust;
pub mod cards;
pub mod own_styles;
pub mod civitai;
pub mod comics;
pub mod downloads;
pub mod checkpoint_names;
#[cfg(all(test, windows))]
mod held_files;
pub mod hashes;
pub mod held;
pub mod danbooru;
pub mod fontjoin;
pub mod fontsource;
pub mod export;
pub mod saved;
pub mod film;
pub mod film_import;
pub mod film_save;
pub mod foreign;
pub mod frame;
pub mod openverse;
mod catalog_pictures;
pub mod polyhaven;
pub mod hf;
pub mod kits;
pub mod edits;
pub mod fonts;
pub mod posts;
pub mod proxy;
pub mod host;
pub mod request;
pub mod retouch;
pub mod settings;
pub mod shared_pictures;
pub mod lettered;
pub mod library;
pub mod lineart;
pub mod lockfile;
pub mod lora_names;
pub mod making;
pub mod model_folders;
pub mod models;
pub mod motion;
pub mod moving;
pub mod watching;
pub mod warp;
pub mod relight;
pub mod looping;
pub mod cutting;
pub mod wallpaper;
pub mod scene_wallpaper;
pub mod jobs;
pub mod luts;
pub mod card_answers;
pub mod card_pictures;
pub mod card_presets;
pub mod composing;
pub mod using;
pub mod looks;
pub mod locales;
pub mod page;
pub mod page_settings;
pub mod importing;
pub mod rereading;
pub mod restored;
pub mod picture_read;
pub mod character_sheet;
pub mod collage;
pub mod mockups;
pub mod colour;
pub mod pixel;
pub mod qr;
pub mod draw;
pub mod pose;
pub mod nprandom;
pub mod ziggurat;
pub mod cv;
pub mod grade;
pub mod lut_tables;
pub mod clear;
pub mod pictures;
pub mod png_read;
pub mod profiles;
pub mod py;
pub mod recipe_files;
pub mod recipe_handout;
pub mod recipes;
pub mod recycle;
pub mod references;
pub mod setups;
pub mod shelf;
pub mod slices;
pub mod sound_drive;
pub mod sound_import;
pub mod srgb;
pub mod storage;
pub mod strokes;
pub mod tags;
pub mod transfer;
pub mod themes;
mod vault;

use std::path::PathBuf;
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::Arc;

use axum::body::Body;
use axum::extract::{Query, Request, State};
use axum::http::{header, HeaderValue, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use hyper_util::client::legacy::connect::HttpConnector;
use hyper_util::client::legacy::Client;
use hyper_util::rt::TokioExecutor;
use serde_json::{json, Value};

pub const PREFIX: &str = "/nyxdiffusion";

/// Where the server reads from.
#[derive(Clone, Debug)]
pub struct Config {
    /// NyxDiffusion's code: ui/dist (the built page) and nyxdiffusion/locales are in it.
    pub code: PathBuf,
    /// The data folder (the app's Library): locales/, themes/, the add-ons.
    pub data: PathBuf,
    /// The program's own folder: settings.toml, the engine and its models. The library is in it until
    /// it is moved.
    pub root: PathBuf,
    /// Sent to the worker with every request (WORKER_KEY), so it can tell this server from a page
    /// that found its port; "" sends none.
    pub worker_key: String,
    /// NyxDiffusion's own folder of packs, and the copy of Style Grid's (cards.rs): the titles
    /// of cards in the library's search and statistics.
    pub styles: Option<PathBuf>,
    pub style_grid: Option<PathBuf>,
    /// The line of downloads: the app's shell asks it what is on its way before it quits.
    pub downloads: Arc<downloads::Downloads>,
    /// The exports, asked about in the same way.
    pub exports: Arc<export::Exports>,
}

/// The header the worker's key goes in.
pub const WORKER_KEY: &str = "x-nyxd-worker-key";

/// A new secret for one run: 32 random bytes as hex.
pub fn new_key() -> String {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).expect("the system gave no random bytes");
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Whether a host (of Host, or of an Origin) is this machine by its own name, not by a DNS name
/// that a page could point at 127.0.0.1.
/// A new id as the engine makes them (`uuid.uuid4().hex`): 32 hex digits.
pub fn new_id() -> String {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).expect("the system gave no random bytes");
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn is_loopback(host: &str) -> bool {
    let name = if let Some(rest) = host.strip_prefix('[') {
        rest.split(']').next().unwrap_or("")
    } else {
        host.rsplit_once(':').map_or(host, |(name, port)| if port.chars().all(|c| c.is_ascii_digit()) { name } else { host })
    };
    matches!(name.to_ascii_lowercase().as_str(), "127.0.0.1" | "localhost" | "::1")
}

/// Reads what a request is still sending and lets it go: closed in the middle of a body, Windows
/// breaks the connection and the answer never arrives. A long or slow body is not waited for.
async fn read_away(body: Body) {
    let _ = tokio::time::timeout(std::time::Duration::from_secs(1), axum::body::to_bytes(body, 64 << 10)).await;
}

/// The refusal of a foreign request, once it has been read.
async fn turned_away(request: Request) -> Response {
    read_away(request.into_body()).await;
    error(StatusCode::FORBIDDEN, "Only this computer's own page may use NyxDiffusion.")
}

/// Refuses a request that names another host, or that a page of another origin sends (Origin is
/// sent by browsers with every cross-origin request and every POST). Images and the like carry no
/// Origin: what sent those is told by Sec-Fetch-Site (`from_elsewhere`). A request with no Host at
/// all comes from no browser and passes.
async fn guard(request: Request, next: axum::middleware::Next) -> Response {
    let headers = request.headers();
    let host = headers.get(header::HOST).and_then(|value| value.to_str().ok());
    if let Some(host) = host {
        if !is_loopback(host) {
            return turned_away(request).await;
        }
    }
    if let Some(origin) = headers.get(header::ORIGIN) {
        let same = match (origin.to_str().ok(), host) {
            (Some(origin), Some(host)) => origin.strip_prefix("http://").is_some_and(|rest| rest.eq_ignore_ascii_case(host)),
            _ => false,
        };
        if !same {
            return turned_away(request).await;
        }
    }
    if from_elsewhere(headers, request.uri().path()) {
        return turned_away(request).await;
    }
    next.run(request).await
}

/// Whether another site's page asks, as the browser itself says by Sec-Fetch-Site (a browser too
/// old for it, or a program, says nothing and passes). Two things may come from elsewhere: the page
/// itself, opened in a window (the app's start page goes there), and the files of an add-on's
/// station, whose sandboxed frame is of no site.
fn from_elsewhere(headers: &axum::http::HeaderMap, path: &str) -> bool {
    let said = |name: &str| headers.get(name).and_then(|value| value.to_str().ok()).unwrap_or("");
    if !matches!(said("sec-fetch-site"), "cross-site" | "same-site") {
        return false;
    }
    let opened = said("sec-fetch-mode") == "navigate" && said("sec-fetch-dest") == "document" && (path == "/" || path == format!("{PREFIX}/ui"));
    let station = path.strip_prefix(PREFIX).and_then(|rest| rest.strip_prefix("/addons/")).and_then(|rest| rest.split_once('/')).is_some_and(|(_, rest)| rest.starts_with("station/"));
    !opened && !station
}

/// The port of the worker the rest goes to; 0 while there is none.
#[derive(Clone, Default, Debug)]
pub struct Worker(Arc<AtomicU16>);

impl Worker {
    pub fn set(&self, port: u16) {
        self.0.store(port, Ordering::SeqCst);
    }

    pub fn clear(&self) {
        self.set(0);
    }

    pub fn port(&self) -> Option<u16> {
        Some(self.0.load(Ordering::SeqCst)).filter(|port| *port != 0)
    }
}

#[derive(Clone)]
struct Shared {
    config: Arc<Config>,
    worker: Worker,
    client: Client<HttpConnector, Body>,
    library: Arc<library::Library>,
    setups: Arc<setups::Setups>,
    page_settings: Arc<page_settings::PageSettings>,
    looks: Arc<looks::Looks>,
    recipes: Arc<recipes::Recipes>,
    handouts: Arc<recipe_handout::Handouts>,
    host: Arc<host::HostFacts>,
    settings: Arc<settings::Settings>,
    card_pictures: Arc<card_pictures::CardPictures>,
    /// Held while card-favourites.json is read and written.
    favourites: Arc<std::sync::Mutex<()>>,
    /// Held while model-folders.json is read and written (transfer.rs).
    folders: Arc<std::sync::Mutex<()>>,
    /// Held while card-presets.json is read and written.
    presets: Arc<std::sync::Mutex<()>>,
    /// One writer of the own styles and the packs taken in at a time.
    own_styles: Arc<std::sync::Mutex<()>>,
    model_index: Arc<models::ModelIndex>,
    shelf: Arc<shelf::Shelf>,
    hashes: Arc<hashes::Hashes>,
    line: Arc<jobs::Line>,
    tags: Arc<tags::TagList>,
    refresh: Arc<danbooru::Refresh>,
    downloads: Arc<downloads::Downloads>,
    luts: Arc<luts::Luts>,
    addons: Arc<addon_store::Store>,
    copies: Arc<Copies>,
    edits: Arc<edits::Edits>,
    watching: Arc<watching::Watching>,
    exports: Arc<export::Exports>,
    rereading: Arc<rereading::Rereading>,
    returning: Arc<restored::Returning>,
    takes: Arc<film_import::Takes>,
    made_films: Arc<film_save::Made>,
}

impl Shared {
    fn packs(&self) -> cards::Places {
        cards::Places { styles: self.config.styles.clone(), style_grid: self.config.style_grid.clone(), data: self.config.data.clone() }
    }

    fn locales(&self) -> locales::Places {
        locales::Places { built_in: self.config.code.join("nyxdiffusion").join("locales"), data: self.config.data.clone() }
    }
}

/// Every route of the server, with the worker behind the ones it does not have.
pub fn router(config: Config, worker: Worker) -> Router {
    let client = Client::builder(TokioExecutor::new()).build_http();
    page_settings::mark_begun(&config.data);
    storage::settle(&config.data);
    let library = Arc::new(library::Library::new(config.data.clone()));
    let setups = Arc::new(setups::Setups::new(config.data.clone()));
    let page_settings = Arc::new(page_settings::PageSettings::new(config.data.clone()));
    let looks = Arc::new(looks::Looks::new(config.data.clone()));
    let recipes = Arc::new(recipes::Recipes::new(config.data.clone()));
    let host = Arc::new(host::HostFacts::default());
    let settings = Arc::new(settings::Settings::new(config.data.clone()));
    let card_pictures = Arc::new(card_pictures::CardPictures::new(&config.data, config.style_grid.clone()));
    let data_folder = config.data.clone();
    let (downloads, exports) = (config.downloads.clone(), config.exports.clone());
    exports.empty(&data_folder.join("tmp").join("exports"));
    kits::begin(&data_folder);
    let shared = Shared { config: Arc::new(config), worker, client, library, setups, page_settings, looks, recipes, handouts: Default::default(), host, settings, card_pictures,
        favourites: Arc::new(std::sync::Mutex::new(())), folders: Arc::new(std::sync::Mutex::new(())), presets: Arc::new(std::sync::Mutex::new(())), own_styles: Arc::new(std::sync::Mutex::new(())), model_index: Arc::new(models::ModelIndex::new(&data_folder)),
        hashes: hashes::Hashes::new(&data_folder),
        line: Arc::new(jobs::Line::default()), tags: Arc::new(tags::TagList::default()), refresh: Arc::new(danbooru::Refresh::default()), downloads,
        luts: Arc::new(luts::Luts::new(data_folder.clone())), addons: Arc::new(addon_store::Store::new(&data_folder)),
        copies: Arc::new(std::sync::Mutex::new(Vec::new())), edits: Arc::new(edits::Edits::new(data_folder.join("edits"))), watching: Arc::new(watching::Watching::new(&data_folder)), exports, rereading: Default::default(), returning: Default::default(), shelf: Default::default(), takes: Default::default(), made_films: Default::default() };
    let line = shared.line.clone();
    shared.library.ask_in_use(Box::new(move || line.in_use()));
    library::clear_aside(&data_folder);
    comics::clear_aside(&data_folder);
    if comics::unsettled(&data_folder.join("letter")) {
        // Beside the start: a lock left behind is waited for.
        let (library, root) = (shared.library.clone(), data_folder.join("letter"));
        std::thread::spawn(move || {
            let _held = comics::held(&root)?;
            settle_comics(&library, &root)
        });
    }
    let asker = shared.clone();
    shared.downloads.told_by(Box::new(move |path, kind| {
        let shared = asker.clone();
        Box::pin(async move { tell_model(&shared, path, kind).await })
    }));
    shared.downloads.freed_by(let_go(&shared));
    if shared.edits.watched() {
        watch_edits(&shared);
    }
    watch_folder(&shared);
    adjust::set_added(shared.addons.adjust_steps());
    Router::new()
        .route("/", get(page))
        .route(&format!("{PREFIX}/ui"), get(page))
        .route(&format!("{PREFIX}/static/{{*path}}"), get(static_file))
        .route(&format!("{PREFIX}/themes"), get(themes))
        .route(&format!("{PREFIX}/themes/sound"), get(theme_sound))
        .route(&format!("{PREFIX}/locales"), get(locales))
        .route(&format!("{PREFIX}/locale"), get(locale))
        .route(&format!("{PREFIX}/library"), get(library_sheets))
        .route(&format!("{PREFIX}/videos"), get(|state| medium_sheets(state, "film")))
        .route(&format!("{PREFIX}/sounds"), get(|state| medium_sheets(state, "sound")))
        .route(&format!("{PREFIX}/meshes"), get(|state| medium_sheets(state, "mesh")))
        .route(&format!("{PREFIX}/folder/open"), axum::routing::post(open_data_folder))
        .route(&format!("{PREFIX}/addons/folder"), axum::routing::post(open_addons_folder))
        .route(&format!("{PREFIX}/mark"), axum::routing::post(library_mark))
        .route(
            &format!("{PREFIX}/import"),
            axum::routing::post(library_import).layer(axum::extract::DefaultBodyLimit::max(importing::MAX_IMPORT + 1024 * 1024)),
        )
        .route(
            &format!("{PREFIX}/sounds/import"),
            axum::routing::post(sounds_import).layer(axum::extract::DefaultBodyLimit::max(sound_import::MAX_SOUND + 1024 * 1024)),
        )
        .route(&format!("{PREFIX}/videos/import"), get(videos_import_told).post(videos_import).layer(axum::extract::DefaultBodyLimit::disable()))
        .route(&format!("{PREFIX}/videos/import/stop"), axum::routing::post(videos_import_stop))
        .route(&format!("{PREFIX}/videos/made"), axum::routing::post(videos_made))
        .route(&format!("{PREFIX}/videos/made/{{token}}"), get(videos_made_file))
        .route(&format!("{PREFIX}/fix/promote"), axum::routing::post(library_promote))
        .route(&format!("{PREFIX}/picture/current"), axum::routing::post(library_current))
        .route(&format!("{PREFIX}/collage"), axum::routing::post(collage_make))
        .route(&format!("{PREFIX}/mockups"), get(mockups_list))
        .route(&format!("{PREFIX}/mockups/thumb"), get(mockup_thumb))
        .route(&format!("{PREFIX}/mockup"), axum::routing::post(mockup_make))
        .route(&format!("{PREFIX}/pose/save"), axum::routing::post(pose_save))
        .route(&format!("{PREFIX}/pose/read"), axum::routing::post(pose_read))
        .route(&format!("{PREFIX}/regions/from-pose"), axum::routing::post(regions_from_pose))
        .route(
            &format!("{PREFIX}/picture/read"),
            axum::routing::post(picture_read).layer(axum::extract::DefaultBodyLimit::max(picture_read::MAX_READ + 1024 * 1024)),
        )
        .route(&format!("{PREFIX}/saved/find"), get(saved_maybe).post(saved_find).layer(axum::extract::DefaultBodyLimit::disable()))
        .route(&format!("{PREFIX}/saved/keep"), axum::routing::post(saved_keep))
        .route(&format!("{PREFIX}/picture/versions"), get(library_versions))
        .route(&format!("{PREFIX}/picture/metadata"), axum::routing::post(picture_metadata))
        .route(&format!("{PREFIX}/picture/qr"), get(picture_qr))
        .route(&format!("{PREFIX}/library/search"), axum::routing::post(library_search))
        .route(&format!("{PREFIX}/library/delete"), axum::routing::post(library_delete))
        .route(&format!("{PREFIX}/library/restore"), axum::routing::post(library_restore))
        .route(&format!("{PREFIX}/library/reread"), get(reread_told).post(reread_look))
        .route(&format!("{PREFIX}/library/reread/write"), axum::routing::post(reread_write))
        .route(&format!("{PREFIX}/library/reread/stop"), axum::routing::post(reread_stop))
        .route(&format!("{PREFIX}/library/reread/back"), axum::routing::post(reread_back))
        .route(&format!("{PREFIX}/library/restored"), get(restored_told))
        .route(&format!("{PREFIX}/library/restored/seen"), axum::routing::post(restored_seen))
        .route(&format!("{PREFIX}/library/restored/return"), axum::routing::post(restored_return))
        .route(&format!("{PREFIX}/library/restored/stop"), axum::routing::post(restored_stop))
        .route(&format!("{PREFIX}/stats"), get(library_stats))
        .route(&format!("{PREFIX}/storage"), get(storage_list))
        .route(&format!("{PREFIX}/storage/keep"), axum::routing::post(storage_keep))
        .route(&format!("{PREFIX}/storage/room"), axum::routing::get(storage_room))
        .route(&format!("{PREFIX}/storage/room/seen"), axum::routing::post(storage_room_seen))
        .route(&format!("{PREFIX}/library/pin"), axum::routing::post(library_pin))
        .route(&format!("{PREFIX}/storage/delete"), axum::routing::post(storage_delete))
        .route(&format!("{PREFIX}/storage/clear"), axum::routing::post(storage_clear))
        .route(&format!("{PREFIX}/storage/open"), axum::routing::post(storage_open))
        .route(&format!("{PREFIX}/image/{{id}}/{{size}}"), get(library_image))
        .route(&format!("{PREFIX}/library/{{id}}/video"), get(|state, path, request| library_beside(state, path, request, "video")))
        .route(&format!("{PREFIX}/library/{{id}}/sound"), get(|state, path, request| library_beside(state, path, request, "audio")))
        .route(&format!("{PREFIX}/library/{{id}}/mesh"), get(|state, path, request| library_beside(state, path, request, "mesh")))
        .route(&format!("{PREFIX}/library/{{id}}/wallpaper"), get(library_wallpaper))
        .route(&format!("{PREFIX}/library/{{id}}/scene-wallpaper"), get(library_scene_wallpaper))
        .route(&format!("{PREFIX}/library/{{id}}/gif"), get(library_gif))
        .route(&format!("{PREFIX}/library/{{id}}/webm"), get(library_webm))
        .route(
            &format!("{PREFIX}/page-settings"),
            get(page_settings_get).post(page_settings_change).layer(axum::extract::DefaultBodyLimit::max(page_settings::LARGEST)),
        )
        .route(&format!("{PREFIX}/setup"), get(setup_current).post(setup_set))
        .route(&format!("{PREFIX}/setups"), get(setups_list))
        .route(&format!("{PREFIX}/setups/save"), axum::routing::post(|state, body| setups_post(state, body, setups::Setups::answer_save)))
        .route(&format!("{PREFIX}/setups/use"), axum::routing::post(|state, body| setups_post(state, body, setups::Setups::answer_use)))
        .route(&format!("{PREFIX}/setups/rename"), axum::routing::post(|state, body| setups_post(state, body, setups::Setups::answer_rename)))
        .route(&format!("{PREFIX}/setups/delete"), axum::routing::post(|state, body| setups_post(state, body, setups::Setups::answer_delete)))
        .route(&format!("{PREFIX}/setups/import"), axum::routing::post(setups_import))
        .route(&format!("{PREFIX}/setups/{{id}}/file"), get(setups_file))
        .route(&format!("{PREFIX}/host/facts"), get(host_facts))
        .route(&format!("{PREFIX}/finish/settings"), axum::routing::post(finish_settings))
        .route(&format!("{PREFIX}/recipes"), get(recipes_list))
        .route(&format!("{PREFIX}/recipes/rename"), axum::routing::post(|state, body| recipes_post(state, body, recipes::Recipes::answer_rename)))
        .route(&format!("{PREFIX}/recipes/delete"), axum::routing::post(|state, body| recipes_post(state, body, recipes::Recipes::answer_delete)))
        .route(&format!("{PREFIX}/recipes/model"), axum::routing::post(|state, body| recipes_post(state, body, recipes::Recipes::answer_model)))
        .route(&format!("{PREFIX}/recipes/copy"), axum::routing::post(|state, body| recipes_post(state, body, recipes::Recipes::answer_copy)))
        // A file over the limit still comes in whole, to be told why it is not taken.
        .route(&format!("{PREFIX}/recipes/read"), axum::routing::post(recipes_read).layer(axum::extract::DefaultBodyLimit::max(RECIPE_BODY)))
        .route(&format!("{PREFIX}/recipes/import"), axum::routing::post(recipes_import).layer(axum::extract::DefaultBodyLimit::max(RECIPE_BODY)))
        .route(&format!("{PREFIX}/recipes/files"), axum::routing::post(recipes_files).layer(axum::extract::DefaultBodyLimit::max(RECIPE_BODY)))
        .route(&format!("{PREFIX}/recipes/find"), axum::routing::post(recipes_find))
        .route(&format!("{PREFIX}/recipes/example"), axum::routing::post(recipes_example_take).layer(axum::extract::DefaultBodyLimit::max(recipe_handout::MAX_EXAMPLE + 1024 * 1024)))
        .route(&format!("{PREFIX}/recipes/handout"), axum::routing::post(recipes_handout))
        .route(&format!("{PREFIX}/recipes/handout/{{token}}"), get(recipes_handout_file))
        .route(&format!("{PREFIX}/recipes/{{id}}/example"), get(recipes_example))
        .route(&format!("{PREFIX}/recipes/save"), axum::routing::post(recipes_save))
        .route(&format!("{PREFIX}/recipes/from"), axum::routing::post(recipes_from))
        .route(&format!("{PREFIX}/recipes/use"), axum::routing::post(recipes_use))
        .route(&format!("{PREFIX}/cards"), get(cards_packs))
        .route(&format!("{PREFIX}/cards/find"), get(cards_find))
        .route(&format!("{PREFIX}/cards/picture"), get(cards_picture))
        .route(&format!("{PREFIX}/cards/made-with"), get(cards_made_with))
        .route(&format!("{PREFIX}/cards/pictures/about"), axum::routing::post(cards_pictures_about))
        .route(&format!("{PREFIX}/cards/pictures/settings"), get(cards_pictures_settings))
        .route(&format!("{PREFIX}/references"), get(references_list))
        .route(&format!("{PREFIX}/merge/blocks"), get(merge_blocks))
        .route(&format!("{PREFIX}/watching"), get(watching_told))
        .route(&format!("{PREFIX}/watching/look"), axum::routing::post(watching_look))
        .route(&format!("{PREFIX}/watching/begin"), axum::routing::post(watching_begin))
        .route(&format!("{PREFIX}/watching/pause"), axum::routing::post(|state| watching_do(state, WatchDo::Pause)))
        .route(&format!("{PREFIX}/watching/resume"), axum::routing::post(|state| watching_do(state, WatchDo::Resume)))
        .route(&format!("{PREFIX}/watching/retry"), axum::routing::post(|state| watching_do(state, WatchDo::Retry)))
        .route(&format!("{PREFIX}/watching/end"), axum::routing::post(|state| watching_do(state, WatchDo::End)))
        .route(&format!("{PREFIX}/adjust/folder"), axum::routing::post(adjust_folder))
        .route(&format!("{PREFIX}/letter/page/recent"), get(letter_page_recent))
        .route(&format!("{PREFIX}/letter/page/saved"), get(letter_page_saved))
        .route(&format!("{PREFIX}/letter/page/thumb"), get(letter_page_thumb))
        .route(&format!("{PREFIX}/letter/page/picture"), get(letter_page_picture))
        .route(&format!("{PREFIX}/letter/comic/thumb"), get(comic_thumb))
        .route(&format!("{PREFIX}/letter/comic/export"), get(comic_export))
        .route(&format!("{PREFIX}/letter/comic/{{what}}"), axum::routing::post(comic_change))
        .route(&format!("{PREFIX}/letter/font"), get(letter_font))
        .route(&format!("{PREFIX}/letter/kept"), get(letter_kept).post(letter_keep).layer(axum::extract::DefaultBodyLimit::max(lettered::LARGEST)))
        .route(&format!("{PREFIX}/edits/editors"), axum::routing::post(edits_editors))
        .route(&format!("{PREFIX}/edits/open"), axum::routing::post(edits_open))
        .route(&format!("{PREFIX}/edits/state"), get(edits_state))
        .route(
            &format!("{PREFIX}/edits/take"),
            axum::routing::post(edits_take).layer(axum::extract::DefaultBodyLimit::max(importing::MAX_IMPORT + 1024 * 1024)),
        )
        .route(&format!("{PREFIX}/cards/compose"), axum::routing::post(cards_compose))
        .route(&format!("{PREFIX}/cards/favourite"), axum::routing::post(cards_favourite))
        .route(&format!("{PREFIX}/cards/presets"), axum::routing::get(cards_presets))
        .route(&format!("{PREFIX}/cards/presets/save"), axum::routing::post(|state, body| cards_preset_change(state, body, "save")))
        .route(&format!("{PREFIX}/cards/presets/rename"), axum::routing::post(|state, body| cards_preset_change(state, body, "rename")))
        .route(&format!("{PREFIX}/cards/presets/delete"), axum::routing::post(|state, body| cards_preset_change(state, body, "delete")))
        .route(&format!("{PREFIX}/cards/presets/used"), axum::routing::post(|state, body| cards_preset_change(state, body, "used")))
        .route(
            &format!("{PREFIX}/cards/presets/import"),
            axum::routing::post(|state, body| cards_preset_change(state, body, "import")).layer(axum::extract::DefaultBodyLimit::max(8 * 1024 * 1024)),
        )
        .route(&format!("{PREFIX}/cards/picture/hide"), axum::routing::post(|state, body| cards_hide(state, body, true)))
        .route(&format!("{PREFIX}/cards/picture/show"), axum::routing::post(|state, body| cards_hide(state, body, false)))
        .route(&format!("{PREFIX}/cards/picture/remove"), axum::routing::post(cards_remove))
        .route(&format!("{PREFIX}/cards/picture/use-style-grid"), axum::routing::post(cards_use_style_grid))
        .route(&format!("{PREFIX}/cards/picture/undo"), axum::routing::post(cards_undo))
        .route(&format!("{PREFIX}/cards/picture/choose"), axum::routing::post(cards_choose))
        .route(&format!("{PREFIX}/cards/picture/file"), axum::routing::post(cards_picture_file).layer(axum::extract::DefaultBodyLimit::max(references::MAX_BYTES + 1024)))
        .route(&format!("{PREFIX}/cards/own/save"), axum::routing::post(|state, body| cards_own(state, body, "save")))
        .route(&format!("{PREFIX}/cards/own/delete"), axum::routing::post(|state, body| cards_own(state, body, "delete")))
        .route(&format!("{PREFIX}/cards/packs/add"), axum::routing::post(cards_pack_add).layer(axum::extract::DefaultBodyLimit::max(own_styles::PACK_LARGEST + 1024)))
        .route(&format!("{PREFIX}/cards/packs/remove"), axum::routing::post(|state, body| cards_own(state, body, "remove")))
        .route(&format!("{PREFIX}/models"), get(models_list))
        .route(&format!("{PREFIX}/models/rev"), get(models_rev))
        .route(&format!("{PREFIX}/models/folders"), get(folders_list))
        .route(&format!("{PREFIX}/models/folders/look"), axum::routing::post(|state, body| folders_do(state, body, false)))
        .route(&format!("{PREFIX}/models/folders/add"), axum::routing::post(|state, body| folders_do(state, body, true)))
        .route(&format!("{PREFIX}/models/delete"), axum::routing::post(models_delete))
        .route(&format!("{PREFIX}/models/restore"), axum::routing::post(models_restore))
        .route(&format!("{PREFIX}/models/reveal"), axum::routing::post(models_reveal))
        .route(&format!("{PREFIX}/models/{{kind}}/picture"), get(models_picture))
        .route(&format!("{PREFIX}/models/note"), axum::routing::post(models_note))
        .route(
            &format!("{PREFIX}/models/{{kind}}/preview"),
            axum::routing::post(models_preview).layer(axum::extract::DefaultBodyLimit::max(references::MAX_BYTES + 1024 * 1024)),
        )
        .route(&format!("{PREFIX}/tags/list"), get(tags_list))
        .route(&format!("{PREFIX}/tags/sources"), get(tags_sources))
        .route(&format!("{PREFIX}/tags/sources/switch"), axum::routing::post(tags_switch))
        .route(&format!("{PREFIX}/tags/sources/add"), axum::routing::post(tags_add).layer(axum::extract::DefaultBodyLimit::max(64 * 1024 * 1024)))
        .route(&format!("{PREFIX}/themes/import"), axum::routing::post(theme_import))
        .route(&format!("{PREFIX}/folder/open/{{which}}"), axum::routing::post(open_named_folder))
        .route(&format!("{PREFIX}/fonts/sample"), get(font_sample))
        .route(&format!("{PREFIX}/fonts/cuts"), get(font_cuts))
        .route(&format!("{PREFIX}/tags/sources/first"), axum::routing::post(tags_first))
        .route(&format!("{PREFIX}/tags/refresh"), get(tags_refresh).post(tags_refresh_start))
        .route(&format!("{PREFIX}/tags/refresh/cancel"), axum::routing::post(tags_refresh_cancel))
        .route(&format!("{PREFIX}/fonts/catalog"), get(fonts_catalog))
        .route(&format!("{PREFIX}/fonts/download"), axum::routing::post(fonts_download))
        .route(&format!("{PREFIX}/hdri/catalog"), get(hdri_catalog))
        .route(&format!("{PREFIX}/outside"), get(outside_picture))
        .route(&format!("{PREFIX}/openverse/search"), get(openverse_search))
        .route(&format!("{PREFIX}/openverse/thumb"), get(openverse_thumb))
        .route(&format!("{PREFIX}/openverse/take"), axum::routing::post(openverse_take))
        .route(&format!("{PREFIX}/hdri/download"), axum::routing::post(hdri_download))
        .route(&format!("{PREFIX}/hdri/list"), get(hdri_list))
        .route(&format!("{PREFIX}/hdri/file"), get(hdri_file))
        .route(&format!("{PREFIX}/civitai/key"), get(civitai_key).post(civitai_key_set))
        .route(&format!("{PREFIX}/civitai/search"), get(civitai_search))
        .route(&format!("{PREFIX}/civitai/enums"), get(civitai_enums))
        .route(&format!("{PREFIX}/civitai/account"), get(civitai_account))
        .route(&format!("{PREFIX}/civitai/fill"), axum::routing::post(civitai_fill))
        .route(&format!("{PREFIX}/hf/filters"), get(hf_filters))
        .route(&format!("{PREFIX}/hf/account"), get(hf_account))
        .route(&format!("{PREFIX}/civitai/model"), get(civitai_model))
        .route(&format!("{PREFIX}/civitai/installed"), axum::routing::post(civitai_installed))
        .route(&format!("{PREFIX}/civitai/download"), axum::routing::post(civitai_download))
        .route(&format!("{PREFIX}/civitai/downloads"), get(civitai_downloads))
        .route(&format!("{PREFIX}/civitai/downloads/cancel"), axum::routing::post(civitai_cancel))
        .route(&format!("{PREFIX}/hf/key"), get(hf_key).post(hf_key_set))
        .route(&format!("{PREFIX}/keys/lost"), get(keys_lost))
        .route(&format!("{PREFIX}/proxy"), get(proxy_shown).post(proxy_set))
        .route(&format!("{PREFIX}/proxy/check"), axum::routing::post(proxy_check))
        .route(&format!("{PREFIX}/hf/search"), get(hf_search))
        .route(&format!("{PREFIX}/hf/model"), get(hf_model))
        .route(&format!("{PREFIX}/hf/download"), axum::routing::post(hf_download))
        .route(&format!("{PREFIX}/kits"), get(kits_list))
        .route(&format!("{PREFIX}/transfer"), get(transfer_found))
        .route(&format!("{PREFIX}/transfer/look"), axum::routing::post(|state, body| transfer_files(state, body, false)))
        .route(&format!("{PREFIX}/transfer/take"), axum::routing::post(|state, body| transfer_files(state, body, true)))
        .route(&format!("{PREFIX}/transfer/disconnect"), axum::routing::post(transfer_disconnect))
        .route(&format!("{PREFIX}/kits/install"), axum::routing::post(kits_install))
        .route(&format!("{PREFIX}/kits/folder"), axum::routing::post(kits_folder))
        .route(&format!("{PREFIX}/kits/check"), axum::routing::post(|state, body| kits_files(state, body, kits::answer_check)))
        .route(&format!("{PREFIX}/kits/remove"), axum::routing::post(|State(shared): State<Shared>, body| {
            let (config, shelf, free) = (shared.config.clone(), shared.shelf.clone(), let_go(&shared));
            kits_files(State(shared), body, move |facts, given| kits::answer_remove(facts, given, &kits::Places::new(&config.root, &config.data, facts), &shelf, &free))
        }))
        .route(&format!("{PREFIX}/kits/mend"), axum::routing::post(|State(shared): State<Shared>, body| {
            let (config, free) = (shared.config.clone(), let_go(&shared));
            kits_files(State(shared), body, move |facts, given| kits::answer_mend(facts, given, &kits::Places::new(&config.root, &config.data, facts), &free))
        }))
        .route(&format!("{PREFIX}/kits/plan"), axum::routing::post(|state, body| kits_line(state, body, kits::answer_plan)))
        .route(&format!("{PREFIX}/kits/stop"), axum::routing::post(|state, body| kits_line(state, body, kits::answer_stop)))
        .route(&format!("{PREFIX}/kits/forget"), axum::routing::post(|state, body| kits_line(state, body, kits::answer_forget)))
        .route(&format!("{PREFIX}/civitai/post/preview"), axum::routing::post(civitai_post_preview))
        .route(&format!("{PREFIX}/civitai/post"), axum::routing::post(civitai_post))
        .route(&format!("{PREFIX}/jobs"), get(jobs_list))
        .route(&format!("{PREFIX}/jobs/cancel"), axum::routing::post(jobs_cancel))
        // A repaint's mask comes in its request: up to the engine's 8 MB of PNG, as base64.
        .route(&format!("{PREFIX}/worker/jobs"), get(worker_jobs).post(worker_submit).layer(axum::extract::DefaultBodyLimit::max(MOST_JOB)))
        .route(&format!("{PREFIX}/worker/jobs/next"), get(worker_next))
        .route(&format!("{PREFIX}/worker/jobs/{{id}}/yield"), axum::routing::post(worker_yield))
        .route(&format!("{PREFIX}/worker/jobs/{{id}}/said"), axum::routing::post(worker_said))
        .route(&format!("{PREFIX}/recipes/{{id}}/file"), get(recipes_file))
        .route(&format!("{PREFIX}/adjust/looks"), get(looks_list))
        .route(&format!("{PREFIX}/adjust/looks/save"), axum::routing::post(|state, body| looks_post(state, body, looks::Looks::answer_save)))
        .route(&format!("{PREFIX}/adjust/looks/rename"), axum::routing::post(|state, body| looks_post(state, body, looks::Looks::answer_rename)))
        .route(&format!("{PREFIX}/adjust/looks/delete"), axum::routing::post(|state, body| looks_post(state, body, looks::Looks::answer_delete)))
        .route(&format!("{PREFIX}/adjust/looks/restore"), axum::routing::post(|state, body| looks_post(state, body, looks::Looks::answer_restore)))
        .route(&format!("{PREFIX}/adjust/luts"), get(luts_list))
        .route(&format!("{PREFIX}/adjust/luts/delete"), axum::routing::post(luts_delete))
        .route(&format!("{PREFIX}/adjust/luts/restore"), axum::routing::post(luts_restore))
        .route(
            &format!("{PREFIX}/adjust/luts/add"),
            axum::routing::post(lut_add).layer(axum::extract::DefaultBodyLimit::max(MAX_UPLOAD)),
        )
        .route(&format!("{PREFIX}/adjust/preview"), axum::routing::post(adjust_preview).layer(axum::extract::DefaultBodyLimit::max(MAX_UPLOAD)))
        .route(&format!("{PREFIX}/export/fonts"), get(export_fonts))
        .route(&format!("{PREFIX}/export/marks"), get(export_marks).post(export_mark_add).layer(axum::extract::DefaultBodyLimit::max(MAX_UPLOAD)))
        .route(&format!("{PREFIX}/export/marks/delete"), axum::routing::post(export_mark_delete))
        .route(&format!("{PREFIX}/export/preview"), axum::routing::post(export_preview))
        .route(&format!("{PREFIX}/export/names"), axum::routing::post(export_names))
        .route(&format!("{PREFIX}/export/start"), axum::routing::post(export_start))
        .route(&format!("{PREFIX}/export/run/{{id}}"), get(export_state))
        .route(&format!("{PREFIX}/export/run/{{id}}/cancel"), axum::routing::post(export_cancel))
        .route(&format!("{PREFIX}/export/run/{{id}}/file"), get(export_file))
        .route(&format!("{PREFIX}/export/run/{{id}}/show"), axum::routing::post(export_show))
        .route(&format!("{PREFIX}/frame/keep"), axum::routing::post(frame_keep))
        .route(&format!("{PREFIX}/frame/fit"), axum::routing::post(frame_fit))
        .route(&format!("{PREFIX}/pixel/preview"), axum::routing::post(pixel_preview))
        .route(&format!("{PREFIX}/pixel/keep"), axum::routing::post(pixel_keep))
        .route(&format!("{PREFIX}/retouch/preview"), axum::routing::post(retouch_preview))
        .route(&format!("{PREFIX}/retouch/keep"), axum::routing::post(retouch_keep))
        .route(&format!("{PREFIX}/motion/preview"), axum::routing::post(motion_preview))
        .route(&format!("{PREFIX}/motion/keep"), axum::routing::post(motion_keep))
        .route(&format!("{PREFIX}/motion/eyes"), axum::routing::post(motion_eyes))
        .route(&format!("{PREFIX}/motion/eyes/made"), axum::routing::post(motion_eyes_made))
        .route(&format!("{PREFIX}/relight/preview"), axum::routing::post(relight_preview))
        .route(&format!("{PREFIX}/relight/keep"), axum::routing::post(relight_keep))
        .route(&format!("{PREFIX}/relight/words"), axum::routing::post(relight_words))
        .route(&format!("{PREFIX}/worker/relight/painted"), axum::routing::post(worker_relight_painted))
        .route(&format!("{PREFIX}/character/views"), get(character_views))
        .route(&format!("{PREFIX}/character/sheet"), axum::routing::post(character_sheet_make))
        .route(&format!("{PREFIX}/warp/preview"), axum::routing::post(warp_preview))
        .route(&format!("{PREFIX}/warp/keep"), axum::routing::post(warp_keep))
        .route(&format!("{PREFIX}/warp/film"), axum::routing::post(warp_film))
        .route(&format!("{PREFIX}/warp/film/keep"), axum::routing::post(warp_film_keep))
        .route(&format!("{PREFIX}/video/loop"), axum::routing::post(video_loop))
        .route(&format!("{PREFIX}/video/edit"), axum::routing::post(video_edit))
        .route(&format!("{PREFIX}/video/edit/preview"), axum::routing::post(video_edit_preview))
        .route(&format!("{PREFIX}/video/edit/size"), axum::routing::post(video_edit_size))
        .route(&format!("{PREFIX}/video/edit/music"), axum::routing::post(video_edit_music))
        .route(&format!("{PREFIX}/video/edit/srt"), axum::routing::post(video_edit_srt))
        .route(&format!("{PREFIX}/adjust/keep"), axum::routing::post(adjust_keep).layer(axum::extract::DefaultBodyLimit::max(MAX_UPLOAD)))
        .route(&format!("{PREFIX}/adjust/neutral"), axum::routing::post(adjust_neutral).layer(axum::extract::DefaultBodyLimit::max(MAX_UPLOAD)))
        .route(&format!("{PREFIX}/adjust/auto-levels"), axum::routing::post(adjust_auto_levels))
        .route(&format!("{PREFIX}/adjust/depth"), axum::routing::post(adjust_depth))
        .route(&format!("{PREFIX}/adjust/focus"), axum::routing::post(adjust_focus))
        .route(&format!("{PREFIX}/adjust/every"), axum::routing::post(adjust_every).layer(axum::extract::DefaultBodyLimit::max(MAX_UPLOAD)))
        .route(&format!("{PREFIX}/adjust/take-back"), axum::routing::post(adjust_take_back))
        .route(&format!("{PREFIX}/adjust/colours"), axum::routing::post(adjust_colours))
        .route(
            &format!("{PREFIX}/adjust/colours/file"),
            axum::routing::post(adjust_colours_file).layer(axum::extract::DefaultBodyLimit::max(importing::MAX_IMPORT + 1024 * 1024)),
        )
        .route(&format!("{PREFIX}/worker/pictures/keep"), axum::routing::post(worker_keep).layer(axum::extract::DefaultBodyLimit::max(MAX_HANDED)))
        .route(&format!("{PREFIX}/worker/pictures/carried"), axum::routing::post(worker_carried).layer(axum::extract::DefaultBodyLimit::max(MAX_HANDED)))
        .route(&format!("{PREFIX}/worker/addons/stopped"), axum::routing::post(worker_addon_stopped))
        .route(&format!("{PREFIX}/worker/adjust/grade"), axum::routing::post(worker_adjust_grade).layer(axum::extract::DefaultBodyLimit::max(MAX_UPLOAD)))
        .route(&format!("{PREFIX}/addons"), get(addons_list))
        .route(&format!("{PREFIX}/addons/{{id}}/cover"), get(addon_cover))
        .route(&format!("{PREFIX}/addons/{{id}}/station/{{name}}/{{*path}}"), get(addon_page))
        .route(
            &format!("{PREFIX}/addons/stage"),
            axum::routing::post(addon_stage).layer(axum::extract::DefaultBodyLimit::max(MAX_UPLOAD)),
        )
        .route(&format!("{PREFIX}/addons/confirm"), axum::routing::post(addon_confirm))
        .route(&format!("{PREFIX}/addons/cancel"), axum::routing::post(addon_cancel))
        .route(&format!("{PREFIX}/addons/switch"), axum::routing::post(addon_switch))
        .route(&format!("{PREFIX}/addons/remove"), axum::routing::post(addon_remove))
        .route(&format!("{PREFIX}/reference/{{id}}/{{size}}"), get(reference_file))
        .route(&format!("{PREFIX}/references/delete"), axum::routing::post(reference_delete))
        .route(
            &format!("{PREFIX}/references/add"),
            axum::routing::post(reference_add).layer(axum::extract::DefaultBodyLimit::max(references::MAX_BYTES + 1024 * 1024)),
        )
        .route(&format!("{PREFIX}/references/from"), axum::routing::post(reference_from))
        .route(&format!("{PREFIX}/references/qr"), axum::routing::post(reference_qr))
        .route(&format!("{PREFIX}/colour/preview"), axum::routing::post(colour_preview))
        .route(&format!("{PREFIX}/colour/keep"), axum::routing::post(colour_keep))
        .fallback(pass_on)
        .layer(axum::middleware::from_fn(guard))
        .with_state(shared)
}

/// Serve on a listener until the process ends.
pub async fn serve(listener: tokio::net::TcpListener, config: Config, worker: Worker) -> std::io::Result<()> {
    proxy::open(&config.data);
    // Not waited for: a locked keyring may ask for its password first.
    let data = config.data.clone();
    tokio::task::spawn_blocking(move || {
        civitai::take_over(&data.join(civitai::KEY_FILE));
        civitai::take_over(&data.join(hf::KEY_FILE));
    });
    axum::serve(listener, router(config, worker)).await
}

/// Serve on a listener the caller bound already (to know its port first), on the runtime the
/// caller is in.
pub async fn serve_std(listener: std::net::TcpListener, config: Config, worker: Worker) -> std::io::Result<()> {
    listener.set_nonblocking(true)?;
    serve(tokio::net::TcpListener::from_std(listener)?, config, worker).await
}

fn error(status: StatusCode, message: &str) -> Response {
    (status, Json(json!({"error": message}))).into_response()
}

async fn page(State(shared): State<Shared>) -> Response {
    match page::html(&shared.config.code, &format!("{PREFIX}/static")) {
        // A frame of the page is a station of an add-on: it cannot go to another site.
        Some(html) => ([(header::CONTENT_TYPE, "text/html; charset=utf-8"), (header::CACHE_CONTROL, "no-store"), (header::CONTENT_SECURITY_POLICY, "frame-src 'self'")], html).into_response(),
        None => (StatusCode::INTERNAL_SERVER_ERROR, [(header::CONTENT_TYPE, "text/html; charset=utf-8")], page::MISSING).into_response(),
    }
}

async fn static_file(State(shared): State<Shared>, axum::extract::Path(path): axum::extract::Path<String>) -> Response {
    match page::file(&shared.config.code, &path) {
        Some((bytes, kind)) => ([(header::CONTENT_TYPE, kind), (header::CACHE_CONTROL, "no-cache")], bytes).into_response(),
        None => error(StatusCode::NOT_FOUND, "no such file"),
    }
}

async fn themes(State(shared): State<Shared>) -> Response {
    let data = shared.config.data.clone();
    let listed = tokio::task::spawn_blocking(move || themes::found(&data)).await.unwrap_or_default();
    let folder = shared.config.data.join("themes");
    Json(json!({"themes": listed, "folder": folder.to_string_lossy()})).into_response()
}

/// A sound a theme brings (`themes::sound`): ?id=<the theme's id>&name=<done, failed, pick, keep>.
async fn theme_sound(State(shared): State<Shared>, Query(query): Query<std::collections::HashMap<String, String>>) -> Response {
    let data = shared.config.data.clone();
    let id = query.get("id").cloned().unwrap_or_default();
    let name = query.get("name").cloned().unwrap_or_default();
    let found = tokio::task::spawn_blocking(move || {
        let path = themes::sound(&data, &id, &name)?;
        Some((std::fs::read(&path).ok()?, page::kind_of(&path)))
    })
    .await
    .ok()
    .flatten();
    match found {
        Some((bytes, kind)) => ([(header::CONTENT_TYPE, kind), (header::CACHE_CONTROL, "no-cache")], bytes).into_response(),
        None => error(StatusCode::NOT_FOUND, "no such sound"),
    }
}

async fn locales(State(shared): State<Shared>) -> Response {
    let places = shared.locales();
    let folder = places.own();
    let listed = tokio::task::spawn_blocking(move || places.listed()).await.unwrap_or_default();
    Json(json!({"languages": listed, "folder": folder.to_string_lossy()})).into_response()
}

async fn locale(State(shared): State<Shared>, Query(query): Query<std::collections::HashMap<String, String>>) -> Response {
    let code = query.get("code").cloned().unwrap_or_default();
    let places = shared.locales();
    let wanted = code.clone();
    let found = tokio::task::spawn_blocking(move || places.strings_of(&wanted).map(|strings| (strings, places.server_sentences())))
        .await
        .ok()
        .flatten();
    match found {
        Some((strings, sentences)) => {
            let server: Vec<String> = sentences.into_iter().filter(|one| strings.contains_key(one)).collect();
            Json(json!({"code": code, "strings": Value::Object(strings), "server": server})).into_response()
        }
        None => error(StatusCode::NOT_FOUND, "There is no translation for that language."),
    }
}

// ------------------------------------------------------------------ the library (library.rs)

/// How long a picture may be kept by the page: always, as its address never shows another one.
const FOREVER: &str = "max-age=31536000, immutable";

fn answered(status: u16, body: Value) -> Response {
    let status = StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    (status, [(header::CACHE_CONTROL, "no-store")], Json(body)).into_response()
}

fn trouble(trouble: library::Trouble) -> Response {
    match trouble {
        library::Trouble::Newer => answered(503, json!({"error": "This library was kept by a newer NyxDiffusion, and this version cannot read it. Nothing in it was changed: install the newer version again."})),
        library::Trouble::NotOpen => answered(503, json!({"error": "The library is not open yet: the engine opens it when it starts."})),
        library::Trouble::Busy => answered(503, json!({"error": library::BUSY})),
        library::Trouble::Database(why) => answered(500, json!({"error": format!("The library cannot be read: {why}")})),
    }
}

fn not_here() -> Response {
    answered(404, json!({"error": "There is no such thing here."}))
}

/// Runs a question to the library on a thread of its own (it may wait for the engine's lock).
async fn ask_library<T: Send + 'static>(
    shared: &Shared,
    work: impl FnOnce(&library::Library, cards::Places) -> Result<T, library::Trouble> + Send + 'static,
) -> Result<T, Response> {
    let (library, packs) = (shared.library.clone(), shared.packs());
    match tokio::task::spawn_blocking(move || work(&library, packs)).await {
        Ok(Ok(answer)) => Ok(answer),
        Ok(Err(why)) => Err(trouble(why)),
        Err(_) => Err(answered(500, json!({"error": "The library's answer broke off."}))),
    }
}

/// The JSON object a POST carried, or {} for anything else (as the engine took it).
fn object_of(bytes: &[u8]) -> serde_json::Map<String, Value> {
    match serde_json::from_slice::<Value>(bytes) {
        Ok(Value::Object(map)) => map,
        _ => serde_json::Map::new(),
    }
}

async fn library_sheets(State(shared): State<Shared>) -> Response {
    match ask_library(&shared, |library, _| library.answer_library()).await {
        Ok(answer) => answered(200, answer),
        Err(response) => response,
    }
}

/// The sheets of films, sounds or meshes, newest first (`Works.answer_videos` and its kin).
async fn medium_sheets(State(shared): State<Shared>, medium: &'static str) -> Response {
    match ask_library(&shared, move |library, _| library.sheets(medium)).await {
        Ok(sheets) => answered(200, json!({"sheets": sheets, "keep": storage::kept_number(&shared.config.data)})),
        Err(response) => response,
    }
}

/// Opens a folder in the file manager of this machine (`web.open_folder`). The server takes
/// requests from this machine only (it listens on 127.0.0.1), so `Works.may_open` holds for
/// every request. NYXD_OPENED_LOG, when set, names a file the folder is written to instead (the
/// tests open no windows).
fn open_folder(path: &std::path::Path) -> std::io::Result<()> {
    let path = std::fs::canonicalize(path)?;
    let shown = path.to_string_lossy().trim_start_matches(r"\\?\").to_string();
    if let Some(log) = std::env::var_os("NYXD_OPENED_LOG").filter(|log| !log.is_empty()) {
        use std::io::Write;
        return writeln!(std::fs::OpenOptions::new().create(true).append(true).open(log)?, "{shown}");
    }
    let program = if cfg!(windows) { "explorer" } else if cfg!(target_os = "macos") { "open" } else { "xdg-open" };
    std::process::Command::new(program).arg(shown).spawn().map(|_| ())
}

/// Shows a file in its folder, chosen, as "Show in folder" of a browser does.
fn reveal(path: &std::path::Path) -> std::io::Result<()> {
    if cfg!(all(unix, not(target_os = "macos"))) || std::env::var_os("NYXD_OPENED_LOG").is_some_and(|log| !log.is_empty()) {
        return open_folder(if cfg!(windows) { path } else { path.parent().unwrap_or(path) });
    }
    let path = std::fs::canonicalize(path)?;
    let shown = path.to_string_lossy().trim_start_matches(r"\\?\").to_string();
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // Explorer reads its line itself: the quotes stand inside, round the path alone.
        std::process::Command::new("explorer").raw_arg(format!("/select,\"{shown}\"")).spawn().map(|_| ())
    }
    #[cfg(not(windows))]
    std::process::Command::new("open").arg("-R").arg(shown).spawn().map(|_| ())
}

fn opened(done: std::io::Result<()>) -> Response {
    match done {
        Ok(()) => answered(200, json!({})),
        Err(_) => answered(500, json!({"error": "The folder could not be opened."})),
    }
}

/// Opens the data folder, and only it: nothing in the request names a path.
async fn open_data_folder(State(shared): State<Shared>, body: Body) -> Response {
    read_away(body).await;
    opened(on_files(move || open_folder(&shared.config.data)).await)
}

/// The folders of the data folder that Settings speaks of; one is made first when there is none.
const NAMED_FOLDERS: [&str; 4] = ["themes", "tags", "fonts", "locales"];

async fn open_named_folder(State(shared): State<Shared>, axum::extract::Path(which): axum::extract::Path<String>, body: Body) -> Response {
    read_away(body).await;
    if !NAMED_FOLDERS.contains(&which.as_str()) {
        return answered(404, json!({"error": "No such folder."}));
    }
    opened(on_files(move || {
        let folder = shared.config.data.join(which);
        std::fs::create_dir_all(&folder)?;
        open_folder(&folder)
    })
    .await)
}

/// Opens the folder of the add-ons, made first when there is none.
async fn open_addons_folder(State(shared): State<Shared>, body: Body) -> Response {
    read_away(body).await;
    opened(on_files(move || {
        let folder = shared.config.data.join("addons");
        std::fs::create_dir_all(&folder)?;
        open_folder(&folder)
    })
    .await)
}

// ------------------------------------------------------------------ setups

/// Runs file work on a thread of its own.
async fn on_files<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> T {
    tokio::task::spawn_blocking(work).await.expect("file work does not panic")
}

async fn page_settings_get(State(shared): State<Shared>) -> Response {
    let (status, answer) = on_files(move || shared.page_settings.answer()).await;
    answered(status, answer)
}

async fn page_settings_change(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let (status, answer) = on_files(move || shared.page_settings.answer_change(&given)).await;
    answered(status, answer)
}

async fn setup_current(State(shared): State<Shared>) -> Response {
    let (status, answer) = on_files(move || shared.setups.answer_current()).await;
    answered(status, answer)
}

async fn setup_set(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let (status, answer) = on_files(move || shared.setups.answer_set(&given)).await;
    answered(status, answer)
}

async fn setups_list(State(shared): State<Shared>) -> Response {
    let (status, answer) = on_files(move || shared.setups.answer_list()).await;
    answered(status, answer)
}

type SetupAnswer = fn(&setups::Setups, &serde_json::Map<String, Value>) -> (u16, Value);

async fn setups_post(State(shared): State<Shared>, body: axum::body::Bytes, answer: SetupAnswer) -> Response {
    let given = object_of(&body);
    let (status, answer) = on_files(move || answer(&shared.setups, &given)).await;
    answered(status, answer)
}

async fn setups_import(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let (status, answer) = on_files(move || shared.setups.answer_import(&body)).await;
    answered(status, answer)
}

async fn setups_file(State(shared): State<Shared>, axum::extract::Path(id): axum::extract::Path<String>) -> Response {
    match on_files(move || shared.setups.file(&id)).await {
        Some((name, bytes)) => download(&name, bytes),
        None => not_here(),
    }
}

// ------------------------------------------------------------------ the host

async fn facts_of(shared: &Shared) -> Result<Value, Response> {
    match shared.host.get(&shared.client, shared.worker.port(), &shared.config.worker_key).await {
        Ok(facts) => Ok(facts),
        Err(host::NoFacts::NoEngine) => Err(error(StatusCode::SERVICE_UNAVAILABLE, "The engine is not running.")),
        Err(host::NoFacts::Unanswered) => Err(error(StatusCode::BAD_GATEWAY, "The engine did not answer.")),
    }
}

async fn host_facts(State(shared): State<Shared>) -> Response {
    match facts_of(&shared).await {
        Ok(facts) => answered(200, facts),
        Err(response) => response,
    }
}

/// Keep how pictures are finished, as the finishing panel has it now: body["how"], cleaned as a
/// finish cleans it (Works.answer_finish_settings). No job: the next finish and the next start
/// read it back.
async fn finish_settings(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let facts = match facts_of(&shared).await {
        Ok(facts) => facts,
        Err(response) => return response,
    };
    let how = request::clean_finish(given.get("how").unwrap_or(&Value::Null), &facts);
    let kept = how.clone();
    match on_files(move || shared.settings.remember_finish(kept)).await {
        Ok(()) => answered(200, json!({"finish": how})),
        Err(_) => answered(500, json!({"error": "The Hires fix settings could not be saved."})),
    }
}

// ------------------------------------------------------------------ recipes

async fn recipes_list(State(shared): State<Shared>) -> Response {
    let recipes = shared.recipes.clone();
    let (status, answer) = on_files(move || recipes.answer_list()).await;
    recipes_answered(&shared, status, answer).await
}

/// The most a recipe file is taken with; over recipes::MAX_FILE it is refused in words.
const RECIPE_BODY: usize = recipes::MAX_FILE as usize + 4 * 1024 * 1024;

/// An answer that lists the recipes, each with the pictures made from it and the state of the
/// files it needs; without the engine, which knows the folders, nothing is said of the files.
async fn recipes_answered(shared: &Shared, status: u16, answer: Value) -> Response {
    if answer.get("recipes").is_none() {
        return answered(status, answer);
    }
    let facts = facts_of(shared).await.ok();
    let shared = shared.clone();
    let answer = on_files(move || {
        let mut answer = with_pictures(&shared.library, answer);
        if let Some(facts) = facts {
            let mut locals = recipe_files::Locals::new(&facts, &shared.model_index);
            for recipe in answer["recipes"].as_array_mut().into_iter().flatten().filter_map(Value::as_object_mut) {
                let needs = recipe_files::shown_with(recipe, &mut locals, &shared.hashes);
                recipe.insert("needs".into(), needs);
            }
        }
        answer
    })
    .await;
    answered(status, answer)
}

/// Each recipe of an answer that lists them with up to four pictures made from it (ids),
/// none while the library is not open.
fn with_pictures(library: &library::Library, mut answer: Value) -> Value {
    let pictures = library.recipe_pictures().unwrap_or_default();
    put_pictures(&mut answer, &pictures);
    answer
}

fn put_pictures(answer: &mut Value, pictures: &std::collections::HashMap<String, Vec<String>>) {
    let Some(Value::Array(recipes)) = answer.get_mut("recipes") else { return };
    for recipe in recipes.iter_mut().filter_map(Value::as_object_mut) {
        let id = recipe.get("id").and_then(Value::as_str).unwrap_or("");
        let ids = pictures.get(id).cloned().unwrap_or_default();
        recipe.insert("pictures".into(), json!(ids));
    }
}

type RecipeAnswer = fn(&recipes::Recipes, &serde_json::Map<String, Value>) -> (u16, Value);

async fn recipes_post(State(shared): State<Shared>, body: axum::body::Bytes, answer: RecipeAnswer) -> Response {
    let given = object_of(&body);
    let recipes = shared.recipes.clone();
    let (status, answer) = on_files(move || answer(&recipes, &given)).await;
    recipes_answered(&shared, status, answer).await
}

/// Keep the way of working the page has now as a recipe (Works.answer_recipe_save).
async fn recipes_save(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let facts = match facts_of(&shared).await {
        Ok(facts) => facts,
        Err(response) => return response,
    };
    let packs = shared.packs();
    let own = shared.clone();
    let (status, answer) = on_files(move || {
        let here = making::Here { facts: &facts, cards: &own.library.cards, places: &packs };
        making::answer_save(&own.recipes, &given, &here)
    })
    .await;
    recipes_answered(&shared, status, answer).await
}

/// A recipe of how a picture of a sheet was made (Works.answer_recipe_from).
async fn recipes_from(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let facts = match facts_of(&shared).await {
        Ok(facts) => facts,
        Err(response) => return response,
    };
    let recipes = shared.recipes.clone();
    let settings = shared.settings.clone();
    let (index, hashes) = (shared.model_index.clone(), shared.hashes.clone());
    let answer = ask_library(&shared, move |library, packs| {
        let here = making::Here { facts: &facts, cards: &library.cards, places: &packs };
        // The form's count: that of the last sheet, as the form starts with it.
        let count = request::clean_here(&Value::Object(settings.saved()), &facts, &library.cards, &packs)["count"].clone();
        let sha_of = recipe_files::checkpoint_shas(&facts, &index, &hashes);
        making::answer_from(&recipes, library, &given, &here, count, &sha_of)
    })
    .await;
    match answer {
        Ok((status, answer)) => recipes_answered(&shared, status, answer).await,
        Err(response) => response,
    }
}

/// The packs with their categories (Works.answer_cards).
async fn cards_packs(State(shared): State<Shared>) -> Response {
    let answer = on_files(move || card_answers::answer_cards(&shared.library.cards, &shared.packs())).await;
    answered(200, answer)
}

/// The cards of a search, each with its picture and whether it is a favourite (Works.answer_cards_find).
async fn cards_find(State(shared): State<Shared>, Query(pairs): Query<Vec<(String, String)>>) -> Response {
    let query = card_answers::query_of(pairs);
    let answer = on_files(move || card_answers::answer_find(&shared.library.cards, &shared.card_pictures, &shared.packs(), &query)).await;
    answered(200, answer)
}

/// The picture a card shows: "v" in the query only makes the address change with it.
async fn cards_picture(State(shared): State<Shared>, Query(pairs): Query<Vec<(String, String)>>, request: Request) -> Response {
    let query = card_answers::query_of(pairs);
    let found = on_files(move || card_answers::picture_file(&shared.library.cards, &shared.card_pictures, &shared.packs(), &query)).await;
    match found {
        Some((path, kind)) => send_file(path, kind, FOREVER, request).await,
        None => not_here(),
    }
}

/// The pictures of the library made with a card (Works.answer_card_made_with).
async fn cards_made_with(State(shared): State<Shared>, Query(pairs): Query<Vec<(String, String)>>) -> Response {
    let query = card_answers::query_of(pairs);
    let found = {
        let shared = shared.clone();
        on_files(move || card_answers::card_in_query(&shared.library.cards, &shared.packs(), &query)).await
    };
    let Some((source, name)) = found else {
        return answered(404, json!({"error": "There is no such style."}));
    };
    match ask_library(&shared, move |library, _| library.made_with(&source, &name)).await {
        Ok(pictures) => answered(200, json!({"pictures": pictures})),
        Err(response) => response,
    }
}

/// The size card pictures are made at (`CARD_PICTURE_SIZE`), and for an SD 1.5 checkpoint.
const CARD_PICTURE_SIZE: (i64, i64) = (768, 1024);
const CARD_PICTURE_SMALL: (i64, i64) = (512, 704);

/// {base, negative, kept, model, seconds}, the size pictures would be made at for
/// query["model"] (else the kept model, else the loaded one), whether the kept model is gone
/// from the host, and the seconds last measured for that size
/// (Works.answer_card_pictures_settings).
async fn cards_pictures_settings(State(shared): State<Shared>, Query(pairs): Query<Vec<(String, String)>>) -> Response {
    let facts = match facts_of(&shared).await {
        Ok(facts) => facts,
        Err(response) => return response,
    };
    let query = card_answers::query_of(pairs);
    let answer = on_files(move || {
        let mut settings = shared.card_pictures.settings();
        let kept = settings.get("model").and_then(|model| model.get("checkpoint")).map(py::py_str);
        let asked = query.get("model").cloned().filter(|name| !name.is_empty()).or_else(|| kept.clone()).unwrap_or_default();
        let name = if asked.is_empty() { facts.get("model").map(py::py_str).unwrap_or_default() } else { asked };
        let small = models::checkpoint_entry(&shared.model_index, &facts, &name).is_some_and(|entry| entry.get("base") == Some(&json!("SD 1.5")));
        let (width, height) = if small { CARD_PICTURE_SMALL } else { CARD_PICTURE_SIZE };
        // Works._host_checkpoint: the same name, else the same file.
        let missing = kept.is_some_and(|kept| {
            let models: Vec<String> = facts.get("models").and_then(Value::as_array).into_iter().flatten().map(py::py_str).collect();
            !models.iter().any(|found| *found == kept || (!kept.is_empty() && library::model_file(found) == library::model_file(&kept)))
        });
        let each = settings.get("seconds").and_then(|seconds| seconds.get(format!("{width}x{height}"))).cloned().unwrap_or(json!(0));
        settings.insert("missing".into(), json!(missing));
        settings.insert("width".into(), json!(width));
        settings.insert("height".into(), json!(height));
        settings.insert("each".into(), each);
        Value::Object(settings)
    })
    .await;
    answered(200, answer)
}

/// The reference cards, and the ways this host can follow one with query["model"], the loaded
/// model when none is named (Works.answer_references); a model the host does not list is taken
/// for a checkpoint, as the host takes it.
async fn references_list(State(shared): State<Shared>, Query(pairs): Query<Vec<(String, String)>>) -> Response {
    let facts = match facts_of(&shared).await {
        Ok(facts) => facts,
        Err(response) => return response,
    };
    let model = card_answers::query_of(pairs).remove("model").unwrap_or_default();
    let ways = match facts.get("references").and_then(|ways| ways.get(&model)) {
        Some(found) => found.clone(),
        None => facts.get("unlistedReferences").cloned().unwrap_or(json!([])),
    };
    let data = shared.config.data.clone();
    let cards = on_files(move || references::listed(&data)).await;
    answered(200, json!({"cards": cards, "ways": ways}))
}

/// The blocks of a checkpoint's UNet that take shares of their own (Works.answer_merge_blocks).
async fn merge_blocks(State(shared): State<Shared>, Query(pairs): Query<Vec<(String, String)>>) -> Response {
    let facts = match facts_of(&shared).await {
        Ok(facts) => facts,
        Err(response) => return response,
    };
    let name = card_answers::query_of(pairs).remove("model").unwrap_or_default();
    let (status, answer) = on_files(move || models::answer_merge_blocks(&facts, &name)).await;
    answered(status, answer)
}

// ------------------------------------------------------------------ the Letter station's glue

/// The longer side of a thumbnail in Letter's lists (`THUMB`), and the files it lists.
const LETTER_THUMB: u32 = 192;
const LETTER_IMAGE_TYPES: [&str; 4] = [".png", ".jpg", ".jpeg", ".webp"];

/// `os.path.normpath(os.path.abspath(path))`, as text.
fn absolute_text(path: &std::path::Path) -> String {
    edits::normpath(&std::path::absolute(path).unwrap_or_else(|_| path.to_path_buf()).to_string_lossy())
}

/// `int(os.path.getmtime(path))`, or None when there is no such file.
fn whole_mtime(path: &std::path::Path) -> Option<i64> {
    let modified = std::fs::metadata(path).ok()?.modified().ok()?;
    Some(match modified.duration_since(std::time::UNIX_EPOCH) {
        Ok(since) => since.as_secs() as i64,
        Err(before) => -(before.duration().as_secs_f64().ceil() as i64),
    })
}

/// The picked pictures for the panels of a comic page, newest first, in the shape of the Letter
/// tool's list of recent outputs (Works.page_pictures): each in its newest version with no
/// lettering, with its id in the tray; a comic page kept from Letter is not put into a page.
async fn letter_page_recent(State(shared): State<Shared>) -> Response {
    let data = shared.config.data.clone();
    let answer = ask_library(&shared, move |library, _| {
        let mut found: Vec<(i64, Value)> = Vec::new();
        for record in library.tray()? {
            let params = record.get("params").cloned().unwrap_or(json!({}));
            if library::truthy(params.get("page")) {
                continue;
            }
            let path = library::picture_file(&data, &importing::text_or_empty(record.get("clean")), false);
            let Some(mtime) = whole_mtime(&path).filter(|_| path.is_file()) else { continue };
            let name = match params.get("imported").filter(|value| library::truthy(Some(value))) {
                Some(imported) => imported.clone(),
                None => json!(format!("seed {}", params.get("seed").map(py::py_str).unwrap_or_default())),
            };
            found.push((mtime, json!({"id": record.get("id"), "path": absolute_text(&path), "name": name, "folder": "Tray", "mtime": mtime})));
        }
        found.sort_by_key(|(mtime, _)| -mtime);
        Ok(found.into_iter().take(60).map(|(_, entry)| entry).collect::<Vec<Value>>())
    })
    .await;
    match answer {
        Ok(images) => answered(200, json!({"images": images})),
        Err(response) => response,
    }
}

/// The comic pages saved to open again, [{project, number, mtime, stands, drawn}] newest first, from
/// letter/comic-pages of the data folder (lettering's saved_pages).
async fn letter_page_saved(State(shared): State<Shared>) -> Response {
    let root = shared.config.data.join("letter");
    let (library, letter) = (shared.library.clone(), root.clone());
    on_files(move || {
        // A change that was cut off: its pages stand under names in between.
        if comics::unsettled(&letter) {
            let _ = comics::held(&letter).and_then(|_held| settle_comics(&library, &letter));
        }
    })
    .await;
    let pages = on_files(move || {
        static PAGE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
        let page = PAGE.get_or_init(|| regex::Regex::new(r"^page_(\d+)\.json$").unwrap());
        let mut found: Vec<(i64, Value)> = Vec::new();
        let base = root.join("comic-pages");
        let names = |folder: &std::path::Path| -> Vec<String> {
            std::fs::read_dir(folder).map(|entries| entries.filter_map(Result::ok).map(|entry| entry.file_name().to_string_lossy().into_owned()).collect()).unwrap_or_default()
        };
        for project in names(&base) {
            let folder = base.join(&project).join("_edit");
            if !folder.is_dir() {
                continue;
            }
            let comic = comics::Comic::new(&root, &project);
            for name in names(&folder) {
                // Python's \d matches any decimal digit and int() reads it.
                let Some(number) = page.captures(&name).and_then(|hit| py::int_of_digits(&hit[1])) else { continue };
                let mtime = whole_mtime(&folder.join(&name)).unwrap_or(0);
                found.push((mtime, json!({"project": project, "number": number, "mtime": mtime, "stands": comics::stands(&folder.join(&name)), "drawn": number.as_i64().map(|number| comic.drawn(number)).unwrap_or_default()})));
            }
        }
        found.sort_by_key(|(mtime, _)| -mtime);
        found.into_iter().map(|(_, entry)| entry).collect::<Vec<Value>>()
    })
    .await;
    answered(200, json!({"pages": pages}))
}

/// A small JPEG of a library picture named by its path (lettering's output_thumb, the library's
/// images folder the only one): a path outside it, or not a picture file, is not here.
async fn letter_page_thumb(State(shared): State<Shared>, Query(pairs): Query<Vec<(String, String)>>) -> Response {
    let asked = card_answers::query_of(pairs).remove("path").unwrap_or_default();
    let images = shared.config.data.join("images");
    let made = on_files(move || -> Option<Result<Vec<u8>, ()>> {
        if asked.is_empty() {
            return None;
        }
        let path = absolute_text(std::path::Path::new(&asked));
        let root = absolute_text(&images);
        let separator = if cfg!(windows) { "\\" } else { "/" };
        // Before the disk is asked anything: only looking at a path elsewhere is already too much.
        if !path.starts_with(&format!("{root}{separator}")) {
            return None;
        }
        let lower = path.to_lowercase();
        if !LETTER_IMAGE_TYPES.iter().any(|ending| lower.ends_with(ending)) || !std::path::Path::new(&path).is_file() || !images.is_dir() {
            return None;
        }
        let Some(opened) = std::fs::read(&path).ok().and_then(|data| pictures::open(&data)) else { return Some(Err(())) };
        let small = pictures::thumbnail_with(&opened.rgb, LETTER_THUMB, pictures::Filter::Lanczos);
        Some(Ok(pictures::jpeg(&small, 82)))
    })
    .await;
    match made {
        None => not_here(),
        Some(Err(())) => answered(500, json!({"error": "That picture could not be read."})),
        Some(Ok(bytes)) => ([(header::CONTENT_TYPE, "image/jpeg"), (header::CACHE_CONTROL, "no-store")], bytes).into_response(),
    }
}

/// A picture of the library to put into a panel (?id=): its file, and its name in the panel.
async fn letter_page_picture(State(shared): State<Shared>, Query(pairs): Query<Vec<(String, String)>>) -> Response {
    let id = card_answers::query_of(pairs).remove("id").unwrap_or_default();
    let data = shared.config.data.clone();
    let answer = ask_library(&shared, move |library, _| {
        let Some(record) = library.record(&id)? else { return Ok(None) };
        let path = library::picture_file(&data, &id, false);
        let params = record.get("params").cloned().unwrap_or(json!({}));
        let name = match params.get("imported").filter(|value| library::truthy(Some(value))) {
            Some(imported) => imported.clone(),
            None => json!(format!("seed {}", params.get("seed").map(py::py_str).unwrap_or_default())),
        };
        Ok(path.is_file().then(|| json!({"id": id, "path": absolute_text(&path), "name": name})))
    })
    .await;
    match answer {
        Ok(Some(found)) => answered(200, found),
        Ok(None) => answered(404, json!({"error": "That picture is not in the library."})),
        Err(response) => response,
    }
}

/// What is lettered on a picture of the library (?id=): {"kept": what the page gave, or null};
/// `damaged` when its file cannot be read.
async fn letter_kept(State(shared): State<Shared>, Query(pairs): Query<Vec<(String, String)>>) -> Response {
    let id = card_answers::query_of(pairs).remove("id").unwrap_or_default();
    let answer = ask_library(&shared, move |library, _| Ok(library.record(&id)?.map(|_| lettered::read(library.folder(), &id)))).await;
    match answer {
        Ok(Some(Err(lettered::Unread::Held))) => answered(503, json!({"error": "What is lettered on this picture could not be read: another program is using its file. Open the picture again in a moment."})),
        Ok(Some(kept)) => answered(200, json!({"damaged": kept.is_err(), "kept": kept.unwrap_or(None)})),
        Ok(None) => answered(404, json!({"error": "That picture is not in the library."})),
        Err(response) => response,
    }
}

/// POST /letter/kept {id, at, kept, mine}: keeps what is lettered on a picture beside it, null for
/// nothing. `at` is when it was lettered, in ms: what is there and newer stays. `mine`: the copies
/// that window knows, by their `at`; another one there is not written over, and the answer is 409.
async fn letter_keep(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let mut given = object_of(&body);
    let id = importing::text_or_empty(given.get("id"));
    let kept = match given.remove("kept") {
        Some(Value::Object(kept)) => Some(kept),
        Some(Value::Null) => None,
        _ => return answered(400, json!({"error": "There is nothing to keep."})),
    };
    let at = given.get("at").and_then(Value::as_f64).unwrap_or(0.0);
    let mine: Option<Vec<f64>> = given.get("mine").and_then(Value::as_array).map(|known| known.iter().filter_map(Value::as_f64).collect());
    let answer = ask_library(&shared, move |library, _| Ok(library.record(&id)?.map(|_| lettered::keep(library.folder(), &id, at, kept.as_ref(), mine.as_deref())))).await;
    match answer {
        Ok(Some(Ok(true))) => answered(200, json!({})),
        Ok(Some(Ok(false))) => answered(409, json!({"error": "This picture was lettered in another window meanwhile."})),
        Ok(Some(Err(_))) => {
            let (status, why) = py::not_saved();
            answered(status, why)
        }
        Ok(None) => answered(404, json!({"error": "That picture is not in the library."})),
        Err(response) => response,
    }
}

/// A page of a comic as a small picture for the strip (?project=, ?number=). With `v`, the `drawn` of the
/// list of the pages, the browser keeps it: a page saved anew has another, and so another address.
async fn comic_thumb(State(shared): State<Shared>, Query(pairs): Query<Vec<(String, String)>>) -> Response {
    let mut asked = card_answers::query_of(pairs);
    let comic = comics::Comic::new(&shared.config.data.join("letter"), &asked.remove("project").unwrap_or_default());
    let Some(number) = asked.remove("number").and_then(|number| number.parse::<i64>().ok()) else { return not_here() };
    let drawn = asked.remove("v").unwrap_or_default();
    // The same before and after it is made: saved meanwhile, it is not the picture of that time.
    let made = move || {
        let same = || !drawn.is_empty() && comic.drawn(number) == drawn;
        let before = same();
        comic.thumb(number).map(|bytes| (bytes, before && same()))
    };
    match on_files(made).await {
        Some((bytes, stays)) => ([(header::CONTENT_TYPE, "image/jpeg"), (header::CACHE_CONTROL, if stays { FOREVER } else { "no-store" })], bytes).into_response(),
        None => not_here(),
    }
}

/// The whole comic as a file to save (?project=, ?as=pdf, cbz, zip, or slices with their
/// ?width=, height=, space=, colour=, format=: how many there are and how many cuts went through
/// a drawing are in `x-nyxd-slices` and `x-nyxd-through`; or print, a PDF for a printer: the
/// pages with a picture too small for its dots are in `x-nyxd-small`, 1:187,4:210). With each,
/// `x-nyxd-left-out`: the pages without letters that no font has, 1,4.
async fn comic_export(State(shared): State<Shared>, Query(pairs): Query<Vec<(String, String)>>) -> Response {
    let asked = card_answers::query_of(pairs);
    let comic = comics::Comic::new(&shared.config.data.join("letter"), asked.get("project").map_or("", String::as_str));
    let mut answer = comic_exported(&shared, asked).await;
    if answer.status().is_success() {
        let pages = on_files(move || comic.left_out()).await.iter().map(ToString::to_string).collect::<Vec<_>>().join(",");
        if let Ok(pages) = header::HeaderValue::from_str(&pages) {
            answer.headers_mut().insert("x-nyxd-left-out", pages);
        }
    }
    answer
}

/// A file of one answer alone: gone when the answer was sent or broken off, or when it was never made whole.
struct Passing(PathBuf);

impl Drop for Passing {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// What `write` writes, in a file beside those of an export (emptied at a start), and what it says of it.
async fn passing<T: Send + 'static>(shared: &Shared, write: impl FnOnce(std::io::BufWriter<std::fs::File>) -> Result<T, comics::Refused> + Send + 'static) -> Result<(T, Passing), comics::Refused> {
    let folder = shared.config.data.join("tmp").join("exports");
    on_files(move || {
        let file = Passing(folder.join(format!("{}.part", new_id())));
        let out = std::fs::create_dir_all(&folder).and_then(|()| std::fs::File::create(&file.0)).map_err(|_| comics::NOT_WRITTEN)?;
        write(std::io::BufWriter::new(out)).map(|said| (said, file))
    })
    .await
}

/// Such a file to the browser, to be saved as `name`.
async fn send_passing(file: Passing, kind: &'static str, name: &str) -> Response {
    use http_body_util::BodyExt;
    // All of it, whatever part was asked for: nobody can come for the rest.
    let mut answer = send_file(file.0.clone(), kind, "no-store", Request::new(Body::empty())).await;
    if let Ok(named) = HeaderValue::from_str(&format!("attachment; filename=\"{name}\"")) {
        answer.headers_mut().insert(header::CONTENT_DISPOSITION, named);
    }
    answer.headers_mut().remove(header::ACCEPT_RANGES);
    answer.map(|body| {
        Body::new(body.map_frame(move |frame| {
            let _kept = &file;
            frame
        }))
    })
}

async fn comic_exported(shared: &Shared, mut asked: std::collections::HashMap<String, String>) -> Response {
    let (project, format) = (asked.remove("project").unwrap_or_default(), asked.remove("as").unwrap_or_default());
    let comic = comics::Comic::new(&shared.config.data.join("letter"), &project);
    let wanted = format.clone();
    if format == "slices" {
        let settings = match slices::clean(|key| asked.get(key).cloned()) {
            Ok(settings) => settings,
            Err(why) => return answered(400, json!({"error": why})),
        };
        return match passing(shared, move |out| comic.slices(&settings, out)).await {
            Ok((made, file)) => {
                let mut answer = send_passing(file, "application/zip", "slices.zip").await;
                answer.headers_mut().insert("x-nyxd-slices", made.count.into());
                answer.headers_mut().insert("x-nyxd-through", made.through.into());
                answer
            }
            Err((status, why)) => answered(status, json!({"error": why})),
        };
    }
    if format == "print" {
        return match on_files(move || comic.print()).await {
            Ok(made) => (
                [
                    (header::CONTENT_TYPE, "application/pdf".to_string()),
                    (header::CACHE_CONTROL, "no-store".to_string()),
                    (header::CONTENT_DISPOSITION, "attachment; filename=\"print.pdf\"".to_string()),
                    (header::HeaderName::from_static("x-nyxd-small"), made.small.iter().map(|(page, dpi)| format!("{page}:{dpi}")).collect::<Vec<_>>().join(",")),
                ],
                made.pdf,
            )
                .into_response(),
            Err((status, why)) => answered(status, json!({"error": why})),
        };
    }
    match passing(shared, move |out| comic.export(&wanted, out)).await {
        Ok(((), file)) => {
            let kind = match format.as_str() {
                "pdf" => "application/pdf",
                "cbz" => "application/vnd.comicbook+zip",
                _ => "application/zip",
            };
            // The page names the file as it saves it; a header holds plain letters only.
            send_passing(file, kind, &format!("comic.{format}")).await
        }
        Err((status, why)) => answered(status, json!({"error": why})),
    }
}

/// A change of a whole comic, None when `what` is one of its pages: rename {name}, copy, bin,
/// unbin {undo}, tidy (the first comic, gone when nothing was put into it). Answers the comic's
/// name from now on; bin what brings it back and whether the Recycle Bin has it. What the bin does
/// not take is asked about (`ask`), and goes for good only with "forever".
fn whole_comic(library: &library::Library, root: &std::path::Path, what: &str, project: &str, given: &serde_json::Map<String, Value>) -> Result<Option<(u16, Value)>, library::Trouble> {
    let comic = comics::Comic::new(root, project).with(library.of_comic(project)?);
    let refused = |(status, why): comics::Refused| Ok(Some((status, json!({"error": why}))));
    let text = |key: &str| given.get(key).and_then(Value::as_str).unwrap_or("");
    match what {
        "rename" => match comic.rename(text("name")) {
            Ok(name) => Ok(Some((200, json!({"project": name})))),
            Err(why) => refused(why),
        },
        "copy" => match comic.copy() {
            Ok(name) => Ok(Some((200, json!({"project": name})))),
            Err(why) => refused(why),
        },
        "bin" => {
            let binned = match comic.fits_bin() {
                Ok(binned) => binned,
                Err(why) => return refused(why),
            };
            if !binned && given.get("forever") != Some(&json!(true)) {
                return Ok(Some((200, json!({"ask": {"forever": true}}))));
            }
            match comic.bin(binned) {
                Ok(undo) => Ok(Some((200, json!({"project": project, "undo": undo, "binned": binned})))),
                Err(why) => refused(why),
            }
        }
        "unbin" => match comics::unbin(root, text("undo")) {
            Ok(name) => Ok(Some((200, json!({"project": name})))),
            Err(why) => refused(why),
        },
        "tidy" => {
            let blank = comic.blank() && library.of_comic(project)?.is_empty();
            Ok(Some((200, json!({"gone": blank && comic.fits_bin().is_ok_and(|binned| comic.bin(binned).is_ok())}))))
        }
        _ => Ok(None),
    }
}

/// What a change of a comic left to be done, with the lock held (`comics::settle`).
fn settle_comics(library: &library::Library, root: &std::path::Path) -> Result<(), comics::Refused> {
    comics::settle(root, &mut |comic, pictures| library.link_pages(comic, pictures).is_ok())
}

/// POST /letter/comic/{arrange, duplicate, delete, restore} {project, order or number}: answers
/// what moved, [[old, new], ...], and the number of the page that came (a copy, one brought back).
/// The library's pictures kept from pages follow their pages: when they cannot at once, before the
/// next change or at the next start. The whole comic: `whole_comic`.
async fn comic_change(State(shared): State<Shared>, axum::extract::Path(what): axum::extract::Path<String>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let project = comics::slug(given.get("project").and_then(Value::as_str).unwrap_or(""));
    let root = shared.config.data.join("letter");
    let done = ask_library(&shared, move |library, _| {
        // One change at a time: two would number the same files.
        static ONE: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _one = ONE.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let refused = |(status, why): comics::Refused| Ok((status, json!({"error": why})));
        // And none while the engine puts a saved page in its place.
        let _held = match comics::held(&root) {
            Ok(held) => held,
            Err(why) => return refused(why),
        };
        if let Err(why) = settle_comics(library, &root) {
            return refused(why);
        }
        if let Some(answer) = whole_comic(library, &root, &what, &project, &given)? {
            let _ = settle_comics(library, &root);
            return Ok(answer);
        }
        let comic = comics::Comic::new(&root, &project).with(library.of_comic(&project)?);
        let number = given.get("number").and_then(Value::as_i64).unwrap_or(0);
        let changed = match what.as_str() {
            "arrange" => {
                let order: Vec<i64> = given.get("order").and_then(Value::as_array).map(|order| order.iter().filter_map(Value::as_i64).collect()).unwrap_or_default();
                comic.arrange(&order).map(|moved| (None, moved))
            }
            "duplicate" => comic.duplicate(number).map(|(copy, moved)| (Some(copy), moved)),
            "delete" => {
                let seen = given.get("seen").and_then(Value::as_str).unwrap_or("");
                comic.still(number, seen).and_then(|()| comic.delete(number)).map(|moved| (None, moved))
            }
            "restore" => comic.restore().map(|(number, moved)| (Some(number), moved)),
            _ => Err((404, "There is no such thing here.")),
        };
        let (number, moved) = match changed {
            Ok(changed) => changed,
            Err(why) => return refused(why),
        };
        let _ = settle_comics(library, &root);
        Ok((200, json!({"number": number, "moved": moved.into_iter().collect::<Vec<_>>()})))
    })
    .await;
    match done {
        Ok((status, answer)) => answered(status, answer),
        Err(response) => response,
    }
}

/// The fonts of this computer by name, as Letter lists them: the add-ons' that are on, then the
/// families fetched from Google's fonts (fontsource.rs).
fn fonts_here(shared: &Shared) -> std::collections::HashMap<String, std::path::PathBuf> {
    let addons = addons::Addons::of(&shared.config.data);
    let mut folders: Vec<std::path::PathBuf> = addons.on().into_iter().map(|id| shared.config.data.join("addons").join(id).join("fonts")).filter(|folder| folder.is_dir()).collect();
    folders.extend(fontsource::folders(&shared.config.data));
    fonts::list_fonts(&shared.config.code, &folders)
}

/// A font Letter draws with, by its name in Letter's list (?name=): its file, kept for a day,
/// not for good, as a font file can be swapped for another of the same name.
async fn letter_font(State(shared): State<Shared>, Query(pairs): Query<Vec<(String, String)>>, request: Request) -> Response {
    let name = card_answers::query_of(pairs).remove("name").unwrap_or_default();
    let found = on_files(move || fonts_here(&shared).remove(&name).filter(|path| path.is_file())).await;
    match found {
        Some(path) => send_file(path, "application/octet-stream", "max-age=86400", request).await,
        None => not_here(),
    }
}

// ------------------------------------------------------------------ a picture edited elsewhere

/// A picture edited elsewhere, taken in as the newest version of its picture (Works._bring_edit):
/// its id, or None when that picture is no longer in the library.
fn bring_edit(library: &library::Library, packs: &cards::Places, draft: &str, from: &str, opened: pictures::Opened) -> Result<Option<String>, library::Trouble> {
    let Some(record) = library.record(draft)? else { return Ok(None) };
    if record.get("kind").map(py::py_str).unwrap_or_else(|| "draft".into()) != "draft" {
        return Ok(None);
    }
    let mut params = making::carried(record.get("params").and_then(Value::as_object).unwrap_or(&serde_json::Map::new()));
    params.insert("fixed".into(), json!("edit"));
    let sheet = importing::text_or_empty(record.get("sheet"));
    // The words of the version it was made from, as they are: an editor leaves none in its file.
    let words = rereading::head_of(&library::picture_file(library.folder(), if library.record(from)?.is_some() { from } else { draft }, false));
    let words = words.and_then(|(texts, _)| texts.parameters).unwrap_or_default();
    let keep = library::Keep { sheet: &sheet, infotext: &words, kind: "final", parent: draft, made_from: from, took: None };
    let made = library::Made { rgb: opened.rgb, alpha: opened.alpha };
    let added = library.add(&made, params, &keep, &|source, name| library.cards.get(packs, source, name))?;
    Ok(Some(importing::text_or_empty(added.get("id"))))
}

type Record = serde_json::Map<String, Value>;

/// (the version, its picture's draft) for a version's id (Works._version).
fn version_and_draft(library: &library::Library, id: &str) -> Result<Option<(Record, Record)>, library::Trouble> {
    let Some(record) = library.record(id)? else { return Ok(None) };
    let kind = record.get("kind").map(py::py_str).unwrap_or_else(|| "draft".into());
    if kind != "draft" && kind != "final" {
        return Ok(None);
    }
    let draft = if kind == "draft" { Some(record.clone()) } else { library.record(&importing::text_or_empty(record.get("parent")))? };
    Ok(draft.map(|draft| (record, draft)))
}

/// Watches the folder of edits from now on, once: every WATCH_EVERY seconds what was saved
/// there and has settled comes back as a version.
fn watch_edits(shared: &Shared) {
    if !shared.edits.begin_watching() {
        return;
    }
    let Ok(runtime) = tokio::runtime::Handle::try_current() else { return };
    let shared = shared.clone();
    runtime.spawn(async move {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs_f64(edits::WATCH_EVERY)).await;
            if !shared.edits.watched() {
                continue;
            }
            let (edits, library, packs) = (shared.edits.clone(), shared.library.clone(), shared.packs());
            let _ = tokio::task::spawn_blocking(move || {
                edits.look(py::seconds_now(), &|draft, from, opened| bring_edit(&library, &packs, draft, from, opened).map_err(drop))
            })
            .await;
        }
    });
}

/// The program as the watched folder sees it (watching.rs). `facts`: what the engine has, asked for
/// before the look; None while there is no engine.
struct WatchWorld {
    shared: Shared,
    facts: Option<Value>,
}

impl watching::World for WatchWorld {
    fn free_to_work(&self) -> bool {
        self.facts.is_some() && self.shared.worker.port().is_some() && !self.shared.line.asked_for()
    }

    fn models(&self) -> Vec<String> {
        self.facts.as_ref().and_then(|facts| facts.get("models")).and_then(Value::as_array).into_iter().flatten().map(py::py_str).collect()
    }

    fn room(&self) -> Option<u64> {
        storage::free_space(&self.shared.config.data)
    }

    fn take(&self, watch: &watching::Watch, name: &str, data: &[u8]) -> Result<String, String> {
        let (library, packs) = (&self.shared.library, self.shared.packs());
        let facts = self.facts.clone().unwrap_or_default();
        let clean = |given: &Value| request::clean_here(given, &facts, &library.cards, &packs);
        let count = clean(&Value::Object(self.shared.settings.saved()))["count"].clone();
        let (words, model) = (watch.text("prompt"), watch.text("model"));
        let from = importing::Given { words: &words, model: &model, watched: true };
        let named = |key: &str, name: &Value| picture_read::here_name(&facts, &self.shared.config.data, key, Some(name));
        match importing::take_in(library, data, name, &watch.sheet(), &clean, &named, count, &|source, name| library.cards.get(&packs, source, name), &from) {
            Ok((200, made)) => Ok(made["picture"]["id"].as_str().unwrap_or_default().to_string()),
            Ok((_, made)) => Err(importing::text_or_empty(made.get("error"))),
            Err(library::Trouble::Database(why)) => Err(why),
            Err(library::Trouble::Busy) => Err(library::BUSY.into()),
            Err(_) => Err("The library is not open yet: the engine opens it when it starts.".into()),
        }
    }

    fn submit(&self, watch: &watching::Watch, picture: &str) -> String {
        let mut request = serde_json::Map::new();
        request.insert(library::WATCHED.into(), json!(true));
        let kind = if watch.text("kind") == "adjust" {
            request.insert("look".into(), json!(watch.text("look")));
            request.insert("stack".into(), watch.work.get("stack").cloned().unwrap_or(Value::Null));
            request.insert("pictures".into(), json!([[picture, picture]]));
            "adjust"
        } else {
            request.insert("ids".into(), json!([picture]));
            request.insert("how".into(), watch.work.get("how").cloned().unwrap_or(Value::Null));
            // In place of a checkpoint that a picture names and that is not here.
            request.insert("model".into(), json!(watch.text("model")));
            "finish"
        };
        importing::text_or_empty(self.shared.line.submit(kind, request, 1).get("id"))
    }

    fn job(&self, id: &str) -> watching::Stands {
        use watching::Stands;
        let Some(job) = self.shared.line.get(id) else { return Stands::Unknown };
        let error = importing::text_or_empty(job.describe().get("error"));
        match job.state.as_str() {
            "done" => Stands::Done,
            "cancelled" => Stands::Cancelled,
            "failed" if job.failed_here.is_some() => Stands::Dropped,
            "failed" => Stands::Failed(error),
            _ => Stands::Going,
        }
    }

    fn notes(&self, id: &str) -> Value {
        self.shared.line.get(id).and_then(|job| job.describe().get("notes").cloned()).unwrap_or(Value::Null)
    }

    fn made_of(&self, picture: &str) -> Result<Option<std::path::PathBuf>, String> {
        let library = &self.shared.library;
        let Some(newest) = library.latest(picture).map_err(|error| format!("{error:?}"))?.filter(|newest| newest != picture) else { return Ok(None) };
        Ok(library.image(&newest, "full").map_err(|error| format!("{error:?}"))?.map(|(path, _)| path))
    }

    fn has(&self, picture: &str) -> bool {
        self.shared.library.image(picture, "full").map_or(true, |found| found.is_some())
    }

    fn taken(&self, folder: &std::path::Path) -> bool {
        not_watched(&self.shared, folder).is_some()
    }
}

/// Looks at the watched folder from now on, while one is watched.
fn watch_folder(shared: &Shared) {
    let Ok(runtime) = tokio::runtime::Handle::try_current() else { return };
    let watching = Arc::downgrade(&shared.watching);
    let shared = shared.clone();
    runtime.spawn(async move {
        let mut pause = watching::LOOK_EVERY;
        loop {
            tokio::time::sleep(std::time::Duration::from_secs_f64(pause)).await;
            // The program itself holds one; the last other one gone, its router is no more.
            if watching.strong_count() < 2 {
                return;
            }
            pause = watching::LOOK_EVERY;
            if !shared.watching.there() {
                continue;
            }
            engine_gone(&shared);
            let facts = if shared.watching.wants_work() { facts_of(&shared).await.ok() } else { None };
            let world = WatchWorld { shared: shared.clone(), facts };
            let _ = tokio::task::spawn_blocking(move || world.shared.watching.look(py::seconds_now(), &world)).await;
            if shared.watching.at_work() {
                pause = 0.25;
            }
        }
    });
}

/// Why no watch may be on a folder: it is not there, it is the data folder or the program's own, or
/// files are saved into it.
fn not_watched(shared: &Shared, folder: &std::path::Path) -> Option<&'static str> {
    let saving = watching::save_folders(&shared.config.data, downloads::downloads_folder());
    watching::refused(folder, &[shared.config.data.clone(), shared.config.code.clone()])
        .or_else(|| watching::refused(folder, &saving).and(Some("NyxDiffusion saves files into this folder, into one inside it or into one around it, and would take them for new pictures. Choose another folder here or for saving (Settings, Storage).")))
}

/// GET /watching: how the watched folder stands, with the progress of the file in the engine's hands.
async fn watching_told(State(shared): State<Shared>) -> Response {
    engine_gone(&shared);
    let id = shared.watching.job();
    if !id.is_empty() {
        if let Some(live) = ask_engine(&shared, axum::http::Method::GET, "/worker/jobs/live", None, std::time::Duration::from_secs(2)).await {
            shared.line.live(live.get("jobs").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]));
        }
    }
    let job = shared.line.get(&id).map(|job| job.describe());
    let engine = shared.worker.port().is_some();
    let mut told = on_files(move || shared.watching.told()).await;
    if let (Some(job), Some(Value::Object(now))) = (job, told.get_mut("now")) {
        for key in ["progress", "stage", "share"] {
            if let Some(said) = job.get(key) {
                now.insert(key.into(), said.clone());
            }
        }
    }
    told.insert("engine".into(), json!(engine));
    answered(200, Value::Object(told))
}

fn folder_given(given: &serde_json::Map<String, Value>) -> std::path::PathBuf {
    std::path::PathBuf::from(py::strip(&importing::text_or_empty(given.get("folder"))).trim_matches('"'))
}

/// POST /watching/look {"folder"}: whether it can be watched, and how many pictures are in it.
async fn watching_look(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let folder = folder_given(&object_of(&body));
    match on_files(move || not_watched(&shared, &folder).map_or_else(|| watching::Watching::count(&folder), Err)).await {
        Ok(count) => answered(200, json!({"pictures": count})),
        Err(why) => answered(400, json!({"error": why})),
    }
}

/// POST /watching/begin {"folder", "how", "prompt", "model"} or {"folder", "look"}, "old": the pictures
/// there already as well. "model": the checkpoint chosen on the page, without it the one used last.
/// The settings are kept as they are now.
async fn watching_begin(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let mut work = serde_json::Map::new();
    if given.contains_key("look") {
        match look_to_put(given.get("look"), &shared.luts) {
            Ok((name, stack)) => {
                work.insert("kind".into(), json!("adjust"));
                work.insert("look".into(), json!(name));
                work.insert("stack".into(), stack);
            }
            Err(why) => return answered(400, json!({"error": why})),
        }
    } else {
        let facts = match facts_of(&shared).await {
            Ok(facts) => facts,
            Err(response) => return response,
        };
        work.insert("kind".into(), json!("finish"));
        work.insert("how".into(), request::clean_finish(given.get("how").unwrap_or(&Value::Null), &facts));
        work.insert("prompt".into(), json!(py::text(given.get("prompt"), request::MAX_TEXT)));
        // For the pictures that name no checkpoint: the one of this moment, not of a later one. The one
        // chosen may never have made a picture: the engine's own `model` is the one that made the last.
        let chosen = importing::text_or_empty(given.get("model"));
        let here = |name: &str| facts.get("models").and_then(Value::as_array).is_some_and(|models| models.iter().any(|one| one.as_str() == Some(name)));
        if !chosen.is_empty() && !here(&chosen) {
            return answered(400, json!({"error": format!("The checkpoint {chosen} is not here any more. Choose another one.")}));
        }
        work.insert("model".into(), json!(if chosen.is_empty() { importing::text_or_empty(facts.get("model")) } else { chosen }));
    }
    let (folder, old) = (folder_given(&given), given.get("old") == Some(&Value::Bool(true)));
    let begun = on_files(move || match not_watched(&shared, &folder) {
        Some(why) => Err(why.to_string()),
        None => shared.watching.begin(&folder, work, old, py::seconds_now()).map(|()| shared.watching.told()),
    })
    .await;
    match begun {
        Ok(told) => answered(200, Value::Object(told)),
        Err(why) => answered(400, json!({"error": why})),
    }
}

enum WatchDo {
    Pause,
    Resume,
    Retry,
    End,
}

async fn watching_do(State(shared): State<Shared>, what: WatchDo) -> Response {
    let told = on_files(move || {
        // Only a job the engine has not begun is taken out; one it has begun ends.
        let drop = |id: &str| shared.line.get(id).is_some_and(|job| job.state == "waiting") && matches!(shared.line.cancel(id), jobs::Cancelled::Here(_));
        match what {
            WatchDo::Pause => shared.watching.pause(&drop),
            WatchDo::Resume => shared.watching.resume(&|folder| not_watched(&shared, folder).is_some()),
            WatchDo::Retry => shared.watching.retry(py::seconds_now()),
            WatchDo::End => shared.watching.end(&drop),
        }
        shared.watching.told()
    })
    .await;
    answered(200, Value::Object(told))
}

/// The data folder's edits folder as os.path.realpath gives it.
fn real_edits_folder(shared: &Shared) -> String {
    let folder = std::fs::canonicalize(&shared.edits.folder)
        .or_else(|_| std::fs::canonicalize(&shared.config.data).map(|data| data.join("edits")))
        .unwrap_or_else(|_| shared.edits.folder.clone());
    folder.to_string_lossy().trim_start_matches(r"\\?\").to_string()
}

/// The editors installed (Works.answer_editors). The server takes requests from this machine
/// only, so the page is always "local".
async fn edits_editors(State(shared): State<Shared>, body: Body) -> Response {
    read_away(body).await;
    let answer = on_files(move || {
        let found = edits::editors();
        let kept = shared.edits.editor();
        let chosen = if found.iter().any(|one| one.get("id") == Some(&json!(kept))) { kept } else { found.first().and_then(|one| one.get("id")).map(py::py_str).unwrap_or_default() };
        let listed: Vec<Value> = found.iter().map(|one| json!({"id": one["id"], "name": one["name"]})).collect();
        json!({"local": true, "editors": listed, "chosen": chosen, "folder": real_edits_folder(&shared)})
    })
    .await;
    answered(200, answer)
}

/// Opens a version in another program: body {"id": the version, "editor": its id}
/// (Works.answer_edit_open).
async fn edits_open(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let edits = shared.edits.clone();
    let answer = ask_library(&shared, move |library, _| {
        let Some((record, draft)) = version_and_draft(library, &importing::text_or_empty(given.get("id")))? else {
            return Ok((404, json!({"error": "That picture is not in the library."})));
        };
        let found = edits::editors();
        let asked = importing::text_or_empty(given.get("editor"));
        let kept = edits.editor();
        let editor = found.iter().find(|one| one.get("id") == Some(&json!(asked))).or_else(|| found.iter().find(|one| one.get("id") == Some(&json!(kept)))).unwrap_or(&found[0]).clone();
        let record_id = importing::text_or_empty(record.get("id"));
        let Some(opened) = library.opened(&record_id)? else { return Ok((404, json!({"error": "That picture's file is gone."}))) };
        let picture = export::joined(&opened.rgb, opened.alpha.as_deref());
        let params = draft.get("params").and_then(Value::as_object).cloned().unwrap_or_default();
        let title = match params.get("imported").filter(|value| library::truthy(Some(value))) {
            Some(imported) => py::py_str(imported),
            None => format!("seed-{}", params.get("seed").map(py::py_str).unwrap_or_default()),
        };
        let draft_id = importing::text_or_empty(draft.get("id"));
        let name = editor.get("name").map(py::py_str).unwrap_or_default();
        let saved = edits.save(&picture, &draft_id, &record_id, &title).and_then(|path| edits.choose(&py::py_str(&editor["id"])).map(|_| path));
        let path = match saved {
            Ok(path) => path,
            Err(error) => return Ok((500, json!({"error": format!("{name} could not be started: {error}")}))),
        };
        if let Err(error) = edits::launch(&editor, &path) {
            return Ok((500, json!({"error": format!("{name} could not be started: {error}")})));
        }
        let file = path.file_name().map(|file| file.to_string_lossy().into_owned()).unwrap_or_default();
        Ok((200, json!({"file": file, "editor": name, "draft": draft_id})))
    })
    .await;
    match answer {
        Ok((status, answer)) => {
            if status == 200 {
                watch_edits(&shared);
            }
            answered(status, answer)
        }
        Err(response) => response,
    }
}

/// How many edits came back so far, and the newest of a picture: query["id"] its draft
/// (Works.answer_edits_state).
async fn edits_state(State(shared): State<Shared>, Query(pairs): Query<Vec<(String, String)>>) -> Response {
    let draft = card_answers::query_of(pairs).remove("id").unwrap_or_default();
    let (changes, newest) = shared.edits.state_of(&draft);
    answered(200, json!({"changes": changes, "newest": newest}))
}

/// A file edited elsewhere, dropped on a picture: taken in as its newest version; query["id"]
/// the version it was made from (Works.answer_edit_take).
async fn edits_take(State(shared): State<Shared>, Query(pairs): Query<Vec<(String, String)>>, body: axum::body::Bytes) -> Response {
    let id = card_answers::query_of(pairs).remove("id").unwrap_or_default();
    let answer = ask_library(&shared, move |library, packs| {
        let Some((record, draft)) = version_and_draft(library, &id)? else {
            return Ok((404, json!({"error": "That picture is not in the library."})));
        };
        if body.is_empty() || body.len() > importing::MAX_IMPORT {
            return Ok((400, json!({"error": "That file is empty or too large."})));
        }
        let Some(opened) = pictures::brought(&body) else { return Ok((400, json!({"error": "That file is not a picture."}))) };
        let draft_id = importing::text_or_empty(draft.get("id"));
        let Some(new_id) = bring_edit(library, &packs, &draft_id, &importing::text_or_empty(record.get("id")), opened)? else {
            return Ok((404, json!({"error": "That picture is not in the library."})));
        };
        Ok((200, json!({"picture": library.record(&new_id)?, "tray": library.tray()?})))
    })
    .await;
    match answer {
        Ok((status, answer)) => answered(status, answer),
        Err(response) => response,
    }
}

/// The pictures of many cards at once (Works.answer_card_pictures_about).
async fn cards_pictures_about(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let answer = on_files(move || card_answers::answer_pictures_about(&shared.library.cards, &shared.card_pictures, &shared.packs(), &given)).await;
    answered(200, answer)
}

/// What a text and cards give together (Works.answer_compose).
async fn cards_compose(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let answer = on_files(move || composing::answer_compose(&shared.library.cards, &shared.packs(), &given)).await;
    answered(200, answer)
}

/// The host's models of a kind with what the files beside them say, NyxDiffusion's notes on
/// them and how often each went into a sheet (Works.answer_models).
async fn models_list(State(shared): State<Shared>, Query(pairs): Query<Vec<(String, String)>>) -> Response {
    let facts = match facts_of(&shared).await {
        Ok(facts) => facts,
        Err(response) => return response,
    };
    let query = card_answers::query_of(pairs);
    let read = |facts: Value| {
        let (shared, query) = (shared.clone(), query.clone());
        on_files(move || {
            let use_of = shared.library.model_use().ok();
            models::answer_models(&shared.model_index, &shared.config.data, &facts, use_of.as_ref(), &query)
        })
    };
    let (mut status, mut answer) = read(facts).await;
    if lora_names::twice(&answer) {
        // A LoRA of a name that is here already, copied in just now: the facts are older than its file.
        shared.host.outdated().await;
        if let Ok(facts) = facts_of(&shared).await {
            (status, answer) = read(facts).await;
        }
    }
    answered(status, answer)
}

/// Whether the files of the models are still those the page has read (shelf.rs).
async fn models_rev(State(shared): State<Shared>) -> Response {
    let facts = match facts_of(&shared).await {
        Ok(facts) => facts,
        Err(response) => return response,
    };
    let rev = on_files(move || shelf::revision(&shared.model_index, &facts)).await;
    answered(200, json!({"rev": rev}))
}

/// The folders models are read from (model_folders.rs).
async fn folders_list(State(shared): State<Shared>) -> Response {
    let facts = match facts_of(&shared).await {
        Ok(facts) => facts,
        Err(response) => return response,
    };
    let (status, answer) = on_files(move || model_folders::answer_list(&shared.config.data, &facts)).await;
    answered(status, answer)
}

async fn folders_do(State(shared): State<Shared>, body: axum::body::Bytes, add: bool) -> Response {
    let facts = match facts_of(&shared).await {
        Ok(facts) => facts,
        Err(response) => return response,
    };
    let (host, given) = (shared.host.clone(), object_of(&body));
    let (status, answer) = on_files(move || {
        if add {
            model_folders::answer_add(&shared.config.data, &shared.folders, &facts, &given)
        } else {
            model_folders::answer_look(&facts, &given)
        }
    })
    .await;
    if add {
        host.forget().await;
    }
    answered(status, answer)
}

async fn models_delete(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let facts = match facts_of(&shared).await {
        Ok(facts) => facts,
        Err(response) => return response,
    };
    let (host, given, free) = (shared.host.clone(), object_of(&body), let_go(&shared));
    let (status, answer) = on_files(move || {
        shared.shelf.answer_delete(&shared.model_index, &facts, &shared.config.root, &shared.config.data, &shared.line, &free, &given)
    })
    .await;
    host.forget().await;
    answered(status, answer)
}

async fn models_restore(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let (host, given) = (shared.host.clone(), object_of(&body));
    let (status, answer) = on_files(move || shared.shelf.answer_restore(&given)).await;
    host.forget().await;
    answered(status, answer)
}

async fn models_reveal(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let facts = match facts_of(&shared).await {
        Ok(facts) => facts,
        Err(response) => return response,
    };
    let given = object_of(&body);
    let Some(path) = on_files(move || shelf::file_of(&shared.model_index, &facts, &given)).await else {
        return answered(404, json!({"error": "There is no such model here."}));
    };
    opened(on_files(move || reveal(&path)).await)
}

/// The booru tags offered while the words are typed (tags.rs, Works.answer_tag_list): the
/// tagger's own list, found from the host's model folders, and the data folder's lists.
async fn tags_list(State(shared): State<Shared>) -> Response {
    let facts = match facts_of(&shared).await {
        Ok(facts) => facts,
        Err(response) => return response,
    };
    let body = on_files(move || shared.tags.answer(&facts, &shared.config.data)).await;
    ([(header::CONTENT_TYPE, "application/json"), (header::CACHE_CONTROL, "no-store")], body).into_response()
}

/// The lists those tags come from, one switched off or on, and one added (tags.rs).
async fn tags_sources(State(shared): State<Shared>) -> Response {
    let facts = match facts_of(&shared).await {
        Ok(facts) => facts,
        Err(response) => return response,
    };
    let (status, answer) = on_files(move || shared.tags.answer_sources(&facts, &shared.config.data)).await;
    answered(status, answer)
}

async fn tags_switch(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let (status, answer) = on_files(move || shared.tags.answer_switch(&shared.config.data, &given)).await;
    answered(status, answer)
}

/// The list whose tags are offered before the others' (tags.rs).
async fn tags_first(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let (status, answer) = on_files(move || shared.tags.answer_first(&shared.config.data, &given)).await;
    answered(status, answer)
}

async fn tags_add(State(shared): State<Shared>, Query(pairs): Query<Vec<(String, String)>>, body: axum::body::Bytes) -> Response {
    let name = card_answers::query_of(pairs).remove("name").unwrap_or_default();
    let (status, answer) = on_files(move || shared.tags.answer_add(&shared.config.data, &name, &body)).await;
    answered(status, answer)
}

/// A theme file taken into the data folder (themes.rs).
async fn theme_import(State(shared): State<Shared>, Query(pairs): Query<Vec<(String, String)>>, body: axum::body::Bytes) -> Response {
    let name = card_answers::query_of(pairs).remove("name").unwrap_or_default();
    let (status, answer) = on_files(move || themes::answer_import(&shared.config.data, &name, &body)).await;
    answered(status, answer)
}

/// A small cut of a font to show its name in (fontsource.rs).
async fn font_sample(State(shared): State<Shared>, Query(pairs): Query<Vec<(String, String)>>) -> Response {
    match fontsource::answer_sample(&shared.config.data, &card_answers::query_of(pairs)).await {
        Ok(font) => ([(header::CONTENT_TYPE, "font/woff2"), (header::CACHE_CONTROL, "private, max-age=604800")], font).into_response(),
        Err((status, answer)) => answered(status, answer),
    }
}

/// The weights and styles a font has (fontsource.rs).
async fn font_cuts(Query(pairs): Query<Vec<(String, String)>>) -> Response {
    let (status, answer) = fontsource::answer_cuts(&card_answers::query_of(pairs)).await;
    answered(status, answer)
}

/// What may be shown of the Civitai key (civitai.rs, Works.answer_civitai_key).
async fn civitai_key(State(shared): State<Shared>) -> Response {
    let answer = on_files(move || civitai::shown(&shared.config.data)).await;
    answered(200, answer)
}

async fn civitai_key_set(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    // Kept only once Civitai has taken it; while it cannot be asked, as it is.
    if civitai::refused_key(&shared.config.data, &given).await {
        return answered(400, json!({"error": "Civitai did not accept this key. Copy all of it, or make a new one."}));
    }
    let (status, answer) = on_files(move || civitai::answer_key_set(&shared.config.data, &given)).await;
    answered(status, answer)
}

/// Civitai's models by the page's filters, or the one a pasted link names.
async fn civitai_search(State(shared): State<Shared>, Query(pairs): Query<Vec<(String, String)>>) -> Response {
    let (status, answer) = civitai::answer_search(&shared.config.data, &card_answers::query_of(pairs)).await;
    answered(status, answer)
}

/// What Civitai's own filters offer, and whose the key is.
async fn civitai_enums(State(shared): State<Shared>) -> Response {
    let (status, answer) = civitai::answer_enums(&shared.config.data).await;
    answered(status, answer)
}

async fn civitai_account(State(shared): State<Shared>) -> Response {
    let (status, answer) = civitai::answer_account(&shared.config.data).await;
    answered(status, answer)
}

async fn hf_filters(State(shared): State<Shared>) -> Response {
    let (status, answer) = hf::answer_filters(&shared.config.data).await;
    answered(status, answer)
}

async fn hf_account(State(shared): State<Shared>) -> Response {
    let (status, answer) = hf::answer_account(&shared.config.data).await;
    answered(status, answer)
}

/// What Civitai knows of up to 20 models of a kind put beside them where it is missing.
async fn civitai_fill(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let facts = match facts_of(&shared).await {
        Ok(facts) => facts,
        Err(response) => return response,
    };
    let given = object_of(&body);
    let kind = match civitai::installed_kind(&given) {
        Ok(kind) => kind,
        Err((status, answer)) => return answered(status, answer),
    };
    let wanted: Vec<String> = given.get("files").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).take(20).map(str::to_string).collect();
    let (index, hashes) = (shared.model_index.clone(), shared.hashes.clone());
    // "reading": those whose sha256 is still being worked out, for a later try.
    let (models, reading) = on_files(move || {
        let mut reading = 0;
        let models: Vec<_> = models::shown_at(&index, &facts, &kind, "")
            .into_iter()
            .filter(|(entry, _)| entry["file"].as_str().is_some_and(|file| wanted.iter().any(|one| one == file)))
            .filter_map(|(entry, path)| {
                let sha = entry["sha256"].as_str().filter(|sha| !sha.is_empty()).map(str::to_string).or_else(|| hashes.sha_of(&path));
                reading += i32::from(sha.is_none());
                Some((entry["file"].as_str()?.to_string(), path, sha?))
            })
            .collect();
        (models, reading)
    })
    .await;
    let (status, mut answer) = civitai::answer_fill(&shared.config.data, &models).await;
    if status == 200 {
        answer["reading"] = json!(reading);
    }
    answered(status, answer)
}

async fn civitai_model(State(shared): State<Shared>, Query(pairs): Query<Vec<(String, String)>>) -> Response {
    let (status, mut answer) = civitai::answer_model(&shared.config.data, &card_answers::query_of(pairs)).await;
    if let Ok(facts) = facts_of(&shared).await {
        answer = on_files(move || {
            civitai::mark_here(&mut answer, &facts);
            answer
        }).await;
    }
    answered(status, answer)
}

/// The installed models of a kind that Civitai knows by their sha256 (sent only when the page
/// asks), from the folders the engine's host facts give. A model with no sha256 in its sidecar
/// gets the one worked out in the background (hashes.rs); "reading" says how many of the kind's
/// files are still being read, when any are.
async fn civitai_installed(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let facts = match facts_of(&shared).await {
        Ok(facts) => facts,
        Err(response) => return response,
    };
    let kind = match civitai::installed_kind(&object_of(&body)) {
        Ok(kind) => kind,
        Err((status, answer)) => return answered(status, answer),
    };
    let (index, listed, hashes) = (shared.model_index.clone(), kind.clone(), shared.hashes.clone());
    let (entries, reading) = on_files(move || {
        let mut reading = 0;
        let entries: Vec<Value> = models::shown_at(&index, &facts, &listed, "")
            .into_iter()
            .map(|(mut entry, path)| {
                if entry.get("sha256").and_then(Value::as_str).is_some_and(str::is_empty) {
                    match hashes.sha_of(&path) {
                        Some(sha) => entry["sha256"] = json!(sha),
                        None => reading += 1,
                    }
                }
                entry
            })
            .collect();
        (entries, reading)
    })
    .await;
    let (status, mut answer) = civitai::answer_installed(&shared.config.data, &kind, &entries).await;
    if status == 200 {
        // Whether the old file of an update can be had back once the new one is here.
        answer["bin"] = json!(recycle::there());
        if reading > 0 {
            answer["reading"] = json!(reading);
        }
    }
    answered(status, answer)
}

async fn hf_key(State(shared): State<Shared>) -> Response {
    let answer = on_files(move || hf::shown(&shared.config.data)).await;
    answered(200, answer)
}

async fn hf_key_set(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    if hf::refused_key(&shared.config.data, &given).await {
        return answered(400, json!({"error": "Hugging Face did not accept this token. Copy all of it, or make a new one."}));
    }
    let (status, answer) = on_files(move || hf::answer_key_set(&shared.config.data, &given)).await;
    answered(status, answer)
}

/// Which of the kept keys cannot be read here (vault.rs): the page asks for them after its start.
async fn keys_lost(State(shared): State<Shared>) -> Response {
    let lost = on_files(move || {
        let data = &shared.config.data;
        [("civitai", civitai::shown(data)), ("huggingface", hf::shown(data)), ("proxy", proxy::shown())]
            .into_iter()
            // With a key in the environment nothing is wanting, nor while one's own proxy is not in use.
            .filter(|(_, shown)| shown["lost"] == true && shown["set"] != true && (shown["address"].as_str().unwrap_or("").is_empty() || shown["mode"] == "own"))
            .map(|(name, _)| name)
            .collect::<Vec<_>>()
    })
    .await;
    answered(200, json!({"lost": lost}))
}

/// The proxy the sites are asked through (proxy.rs).
async fn proxy_shown() -> Response {
    answered(200, on_files(proxy::shown).await)
}

async fn proxy_set(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let (status, answer) = on_files(move || proxy::answer_set(&shared.config.data, &given)).await;
    answered(status, answer)
}

/// Whether a site answers the way it is asked now: Hugging Face, with no token.
async fn proxy_check() -> Response {
    answered(200, match hf::reachable().await {
        Ok(()) => json!({"ok": true}),
        Err(why) => json!({"ok": false, "error": why.said()}),
    })
}

/// The refresh of Danbooru's tags into the data folder's tags (danbooru.rs). Needs no engine.
async fn tags_refresh(State(shared): State<Shared>) -> Response {
    let answer = on_files(move || shared.refresh.answer(&shared.config.data)).await;
    answered(200, answer)
}

async fn tags_refresh_start(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let (status, answer) = shared.refresh.start(&shared.config.data, &object_of(&body));
    answered(status, answer)
}

async fn tags_refresh_cancel(State(shared): State<Shared>, body: Body) -> Response {
    read_away(body).await;
    answered(200, serde_json::json!({"cancelled": shared.refresh.cancel()}))
}

/// Google's fonts on Fontsource to choose from, and a family fetched into the data folder's
/// fonts (fontsource.rs). Need no engine.
async fn fonts_catalog(State(shared): State<Shared>, Query(pairs): Query<Vec<(String, String)>>) -> Response {
    let (status, answer) = fontsource::answer_catalog(&shared.config.data, &card_answers::query_of(pairs)).await;
    answered(status, answer)
}

async fn fonts_download(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let (status, answer) = fontsource::answer_download(&shared.downloads, &shared.config.data, &object_of(&body)).await;
    answered(status, answer)
}

/// A picture of the Catalog's sites, the way the program goes to the web (catalog_pictures.rs).
async fn outside_picture(Query(pairs): Query<Vec<(String, String)>>) -> Response {
    use catalog_pictures::Picture;
    match catalog_pictures::answer(card_answers::query_of(pairs).get("url").map_or("", String::as_str)).await {
        // Asked again each time: another proxy may be chosen meanwhile. The site is not told of this
        // page, by a clip neither: a <video> has no say in it of its own.
        Ok(Picture::There(url)) => (StatusCode::FOUND, [(header::LOCATION, url), (header::CACHE_CONTROL, "no-store".into()), (header::REFERRER_POLICY, "no-referrer".into())]).into_response(),
        Ok(Picture::Here(bytes, kind)) => ([(header::CONTENT_TYPE, kind), (header::CACHE_CONTROL, "private, max-age=86400"), (header::X_CONTENT_TYPE_OPTIONS, "nosniff")], bytes).into_response(),
        Err((status, answer)) => answered(status, answer),
    }
}

/// Openly licensed pictures found on Openverse, one kept as a reference card (openverse.rs).
async fn openverse_search(Query(pairs): Query<Vec<(String, String)>>) -> Response {
    let (status, answer) = openverse::answer_search(&card_answers::query_of(pairs)).await;
    answered(status, answer)
}

async fn openverse_thumb(Query(pairs): Query<Vec<(String, String)>>) -> Response {
    match openverse::answer_thumb(&card_answers::query_of(pairs)).await {
        // A thumbnail does not change: the page keeps it for a day.
        Ok((bytes, kind)) => ([(header::CONTENT_TYPE, kind), (header::CACHE_CONTROL, "private, max-age=86400")], bytes).into_response(),
        Err((status, answer)) => answered(status, answer),
    }
}

async fn openverse_take(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let (status, answer) = openverse::answer_take(&shared.config.data, &object_of(&body)).await;
    answered(status, answer)
}

/// Poly Haven's HDRIs to choose from, one fetched into the data folder's hdri, those fetched and
/// their files for the 3D viewer (polyhaven.rs). Need no engine.
async fn hdri_catalog(State(shared): State<Shared>, Query(pairs): Query<Vec<(String, String)>>) -> Response {
    let (status, answer) = polyhaven::answer_catalog(&shared.config.data, &card_answers::query_of(pairs)).await;
    answered(status, answer)
}

async fn hdri_download(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let (status, answer) = polyhaven::answer_download(&shared.downloads, &shared.config.data, &object_of(&body)).await;
    answered(status, answer)
}

async fn hdri_list(State(shared): State<Shared>) -> Response {
    let answer = on_files(move || polyhaven::answer_list(&shared.config.data)).await;
    answered(200, answer)
}

async fn hdri_file(State(shared): State<Shared>, Query(pairs): Query<Vec<(String, String)>>, request: Request) -> Response {
    let name = card_answers::query_of(pairs).remove("name").unwrap_or_default();
    let data = shared.config.data.clone();
    match on_files(move || polyhaven::file_of(&data, &name)).await {
        Some(path) => send_file(path, "application/octet-stream", "max-age=86400", request).await,
        None => not_here(),
    }
}

/// Hugging Face's models by the page's words and filter (hf.rs).
async fn hf_search(State(shared): State<Shared>, Query(pairs): Query<Vec<(String, String)>>) -> Response {
    let (status, answer) = hf::answer_search(&shared.config.data, &card_answers::query_of(pairs)).await;
    answered(status, answer)
}

async fn hf_model(State(shared): State<Shared>, Query(pairs): Query<Vec<(String, String)>>) -> Response {
    let facts = facts_of(&shared).await.ok();
    let (status, answer) = hf::answer_model(&shared.config.data, facts.as_ref(), &card_answers::query_of(pairs)).await;
    answered(status, answer)
}

/// A file of a Hugging Face repository into the host's folder of the kind asked for, through the
/// download line Civitai's files go through.
async fn hf_download(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let facts = match facts_of(&shared).await {
        Ok(facts) => facts,
        Err(response) => return response,
    };
    let (status, answer) = hf::answer_download(&shared.downloads, &shared.config.data, &facts, &object_of(&body)).await;
    answered(status, answer)
}

/// Settings, Storage (storage.rs). While the engine is away its folders are not known, and the
/// rest is told without them.
async fn storage_list(State(shared): State<Shared>) -> Response {
    let facts = facts_of(&shared).await.ok();
    let (root, data) = (shared.config.root.clone(), shared.config.data.clone());
    match ask_library(&shared, move |library, _| storage::answer(library, &root, &data, facts.as_ref())).await {
        Ok(answer) => answered(200, answer),
        Err(response) => response,
    }
}

async fn storage_room(State(shared): State<Shared>) -> Response {
    let data = shared.config.data.clone();
    match ask_library(&shared, move |library, _| storage::answer_room(library, &data)).await {
        Ok(answer) => answered(200, answer),
        Err(response) => response,
    }
}

async fn storage_room_seen(State(shared): State<Shared>) -> Response {
    let (status, answer) = on_files(move || storage::answer_room_seen(&shared.config.data)).await;
    answered(status, answer)
}

async fn storage_keep(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let (status, answer) = on_files(move || storage::answer_keep(&shared.config.data, &given)).await;
    answered(status, answer)
}

/// The batch pinned in Results (Library::answer_pin).
async fn library_pin(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    match ask_library(&shared, move |library, _| library.answer_pin(&given)).await {
        Ok((status, answer)) => answered(status, answer),
        Err(response) => response,
    }
}

/// One part of the storage deleted; the page asked the user first. Not while a job may be using it.
async fn storage_delete(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    if shared.line.busy() {
        return answered(409, json!({"error": "Wait until the work in progress ends."}));
    }
    let facts = facts_of(&shared).await.ok();
    let (data, given) = (shared.config.data.clone(), object_of(&body));
    let watching = shared.watching.clone();
    let deleted = ask_library(&shared, move |library, _| {
        let before = library.of_medium("picture")?;
        let answer = storage::answer_delete(library, &data, facts.as_ref(), &given)?;
        // As with one picture deleted: a file of the watched folder that waits with its copy is let be.
        let left: std::collections::HashSet<String> = library.of_medium("picture")?.into_iter().collect();
        watching.let_be(&before.into_iter().filter(|id| !left.contains(id)).collect::<Vec<_>>());
        Ok(answer)
    });
    match deleted.await {
        Ok((status, answer)) => answered(status, answer),
        Err(response) => response,
    }
}

/// What can be made again, cleared together; not while a job may be using it.
async fn storage_clear(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    if shared.line.busy() {
        return answered(409, json!({"error": "Wait until the work in progress ends."}));
    }
    let facts = facts_of(&shared).await.ok();
    let (data, given) = (shared.config.data.clone(), object_of(&body));
    match ask_library(&shared, move |library, _| storage::answer_clear(library, &data, facts.as_ref(), &given)).await {
        Ok((status, answer)) => answered(status, answer),
        Err(response) => response,
    }
}

async fn storage_open(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let facts = facts_of(&shared).await.ok();
    let id = civitai::text_or(object_of(&body).get("id"));
    let Some(folder) = storage::folder_of(&shared.config.data, facts.as_ref(), &id) else {
        return answered(404, json!({"error": "No such folder."}));
    };
    opened(on_files(move || std::fs::create_dir_all(&folder).and_then(|()| open_folder(&folder))).await)
}

/// The WebUIs on this machine, to bring styles and models over from (transfer.rs).
async fn transfer_found(State(shared): State<Shared>) -> Response {
    answered(200, on_files(move || transfer::answer_found(&shared.config.data)).await)
}

async fn transfer_files(State(shared): State<Shared>, body: axum::body::Bytes, take: bool) -> Response {
    let facts = match facts_of(&shared).await {
        Ok(facts) => facts,
        Err(response) => return response,
    };
    let given = object_of(&body);
    let host = shared.host.clone();
    let (status, answer) = on_files(move || {
        let (cards, places) = (&shared.library.cards, shared.packs());
        if take {
            let locks = transfer::Locks { presets: &shared.presets, favourites: &shared.favourites, folders: &shared.folders };
            transfer::answer_take(cards, &places, &locks, &facts, &given)
        } else {
            transfer::answer_look(cards, &places, &facts, &given)
        }
    })
    .await;
    if take {
        host.forget().await; // the folders of models connected now
    }
    answered(status, answer)
}

async fn transfer_disconnect(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let host = shared.host.clone();
    let (status, answer) = on_files(move || transfer::answer_disconnect(&shared.config.data, &shared.folders, &given)).await;
    host.forget().await;
    answered(status, answer)
}

/// The optional tools' models: what is here, one set fetched, its folder opened (kits.rs).
async fn kits_list(State(shared): State<Shared>) -> Response {
    let facts = match facts_of(&shared).await {
        Ok(facts) => facts,
        Err(response) => return response,
    };
    answered(200, on_files(move || kits::answer_list(&facts, &kits::Places::new(&shared.config.root, &shared.config.data, &facts))).await)
}

async fn kits_install(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let facts = match facts_of(&shared).await {
        Ok(facts) => facts,
        Err(response) => return response,
    };
    let body = object_of(&body);
    if let Some((status, answer)) = kits::locked(&shared.downloads, &facts, &body).await {
        return answered(status, answer);
    }
    let (status, answer) = kits::answer_install(&shared.downloads, &facts, &body);
    answered(status, answer)
}

/// What is done with the files of one set: compared, deleted (kits.rs).
async fn kits_files(State(shared): State<Shared>, body: axum::body::Bytes, answer: impl FnOnce(&Value, &serde_json::Map<String, Value>) -> (u16, Value) + Send + 'static) -> Response {
    let facts = match facts_of(&shared).await {
        Ok(facts) => facts,
        Err(response) => return response,
    };
    let given = object_of(&body);
    let (status, answer) = on_files(move || answer(&facts, &given)).await;
    answered(status, answer)
}

/// What the sets asked for come to: the download line, the folders of the host, the request.
type OnSets = fn(&downloads::Downloads, &Value, &serde_json::Map<String, Value>) -> (u16, Value);

/// Several sets counted, stopped, given up, against what is on its way (kits.rs).
async fn kits_line(state: State<Shared>, body: axum::body::Bytes, answer: OnSets) -> Response {
    let line = state.0.downloads.clone();
    kits_files(state, body, move |facts, given| answer(&line, facts, given)).await
}

async fn kits_folder(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let facts = match facts_of(&shared).await {
        Ok(facts) => facts,
        Err(response) => return response,
    };
    let given = object_of(&body);
    match on_files(move || kits::folder_of(&facts, &given).map(|made| made.and_then(|folder| open_folder(&folder)))).await {
        Ok(done) => opened(done),
        Err((status, answer)) => answered(status, answer),
    }
}

/// A download from Civitai into the host's folder for the version's kind (downloads.rs).
async fn civitai_download(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let Some(version) = civitai::decimal(&civitai::text_or(given.get("version"))) else {
        return answered(400, json!({"error": "Which version? Give its id."}));
    };
    let file = civitai::decimal(&civitai::text_or(given.get("file")));
    let folder = civitai::text_or(given.get("folder"));
    // A recipe's file: the version's file of this sha256, never another in its place.
    let sha = given.get("sha256").and_then(Value::as_str).map(str::to_string);
    let facts = match facts_of(&shared).await {
        Ok(facts) => facts,
        Err(response) => return response,
    };
    // {"replace": {"kind", "file"}}: the model here that it takes the place of.
    let mut replaces = None;
    if let Some(old) = given.get("replace").and_then(Value::as_object) {
        let (kind, name) = (civitai::text_or(old.get("kind")), civitai::text_or(old.get("file")));
        let (index, facts, wanted, listed) = (shared.model_index.clone(), facts.clone(), name.clone(), kind.clone());
        let found = on_files(move || models::shown_at(&index, &facts, &listed, "").into_iter().find(|(entry, _)| entry["file"] == json!(wanted))).await;
        let Some((_, path)) = found.filter(|_| models::KINDS.contains(&kind.as_str())) else {
            return answered(404, json!({"error": "There is no such model here."}));
        };
        let (index, data) = (shared.model_index.clone(), shared.config.data.clone());
        replaces = Some(downloads::Replaces {
            path,
            said: json!({"kind": kind, "file": name}),
            after: Arc::new(move |target, sha| {
                let to = match (name.rsplit_once('/'), target.file_name()) {
                    (Some((folder, _)), Some(file)) => format!("{folder}/{}", file.to_string_lossy()),
                    (None, Some(file)) => file.to_string_lossy().into_owned(),
                    _ => return,
                };
                let _ = models::move_note(&index, &data, &kind, &name, &to, sha);
            }),
        });
    }
    let (status, answer) = match shared.downloads.add(&facts, &version, file.as_deref(), &folder, replaces, sha.as_deref()).await {
        Ok(job) => (200, job),
        Err(trouble) => trouble.answer(),
    };
    answered(status, answer)
}

fn halted(halt: posts::Halt) -> Response {
    match halt {
        posts::Halt::Said(said) => {
            let (status, answer) = said.answer();
            answered(status, answer)
        }
        posts::Halt::Library(why) => trouble(why),
    }
}

/// What a draft on Civitai would be: sends nothing.
async fn civitai_post_preview(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let asked = posts::clean(&object_of(&body));
    let library = shared.library.clone();
    match on_files(move || posts::draft(&library, &asked)).await {
        Ok((shown, _)) => answered(200, shown),
        Err(halt) => halted(halt),
    }
}

/// Make the draft that was shown: the same request with its token. Only ever a draft.
async fn civitai_post(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let token = given.get("token").filter(|token| civitai::truthy(Some(token))).map(py::py_str).unwrap_or_default();
    let asked = posts::clean(&given);
    let (library, data) = (shared.library.clone(), shared.config.data.clone());
    let (asked, drafted, key) = on_files(move || {
        let drafted = posts::draft(&library, &asked);
        (asked, drafted, civitai::key_of(&data))
    })
    .await;
    let (shown, sent) = match drafted {
        Ok(drafted) => drafted,
        Err(halt) => return halted(halt),
    };
    let (status, answer) = match posts::send(asked, shown, sent, &token, key).await {
        Ok(made) => (200, made),
        Err(trouble) => trouble.answer(),
    };
    answered(status, answer)
}

async fn civitai_downloads(State(shared): State<Shared>) -> Response {
    answered(200, json!({"jobs": shared.downloads.list(), "wanted": kits::wanted(&shared.config.data)}))
}

async fn civitai_cancel(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let id = civitai::text_or(object_of(&body).get("id"));
    answered(200, json!({"cancelled": shared.downloads.cancel(&id)}))
}

/// A model's preview picture, kept for an hour: it can be swapped for a new one under the same
/// name (Works.model_picture).
async fn models_picture(
    State(shared): State<Shared>,
    axum::extract::Path(kind): axum::extract::Path<String>,
    Query(pairs): Query<Vec<(String, String)>>,
    request: Request,
) -> Response {
    let facts = match facts_of(&shared).await {
        Ok(facts) => facts,
        Err(response) => return response,
    };
    let file = card_answers::query_of(pairs).remove("file").unwrap_or_default();
    let found = on_files(move || shared.model_index.picture(&kind, &models::folders_of(&facts, &kind), &file)).await;
    match found {
        Some(path) => {
            let kind = models::picture_type(&path);
            send_file(path, kind, "max-age=3600", request).await
        }
        None => not_here(),
    }
}

/// A picture kept as a model's preview: the body is its file, `file` the model's.
async fn models_preview(
    State(shared): State<Shared>,
    axum::extract::Path(kind): axum::extract::Path<String>,
    Query(pairs): Query<Vec<(String, String)>>,
    body: axum::body::Bytes,
) -> Response {
    let facts = match facts_of(&shared).await {
        Ok(facts) => facts,
        Err(response) => return response,
    };
    let file = card_answers::query_of(pairs).remove("file").unwrap_or_default();
    let (status, answer) = on_files(move || {
        if body.len() > references::MAX_BYTES {
            return (400, json!({"error": "That file is too large."}));
        }
        let Some(opened) = pictures::brought(&body) else { return (400, json!({"error": "That file is not a picture."})) };
        shared.model_index.set_picture(&kind, &models::folders_of(&facts, &kind), &file, &opened.rgb)
    })
    .await;
    answered(status, answer)
}

/// NyxDiffusion's own note on a model changed (Works.answer_model_note).
async fn models_note(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let facts = match facts_of(&shared).await {
        Ok(facts) => facts,
        Err(response) => return response,
    };
    let given = object_of(&body);
    let (status, answer) = on_files(move || models::answer_note(&shared.model_index, &shared.config.data, &facts, &given)).await;
    answered(status, answer)
}

/// Whether a request carries this run's worker key: only the engine may use the worker routes.
fn from_the_engine(shared: &Shared, headers: &axum::http::HeaderMap) -> bool {
    let key = &shared.config.worker_key;
    key.is_empty() || headers.get(WORKER_KEY).and_then(|value| value.to_str().ok()).is_some_and(|given| given.len() == key.len() && given.bytes().zip(key.bytes()).fold(0, |acc, (a, b)| acc | (a ^ b)) == 0)
}

fn not_the_engine() -> Response {
    error(StatusCode::FORBIDDEN, "Only NyxDiffusion's engine may use this.")
}

/// The engine session a worker request comes from (`x-nyxd-engine`).
fn engine_session(headers: &axum::http::HeaderMap) -> String {
    headers.get("x-nyxd-engine").and_then(|value| value.to_str().ok()).unwrap_or("").chars().take(64).collect()
}

/// What an engine's question for work says of itself (`x-nyxd-ask`, `x-nyxd-held`).
fn asking(headers: &axum::http::HeaderMap) -> jobs::Asking {
    let text = |name: &str| headers.get(name).and_then(|value| value.to_str().ok());
    let number = text("x-nyxd-ask").and_then(|number| number.parse().ok()).unwrap_or(0);
    let held = text("x-nyxd-held").map(|ids| ids.split(',').filter(|id| !id.is_empty()).map(str::to_string).collect());
    jobs::Asking { number, held }
}

/// The engine's port as it is now, for the line: when it has just gone (the app cleared it, the
/// engine stopped or failed), the jobs the engine held fail.
fn engine_gone(shared: &Shared) {
    shared.line.port_there(shared.worker.port().is_some());
}

/// A question to the engine, with the worker key; None when it does not answer in `wait`.
async fn ask_engine(shared: &Shared, method: axum::http::Method, path: &str, body: Option<Value>, wait: std::time::Duration) -> Option<Value> {
    use http_body_util::BodyExt;
    let port = shared.worker.port()?;
    let mut request = Request::builder().method(method).uri(format!("http://127.0.0.1:{port}{PREFIX}{path}")).header(header::HOST, format!("127.0.0.1:{port}"));
    if !shared.config.worker_key.is_empty() {
        request = request.header(WORKER_KEY, &shared.config.worker_key);
    }
    let body = match body {
        Some(body) => {
            request = request.header(header::CONTENT_TYPE, "application/json");
            Body::from(body.to_string())
        }
        None => Body::empty(),
    };
    let answer = tokio::time::timeout(wait, shared.client.request(request.body(body).ok()?)).await.ok()?.ok()?;
    if !answer.status().is_success() {
        return None;
    }
    let bytes = tokio::time::timeout(wait, answer.into_body().collect()).await.ok()?.ok()?.to_bytes();
    serde_json::from_slice::<Value>(&bytes).ok()
}

/// What has the engine and the reading of hashes let go of model files before they are deleted (held.rs).
fn let_go(shared: &Shared) -> held::LetGo {
    let shared = shared.clone();
    Arc::new(move |paths| {
        shared.hashes.let_go(paths);
        let asked = json!({"paths": paths.iter().map(|path| path.to_string_lossy()).collect::<Vec<_>>()});
        // The engine waits a few seconds for the end of a pass, and its memory takes a moment to empty.
        let asking = ask_engine(&shared, axum::http::Method::POST, "/worker/models/let-go", Some(asked), std::time::Duration::from_secs(30));
        let told = tokio::runtime::Handle::current().block_on(asking);
        let engine = told.as_ref().and_then(|told| told["process"].as_u64()).and_then(|process| u32::try_from(process).ok());
        engine.into_iter().chain([std::process::id()]).collect()
    })
}

/// What a model file that came is, for the downloads (downloads::Told): nothing where the engine does not say.
async fn tell_model(shared: &Shared, path: std::path::PathBuf, kind: String) -> downloads::Told {
    let asked = json!({"path": path.to_string_lossy(), "kind": kind});
    let Some(told) = ask_engine(shared, axum::http::Method::POST, "/worker/models/what", Some(asked), std::time::Duration::from_secs(20)).await else {
        return downloads::Told::default();
    };
    let unfit = if told["runs"] == json!(false) { told["called"].as_str().unwrap_or_default().to_string() } else { String::new() };
    let belongs = match told["kind"].as_str() {
        Some(other) if !other.is_empty() && other != kind => {
            let facts = facts_of(shared).await;
            facts.ok().and_then(|facts| models::download_folder(&facts, &shared.config.data, other)).map(|folder| (other.to_string(), folder))
        }
        _ => None,
    };
    downloads::Told { belongs, unfit }
}

/// GET /jobs (Works.answer_jobs): every remembered job, oldest first, those in the engine's
/// hands as it says now, and the checkpoint it has loaded (a job may have changed it).
async fn jobs_list(State(shared): State<Shared>) -> Response {
    engine_gone(&shared);
    if let Some(live) = ask_engine(&shared, axum::http::Method::GET, "/worker/jobs/live", None, std::time::Duration::from_secs(2)).await {
        shared.line.live(live.get("jobs").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]));
        if let Some(model) = live.get("model") {
            *shared.line.model.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(model.clone());
        }
    }
    let model = shared.line.model.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).clone().unwrap_or(json!(""));
    answered(200, json!({"jobs": shared.line.state(), "model": model}))
}

/// POST /jobs/cancel (Works.answer_cancel): a waiting job is dropped; one the engine holds is
/// told to stop, a running one interrupted. {waiting: [ids]}: those of them that still wait are
/// dropped, and nothing that has begun is touched.
async fn jobs_cancel(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    if let Some(ids) = given.get("waiting").and_then(Value::as_array) {
        let ids: Vec<String> = ids.iter().filter_map(Value::as_str).map(str::to_string).collect();
        return answered(200, json!({"jobs": shared.line.drop_waiting(&ids)}));
    }
    let id = given.get("job").filter(|value| library::truthy(Some(value))).map(py::py_str).unwrap_or_default();
    engine_gone(&shared);
    match shared.line.cancel(&id) {
        jobs::Cancelled::Unknown => answered(404, json!({"error": "There is no such job."})),
        jobs::Cancelled::Here(job) => answered(200, json!({"job": job})),
        jobs::Cancelled::Tell { describe, interrupt } => {
            let told = ask_engine(&shared, axum::http::Method::POST, "/worker/jobs/stop", Some(json!({"job": id, "interrupt": interrupt})), std::time::Duration::from_secs(5)).await;
            let job = told.and_then(|told| told.get("job").filter(|job| job.is_object()).cloned()).unwrap_or(describe);
            answered(200, json!({"job": job}))
        }
    }
}

/// GET /worker/jobs: the line as the engine's own Queue.state() and busy() gave it.
async fn worker_jobs(State(shared): State<Shared>, headers: axum::http::HeaderMap) -> Response {
    if !from_the_engine(&shared, &headers) {
        return not_the_engine();
    }
    answered(200, json!({"jobs": shared.line.state(), "busy": shared.line.busy()}))
}

/// POST /worker/jobs {kind, request, total}: a job asked for (Queue.submit).
async fn worker_submit(State(shared): State<Shared>, headers: axum::http::HeaderMap, body: axum::body::Bytes) -> Response {
    if !from_the_engine(&shared, &headers) {
        return not_the_engine();
    }
    let given = object_of(&body);
    let (Some(kind), Some(Value::Object(request))) = (given.get("kind").and_then(Value::as_str), given.get("request")) else {
        return error(StatusCode::BAD_REQUEST, "A job has a kind and a request.");
    };
    let total = given.get("total").and_then(Value::as_f64).unwrap_or(0.0) as i64;
    let mut request = request.clone();
    if matches!(kind, "sheet" | "like" | "matrix") {
        // What each picture draws (cards, variants, wildcard lists) is drawn here: the engine
        // makes the cells it is given (wildcards.rs).
        let (kind_owned, data) = (kind.to_string(), shared.config.data.clone());
        let drawn = ask_library(&shared, move |library, packs| {
            let by_category = || library.cards.by_category(&packs);
            let lists = || wildcard_lists(&data);
            let sources = wildcards::Sources { by_category: &by_category, lists: &lists };
            wildcards::expand_job(&kind_owned, &mut request, total, &sources);
            Ok(request)
        })
        .await;
        match drawn {
            Ok(made) => request = made,
            Err(response) => return response,
        }
    }
    if matches!(kind, "repaint" | "extend") {
        // What goes on the picture before its pass is made here (fix_prep.rs); the engine runs
        // the pass. A picture shown half-way is made whole by the engine first: left to it.
        let source = request.get("source").and_then(Value::as_str).unwrap_or_default().to_string();
        let file = ask_library(&shared, move |library, _| library.image(&source, "full")).await;
        if let Ok(Some((path, true))) = file {
            let (kind_owned, given) = (kind.to_string(), request.clone());
            let prepared = on_files(move || {
                let opened = pictures::open(&std::fs::read(path).ok()?)?;
                if kind_owned == "repaint" {
                    fix_prep::repaint(&given, opened.rgb.width, opened.rgb.height)
                } else {
                    fix_prep::extend(&given, &opened.rgb)
                }
            })
            .await;
            if let Some(prepared) = prepared {
                request.insert("prepared".into(), prepared);
            }
        }
    }
    answered(200, json!({"job": shared.line.submit(kind, request, total)}))
}

/// The wildcard lists: <data>/wildcards and its folders, then the add-ons' (named by the file
/// alone), as `Works.wildcard_lists` reads them.
fn wildcard_lists(data: &std::path::Path) -> wildcards::Lists {
    let extra: Vec<(std::path::PathBuf, String)> = addons::Addons::of(data)
        .files("wildcards", ".txt")
        .into_iter()
        .map(|file| {
            let name = file.path.file_name().and_then(|name| name.to_str()).unwrap_or_default().to_string();
            let stem = py::splitext(&name).0.to_string();
            (file.path, stem)
        })
        .collect();
    wildcards::read_lists(Some(&data.join("wildcards")), &extra)
}

/// GET /worker/jobs/next: the oldest waiting job, now running, or none after a while.
async fn worker_next(State(shared): State<Shared>, headers: axum::http::HeaderMap) -> Response {
    if !from_the_engine(&shared, &headers) {
        return not_the_engine();
    }
    // An engine starts by asking for work: a session other than the last one asking means that
    // engine stopped, and the jobs it held fail. (A late word from it changes nothing.)
    engine_gone(&shared);
    shared.line.seen(&engine_session(&headers));
    answered(200, json!({"job": shared.line.next(jobs::NEXT_WAIT, &asking(&headers)).await}))
}

/// POST /worker/jobs/{id}/yield: the job asked meanwhile that goes first, or none.
async fn worker_yield(State(shared): State<Shared>, headers: axum::http::HeaderMap, axum::extract::Path(id): axum::extract::Path<String>, body: Body) -> Response {
    read_away(body).await;
    if !from_the_engine(&shared, &headers) {
        return not_the_engine();
    }
    match shared.line.yield_to(&id, &asking(&headers)) {
        Some((job, stop)) => answered(200, json!({"job": job, "stop": stop})),
        None => answered(404, json!({"error": "There is no such job."})),
    }
}

/// POST /worker/jobs/{id}/said {job: describe}: how a job ended, or what it holds now.
async fn worker_said(State(shared): State<Shared>, headers: axum::http::HeaderMap, axum::extract::Path(id): axum::extract::Path<String>, body: axum::body::Bytes) -> Response {
    if !from_the_engine(&shared, &headers) {
        return not_the_engine();
    }
    let given = object_of(&body);
    let Some(Value::Object(described)) = given.get("job") else {
        return error(StatusCode::BAD_REQUEST, "Describe the job to run.");
    };
    if shared.line.said(&id, described) {
        answered(200, json!({}))
    } else {
        answered(404, json!({"error": "There is no such job."}))
    }
}

/// A card marked a favourite or not (Works.answer_card_favourite).
async fn cards_favourite(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let (status, answer) = on_files(move || card_answers::answer_favourite(&shared.library.cards, &shared.packs(), &shared.favourites, &given)).await;
    answered(status, answer)
}

/// The presets of cards, each with its cards as the packs know them now.
async fn cards_presets(State(shared): State<Shared>) -> Response {
    let answer = on_files(move || {
        let places = shared.packs();
        card_presets::with_pictures(card_presets::answer_list(&shared.library.cards, &places), &shared.library, &shared.card_pictures, &places)
    })
    .await;
    answered(200, answer)
}

/// A preset of cards saved, renamed, deleted, marked used, or Style Grid's read in.
async fn cards_preset_change(State(shared): State<Shared>, body: axum::body::Bytes, what: &'static str) -> Response {
    let given = object_of(&body);
    let (status, answer) = on_files(move || {
        let (cards, places, lock) = (&shared.library.cards, shared.packs(), &shared.presets);
        match what {
            "save" => card_presets::answer_save(cards, &places, lock, &given),
            "rename" => card_presets::answer_rename(&places, lock, &given),
            "delete" => card_presets::answer_delete(&places, lock, &given),
            "used" => card_presets::answer_used(&places, lock, &given),
            _ => card_presets::answer_import(cards, &places, lock, &given),
        }
    })
    .await;
    answered(status, answer)
}

/// Style Grid's picture of a card hidden or shown again (Works.answer_card_picture_hide).
async fn cards_hide(State(shared): State<Shared>, body: axum::body::Bytes, hidden: bool) -> Response {
    let given = object_of(&body);
    let (status, answer) =
        on_files(move || card_answers::answer_hide(&shared.library.cards, &shared.card_pictures, &shared.packs(), &given, hidden)).await;
    answered(status, answer)
}

/// A picture of the library chosen as a card's own (Works.answer_card_picture_choose).
async fn cards_choose(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let pictures = shared.card_pictures.clone();
    let answer = ask_library(&shared, move |library, packs| card_answers::answer_choose(&library.cards, &pictures, &packs, library, &given)).await;
    match answer {
        Ok((status, answer)) => answered(status, answer),
        Err(response) => response,
    }
}

/// A picture file as a card's own picture.
async fn cards_picture_file(State(shared): State<Shared>, Query(pairs): Query<Vec<(String, String)>>, body: axum::body::Bytes) -> Response {
    let query = card_answers::query_of(pairs);
    let (status, answer) = on_files(move || card_answers::answer_file(&shared.library.cards, &shared.card_pictures, &shared.packs(), &query, &body)).await;
    answered(status, answer)
}

/// One of the user's own styles saved or deleted, or a pack put aside (own_styles.rs).
async fn cards_own(State(shared): State<Shared>, body: axum::body::Bytes, what: &'static str) -> Response {
    let given = object_of(&body);
    let (status, answer) = on_files(move || {
        let (cards, places, lock) = (&shared.library.cards, shared.packs(), &shared.own_styles);
        match what {
            "save" => own_styles::answer_save(cards, &places, lock, &given),
            "delete" => own_styles::answer_delete(&places, lock, &given),
            _ => own_styles::answer_put_aside(&places, lock, &given),
        }
    })
    .await;
    answered(status, answer)
}

/// A pack taken in from a file (own_styles.rs).
async fn cards_pack_add(State(shared): State<Shared>, Query(pairs): Query<Vec<(String, String)>>, body: axum::body::Bytes) -> Response {
    let name = card_answers::query_of(pairs).remove("name").unwrap_or_default();
    let (status, answer) = on_files(move || own_styles::answer_add(&shared.packs(), &shared.own_styles, &name, &body)).await;
    answered(status, answer)
}

/// The picture of NyxDiffusion's own on show taken off (Works.answer_card_picture_remove).
async fn cards_remove(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let (status, answer) = on_files(move || card_answers::answer_remove(&shared.library.cards, &shared.card_pictures, &shared.packs(), &given)).await;
    answered(status, answer)
}

/// Chosen and made taken off so Style Grid's shows (Works.answer_card_picture_use_stylegrid).
async fn cards_use_style_grid(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let (status, answer) =
        on_files(move || card_answers::answer_use_style_grid(&shared.library.cards, &shared.card_pictures, &shared.packs(), &given)).await;
    answered(status, answer)
}

/// The last change of a card's picture put back (Works.answer_card_picture_undo).
async fn cards_undo(State(shared): State<Shared>, body: Body) -> Response {
    read_away(body).await;
    let (status, answer) = on_files(move || card_answers::answer_undo(&shared.library.cards, &shared.card_pictures, &shared.packs())).await;
    answered(status, answer)
}

/// A recipe made ready for this host, with notes of what it does not have (Works.answer_recipe_use).
async fn recipes_use(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let facts = match facts_of(&shared).await {
        Ok(facts) => facts,
        Err(response) => return response,
    };
    let packs = shared.packs();
    let (status, answer) = on_files(move || {
        let here = making::Here { facts: &facts, cards: &shared.library.cards, places: &packs };
        using::answer_use(&shared.recipes, &shared.looks, &given, &here, &shared.model_index, &shared.hashes)
    })
    .await;
    answered(status, answer)
}

/// What a recipe file holds; nothing of it is kept.
async fn recipes_read(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let (status, answer) = on_files(move || shared.recipes.answer_read(&body)).await;
    answered(status, answer)
}

async fn recipes_import(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let recipes = shared.recipes.clone();
    let (status, answer) = on_files(move || recipes.answer_import(&body)).await;
    recipes_answered(&shared, status, answer).await
}

/// The files of a recipe and where each stands (recipe_files.rs).
async fn recipes_files(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    // A file has just come: the engine is asked anew what it has.
    if given.get("again") == Some(&json!(true)) {
        shared.host.forget().await;
    }
    let facts = match facts_of(&shared).await {
        Ok(facts) => facts,
        Err(response) => return response,
    };
    let (status, answer) = on_files(move || {
        let recipe = match given.get("recipe") {
            Some(recipe) => recipes::clean(recipe),
            None => shared.recipes.get(&py::id_text(given.get("id"))),
        };
        match recipe {
            Some(recipe) => recipe_files::answer_files(&recipe, &given, &facts, &shared.model_index, &shared.hashes),
            None => (404, json!({"error": "There is no such recipe."})),
        }
    })
    .await;
    answered(status, answer)
}

async fn recipes_find(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let (status, answer) = civitai::answer_find(&shared.config.data, &object_of(&body)).await;
    answered(status, answer)
}

/// A picture taken to be the example of a file that is handed out.
async fn recipes_example_take(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let (status, answer) = on_files(move || shared.handouts.answer_example(&body)).await;
    answered(status, answer)
}

async fn recipes_example(State(shared): State<Shared>, axum::extract::Path(id): axum::extract::Path<String>) -> Response {
    match on_files(move || shared.recipes.example(&id)).await {
        Some(bytes) => ([(header::CONTENT_TYPE, "image/webp"), (header::CACHE_CONTROL, "no-cache")], bytes).into_response(),
        None => not_here(),
    }
}

/// What a recipe's file would hold, and the file made (recipe_handout.rs).
async fn recipes_handout(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let facts = match facts_of(&shared).await {
        Ok(facts) => facts,
        Err(response) => return response,
    };
    let (status, answer) = on_files(move || shared.handouts.answer(&given, &handing(&shared, &facts))).await;
    answered(status, answer)
}

fn handing<'a>(shared: &'a Shared, facts: &'a Value) -> recipe_handout::With<'a> {
    recipe_handout::With { recipes: &shared.recipes, facts, index: &shared.model_index, hashes: &shared.hashes, data: &shared.config.data, library: shared.library.folder().to_path_buf() }
}

async fn recipes_handout_file(State(shared): State<Shared>, axum::extract::Path(token): axum::extract::Path<String>) -> Response {
    match shared.handouts.file(&token) {
        Some((name, bytes)) => download(&name, bytes),
        None => not_here(),
    }
}

async fn recipes_file(State(shared): State<Shared>, axum::extract::Path(id): axum::extract::Path<String>) -> Response {
    // Without the engine nothing is known of the files: the file goes without their hashes.
    let facts = facts_of(&shared).await.unwrap_or_else(|_| json!({}));
    match on_files(move || shared.handouts.plain(&id, &handing(&shared, &facts))).await {
        Some((name, bytes)) => download(&name, bytes),
        None => not_here(),
    }
}

// ------------------------------------------------------------------ looks

async fn looks_list(State(shared): State<Shared>) -> Response {
    let (status, answer) = on_files(move || shared.looks.answer_list()).await;
    answered(status, answer)
}

type LookAnswer = fn(&looks::Looks, &serde_json::Map<String, Value>) -> (u16, Value);

async fn looks_post(State(shared): State<Shared>, body: axum::body::Bytes, answer: LookAnswer) -> Response {
    let given = object_of(&body);
    let (status, answer) = on_files(move || answer(&shared.looks, &given)).await;
    answered(status, answer)
}

/// What the page may send up at most (a .zip of an add-on), as the engine took (`MAX_UPLOAD`).
const MAX_UPLOAD: usize = 200 * 1024 * 1024;

/// Why each add-on that is on could not be loaded, as the engine says; none without an engine.
async fn addons_failed(shared: &Shared) -> serde_json::Map<String, Value> {
    let said = ask_engine(shared, axum::http::Method::GET, "/worker/addons/failed", None, std::time::Duration::from_secs(5)).await;
    said.and_then(|said| said.get("failed").and_then(Value::as_object).cloned()).unwrap_or_default()
}

/// The engine is told the add-ons changed: it loads their sampling options and code again.
async fn addons_changed(shared: &Shared) {
    let store = shared.addons.clone();
    adjust::set_added(on_files(move || store.adjust_steps()).await);
    let _ = ask_engine(shared, axum::http::Method::POST, "/worker/addons/changed", Some(json!({})), std::time::Duration::from_secs(60)).await;
}

/// POST /worker/addons/stopped {id}: the last engine ended while it was loading the code of this
/// add-on. It is switched off; the engine that says so has left it out already.
async fn worker_addon_stopped(State(shared): State<Shared>, headers: axum::http::HeaderMap, body: axum::body::Bytes) -> Response {
    if !from_the_engine(&shared, &headers) {
        return not_the_engine();
    }
    let id = py::id_text(object_of(&body).get("id"));
    let store = shared.addons.clone();
    adjust::set_added(on_files(move || { store.put_off(&id); store.adjust_steps() }).await);
    answered(200, json!({}))
}

async fn addons_listed(shared: &Shared) -> Value {
    let failed = addons_failed(shared).await;
    let store = shared.addons.clone();
    Value::Array(on_files(move || store.list(&failed)).await)
}

fn addon_said(said: addon_store::Said) -> Response {
    match said {
        addon_store::Said::Refused(why) => answered(400, json!({"error": why})),
        addon_store::Said::Trust(why) => answered(409, json!({"error": why, "trust": true})),
    }
}

async fn addons_list(State(shared): State<Shared>) -> Response {
    answered(200, json!({"addons": addons_listed(&shared).await}))
}

async fn addon_cover(State(shared): State<Shared>, axum::extract::Path(id): axum::extract::Path<String>) -> Response {
    let store = shared.addons.clone();
    let found = on_files(move || store.cover(&id).and_then(|path| std::fs::read(&path).ok().map(|bytes| (path, bytes)))).await;
    let Some((path, bytes)) = found else { return not_here() };
    let kind = match path.extension().and_then(|ending| ending.to_str()).map(str::to_lowercase).as_deref() {
        Some("png") => "image/png",
        Some("webp") => "image/webp",
        _ => "image/jpeg",
    };
    ([(header::CONTENT_TYPE, kind), (header::CACHE_CONTROL, "no-store")], bytes).into_response()
}

/// What a station's page may load: its own files, pictures and fonts it is handed as data or
/// blobs, styles and scripts inline; nothing from anywhere else, no requests of its own, no forms.
const PAGE_POLICY: &str = "default-src 'self' data: blob:; script-src 'self' 'unsafe-inline' blob:; style-src 'self' 'unsafe-inline' data: blob:; \
     connect-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'";
/// The connections a station's page may open, whatever in it opens them (Connection Allowlists, in
/// Chromium and WebView2 from 152): to this server alone. The policy above does not speak of every
/// kind of connection. The frames and workers a page makes itself inherit it, and a file of its own
/// is served with it. An older browser does not know it, and the station's menu says so
/// (AddonStationView.tsx).
const PAGE_CONNECTIONS: (&str, &str) = ("connection-allowlist", "(response-origin)");

async fn addon_page(
    State(shared): State<Shared>,
    axum::extract::Path((id, name, path)): axum::extract::Path<(String, String, String)>,
) -> Response {
    let store = shared.addons.clone();
    let found = on_files(move || store.page(&id, &name, &path).and_then(|file| std::fs::read(&file).ok().map(|bytes| (file, bytes)))).await;
    let Some((file, bytes)) = found else { return not_here() };
    let kind = match file.extension().and_then(|ending| ending.to_str()).map(str::to_lowercase).as_deref() {
        Some("html" | "htm") => "text/html; charset=utf-8",
        Some("js" | "mjs") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json") => "application/json",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("gif") => "image/gif",
        Some("svg") => "image/svg+xml",
        Some("woff") => "font/woff",
        Some("woff2") => "font/woff2",
        Some("ttf") => "font/ttf",
        Some("otf") => "font/otf",
        _ => "text/plain; charset=utf-8",
    };
    (
        [
            (header::CONTENT_TYPE, kind),
            (header::CACHE_CONTROL, "no-store"),
            (header::CONTENT_SECURITY_POLICY, PAGE_POLICY),
            (header::HeaderName::from_static(PAGE_CONNECTIONS.0), PAGE_CONNECTIONS.1),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            // The frame is sandboxed, so its origin is "null": its scripts of type module and its
            // fonts are fetched with CORS, and only it is answered.
            (header::ACCESS_CONTROL_ALLOW_ORIGIN, "null"),
        ],
        bytes,
    )
        .into_response()
}

async fn addon_stage(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let failed = addons_failed(&shared).await;
    let store = shared.addons.clone();
    match on_files(move || store.stage(&body, &failed)).await {
        Ok(staged) => answered(200, staged),
        Err(said) => addon_said(said),
    }
}

async fn addon_confirm(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let token = py::id_text(given.get("token"));
    let trusting = given.get("trust") == Some(&json!(true));
    let _turn = shared.addons.turn.lock().await;
    let failed = addons_failed(&shared).await;
    let store = shared.addons.clone();
    let (about, former) = match on_files(move || store.confirm(&token, trusting, &failed)).await {
        Ok(made) => made,
        Err(said) => return addon_said(said),
    };
    addons_changed(&shared).await;
    let listed = addons_listed(&shared).await;
    let Some(former) = former else { return answered(200, json!({"addon": about, "addons": listed, "former": null})) };
    let why = listed.as_array().into_iter().flatten().find(|one| one["id"] == about["id"]).and_then(|one| one["failed"].as_str()).unwrap_or("").to_string();
    let store = shared.addons.clone();
    // One that did not work before either is not worth bringing back: the new one says in its row what is wrong.
    if why.is_empty() || !former.worked {
        let binned = on_files(move || store.settle(former)).await;
        return answered(200, json!({"addon": about, "addons": listed, "former": if binned { "bin" } else { "kept" }}));
    }
    let (name, new, old) = (py_text(&about["name"]), py_text(&about["version"]), former.version.clone());
    let back = on_files(move || store.bring_back(&former)).await;
    if why != addon_store::NOT_LOADED {
        addons_changed(&shared).await;
    } else {
        // The engine hangs on the new code and hears nothing more until it is started again.
        let store = shared.addons.clone();
        adjust::set_added(on_files(move || store.adjust_steps()).await);
    }
    let why = why.trim_end_matches('.');
    let error = if back {
        format!("Version {new} of “{name}” does not work here ({why}), so version {old} is back as it was.")
    } else {
        format!("Version {new} of “{name}” does not work here ({why}), and version {old} could not be put back: it is kept in the add-ons folder, in “former versions”.")
    };
    answered(400, json!({"error": error, "addons": addons_listed(&shared).await}))
}

fn py_text(value: &Value) -> String {
    value.as_str().unwrap_or("").to_string()
}

async fn addon_cancel(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let token = py::id_text(object_of(&body).get("token"));
    let store = shared.addons.clone();
    on_files(move || store.cancel(&token)).await;
    answered(200, json!({"addons": addons_listed(&shared).await}))
}

async fn addon_switch(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let id = py::id_text(given.get("id"));
    let (on, trusting) = (given.get("on") == Some(&json!(true)), given.get("trust") == Some(&json!(true)));
    let _turn = shared.addons.turn.lock().await;
    let store = shared.addons.clone();
    match on_files(move || store.switch(&id, on, trusting)).await {
        Ok(()) => {
            addons_changed(&shared).await;
            answered(200, json!({"addons": addons_listed(&shared).await}))
        }
        Err(said) => addon_said(said),
    }
}

async fn addon_remove(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let id = py::id_text(object_of(&body).get("id"));
    let _turn = shared.addons.turn.lock().await;
    let store = shared.addons.clone();
    let taken = {
        let id = id.clone();
        on_files(move || store.take_off(&id)).await
    };
    if let Err(said) = taken {
        return addon_said(said);
    }
    addons_changed(&shared).await;
    let store = shared.addons.clone();
    match on_files(move || store.delete(&id)).await {
        Ok(gone) => answered(200, json!({"gone": gone, "addons": addons_listed(&shared).await})),
        Err(said) => addon_said(said),
    }
}

async fn reference_file(
    State(shared): State<Shared>,
    axum::extract::Path((id, size)): axum::extract::Path<(String, String)>,
    request: Request,
) -> Response {
    if size != "thumb" && size != "full" {
        return not_here();
    }
    let data = shared.config.data.clone();
    let thumb = size == "thumb";
    match on_files(move || references::file(&data, &id, thumb)).await {
        Some(path) => send_file(path, if thumb { "image/jpeg" } else { "image/png" }, FOREVER, request).await,
        None => not_here(),
    }
}

/// A picture from outside kept as a reference card (Works.answer_reference_add): the file as
/// the body, "name" in the query.
async fn reference_add(State(shared): State<Shared>, Query(pairs): Query<Vec<(String, String)>>, body: axum::body::Bytes) -> Response {
    let query = card_answers::query_of(pairs);
    let data = shared.config.data.clone();
    let name = query.get("name").cloned().unwrap_or_default();
    let (status, answer) = on_files(move || {
        if body.is_empty() {
            return (400, json!({"error": "no image"}));
        }
        if body.len() > references::MAX_BYTES {
            return (400, json!({"error": "That file is too large."}));
        }
        let Some(opened) = pictures::brought(&body) else { return (400, json!({"error": "That file is not a picture."})) };
        let named = py::splitext(request::basename(&name)).0.to_string();
        match references::add(&data, &opened.flat(), &named, None) {
            Ok(card) => (200, json!({"card": card, "cards": references::listed(&data)})),
            Err(_) => (500, json!({"error": "The reference image could not be saved."})),
        }
    })
    .await;
    answered(status, answer)
}

/// A picture of the library kept as a reference card (Works.answer_reference_from): body["id"].
/// One already kept is given again, not copied.
async fn reference_from(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let data = shared.config.data.clone();
    let answer = ask_library(&shared, move |library, _| {
        let id = importing::text_or_empty(given.get("id"));
        let record = library.record(&id)?;
        if let Some(card) = record.as_ref().and_then(|_| references::of_picture(&data, &id)) {
            return Ok((200, json!({"card": card, "cards": references::listed(&data)})));
        }
        let picture = if record.is_some() { library.opened(&id)?.map(pictures::Opened::flat) } else { None };
        let (Some(record), Some(picture)) = (record, picture) else {
            return Ok((404, json!({"error": "That picture is not in the library."})));
        };
        let params = record.get("params").and_then(Value::as_object).cloned().unwrap_or_default();
        let seed = crate::library::told_seed(&params).cloned().unwrap_or_else(|| json!(""));
        let name = if seed == json!("") { String::new() } else { format!("Seed {}", py::py_str(&seed)) };
        Ok(match references::add_with(&data, &picture, &name, serde_json::Map::from_iter([("from".to_string(), json!(id))])) {
            Ok(card) => (200, json!({"card": card, "cards": references::listed(&data)})),
            Err(_) => (500, json!({"error": "The reference image could not be saved."})),
        })
    })
    .await;
    match answer {
        Ok((status, answer)) => answered(status, answer),
        Err(response) => response,
    }
}

/// POST /references/qr {text}: a QR code of the text kept as a reference card, for a QR guide.
async fn reference_qr(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let data = shared.config.data.clone();
    let (status, answer) = on_files(move || {
        let text = given.get("text").and_then(Value::as_str).unwrap_or("");
        match qr::picture(text) {
            Err(why) => (400, json!({"error": why})),
            Ok(picture) => match references::add(&data, &picture, &qr::name_of(text), None) {
                Ok(card) => (200, json!({"card": card, "cards": references::listed(&data)})),
                Err(_) => (500, json!({"error": "The reference image could not be saved."})),
            },
        }
    })
    .await;
    answered(status, answer)
}

async fn reference_delete(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let data = shared.config.data.clone();
    let (status, answer) = on_files(move || {
        match references::delete(&data, &py::id_text(given.get("id"))) {
            Ok(true) => (200, json!({"cards": references::listed(&data)})),
            Ok(false) => (404, json!({"error": "There is no such reference image."})),
            Err(_) => py::not_saved(),
        }
    })
    .await;
    answered(status, answer)
}

async fn luts_list(State(shared): State<Shared>) -> Response {
    let (status, answer) = on_files(move || shared.luts.answer_list()).await;
    answered(status, answer)
}

async fn luts_delete(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let (status, answer) = on_files(move || shared.luts.answer_delete(&shared.looks, &given)).await;
    answered(status, answer)
}

async fn luts_restore(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let (status, answer) = on_files(move || shared.luts.answer_restore(&given)).await;
    answered(status, answer)
}

/// A file to save, as the engine hands one out.
fn download(name: &str, bytes: Vec<u8>) -> Response {
    let disposition = HeaderValue::from_str(&format!("attachment; filename=\"{name}\"")).unwrap_or(HeaderValue::from_static("attachment"));
    (
        [
            (header::CONTENT_TYPE, HeaderValue::from_static("application/json")),
            (header::CONTENT_DISPOSITION, disposition),
            (header::CACHE_CONTROL, HeaderValue::from_static("no-store")),
        ],
        bytes,
    )
        .into_response()
}

/// A picture from outside taken into the library (Works.answer_import): "name" and "sheet" in
/// the query, the file as the body.
async fn library_import(State(shared): State<Shared>, Query(pairs): Query<Vec<(String, String)>>, body: axum::body::Bytes) -> Response {
    let query = card_answers::query_of(pairs);
    let facts = match facts_of(&shared).await {
        Ok(facts) => facts,
        Err(response) => return response,
    };
    let (settings, config) = (shared.settings.clone(), shared.config.clone());
    let name = query.get("name").cloned().unwrap_or_default();
    let sheet = query.get("sheet").cloned().unwrap_or_default();
    let answer = ask_library(&shared, move |library, packs| {
        let count = request::clean_here(&Value::Object(settings.saved()), &facts, &library.cards, &packs)["count"].clone();
        importing::answer_import(library, &body, &name, &sheet, &|given| request::clean_here(given, &facts, &library.cards, &packs), &|key, name| picture_read::here_name(&facts, &config.data, key, Some(name)), count, &|source, name| library.cards.get(&packs, source, name))
    })
    .await;
    match answer {
        Ok((status, answer)) => answered(status, answer),
        Err(response) => response,
    }
}

/// POST /library/delete: one film, sound or 3D model.
fn ids_in(answer: &Value, key: &str) -> Vec<String> {
    answer[key].as_array().map(|ids| ids.iter().filter_map(Value::as_str).map(str::to_string).collect()).unwrap_or_default()
}

async fn library_delete(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let (line, watching, given) = (shared.line.clone(), shared.watching.clone(), object_of(&body));
    let done = ask_library(&shared, move |library, _| {
        let (status, answer) = library.answer_delete(&given, &line.in_use())?;
        // The original of one from the watched folder stays there: it is not brought in again.
        watching.let_be(&ids_in(&answer, "deleted"));
        Ok((status, answer))
    });
    match done.await {
        Ok((status, answer)) => answered(status, answer),
        Err(response) => response,
    }
}

async fn library_restore(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let watching = shared.watching.clone();
    let done = ask_library(&shared, move |library, _| {
        let (status, answer) = library.answer_restore(&given)?;
        watching.take_up(&ids_in(&answer, "restored"));
        Ok((status, answer))
    });
    match done.await {
        Ok((status, answer)) => answered(status, answer),
        Err(response) => response,
    }
}

/// GET /library/reread: how the reading anew stands.
async fn reread_told(State(shared): State<Shared>) -> Response {
    let rereading = shared.rereading.clone();
    match ask_library(&shared, move |library, _| Ok(rereading.told(library.with_former()?))).await {
        Ok(told) => answered(200, told),
        Err(response) => response,
    }
}

/// POST /library/reread {"ids"}: look what the files of these pictures, or of all brought in, say.
async fn reread_look(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let facts = match facts_of(&shared).await {
        Ok(facts) => facts,
        Err(response) => return response,
    };
    let asked = object_of(&body).get("ids").and_then(Value::as_array).map(|ids| ids.iter().filter_map(Value::as_str).map(str::to_string).collect::<Vec<_>>());
    if !shared.rereading.begin() {
        return answered(409, json!({"error": "Pictures are being read anew already."}));
    }
    let world = shared.clone();
    tokio::task::spawn_blocking(move || {
        let (library, packs) = (&world.library, world.packs());
        let originals = world.watching.originals();
        let reader = rereading::Reader {
            folder: &world.config.data,
            clean: &|given| request::clean_here(given, &facts, &library.cards, &packs),
            named: &|key, name| picture_read::here_name(&facts, &world.config.data, key, Some(name)),
            originals: &originals,
        };
        world.rereading.look(library, asked.as_deref(), &reader);
    });
    reread_told(State(shared)).await
}

/// POST /library/reread/write {"run"}: what that look found, written.
async fn reread_write(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    if !shared.rereading.begin_writing(&importing::text_or_empty(object_of(&body).get("run"))) {
        return answered(409, json!({"error": "The pictures have to be looked through again first."}));
    }
    let world = shared.clone();
    tokio::task::spawn_blocking(move || world.rereading.write(&world.library));
    reread_told(State(shared)).await
}

async fn reread_stop(State(shared): State<Shared>, body: Body) -> Response {
    read_away(body).await;
    shared.rereading.stop();
    reread_told(State(shared)).await
}

/// POST /library/reread/back {"run"}: the values the pictures had before; without a run, of all.
async fn reread_back(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    if shared.rereading.at_work() {
        return answered(409, json!({"error": "Pictures are being read anew already."}));
    }
    let run = importing::text_or_empty(object_of(&body).get("run"));
    match ask_library(&shared, move |library, _| library.unpatch(&run)).await {
        Ok(back) => answered(200, json!({"back": back})),
        Err(response) => response,
    }
}

/// GET /library/restored: whether the library was put back from a copy, and what it does not know since.
async fn restored_told(State(shared): State<Shared>) -> Response {
    let (returning, data) = (shared.returning.clone(), shared.config.data.clone());
    match ask_library(&shared, move |library, _| returning.told(library, &data)).await {
        Ok(told) => answered(200, told),
        Err(response) => response,
    }
}

/// POST /library/restored/seen: the page need not say it again.
async fn restored_seen(State(shared): State<Shared>, body: Body) -> Response {
    read_away(body).await;
    let (status, answer) = on_files(move || restored::answer_seen(&shared.config.data)).await;
    answered(status, answer)
}

async fn restored_stop(State(shared): State<Shared>, body: Body) -> Response {
    read_away(body).await;
    shared.returning.stop();
    restored_told(State(shared)).await
}

/// POST /library/restored/return: the pictures the base does not know, back in the library.
async fn restored_return(State(shared): State<Shared>, body: Body) -> Response {
    read_away(body).await;
    let facts = match facts_of(&shared).await {
        Ok(facts) => facts,
        Err(response) => return response,
    };
    if shared.returning.begin() {
        let world = shared.clone();
        tokio::task::spawn_blocking(move || {
            let (library, packs) = (&world.library, world.packs());
            let reader = restored::Reader {
                data: &world.config.data,
                clean: &|given| request::clean_here(given, &facts, &library.cards, &packs),
                named: &|key, name| picture_read::here_name(&facts, &world.config.data, key, Some(name)),
                ffmpeg: film::find(&world.config.code),
            };
            world.returning.run(library, &reader);
        });
    }
    restored_told(State(shared)).await
}

/// POST /sounds/import?name=: a sound from outside (the file as the body) kept as a sound of the
/// library on a sheet of its own, as the Audio station keeps the sounds it makes; a voice to
/// speak with in the Video station.
async fn sounds_import(State(shared): State<Shared>, Query(pairs): Query<Vec<(String, String)>>, body: axum::body::Bytes) -> Response {
    let query = card_answers::query_of(pairs);
    let name = query.get("name").cloned().unwrap_or_default();
    if body.len() > sound_import::MAX_SOUND {
        return answered(400, json!({"error": "That file is too large."}));
    }
    let (code, data) = (shared.config.code.clone(), shared.config.data.clone());
    let taken = on_files(move || {
        let ffmpeg = film::find(&code).ok_or(film::NO_FFMPEG)?;
        let out = sound_import::making_path(&data);
        sound_import::take_in(&ffmpeg, &body, &out).map(|(cover, about)| (cover, about, out))
    })
    .await;
    let (cover, about, sound) = match taken {
        Ok(done) => done,
        Err(why) => return answered(400, json!({"error": why})),
    };
    let answer = ask_library(&shared, move |library, packs| {
        let mut params = serde_json::Map::new();
        params.insert("prompt".into(), json!(sound_import::words_of(&name)));
        params.insert("imported".into(), json!(name.chars().take(200).collect::<String>()));
        let sheet = library::token();
        let keep = library::Keep { sheet: &sheet, infotext: "", kind: "draft", parent: "", made_from: "", took: None };
        let beside = library::Beside { key: "audio", about, file: sound.clone() };
        let kept = library.add_beside(&library::Made { rgb: cover, alpha: None }, params, &keep, beside, &|source, name| library.cards.get(&packs, source, name));
        if kept.is_err() {
            let _ = std::fs::remove_file(&sound);
        }
        Ok(json!({"sound": kept?}))
    })
    .await;
    match answer {
        Ok(answer) => answered(200, answer),
        Err(response) => response,
    }
}

/// GET /videos/import?take=: how far a video on its way is (film_import.rs `Takes`).
async fn videos_import_told(State(shared): State<Shared>, Query(query): Query<std::collections::HashMap<String, String>>) -> Response {
    answered(200, shared.takes.told(query.get("take").map_or("", String::as_str)))
}

/// POST /videos/import/stop {"take"}: {"late"}, true for one that is in the library, or goes into it already.
async fn videos_import_stop(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let token = importing::text_or_empty(object_of(&body).get("take"));
    let stopped = shared.takes.stop(&token);
    drop(shared.made_films.take(&token)); // a GIF or a WebM that was ready by then
    answered(200, json!({"late": !stopped}))
}

/// POST /videos/import?name=&take=&seconds=: a video from outside (the file as the body, of any
/// size) kept as a film of the library on a sheet of its own, `seconds` of its beginning when
/// asked. `take` is the page's token for it. {"film"}, with "short": the seconds that could be read
/// of a damaged one, and "smaller": whether it had to be made smaller to be written.
async fn videos_import(State(shared): State<Shared>, Query(query): Query<std::collections::HashMap<String, String>>, headers: axum::http::HeaderMap, body: Body) -> Response {
    let images = shared.config.data.join("images");
    let said = |why: String| answered(400, json!({"error": why}));
    let size = headers.get(header::CONTENT_LENGTH).and_then(|value| value.to_str().ok()?.parse::<u64>().ok()).unwrap_or(0);
    let most = query.get("seconds").and_then(|seconds| seconds.parse::<f64>().ok()).filter(|seconds| seconds.is_finite() && *seconds > 0.0);
    if let Some(why) = film_import::no_room(&images, film_import::room_for(query.get("name").map_or("", String::as_str), size, most.is_none())) {
        return said(why);
    }
    let own = library::token();
    let token = query.get("take").filter(|token| !token.is_empty()).cloned().unwrap_or_else(|| own.clone());
    let (given, out) = (images.join(format!("{own}.taking")), images.join(format!("{own}.making.mp4")));
    let take = shared.takes.begin(&token);
    take.whole.store(size, Ordering::Relaxed);
    let held = film_import::Held { takes: shared.takes.clone(), token, take: take.clone(), files: vec![given.clone(), out.clone()] };
    if let Err(why) = film_kept(body, &given, &take).await {
        return said(why);
    }
    let (code, made) = (shared.config.code.clone(), out.clone());
    let taken = on_files(move || {
        let done = film::find(&code).ok_or_else(|| film::NO_FFMPEG.to_string()).and_then(|ffmpeg| film_import::take_in(&ffmpeg, &given, &made, most, &take));
        let done = done.and_then(|done| if take.keep() { Ok(done) } else { Err(film_import::STOPPED.into()) });
        // Here too: a page that left could not delete what ffmpeg still held.
        let _ = std::fs::remove_file(&given);
        if done.is_err() {
            let _ = std::fs::remove_file(&made);
        }
        done
    })
    .await;
    let (cover, about, film_import::Said { short, smaller }) = match taken {
        Ok(done) => done,
        Err(why) => return said(why),
    };
    let name: String = query.get("name").map_or("", String::as_str).chars().take(200).collect();
    let answer = ask_library(&shared, move |library, packs| {
        let _held = held; // to the end of it: a page that leaves now takes no file from under the library
        let mut params = serde_json::Map::new();
        params.insert("prompt".into(), json!(sound_import::words_of(&name)));
        params.insert("imported".into(), json!(name));
        params.insert("width".into(), json!(cover.width));
        params.insert("height".into(), json!(cover.height));
        let sheet = library::token();
        let keep = library::Keep { sheet: &sheet, infotext: "", kind: "draft", parent: "", made_from: "", took: None };
        let beside = library::Beside { key: "video", about, file: out.clone() };
        let kept = library.add_beside(&library::Made { rgb: cover, alpha: None }, params, &keep, beside, &|source, name| library.cards.get(&packs, source, name))?;
        Ok(json!({"film": kept, "short": short, "smaller": smaller}))
    })
    .await;
    match answer {
        Ok(answer) => answered(200, answer),
        Err(response) => response,
    }
}

/// The body of a request written to `path` as it comes; why not, in words.
async fn film_kept(body: Body, path: &std::path::Path, take: &film_import::Take) -> Result<(), String> {
    use http_body_util::BodyExt;
    use std::io::Write;
    let _ = std::fs::create_dir_all(path.parent().unwrap_or(path));
    let mut file = std::fs::File::create(path).map_err(|error| film_import::not_written(&error))?;
    let mut body = body;
    let mut came = 0u64;
    while let Some(frame) = body.frame().await {
        let Ok(data) = frame.map_err(|_| ()).and_then(|frame| frame.into_data().map_err(|_| ())) else { return Err(film_import::CUT_SHORT.into()) };
        if take.stopped() {
            return Err(film_import::STOPPED.into());
        }
        came += data.len() as u64;
        file.write_all(&data).map_err(|error| film_import::not_written(&error))?;
        take.came.store(came, Ordering::Relaxed);
    }
    if came == 0 { Err(film_import::EMPTY.into()) } else { Ok(()) }
}

/// What a picture file says of how it was made, judged against this host
/// (Works.answer_picture_read): the file as the body, "name" in the query.
async fn picture_read(State(shared): State<Shared>, Query(pairs): Query<Vec<(String, String)>>, body: axum::body::Bytes) -> Response {
    let query = card_answers::query_of(pairs);
    let facts = match facts_of(&shared).await {
        Ok(facts) => facts,
        Err(response) => return response,
    };
    let name = query.get("name").cloned().unwrap_or_default();
    let (status, answer) = on_files(move || {
        let packs = shared.packs();
        let here = making::Here { facts: &facts, cards: &shared.library.cards, places: &packs };
        let sha_of = recipe_files::checkpoint_shas(&facts, &shared.model_index, &shared.hashes);
        picture_read::answer_read(&body, &name, &here, &shared.config.data, &sha_of)
    })
    .await;
    answered(status, answer)
}

/// Pictures laid on a canvas made into a picture of their own (Works.answer_collage): a new
/// sheet of one, picked, its words those of the pieces, its settings those of the first piece.
/// The figures of the pieces to be cut out come from the worker (`/worker/figure`).
async fn collage_make(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    // As the engine read a POST: a body that is not an object is an empty one.
    let given = Value::Object(object_of(&body));
    let asked = match collage::clean(&given) {
        Ok(asked) => asked,
        Err(why) => return answered(400, json!({"error": why})),
    };
    // The newest version of each piece to be cut out; the worker opens those.
    let wanted: Vec<String> = asked.pieces.iter().filter(|piece| piece.cut).map(|piece| piece.id.clone()).collect();
    let sources = ask_library(&shared, move |library, _| {
        let mut sources = Vec::new();
        for id in &wanted {
            if let Some(source) = library.latest(id)? {
                if !sources.contains(&source) {
                    sources.push(source);
                }
            }
        }
        Ok(sources)
    })
    .await;
    let sources = match sources {
        Ok(sources) => sources,
        Err(response) => return response,
    };
    let figures = ask_engine(&shared, axum::http::Method::POST, "/worker/figure", Some(json!({"ids": sources})), std::time::Duration::from_secs(600)).await;
    let has_model = figures.as_ref().and_then(|figures| figures.get("model")).and_then(Value::as_bool).unwrap_or(false);
    let mut masks: std::collections::HashMap<String, pictures::Pixels> = std::collections::HashMap::new();
    if let Some(Value::Object(given)) = figures.as_ref().and_then(|figures| figures.get("masks")) {
        use base64::Engine as _;
        for (source, data) in given {
            let decoded = data.as_str().and_then(|data| base64::engine::general_purpose::STANDARD.decode(data).ok());
            if let Some(mask) = decoded.as_deref().and_then(pictures::open_grey) {
                masks.insert(source.clone(), mask);
            }
        }
    }
    let answer = ask_library(&shared, move |library, packs| {
        let mut records: Vec<serde_json::Map<String, Value>> = Vec::new();
        let mut piece_masks = std::collections::HashMap::new();
        let mut opened: Vec<Result<Option<pictures::Pixels>, library::Trouble>> = Vec::new();
        let mut open = |id: &str| -> Option<pictures::Pixels> {
            let source = match library.latest(id) {
                Ok(Some(source)) => source,
                Ok(None) => return None,
                Err(trouble) => {
                    opened.push(Err(trouble));
                    return None;
                }
            };
            match library.record(&source) {
                Ok(Some(record)) => records.push(record),
                Ok(None) => return None,
                Err(trouble) => {
                    opened.push(Err(trouble));
                    return None;
                }
            }
            library.opened(&source).unwrap_or(None).map(|opened| export::joined(&opened.rgb, opened.alpha.as_deref()))
        };
        for piece in asked.pieces.iter().filter(|piece| piece.cut) {
            if let Ok(Some(source)) = library.latest(&piece.id) {
                if let Some(mask) = masks.get(&source) {
                    piece_masks.insert(piece.id.clone(), mask.clone());
                }
            }
        }
        let made = collage::compose(&asked, &mut open, &piece_masks);
        if let Some(Err(trouble)) = opened.pop() {
            return Err(trouble);
        }
        let made = match made {
            Ok(made) => made,
            Err(why) => return Ok((404, json!({"error": why}))),
        };
        // The background picture is opened first, when there is one; the pieces after it.
        let behind = matches!(asked.background, collage::Background::Picture(_));
        let (behind, pieces) = if behind { (records.first(), &records[1..]) } else { (None, &records[..]) };
        let prompt_of = |record: &serde_json::Map<String, Value>| importing::text_or_empty(record.get("params").and_then(|params| params.get("prompt")));
        let words = collage::words_of(&pieces.iter().map(prompt_of).collect::<Vec<_>>(), &behind.map(prompt_of).unwrap_or_default());
        let first = pieces.first().and_then(|record| record.get("params")).and_then(Value::as_object).cloned().unwrap_or_default();
        let params = collage::params_of(&first, &words, &asked);
        let keep = library::Keep { sheet: &library::token(), infotext: "", kind: "draft", parent: "", made_from: "", took: None };
        let record = library.add(&library::Made { rgb: made, alpha: None }, params, &keep, &|source, name| library.cards.get(&packs, source, name))?;
        let id = importing::text_or_empty(record.get("id"));
        library.answer_mark(json!({"id": id, "picked": true}).as_object().expect("an object"))?;
        Ok((200, json!({"picture": library.record(&id)?, "tray": library.tray()?, "cut": has_model})))
    })
    .await;
    match answer {
        Ok((status, answer)) => answered(status, answer),
        Err(response) => response,
    }
}

// ------------------------------------------------------------------ Adjust's pictures

/// The smaller copies Adjust's preview keeps (`COPIES`): a drag sends many previews of one picture.
const COPIES: usize = 8;

const COMIC_PAGE: &str = "A comic page is adjusted panel by panel: adjust its pictures, then open the page again.";

/// A copy of a version for the preview: its pixels, its full size, its seed.
struct Copied {
    rgb: pictures::Pixels,
    /// Its clear parts: the preview, which has none, shows them white.
    alpha: Option<Vec<u8>>,
    full: (usize, usize),
    seed: Option<Value>,
}

/// The copies kept, the newest last.
type Copies = std::sync::Mutex<Vec<(String, Arc<Copied>)>>;

/// The copies of a picture whose pixels change let go, once they have.
struct Dropped<'a>(&'a Copies, String);

impl Drop for Dropped<'_> {
    fn drop(&mut self) {
        self.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner).retain(|(key, _)| !key.starts_with(&self.1));
    }
}

fn adjust_refused(why: adjust::Refused) -> (u16, Value) {
    (400, json!({"error": why.0}))
}

/// `_cleaning`: a checked stack's steps that clean the source (slots below grade::CLEAN_END).
fn cleaning_of(stack: &Value) -> Vec<Value> {
    stack["steps"].as_array().map(|steps| steps.iter().filter(|step| grade::slot(step["op"].as_str().unwrap_or_default()) < grade::CLEAN_END).cloned().collect()).unwrap_or_default()
}

/// `_copy`: a version at most `long` on its longer side, the cleaning steps on it at full size
/// first; None when it is not in the library.
fn copy_of(library: &library::Library, copies: &Copies, luts: &luts::Luts, source: &str, long: usize, cleaning: &[Value]) -> Result<Option<Arc<Copied>>, library::Trouble> {
    let key = format!("{source}\n{long}\n{}", Value::Array(cleaning.to_vec()));
    {
        let mut held = copies.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(at) = held.iter().position(|(one, _)| *one == key) {
            let found = held.remove(at);
            let copied = found.1.clone();
            held.push(found);
            return Ok(Some(copied));
        }
    }
    let Some(record) = library.record(source)? else { return Ok(None) };
    let Some(opened) = library.opened(source)? else { return Ok(None) };
    let (mut image, mut alpha) = (clear::filled(&opened.rgb, opened.alpha.as_deref()).into_owned(), opened.alpha);
    let full = (image.width as usize, image.height as usize);
    if !cleaning.is_empty() {
        image = grade::cleaned(&image, &json!({"v": 1, "steps": cleaning, "parts": []}), luts);
    }
    if full.0.max(full.1) > long {
        let small = pictures::thumbnail(&image, long as u32);
        alpha = alpha.and_then(|alpha| export::resized(&image, Some(&alpha), small.width, small.height).1);
        image = small;
    }
    let copied = Arc::new(Copied { rgb: image, alpha, full, seed: Some(json!(grain_seed(&record))) });
    let mut held = copies.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    held.push((key, copied.clone()));
    while held.len() > COPIES {
        held.remove(0);
    }
    Ok(Some(copied))
}

/// `adjust.grain_seed`: the seed of the grain Adjust lays on this version: the picture's own, and on a
/// version made from it one that goes by that version too. With the same seed each time, Adjust, another
/// tool and Adjust again would lay the same grain on itself, and it would grow as it is.
fn grain_seed(version: &serde_json::Map<String, Value>) -> u64 {
    let seed = version.get("params").and_then(|params| params.get("seed")).and_then(Value::as_u64).unwrap_or(0);
    let made = version.get("kind").and_then(Value::as_str) == Some("final");
    seed ^ if made { u64::from(crc32fast::hash(importing::text_or_empty(version.get("id")).as_bytes())) } else { 0 }
}

/// `adjust_source`: what a version is adjusted from: the version it was graded from, with that
/// grade, when Adjust made it and that version is still there; else itself, with none.
pub fn adjust_source(library: &library::Library, version: &str) -> Result<(String, Option<Value>), library::Trouble> {
    if let Some(record) = library.record(version)? {
        let params = record.get("params");
        if params.and_then(|params| params.get("fixed")) == Some(&json!("adjust")) {
            if let Some(made @ Value::Object(_)) = params.and_then(|params| params.get("adjust")) {
                let source = importing::text_or_empty(made.get("from"));
                if !source.is_empty() && library.record(&source)?.is_some() {
                    return Ok((source, made.get("stack").cloned()));
                }
            }
        }
    }
    Ok((version.to_string(), None))
}

/// `_adjust_target`: the tray picture body["id"] and its version body["source"], or a refusal.
type Target = Result<(serde_json::Map<String, Value>, String), (u16, Value)>;

fn adjust_target(library: &library::Library, given: &serde_json::Map<String, Value>) -> Result<Target, library::Trouble> {
    let record = library.record(&importing::text_or_empty(given.get("id")))?;
    let Some(record) = record.filter(|record| record.get("kind").and_then(Value::as_str).unwrap_or("draft") == "draft") else {
        return Ok(Err((404, json!({"error": "That picture is not in the library."}))));
    };
    if library::truthy(record.get("params").and_then(|params| params.get("page"))) {
        return Ok(Err((400, json!({"error": COMIC_PAGE}))));
    }
    let id = importing::text_or_empty(record.get("id"));
    let source = importing::text_or_empty(given.get("source"));
    let version = library.record(&source)?;
    if version.as_ref().is_some_and(|version| library::truthy(version.get("early"))) {
        return Ok(Err((400, json!({"error": "This picture is shown half-way: it can be worked on once it is whole."}))));
    }
    let of_it = version.is_some_and(|version| {
        source == id || (version.get("kind").and_then(Value::as_str) == Some("final") && version.get("parent").and_then(Value::as_str) == Some(id.as_str()))
    });
    if !of_it {
        return Ok(Err((400, json!({"error": "That version is not of this picture."}))));
    }
    Ok(Ok((record, source)))
}

/// `_graded_from`: whether the picture stands with a grade kept on its version `source`, which
/// "nothing changed" then takes off again.
fn graded_from(library: &library::Library, record: &serde_json::Map<String, Value>, source: &str) -> Result<bool, library::Trouble> {
    let tray = library.tray()?;
    let kept = tray.iter().find(|entry| entry.get("id") == record.get("id")).and_then(|entry| entry.get("adjusted"));
    Ok(kept.is_some_and(|kept| {
        kept.get("from").and_then(Value::as_str) == Some(source) && adjust::clean_stack(kept.get("stack")).is_ok_and(|stack| !grade::changes_nothing(&stack))
    }))
}

/// `_graded`: a new version of a tray picture, its version `source` with a checked stack on it
/// at full size. Ok(None) when the version is gone; Err with the sentence when the stack could
/// not be put on (a step of an add-on that failed). `run`: the engine's steps of add-ons.
#[allow(clippy::too_many_arguments)]
fn graded(library: &library::Library, packs: &cards::Places, luts: &luts::Luts, record: &serde_json::Map<String, Value>, source: &str, stack: &Value, look: &str, run: grade::AddonRun) -> Result<Result<Option<serde_json::Map<String, Value>>, String>, library::Trouble> {
    let Some(version) = library.record(source)? else { return Ok(Ok(None)) };
    let Ok(data) = std::fs::read(library::picture_file(library.folder(), source, false)) else { return Ok(Ok(None)) };
    let Some(opened) = pictures::open(&data) else { return Ok(Ok(None)) };
    let text = opened.texts.get("parameters").unwrap_or("").to_string();
    let seed = json!(grain_seed(&version));
    let source_picture = clear::filled(&opened.rgb, opened.alpha.as_deref());
    let depth = if grade::needs_depth(stack) { depth_map(library.folder(), source) } else { None };
    let made = match grade::render(&grade::cleaned(&source_picture, stack, luts), stack, Some(&seed), None, luts, depth, Some(run)) {
        Ok(made) => made,
        Err(grade::Refused(why)) if !grade::added_on(stack).is_empty() => return Ok(Err(why)),
        Err(_) => return Ok(Ok(None)),
    };
    let mut grade = serde_json::Map::new();
    grade.insert("from".into(), json!(source));
    grade.insert("stack".into(), stack.clone());
    if !look.is_empty() {
        grade.insert("look".into(), json!(look)); // the look's name, for the list of versions
    }
    let mut params = making::carried(version.get("params").and_then(Value::as_object).unwrap_or(&serde_json::Map::new()));
    params.insert("fixed".into(), json!("adjust"));
    params.insert("adjust".into(), Value::Object(grade));
    let sheet = importing::text_or_empty(record.get("sheet"));
    let parent = importing::text_or_empty(record.get("id"));
    let keep = library::Keep { sheet: &sheet, infotext: &text, kind: "final", parent: &parent, made_from: source, took: None };
    // A picture cut out stays cut out: grading changes its colours, not its outline.
    let alpha = opened.alpha.filter(|_| (made.width, made.height) == (opened.rgb.width, opened.rgb.height));
    let rgb = clear::put_back(made, &opened.rgb, alpha.as_deref());
    library.add(&library::Made { rgb, alpha }, params, &keep, &|source, name| library.cards.get(packs, source, name)).map(|made| Ok(Some(made)))
}

/// An id that can only name a file in the library's folder.
fn plain_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// Where a picture's depth map is kept: beside it, `images/<id>.depth.png` (grey, near bright).
fn depth_file(folder: &std::path::Path, id: &str) -> std::path::PathBuf {
    folder.join("images").join(format!("{id}.depth.png"))
}

/// A picture's depth map, 0..1, when it has been worked out.
fn depth_map(folder: &std::path::Path, id: &str) -> Option<Arc<cv::Mat>> {
    if !plain_id(id) {
        return None;
    }
    let grey = pictures::open_grey(&std::fs::read(depth_file(folder, id)).ok()?)?;
    Some(Arc::new(cv::Mat { w: grey.width as usize, h: grey.height as usize, c: 1, data: grey.data.iter().map(|v| f32::from(*v) / 255.0).collect() }))
}

/// One depth map worked out at a time: a second ask for the same picture finds the first's.
static DEPTH_TURN: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// The depth map of the picture `id` worked out by the engine's depth reader and kept, unless it
/// is kept already. A picture that is not there is left to the caller's own refusal.
async fn ensure_depth(shared: &Shared, id: &str) -> Result<(), String> {
    let folder = shared.library.folder().to_path_buf();
    if !plain_id(id) || !library::picture_file(&folder, id, false).is_file() {
        return Ok(());
    }
    let _turn = DEPTH_TURN.lock().await;
    let file = depth_file(&folder, id);
    if file.is_file() {
        return Ok(());
    }
    let Some(answer) = ask_engine(shared, axum::http::Method::POST, "/worker/depth", Some(json!({"id": id})), std::time::Duration::from_secs(900)).await else {
        return Err("Could not estimate depth: the engine did not answer.".into());
    };
    let Some(map) = answer.get("map").and_then(Value::as_str) else { return Err(grade::NO_DEPTH.into()) };
    let made = adjust::strict_base64(map).filter(|data| pictures::open_grey(data).is_some()).ok_or("The depth reader gave back no picture.")?;
    let written = on_files(move || {
        let partial = file.with_extension("part");
        std::fs::write(&partial, &made).and_then(|()| std::fs::rename(&partial, &file)).is_ok()
    })
    .await;
    if written { Ok(()) } else { Err("The depth map could not be kept.".into()) }
}

/// POST /adjust/depth {source}: the depth map of a version worked out now, so the first preview
/// with depth of field does not wait for it: {"map": grey PNG in base64, near bright}, or why not.
async fn adjust_depth(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let source = importing::text_or_empty(given.get("source"));
    if !plain_id(&source) || !library::picture_file(shared.library.folder(), &source, false).is_file() {
        return answered(404, json!({"error": "That picture is not in the library."}));
    }
    if let Err(why) = ensure_depth(&shared, &source).await {
        return answered(400, json!({"error": why}));
    }
    let file = depth_file(shared.library.folder(), &source);
    match on_files(move || std::fs::read(file).ok()).await {
        Some(data) => {
            use base64::Engine as _;
            answered(200, json!({"map": base64::engine::general_purpose::STANDARD.encode(data)}))
        }
        None => answered(400, json!({"error": "The depth map could not be kept."})),
    }
}

/// POST /adjust/focus {source}: where depth of field should focus at first, on the subject the
/// engine finds (as Frame's fit does: a body, the figure, a face) or on what stands out:
/// {"focus": [x, y] in shares, "by"}.
async fn adjust_focus(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let source = importing::text_or_empty(given.get("source"));
    let asked = source.clone();
    let opened = ask_library(&shared, move |library, _| {
        if library.record(&asked)?.is_none() {
            return Ok(None);
        }
        let Ok(data) = std::fs::read(library::picture_file(library.folder(), &asked, false)) else { return Ok(None) };
        Ok(pictures::open(&data).map(|opened| (opened.rgb.width, opened.rgb.height, pictures::thumbnail(&opened.rgb, 256))))
    })
    .await;
    let (width, height, small) = match opened {
        Ok(Some(found)) => found,
        Ok(None) => return answered(404, json!({"error": "That picture is not in the library."})),
        Err(response) => return response,
    };
    let found = ask_engine(&shared, axum::http::Method::POST, "/worker/subject", Some(json!({"id": source})), std::time::Duration::from_secs(60)).await;
    let subject = found.as_ref().and_then(|found| {
        let by = found.get("by").and_then(Value::as_str).filter(|by| ["body", "figure", "face"].contains(by))?;
        let four: Vec<f64> = found.get("box")?.as_array()?.iter().filter_map(Value::as_f64).collect();
        let [x0, y0, x1, y1] = <[f64; 4]>::try_from(four).ok()?;
        (x1 > x0 && y1 > y0).then_some((by.to_string(), [x0, y0, x1, y1]))
    });
    let answer = tokio::task::spawn_blocking(move || match subject {
        Some((by, found)) => json!({"focus": frame::focus_point((width, height), Some(found), &cv::Mat::new(1, 1, 1)), "by": by}),
        None => json!({"focus": frame::focus_point((width, height), None, &frame::saliency(&small)), "by": "saliency"}),
    })
    .await
    .unwrap_or_else(|_| json!({"error": "The focus could not be found."}));
    answered(if answer.get("error").is_some() { 500 } else { 200 }, answer)
}

/// The steps of add-ons in a stack, put on by the engine (`/worker/adjust/addon`): the float
/// picture after Adjust's own steps is sent as little-endian f32 in base64 and comes back so.
/// Called from the library's blocking work, so it waits on the engine there.
fn addon_runner(shared: &Shared) -> impl Fn(&cv::Mat, &[Value], &grade::Ctx) -> Result<cv::Mat, String> + Send + Sync + 'static {
    use base64::Engine;
    let shared = shared.clone();
    let handle = tokio::runtime::Handle::current();
    move |plane, steps, ctx| {
        let bytes: Vec<u8> = plane.data.iter().flat_map(|value| value.to_le_bytes()).collect();
        let body = json!({"plane": base64::engine::general_purpose::STANDARD.encode(bytes), "w": plane.w, "h": plane.h, "steps": steps,
                          "seed": ctx.seed, "full": [ctx.full.0, ctx.full.1], "scale": ctx.scale});
        let wait = std::time::Duration::from_secs(600);
        let answer = handle.block_on(ask_engine(&shared, axum::http::Method::POST, "/worker/adjust/addon", Some(body), wait)).ok_or(grade::ADDED_NEED_ENGINE)?;
        if let Some(why) = answer.get("error").and_then(Value::as_str) {
            return Err(why.to_string());
        }
        let data = answer.get("plane").and_then(Value::as_str).and_then(|text| base64::engine::general_purpose::STANDARD.decode(text).ok()).unwrap_or_default();
        if data.len() != plane.data.len() * 4 {
            return Err("The add-on steps did not return a picture of the same size.".into());
        }
        let data = data.as_chunks::<4>().0.iter().map(|four| f32::from_le_bytes(*four)).collect();
        Ok(cv::Mat { w: plane.w, h: plane.h, c: 3, data })
    }
}

/// POST /adjust/preview (Works.answer_adjust_preview): body["source"] with body["stack"] on it,
/// body["long"] (400 to 1600) on its longer side, as a JPEG.
async fn adjust_preview(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let long = given.get("long").filter(|long| long.is_number()).and_then(Value::as_f64).unwrap_or(1200.0);
    let run = addon_runner(&shared);
    let stack = match adjust::clean_stack(given.get("stack")) {
        Ok(stack) => stack,
        Err(why) => return { let (status, answer) = adjust_refused(why); answered(status, answer) },
    };
    if grade::needs_depth(&stack) {
        if let Err(why) = ensure_depth(&shared, &importing::text_or_empty(given.get("source"))).await {
            return answered(400, json!({"error": why}));
        }
    }
    let (copies, luts) = (shared.copies.clone(), shared.luts.clone());
    let answer = ask_library(&shared, move |library, _| {
        let source = importing::text_or_empty(given.get("source"));
        let Some(found) = copy_of(library, &copies, &luts, &source, long.clamp(400.0, 1600.0) as usize, &cleaning_of(&stack))? else {
            return Ok(Err((404, json!({"error": "That picture is not in the library."}))));
        };
        let depth = if grade::needs_depth(&stack) { depth_map(library.folder(), &source) } else { None };
        Ok(match grade::render(&found.rgb, &stack, found.seed.as_ref(), Some(found.full), &luts, depth, Some(&run)) {
            // Colour at full resolution (4:4:4): halved colour would soften fringes the Keep has.
            Ok(made) => Ok(match &found.alpha {
                Some(alpha) if alpha.len() * 3 == made.data.len() => pictures::jpeg_sampled(&pictures::on_white(&made, alpha), 92, true),
                _ => pictures::jpeg_sampled(&made, 92, true),
            }),
            Err(why) => Err((400, json!({"error": why.0}))),
        })
    })
    .await;
    match answer {
        Ok(Ok(bytes)) => ([(header::CONTENT_TYPE, "image/jpeg"), (header::CACHE_CONTROL, "no-store")], bytes).into_response(),
        Ok(Err((status, answer))) => answered(status, answer),
        Err(response) => response,
    }
}

/// POST /adjust/keep (Works.answer_adjust_keep): body["stack"] on body["source"], a version of
/// the tray picture body["id"], at full size, kept as a new version of that picture.
async fn adjust_keep(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let run = addon_runner(&shared);
    if adjust::clean_stack(given.get("stack")).is_ok_and(|stack| grade::needs_depth(&stack)) {
        if let Err(why) = ensure_depth(&shared, &importing::text_or_empty(given.get("source"))).await {
            return answered(400, json!({"error": why}));
        }
    }
    let luts = shared.luts.clone();
    let answer = ask_library(&shared, move |library, packs| {
        let (record, source) = match adjust_target(library, &given)? {
            Ok(found) => found,
            Err(refused) => return Ok(refused),
        };
        let stack = match adjust::clean_stack(given.get("stack")) {
            Ok(stack) => stack,
            Err(why) => return Ok(adjust_refused(why)),
        };
        if grade::changes_nothing(&stack) && !graded_from(library, &record, &source)? {
            return Ok((400, json!({"error": "Nothing has changed yet."})));
        }
        if let Some(missing) = grade::lut_missing(&stack, &luts) {
            return Ok((400, json!({"error": missing})));
        }
        let look: String = given.get("look").and_then(Value::as_str).map(|look| look.chars().take(40).collect()).unwrap_or_default();
        let made = match graded(library, &packs, &luts, &record, &source, &stack, &look, &run)? {
            Ok(Some(made)) => made,
            Ok(None) => return Ok((404, json!({"error": "That picture is not in the library."}))),
            Err(why) => return Ok((400, json!({"error": why}))),
        };
        let id = importing::text_or_empty(record.get("id"));
        library.answer_mark(json!({"id": id, "station": "letter"}).as_object().expect("an object"))?;
        Ok((200, json!({"picture": made, "tray": library.tray()?})))
    })
    .await;
    match answer {
        Ok((status, answer)) => answered(status, answer),
        Err(response) => response,
    }
}

// ------------------------------------------------------------------ export (export.rs)

/// GET /export/fonts?text=…: the names of the fonts a text watermark can be drawn in, and the letters
/// of the text each of them has none for.
async fn export_fonts(State(shared): State<Shared>, Query(pairs): Query<Vec<(String, String)>>) -> Response {
    let text = card_answers::query_of(pairs).remove("text").unwrap_or_default();
    let (names, lacking) = on_files(move || {
        let fonts = fonts_here(&shared);
        // Plain letters every font has: no file is read for them.
        let odd: String = text.chars().filter(|c| !c.is_ascii()).take(200).collect();
        let lacking: serde_json::Map<String, Value> = if odd.is_empty() {
            serde_json::Map::new()
        } else {
            fonts.iter().filter_map(|(name, path)| Some((name.clone(), export::lacking(&export::open_font(path)?, &odd)))).filter(|(_, letters)| !letters.is_empty()).map(|(name, letters)| (name, Value::String(letters))).collect()
        };
        let mut names: Vec<String> = fonts.into_keys().collect();
        names.sort_by_key(|name| name.to_lowercase());
        (names, lacking)
    })
    .await;
    answered(200, json!({"fonts": names, "lacking": lacking}))
}

/// GET /export/marks: the watermark pictures kept.
async fn export_marks(State(shared): State<Shared>) -> Response {
    let marks = on_files(move || export::marks(&shared.config.data)).await;
    answered(200, json!({"marks": marks}))
}

/// POST /export/marks?name=…, the picture as the body: kept as a watermark picture (a PNG with
/// its alpha) under a name not taken: {"name", "marks"}.
async fn export_mark_add(State(shared): State<Shared>, Query(pairs): Query<Vec<(String, String)>>, body: axum::body::Bytes) -> Response {
    let name = card_answers::query_of(pairs).remove("name").unwrap_or_default();
    let answer = on_files(move || {
        export::add_mark(&shared.config.data, &name, &body).map(|name| (name, export::marks(&shared.config.data)))
    })
    .await;
    match answer {
        Ok((name, marks)) => answered(200, json!({"name": name, "marks": marks})),
        Err(why) => answered(400, json!({"error": why})),
    }
}

/// POST /export/marks/delete {name}: a watermark picture let go: {"marks"}.
async fn export_mark_delete(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let name = importing::text_or_empty(given.get("name"));
    let answer = on_files(move || {
        let file = export::marks_folder(&shared.config.data).join(format!("{name}.png"));
        if !export::mark_name_ok(&name) || !file.is_file() {
            return Err(export::NO_MARK);
        }
        std::fs::remove_file(file).map_err(|_| "The watermark could not be removed.")?;
        Ok(export::marks(&shared.config.data))
    })
    .await;
    match answer {
        Ok(marks) => answered(200, json!({"marks": marks})),
        Err(why) => answered(400, json!({"error": why})),
    }
}

/// The library's files and facts of the pictures asked for, in order, or why not. With `all`
/// false one that is gone from the library is only an item whose file is not there: the export
/// counts it and goes on.
async fn export_items(shared: &Shared, ids: Vec<String>, all: bool) -> Result<Vec<export::Item>, Response> {
    let answer = ask_library(shared, move |library, _| {
        let mut items = Vec::new();
        // All at once: the library's file is not looked at anew for each.
        let there: std::collections::HashMap<_, _> = library.records(&ids)?.into_iter().collect();
        // The name of the file is told by the picture as it was opened: its versions ask that one.
        let opened = |record: &serde_json::Map<String, Value>| importing::text_or_empty(record.get("params").and_then(|params| params.get("imported")));
        let first: Vec<String> = there.values().filter(|record| opened(record).is_empty()).map(|record| importing::text_or_empty(record.get("parent"))).filter(|id| !id.is_empty()).collect();
        let first: std::collections::HashMap<_, _> = library.records(&first)?.into_iter().collect();
        for id in &ids {
            let record = match there.get(id).cloned() {
                Some(record) => record,
                None if all || ids.len() == 1 => return Ok(None),
                None => serde_json::Map::new(),
            };
            let params = record.get("params").and_then(Value::as_object);
            let seed = params.and_then(|params| params.get("seed")).map(|seed| match seed {
                Value::String(text) => text.clone(),
                Value::Number(number) => number.to_string(),
                _ => String::new(),
            });
            let mut name = opened(&record);
            if name.is_empty() {
                name = first.get(&importing::text_or_empty(record.get("parent"))).map(opened).unwrap_or_default();
            }
            let name = export::file_stem(&name).to_string();
            // No seed is known of a picture opened from a file: its name says more than its id.
            let seed = seed.filter(|seed| !seed.is_empty() && seed != "-1").unwrap_or_else(|| if name.is_empty() { id.clone() } else { name.clone() });
            items.push(export::Item { id: id.clone(), file: library::picture_file(library.folder(), id, false), seed, date: export::day_of(record.get("created")),
                model: params.and_then(|params| params.get("model")).and_then(Value::as_str).map(library::model_file).map(|name| {
                    name.rsplit_once('.').map_or(name.clone(), |(stem, _)| stem.to_string())
                }).unwrap_or_default(), name });
        }
        Ok(Some(items))
    })
    .await;
    match answer {
        Ok(Some(items)) => Ok(items),
        Ok(None) => Err(answered(404, json!({"error": "That picture is not in the library."}))),
        Err(response) => Err(response),
    }
}

/// The settings checked and what their watermark needs found on this computer.
async fn export_ready(shared: &Shared, given: Option<&Value>) -> Result<(export::Settings, export::Material), Response> {
    let settings = export::clean(given).map_err(|why| answered(400, json!({"error": why})))?;
    let wanted = settings.clone();
    let shared = shared.clone();
    let material = on_files(move || {
        let fonts = if matches!(wanted.mark.kind, export::MarkKind::Text { .. }) { fonts_here(&shared) } else { Default::default() };
        export::material(&wanted.mark, &fonts, &shared.config.data)
    })
    .await
    .map_err(|why| answered(400, json!({"error": why})))?;
    Ok((settings, material))
}

/// POST /export/preview {id, settings}: the picture as it would be exported, shown at most 768
/// pixels a side (a PNG; alpha on white); its exported size in `x-nyxd-size`.
async fn export_preview(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let id = importing::text_or_empty(given.get("id"));
    let items = match export_items(&shared, vec![id], true).await {
        Ok(items) => items,
        Err(response) => return response,
    };
    let (settings, material) = match export_ready(&shared, given.get("settings")).await {
        Ok(ready) => ready,
        Err(response) => return response,
    };
    let file = items[0].file.clone();
    let made = on_files(move || {
        let data = std::fs::read(&file).ok()?;
        let (rgb, alpha, _) = export::prepared(&data, &settings, &material)?;
        let size = format!("{}x{}", rgb.width, rgb.height);
        let flat = alpha.map_or_else(|| rgb.clone(), |alpha| pictures::on_white(&rgb, &alpha));
        Some((pictures::png(&pictures::thumbnail_with(&flat, 768, pictures::Filter::Bicubic), &[]), size))
    })
    .await;
    match made {
        Some((bytes, size)) => {
            let mut answer = ([(header::CONTENT_TYPE, "image/png"), (header::CACHE_CONTROL, "no-store")], bytes).into_response();
            if let Ok(value) = HeaderValue::from_str(&size) {
                answer.headers_mut().insert("x-nyxd-size", value);
            }
            answer
        }
        None => answered(500, json!({"error": "That picture could not be read."})),
    }
}

/// The folder an export goes to: the one named, or the library's exports/<today>.
fn export_folder(shared: &Shared, named: &str) -> std::path::PathBuf {
    if named.trim().is_empty() {
        shared.library.folder().join("exports").join(chrono::Local::now().format("%Y-%m-%d").to_string())
    } else {
        std::path::PathBuf::from(named.trim())
    }
}

/// POST /export/names, as /export/start: what the files would be called, nothing written:
/// {"names", "numbered": how many of them get -2, -3… as their name is another's already}.
async fn export_names(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let ids: Vec<String> = given.get("ids").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).take(export::MOST).map(str::to_string).collect();
    let mut asked = given.get("settings").cloned().unwrap_or(Value::Null);
    // The names do not depend on it, and the page asks before it is chosen.
    if let Some(asked) = asked.as_object_mut() {
        asked.insert("words".into(), json!(false));
        asked.remove("mark");
    }
    let settings = match export::clean(Some(&asked)) {
        Ok(settings) => settings,
        Err(why) => return answered(400, json!({"error": why})),
    };
    let items = match export_items(&shared, ids, false).await {
        Ok(items) => items,
        Err(response) => return response,
    };
    let folder = (given.get("to") == Some(&json!("folder"))).then(|| export_folder(&shared, &importing::text_or_empty(given.get("folder")))).filter(|folder| folder.is_absolute());
    let (names, numbered) = on_files(move || export::names_for(&items, &settings, folder.as_deref())).await;
    answered(200, json!({"names": names, "numbered": numbered}))
}

/// POST /export/start {ids, settings, to: "download" | "folder", folder}: an export started:
/// {"run": its state}. "folder" writes into `folder` (a full path, made when missing), or into
/// the library's exports/<today> when it is left out.
async fn export_start(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let ids: Option<Vec<String>> = given.get("ids").and_then(Value::as_array).map(|ids| ids.iter().filter_map(Value::as_str).map(str::to_string).collect());
    let ids = match ids {
        Some(ids) if !ids.is_empty() && ids.len() <= export::MOST && ids.len() == given["ids"].as_array().map_or(0, Vec::len) => ids,
        _ => return answered(400, json!({"error": format!("Export 1 to {} pictures.", export::MOST)})),
    };
    let to = importing::text_or_empty(given.get("to"));
    if to != "download" && to != "folder" {
        return answered(400, json!({"error": "Download the export or save it to a folder."}));
    }
    let (settings, material) = match export_ready(&shared, given.get("settings")).await {
        Ok(ready) => ready,
        Err(response) => return response,
    };
    let items = match export_items(&shared, ids, false).await {
        Ok(items) => items,
        Err(response) => return response,
    };
    let destination = if to == "folder" {
        let folder = export_folder(&shared, &importing::text_or_empty(given.get("folder")));
        if !folder.is_absolute() {
            return answered(400, json!({"error": "Give the folder's full path."}));
        }
        let made = folder.clone();
        if !on_files(move || std::fs::create_dir_all(&made).is_ok() && made.is_dir()).await {
            return answered(400, json!({"error": "That folder cannot be written."}));
        }
        export::Destination::Folder(folder)
    } else {
        export::Destination::Download(shared.config.data.join("tmp").join("exports"))
    };
    let id = new_id();
    let folder = match &destination {
        export::Destination::Folder(folder) => Some(folder.clone()),
        export::Destination::Download(_) => None,
    };
    let run = shared.exports.start(&id, items.len(), folder);
    let (exports, data) = (shared.exports.clone(), shared.config.data.clone());
    tokio::task::spawn_blocking(move || export::run(&exports, &id, &items, &settings, &material, &destination, &data));
    answered(200, json!({"run": run.describe()}))
}

/// GET /export/run/{id}: how an export goes.
async fn export_state(State(shared): State<Shared>, axum::extract::Path(id): axum::extract::Path<String>) -> Response {
    match shared.exports.get(&id) {
        Some(run) => answered(200, json!({"run": run.describe()})),
        None => answered(404, json!({"error": "That export is not known."})),
    }
}

/// POST /export/run/{id}/cancel: an export stopped before its next picture.
async fn export_cancel(State(shared): State<Shared>, axum::extract::Path(id): axum::extract::Path<String>, body: Body) -> Response {
    read_away(body).await;
    if shared.exports.cancel(&id) {
        answered(200, json!({}))
    } else {
        answered(404, json!({"error": "That export is not running."}))
    }
}

/// GET /export/run/{id}/file: the file of a finished export to the browser, as an attachment.
async fn export_file(State(shared): State<Shared>, axum::extract::Path(id): axum::extract::Path<String>, request: Request) -> Response {
    let Some(run) = shared.exports.get(&id).filter(|run| run.state == "done") else { return not_here() };
    let Some(file) = run.file.clone() else { return not_here() };
    let kind = match run.mime.as_str() {
        "application/zip" => "application/zip",
        "image/jpeg" => "image/jpeg",
        "image/webp" => "image/webp",
        _ => "image/png",
    };
    let mut answer = send_file(file, kind, "no-store", request).await;
    if answer.status().is_success() {
        // The name as it is goes percent-encoded (RFC 6266); the plain one is for what cannot read that.
        let name: String = run.file_name.chars().map(|c| if c.is_ascii_graphic() && c != '"' && c != '\\' { c } else { '_' }).collect();
        let whole: String = run.file_name.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-._~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect();
        if let Ok(value) = HeaderValue::from_str(&format!("attachment; filename=\"{name}\"; filename*=UTF-8''{whole}")) {
            answer.headers_mut().insert(header::CONTENT_DISPOSITION, value);
        }
    }
    answer
}

/// POST /export/run/{id}/show: the folder an export wrote into, opened.
async fn export_show(State(shared): State<Shared>, axum::extract::Path(id): axum::extract::Path<String>, body: Body) -> Response {
    read_away(body).await;
    match shared.exports.get(&id).and_then(|run| run.folder) {
        Some(folder) => opened(on_files(move || open_folder(&folder)).await),
        None => answered(404, json!({"error": "That export wrote into no folder."})),
    }
}

/// POST /frame/keep {id, source, frame}: the version `source` of the tray picture `id` framed
/// (flipped, turned, straightened, cropped: frame.rs) at full size, kept as a new version.
async fn frame_keep(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let answer = ask_library(&shared, move |library, packs| {
        let (record, source) = match adjust_target(library, &given)? {
            Ok(found) => found,
            Err(refused) => return Ok(refused),
        };
        let wanted = match frame::clean(given.get("frame"), true) {
            Ok(wanted) => wanted,
            Err(why) => return Ok((400, json!({"error": why}))),
        };
        let Some(version) = library.record(&source)? else { return Ok((404, json!({"error": "That picture is not in the library."}))) };
        let Ok(data) = std::fs::read(library::picture_file(library.folder(), &source, false)) else {
            return Ok((404, json!({"error": "That picture is not in the library."})));
        };
        let Some(opened) = pictures::open(&data) else { return Ok((404, json!({"error": "That picture is not in the library."}))) };
        if let Some(why) = frame::refused(opened.rgb.width, opened.rgb.height, &wanted) {
            return Ok((400, json!({"error": why})));
        }
        let (rgb, alpha) = frame::apply(&opened.rgb, opened.alpha.as_deref(), &wanted);
        let text = opened.texts.get("parameters").unwrap_or("").to_string();
        let mut params = making::carried(version.get("params").and_then(Value::as_object).unwrap_or(&serde_json::Map::new()));
        params.insert("fixed".into(), json!("frame"));
        params.insert("frame".into(), json!({"from": source, "frame": wanted.wire()}));
        let sheet = importing::text_or_empty(record.get("sheet"));
        let parent = importing::text_or_empty(record.get("id"));
        let keep = library::Keep { sheet: &sheet, infotext: &text, kind: "final", parent: &parent, made_from: &source, took: None };
        let made = library.add(&library::Made { rgb, alpha }, params, &keep, &|source, name| library.cards.get(&packs, source, name))?;
        Ok((200, json!({"picture": made, "tray": library.tray()?})))
    })
    .await;
    match answer {
        Ok((status, answer)) => answered(status, answer),
        Err(response) => response,
    }
}

/// The version `source` (a version of the tray picture `id`) opened, with the pixel art settings
/// checked against it: the tray picture's record, the version, the picture and the settings.
type PixelSource = (serde_json::Map<String, Value>, String, pictures::Opened, pixel::Pixel);

fn pixel_source(library: &library::Library, given: &serde_json::Map<String, Value>) -> Result<Result<PixelSource, (u16, Value)>, library::Trouble> {
    let (record, source) = match adjust_target(library, given)? {
        Ok(found) => found,
        Err(refused) => return Ok(Err(refused)),
    };
    let wanted = match pixel::clean(given.get("pixel")) {
        Ok(wanted) => wanted,
        Err(why) => return Ok(Err((400, json!({"error": why})))),
    };
    let gone = || Ok(Err((404, json!({"error": "That picture is not in the library."}))));
    let Ok(data) = std::fs::read(library::picture_file(library.folder(), &source, false)) else { return gone() };
    let Some(opened) = pictures::open(&data) else { return gone() };
    if let Some(why) = pixel::refused(opened.rgb.width, opened.rgb.height, &wanted) {
        return Ok(Err((400, json!({"error": why}))));
    }
    Ok(Ok((record, source, opened, wanted)))
}

/// POST /pixel/preview {id, source, pixel}: the version `source` as pixel art, a PNG at its small
/// size (one pixel a block): the page draws it large without smoothing.
async fn pixel_preview(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let answer = ask_library(&shared, move |library, _| {
        Ok(match pixel_source(library, &given)? {
            Err(refused) => Err(refused),
            Ok((_, _, opened, wanted)) => {
                let (rgb, alpha) = pixel::apply(&opened.rgb, opened.alpha.as_deref(), &pixel::Pixel { large: false, ..wanted });
                Ok(pictures::png(&pixel::joined(rgb, alpha), &[]))
            }
        })
    })
    .await;
    match answer {
        Ok(Ok(bytes)) => ([(header::CONTENT_TYPE, "image/png"), (header::CACHE_CONTROL, "no-store")], bytes).into_response(),
        Ok(Err((status, answer))) => answered(status, answer),
        Err(response) => response,
    }
}

/// POST /pixel/keep {id, source, pixel}: the version `source` as pixel art, kept as a new version
/// of the tray picture `id`.
async fn pixel_keep(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let answer = ask_library(&shared, move |library, packs| {
        let (record, source, opened, wanted) = match pixel_source(library, &given)? {
            Ok(found) => found,
            Err(refused) => return Ok(refused),
        };
        let Some(version) = library.record(&source)? else { return Ok((404, json!({"error": "That picture is not in the library."}))) };
        let (rgb, alpha) = pixel::apply(&opened.rgb, opened.alpha.as_deref(), &wanted);
        let text = opened.texts.get("parameters").unwrap_or("").to_string();
        let mut params = making::carried(version.get("params").and_then(Value::as_object).unwrap_or(&serde_json::Map::new()));
        params.insert("fixed".into(), json!("pixel"));
        params.insert("pixel".into(), json!({"from": source, "pixel": wanted.wire()}));
        let sheet = importing::text_or_empty(record.get("sheet"));
        let parent = importing::text_or_empty(record.get("id"));
        let keep = library::Keep { sheet: &sheet, infotext: &text, kind: "final", parent: &parent, made_from: &source, took: None };
        let made = library.add(&library::Made { rgb, alpha }, params, &keep, &|source, name| library.cards.get(&packs, source, name))?;
        Ok((200, json!({"picture": made, "tray": library.tray()?})))
    })
    .await;
    match answer {
        Ok((status, answer)) => answered(status, answer),
        Err(response) => response,
    }
}

/// What Colour works on: the tray picture's record, the version, its picture, the settings, where
/// the colours come from, and the variant's picture when they come from one.
struct ColourSource {
    record: serde_json::Map<String, Value>,
    source: String,
    opened: pictures::Opened,
    wanted: colour::Colour,
    way: colour::Way,
    variant: Option<pictures::Pixels>,
}

fn colour_source(library: &library::Library, given: &serde_json::Map<String, Value>) -> Result<Result<ColourSource, (u16, Value)>, library::Trouble> {
    let (record, source) = match adjust_target(library, given)? {
        Ok(found) => found,
        Err(refused) => return Ok(Err(refused)),
    };
    let cleaned = colour::clean(given.get("colour")).and_then(|wanted| Ok((wanted, colour::way(given.get("colour"))?)));
    let (wanted, way) = match cleaned {
        Ok(cleaned) => cleaned,
        Err(why) => return Ok(Err((400, json!({"error": why})))),
    };
    let read = |id: &str| std::fs::read(library::picture_file(library.folder(), id, false)).ok().and_then(|data| pictures::open(&data));
    let Some(opened) = read(&source) else { return Ok(Err((404, json!({"error": "That picture is not in the library."})))) };
    let variant = match &way {
        colour::Way::Picture { variant, .. } => {
            let own = library.record(variant)?.is_some_and(|made| {
                made.get("kind").and_then(Value::as_str) == Some("variant") && made.get("parent").and_then(Value::as_str) == record.get("id").and_then(Value::as_str)
            });
            let Some(made) = own.then(|| read(variant)).flatten() else { return Ok(Err((404, json!({"error": colour::NO_VARIANT})))) };
            Some(made.rgb)
        }
        _ => None,
    };
    Ok(Ok(ColourSource { record, source, opened, wanted, way, variant }))
}

/// The picture coloured the way asked, mixed by the strength; and the settings as they are kept.
async fn coloured_as_asked(shared: &Shared, from: ColourSource) -> Result<(ColourSource, pictures::Pixels, Value), Response> {
    let by_model = match from.way {
        colour::Way::Model => Some(coloured_by_engine(shared, &from.source, &from.wanted.model, (from.opened.rgb.width, from.opened.rgb.height)).await?),
        _ => None,
    };
    let made = tokio::task::spawn_blocking(move || {
        let photo = &from.opened.rgb;
        let (made, mut kept) = match (&from.way, by_model) {
            (colour::Way::Strokes(asked), _) => {
                let mut kept = asked.wire();
                kept["way"] = json!("strokes");
                (Arc::new(lineart::coloured(photo, asked)), kept)
            }
            (colour::Way::Picture { lines, .. }, _) => {
                let variant = from.variant.as_ref().expect("a variant is read with its way");
                let made = if *lines { lineart::lined(photo, variant) } else { lineart::sized(variant, photo) };
                (Arc::new(made), json!({"way": "picture", "own_lines": lines}))
            }
            (colour::Way::Model, Some((made, by))) => (made, json!({"model": by})),
            (colour::Way::Model, None) => unreachable!("the engine was asked"),
        };
        kept["strength"] = json!(from.wanted.strength);
        let rgb = colour::mixed(photo, &made, from.wanted.strength);
        (from, rgb, kept)
    });
    made.await.map_err(|_| answered(500, json!({"error": "The preview could not be made."})))
}

static COLOUR_TURN: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// The version coloured by the engine's model (kept for the next ask), and the model's name.
async fn coloured_by_engine(shared: &Shared, source: &str, model: &str, size: (u32, u32)) -> Result<(Arc<pictures::Pixels>, String), Response> {
    let _turn = COLOUR_TURN.lock().await;
    if !model.is_empty() {
        if let Some(kept) = colour::kept(source, model) {
            return Ok((kept, model.to_string()));
        }
    }
    let asked = json!({"id": source, "model": model});
    let Some(answer) = ask_engine(shared, axum::http::Method::POST, "/worker/colour", Some(asked), std::time::Duration::from_secs(600)).await else {
        return Err(answered(503, json!({"error": "The photo could not be coloured: the engine did not answer."})));
    };
    if let Some(why) = answer.get("error").and_then(Value::as_str) {
        return Err(answered(400, json!({"error": why})));
    }
    let Some(picture) = answer.get("picture").and_then(Value::as_str) else { return Err(answered(400, json!({"error": colour::NO_MODEL}))) };
    let by = importing::text_or_empty(answer.get("by"));
    let made = adjust::strict_base64(picture)
        .and_then(|data| pictures::open(&data))
        .filter(|opened| (opened.rgb.width, opened.rgb.height) == size && opened.rgb.channels == 3)
        .ok_or_else(|| answered(500, json!({"error": "The colouring model gave back no picture."})))?;
    let made = Arc::new(made.rgb);
    colour::keep(source, &by, made.clone());
    Ok((made, by))
}

/// POST /colour/preview {id, source, colour}: the version `source` coloured and mixed by the
/// strength, as a PNG.
async fn colour_preview(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let from = match ask_library(&shared, move |library, _| colour_source(library, &given)).await {
        Ok(Ok(found)) => found,
        Ok(Err((status, answer))) => return answered(status, answer),
        Err(response) => return response,
    };
    let (from, rgb, _) = match coloured_as_asked(&shared, from).await {
        Ok(made) => made,
        Err(response) => return response,
    };
    let png = tokio::task::spawn_blocking(move || pictures::png(&pixel::joined(rgb, from.opened.alpha), &[])).await;
    match png {
        Ok(bytes) => ([(header::CONTENT_TYPE, "image/png"), (header::CACHE_CONTROL, "no-store")], bytes).into_response(),
        Err(_) => answered(500, json!({"error": "The preview could not be made."})),
    }
}

/// POST /colour/keep {id, source, colour}: the version `source` coloured, kept as a new version
/// of the tray picture `id`.
async fn colour_keep(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let from = match ask_library(&shared, move |library, _| colour_source(library, &given)).await {
        Ok(Ok(found)) => found,
        Ok(Err((status, answer))) => return answered(status, answer),
        Err(response) => return response,
    };
    let (from, rgb, kept) = match coloured_as_asked(&shared, from).await {
        Ok(made) => made,
        Err(response) => return response,
    };
    let answer = ask_library(&shared, move |library, packs| {
        kept_version(library, &packs, &from.record, &from.source, library::Made { rgb, alpha: from.opened.alpha }, from.opened.texts.get("parameters").unwrap_or(""), "colour", json!({"from": from.source, "colour": kept}))
    })
    .await;
    match answer {
        Ok((status, answer)) => answered(status, answer),
        Err(response) => response,
    }
}

/// A picture a tool of Fix made of the version `source`, kept as a new version of the tray
/// picture `record`: what the tool was told goes under its own name in the params.
#[allow(clippy::too_many_arguments)]
fn kept_version(library: &library::Library, packs: &cards::Places, record: &serde_json::Map<String, Value>, source: &str, made: library::Made, infotext: &str, tool: &str, told: Value) -> Result<(u16, Value), library::Trouble> {
    let Some(version) = library.record(source)? else { return Ok((404, json!({"error": "That picture is not in the library."}))) };
    let mut params = making::carried(version.get("params").and_then(Value::as_object).unwrap_or(&serde_json::Map::new()));
    params.insert("fixed".into(), json!(tool));
    params.insert(tool.into(), told);
    let sheet = importing::text_or_empty(record.get("sheet"));
    let parent = importing::text_or_empty(record.get("id"));
    let keep = library::Keep { sheet: &sheet, infotext, kind: "final", parent: &parent, made_from: source, took: None };
    let made = library.add(&made, params, &keep, &|source, name| library.cards.get(packs, source, name))?;
    Ok((200, json!({"picture": made, "tray": library.tray()?})))
}

/// What Retouch works on: the tray picture's record, the version, its picture, the strokes.
type RetouchSource = (serde_json::Map<String, Value>, String, pictures::Opened, retouch::Retouch);

fn retouch_source(library: &library::Library, given: &serde_json::Map<String, Value>) -> Result<Result<RetouchSource, (u16, Value)>, library::Trouble> {
    let (record, source) = match adjust_target(library, given)? {
        Ok(found) => found,
        Err(refused) => return Ok(Err(refused)),
    };
    let wanted = match retouch::clean(given.get("retouch")) {
        Ok(wanted) if wanted.strokes.is_empty() => return Ok(Err((400, json!({"error": retouch::NOTHING})))),
        Ok(wanted) => wanted,
        Err(why) => return Ok(Err((400, json!({"error": why})))),
    };
    let data = std::fs::read(library::picture_file(library.folder(), &source, false)).ok();
    match data.and_then(|data| pictures::open(&data)) {
        Some(opened) => Ok(Ok((record, source, opened, wanted))),
        None => Ok(Err((404, json!({"error": "That picture is not in the library."})))),
    }
}

/// POST /retouch/preview {id, source, retouch}: the version `source` retouched, a PNG.
async fn retouch_preview(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let (_, _, opened, wanted) = match ask_library(&shared, move |library, _| retouch_source(library, &given)).await {
        Ok(Ok(found)) => found,
        Ok(Err((status, answer))) => return answered(status, answer),
        Err(response) => return response,
    };
    let bytes = on_files(move || pictures::png(&pixel::joined(retouch::cut_out(&opened.rgb, opened.alpha.as_deref(), &wanted), opened.alpha), &[])).await;
    ([(header::CONTENT_TYPE, "image/png"), (header::CACHE_CONTROL, "no-store")], bytes).into_response()
}

/// POST /retouch/keep {id, source, retouch}: the version `source` retouched, kept as a new
/// version of the tray picture `id`.
async fn retouch_keep(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let answer = ask_library(&shared, move |library, packs| {
        let (record, source, opened, wanted) = match retouch_source(library, &given)? {
            Ok(found) => found,
            Err(refused) => return Ok(refused),
        };
        let rgb = retouch::cut_out(&opened.rgb, opened.alpha.as_deref(), &wanted);
        kept_version(library, &packs, &record, &source, library::Made { rgb, alpha: opened.alpha }, opened.texts.get("parameters").unwrap_or(""), "retouch", json!({"from": source, "retouch": wanted.wire()}))
    })
    .await;
    match answer {
        Ok((status, answer)) => answered(status, answer),
        Err(response) => response,
    }
}

/// What a film from a still is made of: the settings, the version's picture and record, and
/// its depth map when the move needs one.
struct MotionSource {
    settings: motion::Settings,
    source: String,
    picture: pictures::Pixels,
    params: serde_json::Map<String, Value>,
    depth: Option<Arc<cv::Mat>>,
    /// The strokes painted: flow and sway for Move::Paint, area while there is a light, part while
    /// a part moves, eyes while they blink or look aside.
    paint: Vec<motion::Stroke>,
    /// The eyes repainted closed and looking aside (see motion_eyes), as the settings ask.
    closed: Option<pictures::Pixels>,
    aside: Option<pictures::Pixels>,
}

/// The body {id, source, motion} of Motion's preview and Keep, checked and opened.
async fn motion_source(shared: &Shared, given: serde_json::Map<String, Value>) -> Result<MotionSource, Response> {
    let mut settings = motion::clean(given.get("motion")).map_err(|why| answered(400, json!({"error": why})))?;
    let paint = motion::strokes(given.get("motion").and_then(|motion| motion.get("paint"))).map_err(|why| answered(400, json!({"error": why})))?;
    let (painting, lights, moving) = (settings.moving == motion::Move::Paint, settings.light != motion::Light::None, settings.part != motion::Part::None);
    let looking = settings.blink || settings.glance;
    let paint: Vec<motion::Stroke> = paint
        .into_iter()
        .filter(|one| match one.how {
            motion::How::Area => lights,
            motion::How::Part => moving,
            motion::How::Eyes => looking,
            motion::How::Flow | motion::How::Sway => painting,
        })
        .collect();
    if painting && !paint.iter().any(|one| matches!(one.how, motion::How::Flow | motion::How::Sway)) {
        return Err(answered(400, json!({"error": motion::NO_PAINT})));
    }
    if moving && !paint.iter().any(|one| one.how == motion::How::Part) {
        return Err(answered(400, json!({"error": motion::NO_PART})));
    }
    if looking && !paint.iter().any(|one| one.how == motion::How::Eyes) {
        return Err(answered(400, json!({"error": motion::NO_EYES})));
    }
    let opened = ask_library(shared, move |library, _| {
        let source = match adjust_target(library, &given)? {
            Ok((_, source)) => source,
            Err(refused) => return Ok(Err(refused)),
        };
        let missing = (404, json!({"error": "That picture is not in the library."}));
        let Some(version) = library.record(&source)? else { return Ok(Err(missing)) };
        let Some(opened) = std::fs::read(library::picture_file(library.folder(), &source, false)).ok().and_then(|data| pictures::open(&data)) else {
            return Ok(Err(missing));
        };
        let params = version.get("params").and_then(Value::as_object).cloned().unwrap_or_default();
        // The eyes' frames made for this version, when asked for; the same size as it.
        let frame = |wanted: bool, which: &str, why: &str| -> Result<Option<pictures::Pixels>, (u16, Value)> {
            if !wanted {
                return Ok(None);
            }
            std::fs::read(eyes_file(library.folder(), &source, which))
                .ok()
                .and_then(|data| pictures::open(&data))
                .filter(|one| (one.rgb.width, one.rgb.height) == (opened.rgb.width, opened.rgb.height))
                .map(|one| Some(one.rgb))
                .ok_or((400, json!({"error": why})))
        };
        let eyes = frame(settings.blink, "closed", motion::NO_CLOSED).and_then(|closed| Ok((closed, frame(settings.glance, "aside", motion::NO_ASIDE)?)));
        Ok(eyes.map(|(closed, aside)| (source, opened.flat(), params, closed, aside)))
    })
    .await?;
    let (source, picture, params, closed, aside) = opened.map_err(|(status, answer)| answered(status, answer))?;
    // The particles follow the picture's own seed: a preview and its Keep show the same ones.
    settings.seed = params.get("seed").and_then(|seed| seed.as_u64().or(seed.as_i64().map(|seed| seed as u64))).unwrap_or(0);
    let depth = if settings.moving.by_depth() {
        if let Err(why) = ensure_depth(shared, &source).await {
            let why = if why == grade::NO_DEPTH { motion::NO_DEPTH.to_string() } else { why };
            return Err(answered(400, json!({"error": why})));
        }
        Some(depth_map(shared.library.folder(), &source).ok_or_else(|| answered(400, json!({"error": motion::NO_DEPTH})))?)
    } else {
        None
    };
    Ok(MotionSource { settings, source, picture, params, depth, paint, closed, aside })
}

/// The film of `made` written by the app's ffmpeg into `out`, at `size` and `fps`: the cover
/// (its first frame) and how many frames it has.
fn motion_film(code: &std::path::Path, made: &MotionSource, settings: motion::Settings, size: (u32, u32), out: &std::path::Path) -> Result<(pictures::Pixels, usize), String> {
    let ffmpeg = film::find(code).ok_or(film::NO_FFMPEG)?;
    let filming = if settings.part == motion::Part::None {
        motion::Filming::new(&made.picture, made.depth.as_deref(), settings, size)?.painted(&made.paint)
    } else {
        // The part cut out and its place filled: the film is made from the rest, the part on top.
        let (back, part) = motion::cut_out(&made.picture, &made.paint);
        let held = made.paint.iter().find(|one| one.how == motion::How::Part).map(|one| one.points[0]);
        motion::Filming::new(&back, made.depth.as_deref(), settings, size)?.painted(&made.paint).with_part(&part, held)
    };
    let tone = |frame: &Option<pictures::Pixels>| frame.as_ref().map(|one| motion::toned(one, &made.picture, &made.paint));
    let filming = filming.with_eyes(&made.paint, tone(&made.closed).as_ref(), tone(&made.aside).as_ref());
    let cover = filming.frame(0);
    let count = film::write(&ffmpeg, (0..filming.count()).map(|i| filming.frame(i)), size, settings.fps, film::Format::Mp4, out)?;
    Ok((cover, count))
}

/// Where an eyes' frame of Motion is kept: beside the version it was made from, as its depth map
/// is, `images/<id>.eyes-closed.png` or `.eyes-aside.png`; it goes with the version.
fn eyes_file(folder: &std::path::Path, source: &str, which: &str) -> std::path::PathBuf {
    folder.join("images").join(format!("{source}.eyes-{which}.png"))
}

/// POST /motion/eyes {id, source, variant, which}: a variant Repaint made of the version (the
/// eyes repainted closed, or looking aside) kept as that version's eyes frame for Motion, so
/// later repaints, which throw unchosen variants away, do not take it. It never becomes a version.
async fn motion_eyes(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let which = importing::text_or_empty(given.get("which"));
    if which != "closed" && which != "aside" {
        return answered(400, json!({"error": "The eyes are closed or look aside."}));
    }
    let variant = importing::text_or_empty(given.get("variant"));
    let kept = ask_library(&shared, move |library, _| {
        let (record, source) = match adjust_target(library, &given)? {
            Ok(found) => found,
            Err(refused) => return Ok(Err(refused)),
        };
        let id = importing::text_or_empty(record.get("id"));
        let gone = (404, json!({"error": "That variant is gone: make the eyes again."}));
        let Some(made) = library.record(&variant)? else { return Ok(Err(gone)) };
        if made.get("kind").and_then(Value::as_str) != Some("variant") || made.get("parent").and_then(Value::as_str) != Some(id.as_str()) {
            return Ok(Err(gone));
        }
        let read = |one: &str| std::fs::read(library::picture_file(library.folder(), one, false)).ok().and_then(|data| pictures::open(&data).map(|opened| (data, opened.rgb)));
        let (Some((data, eyes)), Some((_, base))) = (read(&variant), read(&source)) else { return Ok(Err(gone)) };
        if (eyes.width, eyes.height) != (base.width, base.height) {
            return Ok(Err((400, json!({"error": "Those eyes were made for another version: make them again."}))));
        }
        let path = eyes_file(library.folder(), &source, &which);
        let written = std::fs::write(&path, &data);
        Ok(match written {
            Ok(()) => Ok(json!({"which": which, "source": source})),
            Err(error) => Err((500, json!({"error": error.to_string()}))),
        })
    })
    .await;
    match kept {
        Ok(Ok(answer)) => Json(answer).into_response(),
        Ok(Err((status, answer))) => answered(status, answer),
        Err(refused) => refused,
    }
}

/// POST /motion/eyes/made {id, source}: which eyes' frames this version has, {closed, aside}.
async fn motion_eyes_made(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let found = ask_library(&shared, move |library, _| {
        Ok(adjust_target(library, &given)?.map(|(_, source)| {
            let has = |which: &str| eyes_file(library.folder(), &source, which).is_file();
            json!({"closed": has("closed"), "aside": has("aside")})
        }))
    })
    .await;
    match found {
        Ok(Ok(answer)) => Json(answer).into_response(),
        Ok(Err((status, answer))) => answered(status, answer),
        Err(refused) => refused,
    }
}

/// POST /motion/preview {id, source, motion}: a small film of the move (480 on the long side,
/// 12 frames a second) for the page to loop, as video/mp4.
async fn motion_preview(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let made = match motion_source(&shared, object_of(&body)).await {
        Ok(made) => made,
        Err(refused) => return refused,
    };
    let code = shared.config.code.clone();
    let written = on_files(move || {
        let settings = motion::Settings { fps: 12, ..made.settings };
        let size = motion::film_size(made.picture.width, made.picture.height, 480);
        let out = std::env::temp_dir().join(format!("nyxd-motion-{}.mp4", library::token()));
        let done = motion_film(&code, &made, settings, size, &out).and_then(|_| std::fs::read(&out).map_err(|error| error.to_string()));
        let _ = std::fs::remove_file(&out);
        done
    })
    .await;
    match written {
        Ok(data) => ([(header::CONTENT_TYPE, "video/mp4"), (header::CACHE_CONTROL, "no-store")], data).into_response(),
        Err(why) => answered(400, json!({"error": why})),
    }
}

/// POST /motion/keep {id, source, motion}: the film at its size kept as a film of its own (a
/// draft on a sheet of its own, as the Video station keeps one, made from the version): not a
/// version of the tray picture, whose next tool should not start from a film's cover.
async fn motion_keep(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let made = match motion_source(&shared, object_of(&body)).await {
        Ok(made) => made,
        Err(refused) => return refused,
    };
    let (code, data) = (shared.config.code.clone(), shared.config.data.clone());
    let written = on_files(move || {
        let size = motion::film_size(made.picture.width, made.picture.height, made.settings.size);
        let out = data.join("images").join(format!("{}.making.mp4", library::token()));
        motion_film(&code, &made, made.settings, size, &out).map(|(cover, count)| (made, cover, count, out))
    })
    .await;
    let (made, cover, count, film) = match written {
        Ok(done) => done,
        Err(why) => return answered(400, json!({"error": why})),
    };
    let answer = ask_library(&shared, move |library, packs| {
        let mut params = making::carried(&made.params);
        let mut wire = made.settings.wire();
        if !made.paint.is_empty() {
            wire["paint"] = motion::strokes_wire(&made.paint);
        }
        params.insert("motion".into(), wire);
        let fps = made.settings.fps;
        let about = json!({"frames": count, "fps": fps, "seconds": made.settings.seconds, "sound": null});
        let sheet = library::token();
        let keep = library::Keep { sheet: &sheet, infotext: "", kind: "draft", parent: "", made_from: &made.source, took: None };
        let beside = library::Beside { key: "video", about, file: film.clone() };
        let kept = library.add_beside(&library::Made { rgb: cover, alpha: None }, params, &keep, beside, &|source, name| library.cards.get(&packs, source, name));
        if kept.is_err() {
            let _ = std::fs::remove_file(&film);
        }
        Ok(json!({"picture": kept?}))
    })
    .await;
    match answer {
        Ok(answer) => answered(200, answer),
        Err(response) => response,
    }
}

/// What Light works on: the checked light, the tray picture's record, the version and its
/// picture, its depth map, words and params.
struct LightSource {
    light: relight::Light,
    painted: Vec<relight::Stroke>,
    record: serde_json::Map<String, Value>,
    source: String,
    picture: pictures::Pixels,
    alpha: Option<Vec<u8>>,
    depth: Arc<cv::Mat>,
    infotext: String,
    params: serde_json::Map<String, Value>,
}

/// The body {id, source, light} of Light's routes, checked and opened; the version's depth map
/// worked out first when it has none.
async fn light_source(shared: &Shared, given: serde_json::Map<String, Value>) -> Result<LightSource, Response> {
    let light = relight::clean(given.get("light")).map_err(|why| answered(400, json!({"error": why})))?;
    let painted = relight::clean_painted(given.get("light")).map_err(|why| answered(400, json!({"error": why})))?;
    let opened = ask_library(shared, move |library, _| {
        let (record, source) = match adjust_target(library, &given)? {
            Ok(found) => found,
            Err(refused) => return Ok(Err(refused)),
        };
        let missing = (404, json!({"error": "That picture is not in the library."}));
        let Some(version) = library.record(&source)? else { return Ok(Err(missing)) };
        let Some(opened) = std::fs::read(library::picture_file(library.folder(), &source, false)).ok().and_then(|data| pictures::open(&data)) else {
            return Ok(Err(missing));
        };
        let params = version.get("params").and_then(Value::as_object).cloned().unwrap_or_default();
        let infotext = opened.texts.get("parameters").unwrap_or("").to_string();
        Ok(Ok((record, source, opened.rgb, opened.alpha, infotext, params)))
    })
    .await?;
    let (record, source, picture, alpha, infotext, params) = opened.map_err(|(status, answer)| answered(status, answer))?;
    ensure_depth(shared, &source).await.map_err(|why| answered(400, json!({"error": why})))?;
    let depth = depth_map(shared.library.folder(), &source).ok_or_else(|| answered(400, json!({"error": grade::NO_DEPTH})))?;
    Ok(LightSource { light, painted, record, source, picture, alpha, depth, infotext, params })
}

/// POST /relight/preview {id, source, light}: the version lit, small (640 on the long side), as
/// image/png for the page to show while the light is moved.
async fn relight_preview(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let made = match light_source(&shared, object_of(&body)).await {
        Ok(made) => made,
        Err(refused) => return refused,
    };
    let data = on_files(move || {
        let size = motion::film_size(made.picture.width, made.picture.height, 640);
        let alpha = made.alpha.as_deref().and_then(|alpha| export::resized(&made.picture, Some(alpha), size.0, size.1).1);
        pictures::png(&pixel::joined(relight::painted_on(relight::lit(&made.picture, &made.depth, &made.light, size), &made.painted), alpha), &[])
    })
    .await;
    ([(header::CONTENT_TYPE, "image/png"), (header::CACHE_CONTROL, "no-store")], data).into_response()
}

/// POST /relight/keep {id, source, light}: the version lit at full size (its alpha with it), kept
/// as a new version of the tray picture; the light kept in its params.
async fn relight_keep(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let made = match light_source(&shared, object_of(&body)).await {
        Ok(made) => made,
        Err(refused) => return refused,
    };
    let answer = ask_library(&shared, move |library, packs| {
        let rgb = relight::painted_on(relight::lit(&made.picture, &made.depth, &made.light, (made.picture.width, made.picture.height)), &made.painted);
        let mut params = making::carried(&made.params);
        params.insert("fixed".into(), json!("relight"));
        let mut light = made.light.wire();
        if !made.painted.is_empty() {
            light["painted"] = Value::Array(made.painted.iter().map(relight::Stroke::wire).collect());
        }
        params.insert("relight".into(), json!({"from": made.source, "light": light}));
        let sheet = importing::text_or_empty(made.record.get("sheet"));
        let parent = importing::text_or_empty(made.record.get("id"));
        let keep = library::Keep { sheet: &sheet, infotext: &made.infotext, kind: "final", parent: &parent, made_from: &made.source, took: None };
        let kept = library.add(&library::Made { rgb, alpha: made.alpha }, params, &keep, &|source, name| library.cards.get(&packs, source, name))?;
        Ok(json!({"picture": kept, "tray": library.tray()?}))
    })
    .await;
    match answer {
        Ok(answer) => answered(200, answer),
        Err(response) => response,
    }
}

/// POST /relight/words {light}: the words that tell an edit model this light (Change's words for
/// the model pass of Light), and `short`, the light alone as IC-Light takes words.
async fn relight_words(body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    match relight::clean(given.get("light")).and_then(|light| Ok((light, relight::clean_painted(given.get("light"))?))) {
        Ok((light, painted)) => {
            answered(200, json!({"words": relight::words_painted(&light, &painted), "short": relight::short_words_painted(&light, &painted)}))
        }
        Err(why) => answered(400, json!({"error": why})),
    }
}

/// POST /worker/relight/painted {light, width, height}: the light the light's painted strokes lay
/// at that size (at most 2048 a side), as a PNG in base64: IC-Light's start takes it beside the
/// dial's light.
async fn worker_relight_painted(State(shared): State<Shared>, headers: axum::http::HeaderMap, body: axum::body::Bytes) -> Response {
    if !from_the_engine(&shared, &headers) {
        return not_the_engine();
    }
    let given = object_of(&body);
    let painted = match relight::clean_painted(given.get("light")) {
        Ok(painted) => painted,
        Err(why) => return answered(400, json!({"error": why})),
    };
    let side = |key: &str| given.get(key).and_then(Value::as_u64).filter(|side| (1..=2048).contains(side)).map(|side| side as u32);
    let (Some(width), Some(height)) = (side("width"), side("height")) else {
        return answered(400, json!({"error": "The map needs a width and a height of 1 to 2048."}));
    };
    let data = on_files(move || {
        let map = relight::painted_map(&painted, (width, height));
        let rgb = map.data.iter().map(|value| (value * 255.0).round().clamp(0.0, 255.0) as u8).collect();
        pictures::png(&pictures::Pixels::new(width, height, 3, rgb), &[])
    })
    .await;
    use base64::Engine as _;
    answered(200, json!({"map": base64::engine::general_purpose::STANDARD.encode(data)}))
}

/// GET /character/views: the views of a character sheet, each with the words Change tells an
/// edit model for it.
async fn character_views() -> Response {
    answered(200, json!({"views": character_sheet::views()}))
}

/// POST /character/sheet {ids}: the views of a character sheet (Change's variants, or pictures of
/// sheets, the newest version of each) laid side by side on one light canvas
/// (character_sheet::layout, collage::compose): a new sheet of one, picked, its words and settings
/// those of the first view; with {palette: true} the character's colours in a row under them
/// (character_sheet::palette_of), kept as `palette`. Answers with the picture and the tray.
async fn character_sheet_make(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let body = object_of(&body);
    let ids: Vec<String> = match body.get("ids") {
        Some(Value::Array(given)) => given.iter().filter_map(Value::as_str).filter(|id| !id.is_empty()).map(str::to_string).collect(),
        _ => Vec::new(),
    };
    let coloured = body.get("palette") == Some(&json!(true));
    let answer = ask_library(&shared, move |library, packs| {
        let mut sources = Vec::new();
        let mut records = Vec::new();
        for id in &ids {
            // A variant is laid as it is; a picture of a sheet as its newest version.
            let source = match library.latest(id)? {
                Some(source) => Some(source),
                None => library.record(id)?.filter(|record| record.get("kind") == Some(&json!("variant"))).map(|_| id.clone()),
            };
            let record = match &source {
                Some(source) => library.record(source)?,
                None => None,
            };
            let (Some(source), Some(record)) = (source, record) else {
                return Ok((404, json!({"error": "A view of the sheet is not in the library any more."})));
            };
            sources.push(source);
            records.push(record);
        }
        let side = |record: &serde_json::Map<String, Value>, key: &str| record.get(key).and_then(Value::as_u64).unwrap_or(1) as u32;
        let sizes: Vec<(u32, u32)> = records.iter().map(|record| (side(record, "width"), side(record, "height"))).collect();
        let palette = match sources.first().filter(|_| coloured) {
            Some(first) => library.open(first)?.map(|view| character_sheet::palette_of(&view)).unwrap_or_default(),
            None => Vec::new(),
        };
        let laid = match character_sheet::layout(&sources, &sizes, !palette.is_empty()) {
            Ok(laid) => laid,
            Err(why) => return Ok((400, json!({"error": why}))),
        };
        let asked = match collage::clean(&laid) {
            Ok(asked) => asked,
            Err(why) => return Ok((400, json!({"error": why}))),
        };
        let mut troubles = Vec::new();
        let mut open = |id: &str| match library.open(id) {
            Ok(found) => found,
            Err(trouble) => {
                troubles.push(trouble);
                None
            }
        };
        let made = collage::compose(&asked, &mut open, &std::collections::HashMap::new());
        if let Some(trouble) = troubles.pop() {
            return Err(trouble);
        }
        let mut made = match made {
            Ok(made) => made,
            Err(_) => return Ok((404, json!({"error": "A view of the sheet is not in the library any more."}))),
        };
        let first = records[0].get("params").and_then(Value::as_object).cloned().unwrap_or_default();
        let words = importing::text_or_empty(first.get("prompt"));
        let mut params = collage::params_of(&first, &words, &asked);
        params.insert("character_sheet".into(), json!(sources.len()));
        if !palette.is_empty() {
            character_sheet::paint_palette(&mut made, &palette);
            params.insert("palette".into(), json!(palette.iter().map(|[r, g, b]| format!("#{r:02x}{g:02x}{b:02x}")).collect::<Vec<_>>()));
        }
        let keep = library::Keep { sheet: &library::token(), infotext: "", kind: "draft", parent: "", made_from: "", took: None };
        let record = library.add(&library::Made { rgb: made, alpha: None }, params, &keep, &|source, name| library.cards.get(&packs, source, name))?;
        let id = importing::text_or_empty(record.get("id"));
        library.answer_mark(json!({"id": id, "picked": true}).as_object().expect("an object"))?;
        Ok((200, json!({"picture": library.record(&id)?, "tray": library.tray()?})))
    })
    .await;
    match answer {
        Ok((status, answer)) => answered(status, answer),
        Err(response) => response,
    }
}

/// What a warp is made from: the checked warp, the tray picture's record, the version and its
/// picture (with its alpha), words and params.
struct WarpSource {
    warp: warp::Warp,
    record: serde_json::Map<String, Value>,
    source: String,
    picture: pictures::Pixels,
    alpha: Option<Vec<u8>>,
    infotext: String,
    params: serde_json::Map<String, Value>,
}

/// The body {id, source, warp} of Warp's routes, checked and opened; `film` asks for poses.
async fn warp_source(shared: &Shared, given: serde_json::Map<String, Value>, film: bool) -> Result<WarpSource, Response> {
    let warp = warp::clean(given.get("warp"), film).map_err(|why| answered(400, json!({"error": why})))?;
    let opened = ask_library(shared, move |library, _| {
        let (record, source) = match adjust_target(library, &given)? {
            Ok(found) => found,
            Err(refused) => return Ok(Err(refused)),
        };
        let missing = (404, json!({"error": "That picture is not in the library."}));
        let Some(version) = library.record(&source)? else { return Ok(Err(missing)) };
        let Some(opened) = std::fs::read(library::picture_file(library.folder(), &source, false)).ok().and_then(|data| pictures::open(&data)) else {
            return Ok(Err(missing));
        };
        let params = version.get("params").and_then(Value::as_object).cloned().unwrap_or_default();
        let infotext = opened.texts.get("parameters").unwrap_or("").to_string();
        Ok(Ok(WarpSource { warp, record, source, picture: opened.rgb, alpha: opened.alpha, infotext, params }))
    })
    .await?;
    opened.map_err(|(status, answer)| answered(status, answer))
}

/// POST /warp/preview {id, source, warp}: the version warped, small (640 on the long side), as
/// image/png for the page to show while the pins are dragged.
async fn warp_preview(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let made = match warp_source(&shared, object_of(&body), false).await {
        Ok(made) => made,
        Err(refused) => return refused,
    };
    let drawn = on_files(move || {
        let size = motion::film_size(made.picture.width, made.picture.height, 640);
        let mut warping = warp::Warping::new(&made.picture, made.alpha.as_deref(), &made.warp, size)?;
        let (rgb, alpha) = warping.posed(&made.warp.to, warp::STILL_TURNS);
        Ok::<_, String>(pictures::png(&pixel::joined(rgb, alpha), &[]))
    })
    .await;
    match drawn {
        Ok(data) => ([(header::CONTENT_TYPE, "image/png"), (header::CACHE_CONTROL, "no-store")], data).into_response(),
        Err(why) => answered(400, json!({"error": why})),
    }
}

/// POST /warp/keep {id, source, warp}: the version warped at full size (its alpha with it),
/// kept as a new version of the tray picture; the warp kept in its params.
async fn warp_keep(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let made = match warp_source(&shared, object_of(&body), false).await {
        Ok(made) => made,
        Err(refused) => return refused,
    };
    let drawn = on_files(move || {
        let size = (made.picture.width, made.picture.height);
        let mut warping = warp::Warping::new(&made.picture, made.alpha.as_deref(), &made.warp, size)?;
        let (rgb, alpha) = warping.posed(&made.warp.to, warp::STILL_TURNS);
        Ok::<_, String>((made, rgb, alpha))
    })
    .await;
    let (made, rgb, alpha) = match drawn {
        Ok(drawn) => drawn,
        Err(why) => return answered(400, json!({"error": why})),
    };
    let answer = ask_library(&shared, move |library, packs| {
        let mut params = making::carried(&made.params);
        params.insert("fixed".into(), json!("warp"));
        params.insert("warp".into(), json!({"from": made.source, "warp": made.warp.wire(false)}));
        let sheet = importing::text_or_empty(made.record.get("sheet"));
        let parent = importing::text_or_empty(made.record.get("id"));
        let keep = library::Keep { sheet: &sheet, infotext: &made.infotext, kind: "final", parent: &parent, made_from: &made.source, took: None };
        let kept = library.add(&library::Made { rgb, alpha }, params, &keep, &|source, name| library.cards.get(&packs, source, name))?;
        Ok(json!({"picture": kept, "tray": library.tray()?}))
    })
    .await;
    match answer {
        Ok(answer) => answered(200, answer),
        Err(response) => response,
    }
}

/// The pin film of `made` at `size` and `fps` written by the app's ffmpeg into `out`: its
/// cover (the first frame) and how many frames it has.
fn warp_film_write(code: &std::path::Path, made: &WarpSource, size: (u32, u32), fps: u32, out: &std::path::Path) -> Result<(pictures::Pixels, usize), String> {
    let ffmpeg = film::find(code).ok_or(film::NO_FFMPEG)?;
    // A film has no clear parts: white, as the library shows them.
    let flat = made.alpha.as_deref().map(|alpha| pictures::on_white(&made.picture, alpha));
    let mut warping = warp::Warping::new(flat.as_ref().unwrap_or(&made.picture), None, &made.warp, size)?;
    let count = (made.warp.seconds * fps) as usize;
    let mut cover = None;
    let frames = warping.film(&made.warp.poses, count).inspect(|frame| {
        if cover.is_none() {
            cover = Some(frame.clone());
        }
    });
    let written = film::write(&ffmpeg, frames, size, fps, film::Format::Mp4, out)?;
    Ok((cover.ok_or("The video has no frames.")?, written))
}

/// POST /warp/film {id, source, warp}: a small film through the poses and back (480 on the long
/// side, 12 frames a second) for the page to loop, as video/mp4.
async fn warp_film(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let made = match warp_source(&shared, object_of(&body), true).await {
        Ok(made) => made,
        Err(refused) => return refused,
    };
    let code = shared.config.code.clone();
    let written = on_files(move || {
        let size = motion::film_size(made.picture.width, made.picture.height, 480);
        let out = std::env::temp_dir().join(format!("nyxd-warp-{}.mp4", library::token()));
        let done = warp_film_write(&code, &made, size, 12, &out).and_then(|_| std::fs::read(&out).map_err(|error| error.to_string()));
        let _ = std::fs::remove_file(&out);
        done
    })
    .await;
    match written {
        Ok(data) => ([(header::CONTENT_TYPE, "video/mp4"), (header::CACHE_CONTROL, "no-store")], data).into_response(),
        Err(why) => answered(400, json!({"error": why})),
    }
}

/// POST /warp/film/keep {id, source, warp}: the pin film at its size kept as a film of its own,
/// as Motion keeps one (a draft on a sheet of its own, made from the version); the warp and its
/// poses kept in its params as "warp_loop".
async fn warp_film_keep(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let made = match warp_source(&shared, object_of(&body), true).await {
        Ok(made) => made,
        Err(refused) => return refused,
    };
    let (code, data) = (shared.config.code.clone(), shared.config.data.clone());
    let written = on_files(move || {
        let size = motion::film_size(made.picture.width, made.picture.height, made.warp.size);
        let out = data.join("images").join(format!("{}.making.mp4", library::token()));
        let fps = made.warp.fps;
        warp_film_write(&code, &made, size, fps, &out).map(|(cover, count)| (made, cover, count, out))
    })
    .await;
    let (made, cover, count, film) = match written {
        Ok(done) => done,
        Err(why) => return answered(400, json!({"error": why})),
    };
    let answer = ask_library(&shared, move |library, packs| {
        let mut params = making::carried(&made.params);
        params.insert("warp_loop".into(), made.warp.wire(true));
        let about = json!({"frames": count, "fps": made.warp.fps, "seconds": made.warp.seconds, "sound": null});
        let sheet = library::token();
        let keep = library::Keep { sheet: &sheet, infotext: "", kind: "draft", parent: "", made_from: &made.source, took: None };
        let beside = library::Beside { key: "video", about, file: film.clone() };
        let kept = library.add_beside(&library::Made { rgb: cover, alpha: None }, params, &keep, beside, &|source, name| library.cards.get(&packs, source, name));
        if kept.is_err() {
            let _ = std::fs::remove_file(&film);
        }
        Ok(json!({"picture": kept?}))
    })
    .await;
    match answer {
        Ok(answer) => answered(200, answer),
        Err(response) => response,
    }
}

/// A film of the library to make something of: its file, its record, its size and its frames a
/// second; refused when there is none.
type FilmFound = (std::path::PathBuf, serde_json::Map<String, Value>, (u32, u32), film::Rate);

fn film_of(library: &library::Library, id: &str) -> Result<Result<FilmFound, (u16, Value)>, library::Trouble> {
    let missing = (404, json!({"error": "That video is not in the library."}));
    let Some(film) = library.beside(id, "video")? else { return Ok(Err(missing)) };
    let Some(record) = library.record(id)? else { return Ok(Err(missing)) };
    let side = |key: &str| record.get(key).and_then(Value::as_u64).unwrap_or(0) as u32;
    // The engine keeps a film's frames a second as a number with a point (24.0).
    let fps = film::Rate::of(record.get("video").and_then(|about| about.get("fps")).and_then(Value::as_f64).filter(|fps| (1.0..=120.0).contains(fps)).unwrap_or(24.0));
    let size = (side("width"), side("height"));
    Ok(Ok((film, record, size, fps)))
}

/// Whether a film of the library is one of Motion's, Warp's or Loop's: made before they said their
/// colours, it is BT.601 whatever its size (film::guessed_709).
fn film_of_ours(record: &serde_json::Map<String, Value>) -> bool {
    record.get("params").is_some_and(|params| ["motion", "warp_loop", "loop"].iter().any(|made| params.get(made).is_some()))
}

/// The size of a film's small frames for comparing them: 64 pixels on the long side.
fn small_size(size: (u32, u32)) -> (u32, u32) {
    let long = size.0.max(size.1).max(1) as f32;
    let scale = |side: u32| ((side as f32 * 64.0 / long).round() as u32).max(1);
    (scale(size.0), scale(size.1))
}

/// How much of a film ffmpeg may hold to give it backwards: it keeps every frame of a part.
const BACK_BYTES: usize = 1 << 30;

/// The frames of `film` from its last to its first. Nothing is read before the first is asked
/// for: `count`, how many there are, is known by then.
fn backward<'a>(ffmpeg: &'a std::path::Path, film: &'a std::path::Path, read: &'a str, size: (u32, u32), count: &'a std::cell::Cell<usize>, bytes: usize) -> impl Iterator<Item = pictures::Pixels> + 'a {
    std::iter::once(()).flat_map(move |()| looping::parts_back(count.get(), bytes / (size.0 as usize * size.1 as usize * 3))).flat_map(move |(from, to)| {
        let read = if read.is_empty() { String::new() } else { format!(",{read}") };
        film::Frames::open(ffmpeg, film, &format!("trim=start_frame={from}:end_frame={to},setpts=PTS-STARTPTS,reverse{read}"), size).into_iter().flatten()
    })
}

/// The loop of the film `film` written by the app's ffmpeg into `out`: its cover (first frame),
/// how many frames it has and whether it has sound. A blended loop keeps the film's sound, blended
/// the same; played backwards a sound is noise, so a bounce has none.
fn loop_film(code: &std::path::Path, film: &std::path::Path, size: (u32, u32), fps: film::Rate, settings: looping::Settings, out: &std::path::Path) -> Result<(pictures::Pixels, usize, bool), String> {
    let ffmpeg = film::find(code).ok_or(film::NO_FFMPEG)?;
    film::cut_off();
    let about = cutting::probe(&ffmpeg, film);
    let read = if about.guessed { "scale=in_color_matrix=bt709" } else { "" };
    let mut cover = None;
    let mut sound = None;
    let count = {
        let keep_cover = |frame: &pictures::Pixels| {
            if cover.is_none() {
                cover = Some(frame.clone());
            }
        };
        match settings.how {
            looping::How::Blend => {
                let little = small_size(size);
                let small: Vec<Vec<u8>> = film::Frames::open(&ffmpeg, film, &format!("scale={}:{}:flags=area", little.0, little.1), little)?.map(|frame| frame.data).collect();
                let cut = looping::cut(&small, fps, &settings)?;
                sound = about.sound.then_some(cut);
                film::write(&ffmpeg, looping::blended(film::Frames::open(&ffmpeg, film, read, size)?, cut).inspect(keep_cover), size, fps, film::Format::Mp4, out)?
            }
            looping::How::Bounce => {
                let seen = std::cell::Cell::new(0usize);
                let forward = film::Frames::open(&ffmpeg, film, read, size)?.inspect(|_| seen.set(seen.get() + 1));
                film::write(&ffmpeg, looping::bounced(forward, backward(&ffmpeg, film, read, size, &seen, BACK_BYTES)).inspect(keep_cover), size, fps, film::Format::Mp4, out)?
            }
        }
    };
    if film::cut_off() {
        let _ = std::fs::remove_file(out);
        return Err(film::STALLED.into());
    }
    if let Some(cut) = sound {
        looping::sounded(&ffmpeg, film, cut, fps, out)?;
    }
    Ok((cover.ok_or("The video has no frames.")?, count, sound.is_some()))
}

/// POST /video/loop {id, loop: {how, blend, trim}}: a seamless loop of the film `id`, kept as a
/// new film beside it on its sheet; refused for a film that loops already (Motion's, a loop's).
async fn video_loop(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let settings = match looping::clean(given.get("loop")) {
        Ok(settings) => settings,
        Err(why) => return answered(400, json!({"error": why})),
    };
    let id = given.get("id").and_then(Value::as_str).unwrap_or("").to_string();
    let asked = id.clone();
    let found = ask_library(&shared, move |library, _| film_of(library, &asked)).await;
    let (film, record, size, fps) = match found {
        Ok(Ok(found)) => found,
        Ok(Err((status, answer))) => return answered(status, answer),
        Err(response) => return response,
    };
    let params = record.get("params").and_then(Value::as_object).cloned().unwrap_or_default();
    if params.contains_key("motion") || params.contains_key("loop") || params.contains_key("warp_loop") {
        return answered(400, json!({"error": looping::ALREADY}));
    }
    let (code, data) = (shared.config.code.clone(), shared.config.data.clone());
    let written = on_files(move || {
        let out = data.join("images").join(format!("{}.making.mp4", library::token()));
        let done = loop_film(&code, &film, size, fps, settings, &out);
        if done.is_err() {
            let _ = std::fs::remove_file(&out);
        }
        done.map(|(cover, count, sound)| (cover, count, sound, out))
    })
    .await;
    let (cover, count, sound, made) = match written {
        Ok(done) => done,
        Err(why) => return answered(400, json!({"error": why})),
    };
    let sheet = record.get("sheet").and_then(Value::as_str).map(str::to_string).unwrap_or_else(library::token);
    let answer = ask_library(&shared, move |library, packs| {
        let mut params = making::carried(&params);
        params.insert("loop".into(), settings.wire());
        let about = json!({"frames": count, "fps": fps.wire(), "seconds": (count as f64 / fps.value() * 100.0).round() / 100.0, "sound": sound.then_some(true)});
        let keep = library::Keep { sheet: &sheet, infotext: "", kind: "draft", parent: "", made_from: &id, took: None };
        let beside = library::Beside { key: "video", about, file: made.clone() };
        let kept = library.add_beside(&library::Made { rgb: cover, alpha: None }, params, &keep, beside, &|source, name| library.cards.get(&packs, source, name));
        if kept.is_err() {
            let _ = std::fs::remove_file(&made);
        }
        Ok(json!({"film": kept?}))
    })
    .await;
    match answer {
        Ok(answer) => answered(200, answer),
        Err(response) => response,
    }
}

/// An edit asked of the film editor, read with what it is rendered from.
struct EditAsked {
    edit: cutting::Edit,
    sources: cutting::Sources,
    /// The sizes of the clips' films, the first first, and the most frames a second among them: none
    /// loses pixels or pictures to the one that happens to stand first.
    sizes: Vec<(u32, u32)>,
    fps: film::Rate,
}

/// The most frames a second among the films of an edit.
fn most_frames(films: &[FilmFound]) -> film::Rate {
    films.iter().map(|found| found.3).max_by(|a, b| a.value().total_cmp(&b.value())).unwrap_or(24.into())
}

/// The films of an edit's clips, in their order; refused when one is not there.
fn films_of(library: &library::Library, edit: &cutting::Edit) -> Result<Result<Vec<FilmFound>, (u16, String)>, library::Trouble> {
    let mut films = Vec::new();
    for (i, clip) in edit.clips.iter().enumerate() {
        match film_of(library, &clip.id)? {
            Ok(found) => films.push(found),
            Err(_) => return Ok(Err((404, format!("Clip {}: that video is not in the library.", i + 1)))),
        }
    }
    Ok(Ok(films))
}

/// How long a film of the library plays, by its record.
fn film_seconds(record: &serde_json::Map<String, Value>, fps: film::Rate) -> f64 {
    let about = record.get("video");
    let frames = about.and_then(|about| about.get("frames")).and_then(Value::as_f64).filter(|frames| *frames > 0.0);
    let seconds = about.and_then(|about| about.get("seconds")).and_then(Value::as_f64).filter(|seconds| *seconds > 0.0);
    frames.map(|frames| frames / fps.value()).or(seconds).unwrap_or(0.0)
}

/// The body {edit} of the film editor's preview and render, checked against the library: each
/// clip a film of it and trimmed inside it, the music a sound of it.
async fn edit_asked(shared: &Shared, body: &[u8]) -> Result<EditAsked, Response> {
    let given = object_of(body);
    let edit = cutting::clean(given.get("edit")).map_err(|why| answered(400, json!({"error": why})))?;
    let asked = edit.clone();
    let found = ask_library(shared, move |library, _| {
        let films = match films_of(library, &asked)? {
            Ok(films) => films,
            Err(refused) => return Ok(Err(refused)),
        };
        let music = match &asked.music {
            None => None,
            Some(music) => match library.beside(&music.id, "audio")? {
                Some(path) => Some(path),
                None => return Ok(Err((404, cutting::NO_SOUND.to_string()))),
            },
        };
        Ok(Ok((films, music)))
    })
    .await?;
    let (films, music) = found.map_err(|(status, why)| answered(status, json!({"error": why})))?;
    let (sizes, rates, fps) = (films.iter().map(|found| found.2).collect(), films.iter().map(|found| found.3).collect(), most_frames(&films));
    let code = shared.config.code.clone();
    let asked: Vec<(std::path::PathBuf, f64, bool)> = films.into_iter().map(|(path, record, _, fps)| (path, film_seconds(&record, fps), film_of_ours(&record))).collect();
    // How long each film is and whether it has sound, as ffmpeg reads the file itself (its
    // record says so too, but a record may round).
    let probed = on_files(move || {
        let ffmpeg = film::find(&code);
        asked
            .into_iter()
            .map(|(path, recorded, ours)| {
                let probed = ffmpeg.as_ref().map(|ffmpeg| cutting::probe(ffmpeg, &path)).unwrap_or(cutting::Probed { seconds: None, sound: false, guessed: false });
                (path, probed.seconds.unwrap_or(recorded), probed.sound, probed.guessed && !ours)
            })
            .collect::<Vec<_>>()
    })
    .await;
    let lengths: Vec<f64> = probed.iter().map(|(_, seconds, ..)| *seconds).collect();
    cutting::inside(&edit, &lengths).map_err(|why| answered(400, json!({"error": why})))?;
    let sounds = probed.iter().map(|(_, _, sound, _)| *sound).collect();
    let guessed = probed.iter().map(|(.., guessed)| *guessed).collect();
    let paths = probed.into_iter().map(|(path, ..)| path).collect();
    Ok(EditAsked { edit, sources: cutting::Sources { films: paths, sounds, rates, guessed, music }, sizes, fps })
}

/// POST /video/edit/size {edit}: the size and the frames a second the edit's film will have, for the
/// page to say before it is made: {"width", "height", "fps"}.
async fn video_edit_size(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let edit = match cutting::clean(object_of(&body).get("edit")) {
        Ok(edit) => edit,
        Err(why) => return answered(400, json!({"error": why})),
    };
    let shape = edit.shape;
    match ask_library(&shared, move |library, _| films_of(library, &edit)).await {
        Ok(Ok(films)) => {
            let (width, height) = cutting::edit_size(&films.iter().map(|found| found.2).collect::<Vec<_>>(), shape, cutting::LARGEST_SIDE);
            answered(200, json!({"width": width, "height": height, "fps": most_frames(&films).wire()}))
        }
        Ok(Err((status, why))) => answered(status, json!({"error": why})),
        Err(refused) => refused,
    }
}

/// POST /video/edit/music {edit}: the edit's music over the time of its film, drawn by the page
/// under the clips: {"wave", "drive", "tempo"} (sound_drive.rs, `Seen`), 1000 steps.
async fn video_edit_music(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let edit = match cutting::clean(object_of(&body).get("edit")) {
        Ok(edit) => edit,
        Err(why) => return answered(400, json!({"error": why})),
    };
    let Some(music) = edit.music.clone() else { return answered(400, json!({"error": cutting::MUSIC})) };
    let (asked, id) = (edit.clone(), music.id.clone());
    let found = ask_library(&shared, move |library, _| Ok((films_of(library, &asked)?.map(|films| most_frames(&films)), library.beside(&id, "audio")?))).await;
    let (fps, sound) = match found {
        Ok((Err((status, why)), _)) => return answered(status, json!({"error": why})),
        Ok((_, None)) => return answered(404, json!({"error": cutting::NO_SOUND})),
        Ok((Ok(fps), Some(sound))) => (fps, sound),
        Err(refused) => return refused,
    };
    let code = shared.config.code.clone();
    let seen = on_files(move || {
        let samples = sound_drive::samples(&film::find(&code).ok_or(film::NO_FFMPEG)?, &sound)?;
        Ok::<_, String>(sound_drive::seen(music.effect.as_ref(), &samples, cutting::Timeline::of(&edit, fps).frames() as usize, fps.value(), music.fade, 1000))
    })
    .await;
    match seen {
        Ok(seen) => {
            let short = |row: Vec<f64>| row.into_iter().map(|value| (value * 1000.0).round() / 1000.0).collect::<Vec<f64>>();
            answered(200, json!({"wave": short(seen.wave), "drive": short(seen.drive), "tempo": seen.tempo}))
        }
        Err(why) => answered(400, json!({"error": why})),
    }
}

/// POST /video/edit/srt {edit}: its titles as a .srt file, by the frames of the film it will be.
async fn video_edit_srt(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let edit = match cutting::clean(object_of(&body).get("edit")) {
        Ok(edit) => edit,
        Err(why) => return answered(400, json!({"error": why})),
    };
    let asked = edit.clone();
    match ask_library(&shared, move |library, _| films_of(library, &asked)).await {
        Ok(Ok(films)) => ([(header::CONTENT_TYPE, "application/x-subrip"), (header::CACHE_CONTROL, "no-store")], cutting::Timeline::of(&edit, most_frames(&films)).srt(&edit)).into_response(),
        Ok(Err((status, why))) => answered(status, json!({"error": why})),
        Err(refused) => refused,
    }
}

/// The edit rendered by the app's ffmpeg into `out`, `long` pixels at most on its long side
/// (never more than its films give, cutting::edit_size), `fps` pictures a second of its film: its size and whether it has sound.
fn render_edit(code: &std::path::Path, asked: &EditAsked, long: u32, fps: film::Rate, out: &std::path::Path) -> Result<((u32, u32), bool), String> {
    let ffmpeg = film::find(code).ok_or(film::NO_FFMPEG)?;
    let size = cutting::edit_size(&asked.sizes, asked.edit.shape, long);
    let texts: Vec<&str> = asked.edit.titles.iter().map(|title| title.text.as_str()).collect();
    let font = cutting::font_for(&cutting::fonts(code), &texts);
    let work = std::env::temp_dir().join(format!("nyxd-edit-{}", library::token()));
    let sound = cutting::render(&ffmpeg, &work, font.as_deref(), &asked.edit, &asked.sources, size, &cutting::Timeline::of(&asked.edit, asked.fps), fps, out)?;
    Ok((size, sound))
}

/// POST /video/edit/preview {edit}: the edit as a small film (480 pixels on its long side at
/// most, 12 frames a second at most, 24 with an effect to the music), as video/mp4.
async fn video_edit_preview(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let asked = match edit_asked(&shared, &body).await {
        Ok(asked) => asked,
        Err(refused) => return refused,
    };
    let code = shared.config.code.clone();
    let written = on_files(move || {
        let out = std::env::temp_dir().join(format!("nyxd-edit-{}.mp4", library::token()));
        let most = film::Rate::from(if asked.edit.music.as_ref().is_some_and(|music| music.effect.is_some()) { sound_drive::PREVIEW_FPS } else { 12 });
        let done = render_edit(&code, &asked, cutting::PREVIEW_SIDE, if asked.fps.value() < most.value() { asked.fps } else { most }, &out).and_then(|_| std::fs::read(&out).map_err(|error| error.to_string()));
        let _ = std::fs::remove_file(&out);
        done
    })
    .await;
    match written {
        Ok(data) => ([(header::CONTENT_TYPE, "video/mp4"), (header::CACHE_CONTROL, "no-store")], data).into_response(),
        Err(why) => answered(400, json!({"error": why})),
    }
}

/// POST /video/edit {edit}: the edit rendered at its size (cutting::edit_size) and kept as a new film of the library on a sheet of its own, the edit in its params.
async fn video_edit(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let asked = match edit_asked(&shared, &body).await {
        Ok(asked) => asked,
        Err(refused) => return refused,
    };
    let (code, data) = (shared.config.code.clone(), shared.config.data.clone());
    let written = on_files(move || {
        let out = data.join("images").join(format!("{}.making.mp4", library::token()));
        let made = render_edit(&code, &asked, cutting::LARGEST_SIDE, asked.fps, &out).and_then(|(size, sound)| {
            let ffmpeg = film::find(&code).ok_or(film::NO_FFMPEG)?;
            let cover = film::Frames::open(&ffmpeg, &out, "", size)?.next().ok_or("The video has no frames.")?;
            Ok((cover, sound))
        });
        if made.is_err() {
            let _ = std::fs::remove_file(&out);
        }
        made.map(|(cover, sound)| (asked, cover, sound, out))
    })
    .await;
    let (asked, cover, sound, made) = match written {
        Ok(done) => done,
        Err(why) => return answered(400, json!({"error": why})),
    };
    let answer = ask_library(&shared, move |library, packs| {
        let mut params = serde_json::Map::new();
        params.insert("edit".into(), asked.edit.wire());
        let line = cutting::Timeline::of(&asked.edit, asked.fps);
        let seconds = line.seconds(line.frames());
        let about = json!({"frames": line.frames(), "fps": asked.fps.wire(), "seconds": (seconds * 100.0).round() / 100.0, "sound": sound});
        let sheet = library::token();
        let keep = library::Keep { sheet: &sheet, infotext: "", kind: "draft", parent: "", made_from: &asked.edit.clips[0].id, took: None };
        let beside = library::Beside { key: "video", about, file: made.clone() };
        let kept = library.add_beside(&library::Made { rgb: cover, alpha: None }, params, &keep, beside, &|source, name| library.cards.get(&packs, source, name));
        if kept.is_err() {
            let _ = std::fs::remove_file(&made);
        }
        Ok(json!({"film": kept?}))
    })
    .await;
    match answer {
        Ok(answer) => answered(200, answer),
        Err(response) => response,
    }
}

/// A film written as a GIF or a WebM into a file of its own (film_save.rs), with its record. `token`:
/// how far it is and its stop go by it; a page that leaves stops it too.
async fn film_written(shared: &Shared, id: String, kind: film_save::Kind, token: String, saving: Option<String>) -> Result<(film_save::Gone, serde_json::Map<String, Value>), Response> {
    let asked = id.clone();
    let (film, record) = match ask_library(shared, move |library, _| film_of(library, &asked)).await {
        Ok(Ok((film, record, _, _))) => (film, record),
        Ok(Err(_)) => return Err(not_here()),
        Err(response) => return Err(response),
    };
    let long = record.get("video").and_then(|about| about.get("seconds")).and_then(Value::as_f64);
    let (code, data) = (shared.config.code.clone(), shared.config.data.clone());
    let out = data.join("images").join(format!("{}.making.{}", library::token(), kind.ending()));
    let take = shared.takes.begin(&token);
    let kept = record.clone();
    let _held = film_import::Held { takes: shared.takes.clone(), token, take: take.clone(), files: Vec::new() };
    let made = on_files(move || {
        let ffmpeg = film::find(&code).ok_or(film::NO_FFMPEG)?;
        let guessed = !film_of_ours(&kept) && cutting::probe(&ffmpeg, &film).guessed;
        film_save::make(&ffmpeg, &film, guessed, kind, long, &out, &take)?;
        // From here on it is deleted with what holds it, whoever has left meanwhile.
        let file = film_save::Gone(out);
        if let Some(name) = saving {
            if let (Ok(sha), Ok(about)) = (hashes::sha256_of(&file.0), std::fs::metadata(&file.0)) {
                saved::keep(&data, &sha, about.len(), &id, &name, &json!({"kind": kind.ending()}));
            }
        }
        Ok::<_, String>(file)
    })
    .await;
    made.map(|file| (file, record)).map_err(|why| answered(400, json!({"error": why})))
}

/// A file that was made to be sent once: from the disk, and deleted after it. Without a name here it
/// takes the one the page saves it under: a name in the answer goes before that.
async fn send_once(file: film_save::Gone, kind: film_save::Kind, name: Option<&str>) -> Response {
    use http_body_util::BodyExt;
    let mut answer = send_file(file.0.clone(), kind.media(), "no-store", Request::new(Body::empty())).await;
    if let Ok(named) = HeaderValue::from_str(&name.map_or("attachment".to_string(), |name| format!("attachment; filename=\"{name}\""))) {
        answer.headers_mut().insert(header::CONTENT_DISPOSITION, named);
    }
    answer.map(|body| {
        Body::new(body.map_frame(move |frame| {
            let _ = &file; // held as long as it is read
            frame
        }))
    })
}

async fn library_film_as(shared: Shared, id: String, kind: film_save::Kind, request: Request) -> Response {
    match film_written(&shared, id, kind, library::token(), saved_as(&request)).await {
        Ok((file, record)) => {
            let seed = record.get("params").and_then(|params| params.get("seed")).filter(|seed| seed.is_i64() || seed.is_u64()).map(|seed| format!("-{seed}")).unwrap_or_default();
            send_once(file, kind, Some(&format!("film{seed}.{}", kind.ending()))).await
        }
        Err(response) => response,
    }
}

/// GET /library/{id}/webm: the film as a WebM (VP9 pictures, Opus sound), named by the
/// picture's seed.
async fn library_webm(State(shared): State<Shared>, axum::extract::Path(id): axum::extract::Path<String>, request: Request) -> Response {
    library_film_as(shared, id, film_save::Kind::Webm, request).await
}

/// GET /library/{id}/gif: the film as a looping GIF for an avatar or a preview, 480 pixels on
/// its long side at most, 15 frames a second, named by the picture's seed.
async fn library_gif(State(shared): State<Shared>, axum::extract::Path(id): axum::extract::Path<String>, request: Request) -> Response {
    library_film_as(shared, id, film_save::Kind::Gif, request).await
}

/// POST /videos/made {"id", "as": "gif" or "webm", "take", "save"}: the film written so and left for
/// `videos_made_file`; `take` is the page's token, by which it is asked of and stopped as a video
/// that is added is. `save`: the name it is saved under.
async fn videos_made(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let text = |key: &str| importing::text_or_empty(given.get(key));
    let (Some(kind), token) = (film_save::Kind::of(&text("as")), text("take")) else { return answered(400, json!({"error": "Save it as a GIF or a WebM."})) };
    if token.is_empty() {
        return not_here();
    }
    let saving = Some(text("save")).filter(|name| !name.is_empty());
    match film_written(&shared, text("id"), kind, token.clone(), saving).await {
        Ok((file, _)) => {
            shared.made_films.put(&token, kind, file);
            answered(200, json!({}))
        }
        Err(response) => response,
    }
}

/// GET /videos/made/{take}: the file made for that token, once.
async fn videos_made_file(State(shared): State<Shared>, axum::extract::Path(token): axum::extract::Path<String>) -> Response {
    match shared.made_films.take(&token) {
        Some((kind, file)) => send_once(file, kind, None).await,
        None => not_here(),
    }
}

/// POST /frame/fit {source, frame, ratio: [w, h]}: the crop of that ratio on the subject of
/// the version `source` framed as `frame` (its crop left out): {"crop": [x, y, w, h] in shares
/// of the straightened picture, "by": "body", "figure", "face" (the engine found it) or
/// "saliency"}.
async fn frame_fit(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let wanted = match frame::clean(given.get("frame"), false) {
        Ok(wanted) => wanted,
        Err(why) => return answered(400, json!({"error": why})),
    };
    let ratio = match frame::ratio_of(given.get("ratio")) {
        Ok(ratio) => ratio,
        Err(why) => return answered(400, json!({"error": why})),
    };
    let source = importing::text_or_empty(given.get("source"));
    let asked = source.clone();
    let opened = ask_library(&shared, move |library, _| {
        if library.record(&asked)?.is_none() {
            return Ok(None);
        }
        let Ok(data) = std::fs::read(library::picture_file(library.folder(), &asked, false)) else { return Ok(None) };
        Ok(pictures::open(&data).map(|opened| (opened.rgb.width, opened.rgb.height, pictures::thumbnail(&opened.rgb, 256))))
    })
    .await;
    let (width, height, small) = match opened {
        Ok(Some(found)) => found,
        Ok(None) => return answered(404, json!({"error": "That picture is not in the library."})),
        Err(response) => return response,
    };
    let (tw, th) = frame::turned_size(width, height, wanted.turns);
    let size = frame::straightened_size(tw, th, wanted.angle);
    let found = ask_engine(&shared, axum::http::Method::POST, "/worker/subject", Some(json!({"id": source})), std::time::Duration::from_secs(60)).await;
    let subject = found.as_ref().and_then(|found| {
        let by = found.get("by").and_then(Value::as_str).filter(|by| ["body", "figure", "face"].contains(by))?;
        let four: Vec<f64> = found.get("box")?.as_array()?.iter().filter_map(Value::as_f64).collect();
        let [x0, y0, x1, y1] = <[f64; 4]>::try_from(four).ok()?;
        (x1 > x0 && y1 > y0).then_some((by.to_string(), [x0, y0, x1, y1]))
    });
    let answer = tokio::task::spawn_blocking(move || match subject {
        Some((by, found)) => json!({"crop": frame::fit_on_box(size, ratio, frame::moved_box(width, height, &wanted, found)), "by": by}),
        None => {
            let framed = frame::apply(&small, None, &frame::Frame { crop: [0.0, 0.0, 1.0, 1.0], ..wanted.clone() }).0;
            json!({"crop": frame::fit_on_saliency(&frame::saliency(&framed), ratio, size), "by": "saliency"})
        }
    })
    .await
    .unwrap_or_else(|_| json!({"error": "The frame could not be fitted."}));
    answered(if answer.get("error").is_some() { 500 } else { 200 }, answer)
}

/// POST /worker/adjust/grade {id, source, stack, look}: one picture of the engine's job of
/// putting a look on many (Works._run_adjust): {"picture": the new version, or null}.
/// The most a picture handed over by the engine may weigh: 8192 x 8192 in RGB and alpha, and its
/// words.
const MAX_HANDED: usize = 8192 * 8192 * 4 + 64 * 1024 * 1024;
/// The most pixels a picture handed over may have.
/// The largest job the engine may ask for, in bytes of JSON.
const MOST_JOB: usize = 64 * 1024 * 1024;
const MOST_PIXELS: u64 = 8192 * 8192;

/// A picture the engine hands over: 4 bytes of length (little-endian), that much JSON with at
/// least {width, height, alpha}, then its RGB bytes row by row, then its alpha bytes when it has
/// one. The JSON and the picture, or why they cannot be read.
fn handed_picture(body: &[u8]) -> Result<(serde_json::Map<String, Value>, library::Made), &'static str> {
    let bad = "That picture could not be read.";
    let Some(length) = body.get(..4).map(|four| u32::from_le_bytes([four[0], four[1], four[2], four[3]]) as usize) else { return Err(bad) };
    let Some(json_part) = body.get(4..4 + length) else { return Err(bad) };
    let Ok(Value::Object(given)) = serde_json::from_slice::<Value>(json_part) else { return Err(bad) };
    let side = |key: &str| given.get(key).filter(|value| py::is_int(Some(value))).and_then(Value::as_u64).filter(|side| (1..=65535).contains(side));
    let (Some(width), Some(height)) = (side("width"), side("height")) else { return Err(bad) };
    if width * height > MOST_PIXELS {
        return Err("That picture is too large to keep.");
    }
    let alpha = given.get("alpha") == Some(&Value::Bool(true));
    let pixels = &body[4 + length..];
    let area = (width * height) as usize;
    if pixels.len() != area * 3 + if alpha { area } else { 0 } {
        return Err(bad);
    }
    let rgb = pictures::Pixels::new(width as u32, height as u32, 3, pixels[..area * 3].to_vec());
    Ok((given, library::Made { rgb, alpha: alpha.then(|| pixels[area * 3..].to_vec()) }))
}

/// The file an engine made for a film, a sound or a mesh, named as it names them in the
/// library's images folder (<32 hex>.making.<ending>), with the ending of the record's key.
fn making_file(data: &std::path::Path, key: &str, name: &str) -> Option<std::path::PathBuf> {
    let ending = library::beside_ending(key)?;
    let pattern = regex::Regex::new(r"^[0-9a-f]{32}\.making\.(mp4|flac|glb)$").expect("a fixed pattern");
    if !pattern.is_match(name) || !name.ends_with(&format!(".{ending}")) {
        return None;
    }
    let path = data.join("images").join(name);
    let meta = std::fs::symlink_metadata(&path).ok()?;
    (meta.is_file() && !meta.file_type().is_symlink()).then_some(path)
}

/// How long the engine says a picture took, when it says a time at all.
fn seconds_of(given: Option<&Value>) -> Option<f64> {
    given.and_then(Value::as_f64).filter(|seconds| seconds.is_finite() && *seconds > 0.0)
}

/// POST /worker/pictures/keep: a picture the engine made, kept as `Library.add` keeps it (and a
/// film's, sound's or mesh's cover with its file beside it, as `_add_beside`). The body is a
/// handed picture (handed_picture) whose JSON has {params, sheet, infotext, kind, parent,
/// made_from, took} and, for a file beside it, beside {key, file, about}. Answers {"record"}.
async fn worker_keep(State(shared): State<Shared>, headers: axum::http::HeaderMap, body: axum::body::Bytes) -> Response {
    if !from_the_engine(&shared, &headers) {
        return not_the_engine();
    }
    let (given, made) = match handed_picture(&body) {
        Ok(read) => read,
        Err(why) => return error(StatusCode::BAD_REQUEST, why),
    };
    let Some(Value::Object(params)) = given.get("params").cloned() else { return error(StatusCode::BAD_REQUEST, "A picture is kept with its params.") };
    let beside = match given.get("beside") {
        None | Some(Value::Null) => None,
        Some(Value::Object(beside)) => {
            let key = match beside.get("key").and_then(Value::as_str) {
                Some("video") => "video",
                Some("audio") => "audio",
                Some("mesh") => "mesh",
                _ => return error(StatusCode::BAD_REQUEST, "That file cannot be kept beside a picture."),
            };
            let name = beside.get("file").and_then(Value::as_str).unwrap_or_default();
            let Some(file) = making_file(&shared.config.data, key, name) else {
                return error(StatusCode::BAD_REQUEST, "That file cannot be kept beside a picture.");
            };
            Some(library::Beside { key, about: beside.get("about").cloned().unwrap_or(json!({})), file })
        }
        Some(_) => return error(StatusCode::BAD_REQUEST, "That file cannot be kept beside a picture."),
    };
    let answer = ask_library(&shared, move |library, packs| {
        let text = |key: &str| given.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
        let (sheet, infotext, kind, parent, made_from) = (text("sheet"), text("infotext"), text("kind"), text("parent"), text("made_from"));
        let keep = library::Keep { sheet: &sheet, infotext: &infotext, kind: &kind, parent: &parent, made_from: &made_from, took: seconds_of(given.get("took")) };
        let card_of = |source: &str, name: &str| library.cards.get(&packs, source, name);
        let record = match beside {
            Some(beside) => library.add_beside(&made, params, &keep, beside, &card_of)?,
            None => library.add(&made, params, &keep, &card_of)?,
        };
        Ok(json!({"record": record}))
    })
    .await;
    match answer {
        Ok(answer) => answered(200, answer),
        Err(response) => response,
    }
}

/// POST /worker/pictures/carried: a picture shown half-way, made whole (`Library.carried_on`
/// with a picture). The body is a handed picture whose JSON has {id}. Answers {"record"}, null
/// for a picture that is not there.
async fn worker_carried(State(shared): State<Shared>, headers: axum::http::HeaderMap, body: axum::body::Bytes) -> Response {
    if !from_the_engine(&shared, &headers) {
        return not_the_engine();
    }
    let (given, made) = match handed_picture(&body) {
        Ok(read) => read,
        Err(why) => return error(StatusCode::BAD_REQUEST, why),
    };
    let id = importing::text_or_empty(given.get("id"));
    let copies = shared.copies.clone();
    let answer = ask_library(&shared, move |library, packs| {
        let card_of = |source: &str, name: &str| library.cards.get(&packs, source, name);
        let _dropped = Dropped(&copies, format!("{id}\n"));
        Ok(json!({"record": library.carried_on(&id, &made, seconds_of(given.get("took")), &card_of)?}))
    })
    .await;
    match answer {
        Ok(answer) => answered(200, answer),
        Err(response) => response,
    }
}

async fn worker_adjust_grade(State(shared): State<Shared>, headers: axum::http::HeaderMap, body: axum::body::Bytes) -> Response {
    if !from_the_engine(&shared, &headers) {
        return not_the_engine();
    }
    let given = object_of(&body);
    let run = addon_runner(&shared);
    // A look's depth of field by depth on many pictures: each one's depth worked out first.
    // The engine's job waits for this answer without holding its turn, so it can be asked.
    if adjust::clean_stack(given.get("stack")).is_ok_and(|stack| grade::needs_depth(&stack)) {
        if let Err(why) = ensure_depth(&shared, &importing::text_or_empty(given.get("source"))).await {
            // 200, as a step of an add-on that failed: the engine reads the reason of its job there.
            return answered(200, json!({"picture": null, "error": why}));
        }
    }
    let luts = shared.luts.clone();
    let answer = ask_library(&shared, move |library, packs| {
        let id = importing::text_or_empty(given.get("id"));
        let Some(record) = library.record(&id)? else { return Ok(json!({"picture": null})) };
        // Checked again, as adjust.render does: a stack that cannot be read grades nothing.
        let Ok(stack) = adjust::clean_stack(given.get("stack")) else { return Ok(json!({"picture": null})) };
        let look = given.get("look").and_then(Value::as_str).unwrap_or_default();
        let made = match graded(library, &packs, &luts, &record, &importing::text_or_empty(given.get("source")), &stack, look, &run)? {
            Ok(made) => made,
            Err(why) => return Ok(json!({"picture": null, "error": why})),
        };
        if made.is_some() {
            library.answer_mark(json!({"id": id, "station": "letter"}).as_object().expect("an object"))?;
        }
        Ok(json!({"picture": made}))
    })
    .await;
    match answer {
        Ok(answer) => answered(200, answer),
        Err(response) => response,
    }
}

/// `_look_to_put`: the name and the checked stack, without brush parts, of a look to put on
/// many pictures (a brush was painted on one picture), or the refusal.
fn look_to_put(look: Option<&Value>, luts: &luts::Luts) -> Result<(String, Value), String> {
    let Some(look @ Value::Object(_)) = look else { return Err("Choose a preset first.".into()) };
    let name = looks::name(look.get("name")).map_err(|why| why.0)?;
    let stack = adjust::without_brushes(&adjust::clean_stack(look.get("stack")).map_err(|why| why.0)?);
    if grade::changes_nothing(&stack) {
        return Err("Nothing has changed yet.".into());
    }
    if let Some(missing) = grade::lut_missing(&stack, luts) {
        return Err(missing);
    }
    Ok((name, stack))
}

/// POST /adjust/every (Works.answer_adjust_every): a look, body["look"] {name, stack}, put on
/// every picture in work but kept comic pages, as a job of kind "adjust" the engine runs: each
/// picture gets a new version graded from its newest version without lettering, or from what
/// that one was graded from.
async fn adjust_every(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let luts = shared.luts.clone();
    let line = shared.line.clone();
    let answer = ask_library(&shared, move |library, _| {
        let (name, stack) = match look_to_put(given.get("look"), &luts) {
            Ok(found) => found,
            Err(why) => return Ok((400, json!({"error": why}))),
        };
        let mut pictures = Vec::new();
        for record in library.tray()? {
            if library::truthy(record.get("params").and_then(|params| params.get("page"))) {
                continue;
            }
            let id = importing::text_or_empty(record.get("id"));
            pictures.push(json!([id, adjust_source(library, &importing::text_or_empty(record.get("clean")))?.0]));
        }
        if pictures.is_empty() {
            return Ok((400, json!({"error": "There are no pictures in the tray."})));
        }
        let count = pictures.len();
        let label = format!("Putting the preset {name} on {count} picture{}", if count == 1 { "" } else { "s" });
        let mut request = serde_json::Map::new();
        request.insert("look".into(), json!(name));
        request.insert("stack".into(), stack);
        request.insert("pictures".into(), Value::Array(pictures));
        request.insert("label".into(), json!(label));
        Ok((200, json!({"job": line.submit("adjust", request, count as i64)})))
    })
    .await;
    match answer {
        Ok((status, answer)) => answered(status, answer),
        Err(response) => response,
    }
}

/// Pictures a folder is taken from (`FOLDER_PICTURES`), and how many by one request (`MAX_FINISH`): the page asks for
/// the next ones until it has all.
const FOLDER_PICTURES: [&str; 4] = watching::PICTURES;
const MAX_FINISH: usize = 64;

/// POST /adjust/folder (Works.answer_adjust_folder): a look, body["look"], on every picture of
/// body["folder"] on this machine. They are taken into the library as one batch, as
/// Works._take_folder does (body["after"], "next" and "left" too), and each gets a new version with the look in one job of kind
/// "adjust". The look is checked first, so a refused one reads nothing.
async fn adjust_folder(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let facts = match facts_of(&shared).await {
        Ok(facts) => facts,
        Err(response) => return response,
    };
    let (luts, line, settings, config) = (shared.luts.clone(), shared.line.clone(), shared.settings.clone(), shared.config.clone());
    let answer = ask_library(&shared, move |library, packs| {
        let (name, stack) = match look_to_put(given.get("look"), &luts) {
            Ok(found) => found,
            Err(why) => return Ok((400, json!({"error": why}))),
        };
        let folder = py::strip(&importing::text_or_empty(given.get("folder"))).trim_matches('"').to_string();
        let folder = std::path::PathBuf::from(folder);
        if folder.as_os_str().is_empty() || !folder.is_dir() {
            return Ok((400, json!({"error": "There is no such folder."})));
        }
        let mut names: Vec<String> = std::fs::read_dir(&folder)
            .map(|entries| entries.filter_map(Result::ok).map(|entry| entry.file_name().to_string_lossy().into_owned()).collect())
            .unwrap_or_default();
        names.retain(|file| FOLDER_PICTURES.iter().any(|ending| file.to_lowercase().ends_with(ending)) && folder.join(file).is_file());
        names.sort_by_cached_key(|file| (file.to_lowercase(), file.clone()));
        if names.is_empty() {
            return Ok((400, json!({"error": "That folder has no pictures."})));
        }
        let after = importing::text_or_empty(given.get("after"));
        if !after.is_empty() {
            let place = (after.to_lowercase(), after.clone());
            names.retain(|file| (file.to_lowercase(), file.clone()) > place);
        }
        let sheet = library::token();
        let count = request::clean_here(&Value::Object(settings.saved()), &facts, &library.cards, &packs)["count"].clone();
        let (mut ids, mut skipped): (Vec<String>, Vec<String>) = (Vec::new(), Vec::new());
        for file in names.iter().take(MAX_FINISH) {
            let path = folder.join(file);
            if std::fs::metadata(&path).map(|meta| meta.len()).unwrap_or(0) > importing::MAX_IMPORT as u64 {
                skipped.push(file.clone());
                continue;
            }
            let data = std::fs::read(&path).unwrap_or_default();
            let (status, made) = importing::answer_import(library, &data, file, &sheet, &|given| request::clean_here(given, &facts, &library.cards, &packs), &|key, name| picture_read::here_name(&facts, &config.data, key, Some(name)), count.clone(), &|source, name| library.cards.get(&packs, source, name))?;
            match made.get("picture").and_then(|picture| picture.get("id")).filter(|_| status == 200) {
                Some(id) => ids.push(py::py_str(id)),
                None => skipped.push(file.clone()),
            }
        }
        let left = names.len().saturating_sub(MAX_FINISH);
        let next = if left > 0 { names[MAX_FINISH - 1].clone() } else { String::new() };
        if ids.is_empty() && left == 0 && after.is_empty() {
            return Ok((400, json!({"error": "None of that folder's pictures could be read.", "skipped": skipped})));
        }
        let count = ids.len();
        let label = format!("Putting the preset {name} on {count} picture{} of a folder", if count == 1 { "" } else { "s" });
        let mut request = serde_json::Map::new();
        request.insert("look".into(), json!(name));
        request.insert("stack".into(), stack);
        request.insert("pictures".into(), Value::Array(ids.iter().map(|id| json!([id, id])).collect()));
        request.insert("label".into(), json!(label));
        let job = if ids.is_empty() { Value::Null } else { json!(line.submit("adjust", request, count as i64)) };
        Ok((200, json!({"job": job, "sheet": sheet, "pictures": count, "skipped": skipped, "next": next, "left": left})))
    })
    .await;
    match answer {
        Ok((status, answer)) => answered(status, answer),
        Err(response) => response,
    }
}

/// POST /adjust/take-back (Works.answer_adjust_take_back): take back what a job of kind
/// "adjust" made, each version only while it is still the newest of its picture; the others are
/// left and counted.
async fn adjust_take_back(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let line = shared.line.clone();
    let answer = ask_library(&shared, move |library, _| {
        let id = importing::text_or_empty(given.get("job"));
        let Some(job) = line.get(&id).filter(|job| job.kind == "adjust") else {
            return Ok((404, json!({"error": "There is no such job."})));
        };
        let made: Vec<Value> = job.said.as_ref().and_then(|said| said.get("pictures")).and_then(Value::as_array).cloned().unwrap_or_default();
        let mut kept = made.clone();
        let (mut taken, mut left) = (0, 0);
        for version in &made {
            let version = importing::text_or_empty(Some(version));
            let Some(record) = library.record(&version)? else { continue };
            if library.take_back(&version, &importing::text_or_empty(record.get("parent")))? {
                taken += 1;
                if let Some(at) = kept.iter().position(|one| one.as_str() == Some(version.as_str())) {
                    kept.remove(at);
                }
                line.set_pictures(&id, kept.clone());
            } else {
                left += 1;
            }
        }
        Ok((200, json!({"taken": taken, "left": left, "tray": library.tray()?})))
    })
    .await;
    match answer {
        Ok((status, answer)) => answered(status, answer),
        Err(response) => response,
    }
}

/// POST /adjust/auto-levels (Works.answer_adjust_auto_levels): levels per channel of
/// body["source"] that clip 0.1 % at each end.
async fn adjust_auto_levels(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let answer = ask_library(&shared, move |library, _| {
        Ok(match library.open(&importing::text_or_empty(given.get("source")))? {
            Some(image) => (200, json!({"channels": grade::auto_levels(&image)})),
            None => (404, json!({"error": "That picture is not in the library."})),
        })
    })
    .await;
    match answer {
        Ok((status, answer)) => answered(status, answer),
        Err(response) => response,
    }
}

/// POST /adjust/neutral (Works.answer_adjust_neutral): the temperature and tint that make the
/// patch at body["x"], body["y"] (0 to 1) of body["source"] grey, read after body["stack"]'s
/// steps before white balance.
async fn adjust_neutral(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let empty = json!({"v": adjust::VERSION, "steps": [], "parts": []});
    let stack = given.get("stack").filter(|stack| library::truthy(Some(stack))).unwrap_or(&empty);
    let stack = match adjust::clean_stack(Some(stack)) {
        Ok(stack) => stack,
        Err(why) => return { let (status, answer) = adjust_refused(why); answered(status, answer) },
    };
    let (copies, luts) = (shared.copies.clone(), shared.luts.clone());
    let answer = ask_library(&shared, move |library, _| {
        let source = importing::text_or_empty(given.get("source"));
        let Some(found) = copy_of(library, &copies, &luts, &source, 1600, &cleaning_of(&stack))? else {
            return Ok((404, json!({"error": "That picture is not in the library."})));
        };
        let point = |key: &str| given.get(key).filter(|value| value.is_number()).and_then(Value::as_f64).filter(|value| (0.0..=1.0).contains(value));
        let (Some(x), Some(y)) = (point("x"), point("y")) else {
            return Ok((400, json!({"error": "Pick a point of the picture."})));
        };
        Ok(match grade::neutral_at(&found.rgb, &stack, found.seed.as_ref(), x, y, found.full, &luts) {
            Ok((temperature, tint)) => (200, json!({"temperature": temperature, "tint": tint})),
            Err(why) => (400, json!({"error": why.0})),
        })
    })
    .await;
    match answer {
        Ok((status, answer)) => answered(status, answer),
        Err(response) => response,
    }
}

/// The answer of /adjust/colours and /adjust/colours/file: the colours and a name, last.
fn colours_named(stats: Value, name: String) -> Value {
    let mut answer = stats.as_object().cloned().unwrap_or_default();
    answer.insert("name".into(), json!(name));
    Value::Object(answer)
}

/// POST /adjust/colours (Works.answer_colours): the colours of body["id"]'s newest version as
/// colour_match takes them: {"mean", "spread", "name"}.
async fn adjust_colours(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let answer = ask_library(&shared, move |library, _| {
        let source = library.latest(&importing::text_or_empty(given.get("id")))?;
        let record = match &source {
            Some(source) => library.record(source)?,
            None => None,
        };
        let image = match (&source, &record) {
            (Some(source), Some(_)) => library.open(source)?,
            _ => None,
        };
        let (Some(image), Some(record)) = (image, record) else {
            return Ok((404, json!({"error": "That picture is not in the library."})));
        };
        let name = match record.get("params").and_then(|params| params.get("seed")) {
            Some(seed) => format!("seed {}", py::py_str(seed)),
            None => "a picture".to_string(),
        };
        Ok((200, colours_named(grade::colour_stats(&image), name)))
    })
    .await;
    match answer {
        Ok((status, answer)) => answered(status, answer),
        Err(response) => response,
    }
}

/// POST /adjust/colours/file?name= (Works.answer_colours_file): the colours of a picture file;
/// nothing is kept.
async fn adjust_colours_file(Query(pairs): Query<Vec<(String, String)>>, body: axum::body::Bytes) -> Response {
    let name = card_answers::query_of(pairs).get("name").cloned().unwrap_or_default();
    let (status, answer) = on_files(move || {
        if body.is_empty() {
            return (400, json!({"error": "no image"}));
        }
        if body.len() > importing::MAX_IMPORT {
            return (400, json!({"error": "That file is too large."}));
        }
        let Some(opened) = pictures::brought(&body) else { return (400, json!({"error": "That file is not a picture."})) };
        let name = if name.is_empty() { "a picture".to_string() } else { name.chars().take(adjust::MAX_NAME * 2).collect() };
        (200, colours_named(grade::colour_stats(&opened.rgb), name))
    })
    .await;
    answered(status, answer)
}

/// POST /adjust/luts/add?name= (Works.answer_lut_add): a .cube file taken in.
async fn lut_add(State(shared): State<Shared>, Query(pairs): Query<Vec<(String, String)>>, body: axum::body::Bytes) -> Response {
    let name = request::basename(&card_answers::query_of(pairs).get("name").cloned().unwrap_or_default()).to_string();
    let (status, answer) = on_files(move || match shared.luts.add(&body, &name) {
        Ok((entry, already)) => (200, json!({"lut": entry, "already": already, "luts": shared.luts.list()})),
        Err(luts::Refused(why)) => (400, json!({"error": why})),
    })
    .await;
    answered(status, answer)
}

/// The figures of a pose set by hand kept on a reference card (`pose_regions::pose_of`), when
/// the card is one; a card that is a picture goes on to the engine and its pose estimator.
async fn card_pose(shared: &Shared, body: &serde_json::Map<String, Value>) -> Result<Option<pose_regions::CardPose>, Response> {
    let data = shared.config.data.clone();
    let id = match body.get("ref") {
        Some(id) if library::truthy(Some(id)) => py::py_str(id),
        _ => String::new(),
    };
    let card = on_files(move || references::kept(&data).into_iter().find(|card| card.get("id").and_then(Value::as_str) == Some(id.as_str()))).await;
    match card {
        None => Err(answered(404, json!({"error": "That reference image is not here any more."}))),
        Some(card) => Ok(pose_regions::pose_of(&card)),
    }
}

/// Read a request's body, so it can still be passed on whole.
async fn taken_apart(request: Request) -> Result<(axum::http::request::Parts, axum::body::Bytes), Response> {
    let (parts, body) = request.into_parts();
    match axum::body::to_bytes(body, 1 << 20).await {
        Ok(bytes) => Ok((parts, bytes)),
        Err(_) => Err(error(StatusCode::PAYLOAD_TOO_LARGE, "That request is too large.")),
    }
}

/// POST /pose/read (Works.answer_pose_read) for a pose set by hand: its figures fitted to the
/// frame. A picture is read by the engine's estimator.
async fn pose_read(State(shared): State<Shared>, request: Request) -> Response {
    let (parts, bytes) = match taken_apart(request).await {
        Ok(taken) => taken,
        Err(answer) => return answer,
    };
    let given = object_of(&bytes);
    match card_pose(&shared, &given).await {
        Err(answer) => answer,
        Ok(None) => pass_on(State(shared), Request::from_parts(parts, Body::from(bytes))).await,
        Ok(Some((figures, made_width, made_height))) => {
            let (width, height) = pose::frame_of(&given);
            let fitted = pose_regions::fit(&figures, (made_width, made_height), (width, height));
            answered(200, json!({"figures": pose_regions::fitted_json(&fitted), "width": width, "height": height}))
        }
    }
}

/// POST /regions/from-pose (Works.answer_regions_from_pose) for a pose set by hand: the regions
/// its figures give the frame. A picture is read by the engine's estimator.
async fn regions_from_pose(State(shared): State<Shared>, request: Request) -> Response {
    let (parts, bytes) = match taken_apart(request).await {
        Ok(taken) => taken,
        Err(answer) => return answer,
    };
    let given = object_of(&bytes);
    match card_pose(&shared, &given).await {
        Err(answer) => answer,
        Ok(None) => pass_on(State(shared), Request::from_parts(parts, Body::from(bytes))).await,
        Ok(Some((figures, made_width, made_height))) => {
            let (width, height) = pose::frame_of(&given);
            let (status, answer) = on_files(move || {
                let fitted = pose_regions::fit(&figures, (made_width, made_height), (width, height));
                match pose_regions::regions(&fitted, width, height) {
                    Ok(made) => (200, made),
                    Err(why) => (400, json!({"error": why})),
                }
            })
            .await;
            answered(status, answer)
        }
    }
}

/// POST /pose/save (Works.answer_pose_save): a pose set by hand kept as a reference card of
/// its own, body["figures"] in shares of a frame of "width" × "height", and the card's "name".
/// Its picture is the skeleton.
async fn pose_save(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let figures = match pose::clean(given.get("figures")) {
        Ok(figures) => figures,
        Err(why) => return answered(400, json!({"error": why})),
    };
    let data = shared.config.data.clone();
    let (status, answer) = on_files(move || {
        let (width, height) = pose::frame_of(&given);
        let name = match given.get("name") {
            Some(name) if library::truthy(Some(name)) => py::py_str(name),
            _ => "Pose set by hand".to_string(),
        };
        match references::add(&data, &pose::draw(&figures, width, height), &name, Some(pose::kept(&figures, width, height))) {
            Ok(card) => (200, json!({"card": card, "cards": references::listed(&data)})),
            Err(_) => (500, json!({"error": "The reference image could not be saved."})),
        }
    })
    .await;
    answered(status, answer)
}

/// GET /mockups (Works.answer_mockups): the templates of mock-ups, the app's own and those of
/// the add-ons that are on.
async fn mockups_list(State(shared): State<Shared>) -> Response {
    let data = shared.config.data.clone();
    answered(200, json!({"templates": on_files(move || mockups::list(&data)).await}))
}

/// GET /mockups/thumb?id= (Works.mockup_thumb): a small JPEG of a template.
async fn mockup_thumb(State(shared): State<Shared>, Query(pairs): Query<Vec<(String, String)>>) -> Response {
    let id = card_answers::query_of(pairs).get("id").cloned().unwrap_or_default();
    let data = shared.config.data.clone();
    let made = on_files(move || mockups::get(&data, &id).map(|template| pictures::jpeg(&pictures::thumbnail(&template.picture, mockups::THUMB), 85))).await;
    match made {
        Some(bytes) => ([(header::CONTENT_TYPE, "image/jpeg"), (header::CACHE_CONTROL, "no-store")], bytes).into_response(),
        None => not_here(),
    }
}

/// POST /mockup (Works.answer_mockup): the newest version of a picture (body["id"]) put on a
/// template (body["template"]): a PNG as large as the template.
async fn mockup_make(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let data = shared.config.data.clone();
    let answer = ask_library(&shared, move |library, _| {
        let id = importing::text_or_empty(given.get("id"));
        let source = library.latest(&id)?;
        let image = match &source {
            Some(source) => library.opened(source)?.map(|opened| export::joined(&opened.rgb, opened.alpha.as_deref())),
            None => None,
        };
        let Some(image) = image else { return Ok(Err((404, "That picture is not in the library.".to_string()))) };
        let Some(template) = mockups::get(&data, &importing::text_or_empty(given.get("template"))) else {
            return Ok(Err((404, "That template is not here: its add-on may be off.".to_string())));
        };
        Ok(mockups::place(&image, &template).map(|made| pictures::png(&made, &[])).map_err(|why| (400, why)))
    })
    .await;
    match answer {
        Ok(Ok(bytes)) => ([(header::CONTENT_TYPE, "image/png"), (header::CACHE_CONTROL, "no-store")], bytes).into_response(),
        Ok(Err((status, why))) => answered(status, json!({"error": why})),
        Err(response) => response,
    }
}

/// A variant of a tool chosen (Works.answer_promote): body["variant"] becomes the newest
/// version of body["id"], which goes on to the Letter station.
async fn library_promote(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let answer = ask_library(&shared, move |library, _| {
        let id = importing::text_or_empty(given.get("id"));
        let variant = importing::text_or_empty(given.get("variant"));
        let Some(record) = library.promote(&variant, &id)? else {
            return Ok((404, json!({"error": "That variant is no longer there. Make the variants again."})));
        };
        let mut mark = serde_json::Map::new();
        mark.insert("id".into(), json!(id));
        mark.insert("station".into(), json!("letter"));
        library.answer_mark(&mark)?;
        Ok((200, json!({"picture": record, "tray": library.tray()?})))
    })
    .await;
    match answer {
        Ok((status, answer)) => answered(status, answer),
        Err(response) => response,
    }
}

/// POST /picture/current {"id"}: an older version of a picture is its newest one again, as a copy on top.
async fn library_current(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let answer = ask_library(&shared, move |library, _| {
        let Some((record, made)) = library.make_current(&importing::text_or_empty(given.get("id")))? else {
            return Ok((404, json!({"error": "That version is no longer in the library."})));
        };
        Ok((200, json!({"picture": record, "made": made, "tray": library.tray()?})))
    })
    .await;
    match answer {
        Ok((status, answer)) => answered(status, answer),
        Err(response) => response,
    }
}

async fn library_mark(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    match ask_library(&shared, move |library, _| library.answer_mark(&given)).await {
        Ok((status, answer)) => answered(status, answer),
        Err(response) => response,
    }
}

async fn picture_metadata(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let answer = ask_library(&shared, move |library, _| {
        let id = importing::text_or_empty(given.get("id"));
        let record = if id.is_empty() { Some(Value::Object(given)) } else { library.record(&id)?.map(|record| json!(record)) };
        let Some(record) = record else { return Ok((404, json!({"error": "That picture is not in the library."}))) };
        let side = |key: &str| record[key].as_u64().and_then(|side| u32::try_from(side).ok()).unwrap_or(0);
        let params = record["params"].as_object().cloned().unwrap_or_default();
        Ok((200, json!({"text": library::describe(&params, (side("width"), side("height")))})))
    })
    .await;
    match answer {
        Ok((status, answer)) => answered(status, answer),
        Err(response) => response,
    }
}

async fn library_versions(State(shared): State<Shared>, Query(query): Query<std::collections::HashMap<String, String>>) -> Response {
    let id = query.get("id").cloned().unwrap_or_default();
    match ask_library(&shared, move |library, _| library.answer_versions(&id)).await {
        Ok((status, answer)) => answered(status, answer),
        Err(response) => response,
    }
}

/// GET /picture/qr?id=: what the QR code in a picture says: {"text", "drawn"}, the text null where
/// none can be read, `drawn` false where its QR guide was no code but a shape (nothing to scan then).
async fn picture_qr(State(shared): State<Shared>, Query(query): Query<std::collections::HashMap<String, String>>) -> Response {
    let id = query.get("id").cloned().unwrap_or_default();
    let found = ask_library(&shared, move |library, _| {
        Ok(library.record(&id)?.map(|record| (library::picture_file(library.folder(), &id, false), qr::cards_of(&record))))
    })
    .await;
    let data = shared.config.data.clone();
    let found = match found {
        Ok(found) => found,
        Err(response) => return response,
    };
    let (status, answer) = on_files(move || {
        let opened = |path: &std::path::Path| std::fs::read(path).ok().and_then(|data| pictures::open(&data)).map(pictures::Opened::flat);
        match found.as_ref().and_then(|(path, cards)| Some((opened(path)?, cards))) {
            Some((picture, cards)) => {
                let text = qr::read(&picture);
                // A card deleted since cannot be asked: it is taken for a code.
                let drawn = text.is_some() || cards.iter().any(|card| references::file(&data, card, false).and_then(|path| opened(&path)).is_none_or(|card| qr::read(&card).is_some()));
                (200, json!({"text": text, "drawn": drawn}))
            }
            None => (404, json!({"error": "That picture is not in the library."})),
        }
    })
    .await;
    answered(status, answer)
}

async fn library_search(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    match ask_library(&shared, move |library, packs| library.answer_search(&packs, &given)).await {
        Ok(answer) => answered(200, answer),
        Err(response) => response,
    }
}

async fn library_stats(State(shared): State<Shared>, axum::extract::Query(asked): axum::extract::Query<std::collections::HashMap<String, String>>) -> Response {
    let code = shared.config.code.clone();
    let query = asked.into_iter().map(|(key, value)| (key, Value::String(value))).collect();
    match ask_library(&shared, move |library, packs| library.answer_stats(&packs, &code, &query)).await {
        Ok(answer) => answered(200, answer),
        Err(response) => response,
    }
}

/// A file as it is on disk, with ranges (a film is sought in), of a media type and kept for
/// as long as `cache` says.
async fn send_file(path: PathBuf, kind: &'static str, cache: &'static str, request: Request) -> Response {
    use tower::ServiceExt;
    match tower_http::services::ServeFile::new(path).oneshot(request).await {
        Ok(answer) if answer.status().is_success() || answer.status() == StatusCode::NOT_MODIFIED => {
            let mut answer = answer.map(Body::new);
            answer.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static(kind));
            answer.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
            answer
        }
        Ok(answer) if answer.status() == StatusCode::RANGE_NOT_SATISFIABLE => answer.map(Body::new),
        _ => not_here(),
    }
}

/// The name a file is being saved under, when the page asks for it to be saved: `?save=`.
fn saved_as(request: &Request) -> Option<String> {
    let pairs: Vec<(String, String)> = Query::try_from_uri(request.uri()).map(|Query(pairs)| pairs).unwrap_or_default();
    pairs.into_iter().find(|(key, _)| key == "save").map(|(_, name)| name)
}

/// The file at `path` is being saved as `name`: kept in the list of saved files (saved.rs).
async fn keep_saved(shared: &Shared, id: String, name: String, path: PathBuf) {
    let data = shared.config.data.clone();
    on_files(move || {
        if let (Ok(sha), Ok(about)) = (hashes::sha256_of(&path), std::fs::metadata(&path)) {
            saved::keep(&data, &sha, about.len(), &id, &name, &json!({"kind": "download"}));
        }
    })
    .await;
}

/// GET /saved/find?size=&name=: whether a file of that size and name can be one saved from here,
/// so that a large one is not read for nothing: {"maybe"}.
async fn saved_maybe(State(shared): State<Shared>, Query(query): Query<std::collections::HashMap<String, String>>) -> Response {
    let size = query.get("size").and_then(|size| size.parse().ok()).unwrap_or(0);
    let name = query.get("name").cloned().unwrap_or_default();
    let maybe = on_files(move || saved::maybe(&shared.config.data, size, &name)).await;
    answered(200, json!({"maybe": maybe}))
}

/// POST /saved/find?name=, the file as the body, of any size: the version it was saved from, by the
/// checksum: {"saved": null | {"id", "name", "how", "at", "record": the version, or null when it is
/// not in the library any more}}. The file is only read.
async fn saved_find(State(shared): State<Shared>, Query(query): Query<std::collections::HashMap<String, String>>, body: Body) -> Response {
    use http_body_util::BodyExt;
    use sha2::Digest;
    let mut body = body;
    let mut digest = sha2::Sha256::new();
    while let Some(frame) = body.frame().await {
        match frame.map(|frame| frame.into_data()) {
            Ok(Ok(data)) => digest.update(&data),
            Ok(Err(_)) => {}
            Err(_) => return answered(400, json!({"error": film_import::CUT_SHORT})),
        }
    }
    let sha = saved::hex(&digest.finalize());
    let name = query.get("name").cloned().unwrap_or_default();
    let found = ask_library(&shared, move |library, _| {
        // The library is asked first: an answer it cannot give is no "deleted".
        library.record("")?;
        let Some(found) = saved::find(library.folder(), &sha, &name, |id| library.record(id).ok().flatten().is_some()) else { return Ok(Value::Null) };
        let record = library.record(&found.id)?;
        Ok(json!({"id": found.id, "name": found.name, "how": found.how, "at": found.at, "record": record}))
    })
    .await;
    match found {
        Ok(found) => answered(200, json!({"saved": found})),
        Err(response) => response,
    }
}

/// POST /saved/keep {sha, size, id, name, how}: a file the page made itself of the version `id` (a
/// grid, a mock-up) and is saving.
async fn saved_keep(State(shared): State<Shared>, body: axum::body::Bytes) -> Response {
    let given = object_of(&body);
    let text = |key: &str| importing::text_or_empty(given.get(key));
    let (sha, id, name, size) = (text("sha"), text("id"), text("name"), given.get("size").and_then(Value::as_u64).unwrap_or(0));
    let how = json!({"kind": text("how").chars().take(40).collect::<String>()});
    if !saved::sha_ok(&sha) || size == 0 {
        return answered(400, json!({"error": "That is no checksum of a file."}));
    }
    match ask_library(&shared, move |library, _| Ok(library.record(&id)?.is_some() && saved::keep(library.folder(), &sha, size, &id, &name, &how))).await {
        Ok(kept) => answered(200, json!({"kept": kept})),
        Err(response) => response,
    }
}

async fn library_image(
    State(shared): State<Shared>,
    axum::extract::Path((id, size)): axum::extract::Path<(String, String)>,
    request: Request,
) -> Response {
    let thumb = size == "thumb";
    let asked = id.clone();
    match ask_library(&shared, move |library, _| library.image(&asked, &size)).await {
        Ok(Some((path, kept))) => {
            // A picture shown half-way is no version yet.
            if let Some(name) = saved_as(&request).filter(|_| kept && !thumb) {
                keep_saved(&shared, id, name, path.clone()).await;
                return send_file(path, "image/png", "no-store", request).await;
            }
            send_file(path, if thumb { "image/jpeg" } else { "image/png" }, if kept { FOREVER } else { "no-store" }, request).await
        }
        Ok(None) => not_here(),
        Err(response) => response,
    }
}

async fn library_beside(shared: State<Shared>, axum::extract::Path(id): axum::extract::Path<String>, request: Request, key: &'static str) -> Response {
    let kind = match key {
        "video" => "video/mp4",
        "audio" => "audio/flac",
        _ => "model/gltf-binary",
    };
    let asked = id.clone();
    match ask_library(&shared.0, move |library, _| library.beside(&asked, key)).await {
        Ok(Some(path)) => {
            if let Some(name) = saved_as(&request) {
                keep_saved(&shared.0, id, name, path.clone()).await;
            }
            send_file(path, kind, "no-cache", request).await
        }
        Ok(None) => not_here(),
        Err(response) => response,
    }
}

/// GET /library/{id}/wallpaper: the film of `id` as a Wallpaper Engine video wallpaper, a zip
/// with a folder of the film, its project file and its preview, both named by the picture's seed.
async fn library_wallpaper(State(shared): State<Shared>, axum::extract::Path(id): axum::extract::Path<String>) -> Response {
    let found = ask_library(&shared, move |library, _| {
        let Some(film) = library.beside(&id, "video")? else { return Ok(None) };
        let record = library.record(&id)?.unwrap_or_default();
        let params = record.get("params").and_then(Value::as_object).cloned().unwrap_or_default();
        Ok(Some((film, params, film_of_ours(&record))))
    })
    .await;
    let (film, params, ours) = match found {
        Ok(Some(found)) => found,
        Ok(None) => return not_here(),
        Err(response) => return response,
    };
    let code = shared.config.code.clone();
    let title = wallpaper::title(&params);
    let seed = params.get("seed").filter(|seed| seed.is_i64() || seed.is_u64()).map(|seed| format!("-{seed}")).unwrap_or_default();
    let name = format!("wallpaper{seed}");
    let folder = name.clone();
    let made = on_files(move || {
        let ffmpeg = film::find(&code).ok_or(film::NO_FFMPEG)?;
        let guessed = !ours && cutting::probe(&ffmpeg, &film).guessed;
        wallpaper::package(&ffmpeg, &film, guessed, &title, &folder, &std::env::temp_dir())
    })
    .await;
    match made {
        Ok(data) => {
            let disposition = format!("attachment; filename=\"{name}.zip\"");
            ([(header::CONTENT_TYPE, "application/zip".to_string()), (header::CACHE_CONTROL, "no-store".to_string()), (header::CONTENT_DISPOSITION, disposition)], data)
                .into_response()
        }
        Err(why) => answered(400, json!({"error": why})),
    }
}

/// GET /library/{id}/scene-wallpaper: the picture `id` (a film's cover) as a Wallpaper Engine
/// scene wallpaper cut into layers by its depth, a zip with one folder named by the seed. The
/// depth is worked out first when it is not kept yet.
async fn library_scene_wallpaper(State(shared): State<Shared>, axum::extract::Path(id): axum::extract::Path<String>) -> Response {
    let asked = id.clone();
    let found = ask_library(&shared, move |library, _| {
        let Some(version) = library.record(&asked)? else { return Ok(None) };
        let Some(opened) = std::fs::read(library::picture_file(library.folder(), &asked, false)).ok().and_then(|data| pictures::open(&data)) else {
            return Ok(None);
        };
        Ok(Some((opened.flat(), version.get("params").and_then(Value::as_object).cloned().unwrap_or_default())))
    })
    .await;
    let (picture, params) = match found {
        Ok(Some(found)) => found,
        Ok(None) => return not_here(),
        Err(response) => return response,
    };
    if let Err(why) = ensure_depth(&shared, &id).await {
        let why = if why == grade::NO_DEPTH { scene_wallpaper::NO_DEPTH.to_string() } else { why };
        return answered(400, json!({"error": why}));
    }
    let Some(depth) = depth_map(shared.library.folder(), &id) else { return answered(400, json!({"error": scene_wallpaper::NO_DEPTH})) };
    let title = wallpaper::title(&params);
    let seed = params.get("seed").filter(|seed| seed.is_i64() || seed.is_u64()).map(|seed| format!("-{seed}")).unwrap_or_default();
    let name = format!("scene-wallpaper{seed}");
    let folder = name.clone();
    match on_files(move || scene_wallpaper::package(&picture, &depth, &title, &folder)).await {
        Ok(data) => {
            let disposition = format!("attachment; filename=\"{name}.zip\"");
            ([(header::CONTENT_TYPE, "application/zip".to_string()), (header::CACHE_CONTROL, "no-store".to_string()), (header::CONTENT_DISPOSITION, disposition)], data)
                .into_response()
        }
        Err(why) => answered(400, json!({"error": why})),
    }
}

/// Headers that belong to one connection, not to what is asked: never passed on.
const HOP: [&str; 8] = ["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade"];

/// Anything else goes to the worker as it is: the method, the address, the headers and the body
/// (a picture sent up streams through), and its answer comes back the same way.
async fn pass_on(State(shared): State<Shared>, request: Request) -> Response {
    let Some(port) = shared.worker.port() else {
        return error(StatusCode::SERVICE_UNAVAILABLE, "The engine is not running.");
    };
    let (mut parts, body) = request.into_parts();
    let path = parts.uri.path_and_query().map(|one| one.as_str()).unwrap_or("/");
    let Ok(uri) = format!("http://127.0.0.1:{port}{path}").parse::<Uri>() else {
        return error(StatusCode::BAD_REQUEST, "That address cannot be passed on.");
    };
    parts.uri = uri;
    for name in HOP {
        parts.headers.remove(name);
    }
    if let Ok(host) = HeaderValue::from_str(&format!("127.0.0.1:{port}")) {
        parts.headers.insert(header::HOST, host);
    }
    parts.headers.remove(WORKER_KEY);
    if let Ok(key) = HeaderValue::from_str(&shared.config.worker_key) {
        if !shared.config.worker_key.is_empty() {
            parts.headers.insert(WORKER_KEY, key);
        }
    }
    match shared.client.request(Request::from_parts(parts, body)).await {
        Ok(answer) => {
            let (mut parts, body) = answer.into_parts();
            for name in HOP {
                parts.headers.remove(name);
            }
            Response::from_parts(parts, Body::new(body))
        }
        Err(_) => error(StatusCode::BAD_GATEWAY, "The engine did not answer."),
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    /// A new empty folder for one test.
    pub fn scratch(name: &str) -> PathBuf {
        use std::sync::atomic::AtomicUsize;
        static COUNT: AtomicUsize = AtomicUsize::new(0);
        let folder = std::env::temp_dir().join(format!("nyxd-server-{name}-{}-{}", std::process::id(), COUNT.fetch_add(1, Ordering::SeqCst)));
        let _ = std::fs::remove_dir_all(&folder);
        std::fs::create_dir_all(&folder).unwrap();
        folder
    }

    async fn ask(app: Router, method: &str, path: &str, body: &str) -> (StatusCode, String, String) {
        let request = Request::builder().method(method).uri(path).body(Body::from(body.to_string())).unwrap();
        let answer = app.oneshot(request).await.unwrap();
        let status = answer.status();
        let kind = answer.headers().get(header::CONTENT_TYPE).map(|one| one.to_str().unwrap().to_string()).unwrap_or_default();
        let bytes = answer.into_body().collect().await.unwrap().to_bytes();
        (status, kind, String::from_utf8_lossy(&bytes).into_owned())
    }

    fn config(root: &std::path::Path) -> Config {
        let code = root.join("code");
        std::fs::create_dir_all(code.join("ui").join("dist").join("assets")).unwrap();
        std::fs::create_dir_all(code.join("nyxdiffusion").join("locales")).unwrap();
        std::fs::write(code.join("ui").join("dist").join("index.html"), r#"<script type="module" src="./assets/index.js"></script>"#).unwrap();
        std::fs::write(code.join("ui").join("dist").join("assets").join("index.js"), "export {}").unwrap();
        std::fs::write(code.join("nyxdiffusion").join("locales").join("ru.json"),
                       json!({"code": "ru", "name": "Русский", "strings": {"Save": "Сохранить", "There is no such folder.": "Такой папки нет."}}).to_string()).unwrap();
        std::fs::write(code.join("nyxdiffusion").join("locales").join("server.json"), json!(["There is no such folder.", "The preset {0} is not here."]).to_string()).unwrap();
        let data = root.join("data");
        Config { code, downloads: Arc::new(downloads::Downloads::new(&data)), exports: Default::default(), root: root.to_path_buf(), data, worker_key: String::new(), styles: None, style_grid: None }
    }

    async fn ask_with(app: Router, method: &str, headers: &[(&str, &str)]) -> StatusCode {
        let mut request = Request::builder().method(method).uri("/nyxdiffusion/locales");
        for (name, value) in headers {
            request = request.header(*name, *value);
        }
        app.oneshot(request.body(Body::empty()).unwrap()).await.unwrap().status()
    }

    #[tokio::test]
    async fn only_this_computers_own_page_is_answered() {
        let root = scratch("guard");
        let app = router(config(&root), Worker::default());
        let host = ("host", "127.0.0.1:8190");
        assert_eq!(ask_with(app.clone(), "GET", &[host]).await, StatusCode::OK);
        assert_eq!(ask_with(app.clone(), "GET", &[("host", "localhost:8190"), ("origin", "http://localhost:8190")]).await, StatusCode::OK);
        assert_eq!(ask_with(app.clone(), "GET", &[("host", "[::1]:8190")]).await, StatusCode::OK);
        assert_eq!(ask_with(app.clone(), "POST", &[host, ("origin", "http://127.0.0.1:8190")]).await, StatusCode::METHOD_NOT_ALLOWED, "passes the guard");
        assert_eq!(ask_with(app.clone(), "GET", &[]).await, StatusCode::OK, "no browser, no Host");
        // A DNS name pointed at 127.0.0.1 by another site.
        assert_eq!(ask_with(app.clone(), "GET", &[("host", "evil.example:8190")]).await, StatusCode::FORBIDDEN);
        assert_eq!(ask_with(app.clone(), "GET", &[("host", "127.0.0.1.evil.example")]).await, StatusCode::FORBIDDEN);
        // Another page, another port of this machine, or a sandboxed frame.
        for origin in ["https://evil.example", "http://127.0.0.1:9999", "null", "http://127.0.0.1:8190.evil.example"] {
            assert_eq!(ask_with(app.clone(), "POST", &[host, ("origin", origin)]).await, StatusCode::FORBIDDEN, "{origin}");
        }
        let _ = std::fs::remove_dir_all(root);
    }

    /// [SAFE-030] What another site's page asks for without an Origin was answered.
    #[tokio::test]
    async fn another_sites_page_is_not_answered_whatever_it_asks_with() {
        let root = scratch("elsewhere");
        let app = router(config(&root), Worker::default());
        let asked = async |path: &str, site: &str, mode: &str, dest: &str| {
            let request = Request::builder().uri(path).header("host", "127.0.0.1:8190").header("sec-fetch-site", site).header("sec-fetch-mode", mode).header("sec-fetch-dest", dest);
            app.clone().oneshot(request.body(Body::empty()).unwrap()).await.unwrap().status()
        };
        for site in ["cross-site", "same-site"] {
            assert_eq!(asked("/nyxdiffusion/locales", site, "no-cors", "image").await, StatusCode::FORBIDDEN, "{site}");
            assert_eq!(asked("/nyxdiffusion/locales", site, "navigate", "document").await, StatusCode::FORBIDDEN, "{site}");
            assert_eq!(asked("/", site, "navigate", "iframe").await, StatusCode::FORBIDDEN, "in a frame of {site}");
            assert_eq!(asked("/", site, "navigate", "document").await, StatusCode::OK, "the app's start page goes there");
            assert_eq!(asked("/nyxdiffusion/ui", site, "navigate", "document").await, StatusCode::OK);
            // Past the guard: there is no such add-on.
            assert_eq!(asked("/nyxdiffusion/addons/none/station/board/a.js", site, "cors", "script").await, StatusCode::NOT_FOUND);
            assert_eq!(asked("/nyxdiffusion/addons/none/cover", site, "no-cors", "image").await, StatusCode::FORBIDDEN);
        }
        for site in ["same-origin", "none"] {
            assert_eq!(asked("/nyxdiffusion/locales", site, "cors", "empty").await, StatusCode::OK, "{site}");
        }
        let _ = std::fs::remove_dir_all(root);
    }

    /// [SAFE-031] A path outside the program's folders was looked at before it was refused.
    #[cfg(windows)]
    #[tokio::test]
    async fn a_path_from_outside_is_refused_unseen() {
        let root = scratch("unseen");
        let app = router(config(&root), Worker::default());
        std::fs::create_dir_all(root.join("data").join("images")).unwrap();
        for road in ["/nyxdiffusion/letter/page/thumb?path=", "/nyxdiffusion/static/"] {
            // A pipe tells when somebody opens it.
            let name = format!(r"\\.\pipe\nyxd-{}.png", crate::new_id());
            let pipe = tokio::net::windows::named_pipe::ServerOptions::new().first_pipe_instance(true).create(&name).unwrap();
            let (status, _, _) = ask(app.clone(), "GET", &format!("{road}{}", name.replace('\\', "%5C")), "").await;
            assert_eq!(status, StatusCode::NOT_FOUND, "{road}");
            assert!(tokio::time::timeout(std::time::Duration::from_millis(300), pipe.connect()).await.is_err(), "{road} opened it");
        }
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn video_023_a_film_backwards_in_parts_is_the_film_backwards() {
        let ffmpeg = film::find(&PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("..")).expect("the app's ffmpeg");
        let root = scratch("backwards");
        let path = root.join("film.mp4");
        // 25 frames, each of its own brightness.
        let frames = (0..25u32).map(|at| pictures::Pixels::new(64, 48, 3, vec![(at * 10) as u8; 64 * 48 * 3]));
        film::write(&ffmpeg, frames, (64, 48), 12, film::Format::Mp4, &path).unwrap();
        let count = std::cell::Cell::new(25);
        let whole: Vec<u8> = film::Frames::open(&ffmpeg, &path, "reverse", (64, 48)).unwrap().map(|frame| frame.data[5000]).collect();
        let parts: Vec<u8> = backward(&ffmpeg, &path, "", (64, 48), &count, 64 * 48 * 3 * 7).map(|frame| frame.data[5000]).collect();
        assert_eq!((whole.len(), &parts), (25, &whole));
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn edit_004_a_picture_cut_out_stays_cut_out_when_it_is_adjusted() {
        let root = scratch("adjust-alpha");
        std::fs::create_dir_all(root.join("images")).unwrap();
        let cut = pictures::Pixels::new(16, 16, 4, (0..256).flat_map(|at| [200u8, 90, 40, if at % 16 < 8 { 0 } else { 255 }]).collect());
        std::fs::write(root.join("images").join("one.png"), pictures::png(&cut, &[])).unwrap();
        let db = rusqlite::Connection::open(root.join("library.db")).unwrap();
        db.execute_batch(include_str!("../../../nyxdiffusion/library.sql")).unwrap();
        db.execute_batch("PRAGMA user_version = 2").unwrap();
        let body = json!({"id": "one", "sheet": "s", "created": 1, "kind": "draft", "params": {}}).to_string();
        db.execute("INSERT INTO records (id, seq, sheet, created, body, rev) VALUES ('one', 1, 's', 1, ?1, 1)", [body]).unwrap();
        drop(db);
        let library = library::Library::new(root.clone());
        let packs = cards::Places { styles: None, style_grid: None, data: root.clone() };
        let record = library.record("one").unwrap().unwrap();
        let stack = json!({"v": 1, "steps": [{"op": "levels", "on": true, "channels": {"all": {"black": 30, "gamma": 1.0, "white": 220, "out_black": 0, "out_white": 255}}}], "parts": []});
        let made = graded(&library, &packs, &luts::Luts::new(root.clone()), &record, "one", &stack, "", &|_, _, _| Err("no add-on".into())).unwrap().unwrap().unwrap();
        let kept = library.opened(made["id"].as_str().unwrap()).unwrap().unwrap();
        assert_ne!(kept.rgb.data[24..27], [200, 90, 40], "graded");
        assert_eq!(kept.alpha.expect("still cut out")[6..10], [0, 0, 255, 255]);
        drop(library);
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn a_key_is_new_each_time() {
        let (one, two) = (new_key(), new_key());
        assert_eq!(one.len(), 64);
        assert!(one.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(one, two);
    }

    #[tokio::test]
    async fn the_page_its_files_and_the_translations() {
        let root = scratch("routes");
        let app = router(config(&root), Worker::default());
        let (status, kind, html) = ask(app.clone(), "GET", "/", "").await;
        assert_eq!((status, kind.as_str()), (StatusCode::OK, "text/html; charset=utf-8"));
        assert!(html.contains(r#"src="/nyxdiffusion/static/assets/index.js?v="#), "{html}");
        let (status, kind, script) = ask(app.clone(), "GET", "/nyxdiffusion/static/assets/index.js", "").await;
        assert_eq!((status, kind.as_str(), script.as_str()), (StatusCode::OK, "text/javascript", "export {}"));
        assert_eq!(ask(app.clone(), "GET", "/nyxdiffusion/static/../index.html", "").await.0, StatusCode::NOT_FOUND);
        let (_, _, listed) = ask(app.clone(), "GET", "/nyxdiffusion/locales", "").await;
        let listed: Value = serde_json::from_str(&listed).unwrap();
        assert_eq!(listed["languages"], json!([{"code": "ru", "name": "Русский", "from": "", "count": 2}]));
        let (_, _, ru) = ask(app.clone(), "GET", "/nyxdiffusion/locale?code=ru", "").await;
        let ru: Value = serde_json::from_str(&ru).unwrap();
        assert_eq!(ru, json!({"code": "ru", "strings": {"Save": "Сохранить", "There is no such folder.": "Такой папки нет."}, "server": ["There is no such folder."]}));
        assert_eq!(ask(app.clone(), "GET", "/nyxdiffusion/locale?code=ja", "").await.0, StatusCode::NOT_FOUND);
        let (status, _, themes) = ask(app, "GET", "/nyxdiffusion/themes", "").await;
        assert_eq!((status, serde_json::from_str::<Value>(&themes).unwrap()["themes"].clone()), (StatusCode::OK, json!([])));
        let _ = std::fs::remove_dir_all(root);
    }

    #[tokio::test]
    async fn the_rest_goes_to_the_worker() {
        let root = scratch("proxy");
        let worker = Worker::default();
        let app = router(Config { worker_key: "k1".into(), ..config(&root) }, worker.clone());
        assert_eq!(ask(app.clone(), "GET", "/nyxdiffusion/options", "").await.0, StatusCode::SERVICE_UNAVAILABLE);
        // A worker that answers with what it was asked, and the key it was given.
        let behind = Router::new().fallback(|request: Request| async move {
            let key = request.headers().get(WORKER_KEY).map(|one| one.to_str().unwrap().to_string()).unwrap_or_default();
            let line = format!("{key} {} {}", request.method(), request.uri());
            let body = request.into_body().collect().await.unwrap().to_bytes();
            (StatusCode::CREATED, [(header::CONTENT_TYPE, "application/json")], format!("{line} {}", String::from_utf8_lossy(&body)))
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        worker.set(listener.local_addr().unwrap().port());
        tokio::spawn(async move { axum::serve(listener, behind).await.unwrap() });
        let (status, kind, said) = ask(app.clone(), "POST", "/nyxdiffusion/sheet?x=1", "{\"a\":1}").await;
        assert_eq!((status, kind.as_str(), said.as_str()), (StatusCode::CREATED, "application/json", "k1 POST /nyxdiffusion/sheet?x=1 {\"a\":1}"));
        worker.clear();
        assert_eq!(ask(app, "GET", "/nyxdiffusion/options", "").await.0, StatusCode::SERVICE_UNAVAILABLE);
        let _ = std::fs::remove_dir_all(root);
    }

    async fn ask_engine_side(app: &Router, method: &str, path: &str, body: &str, session: &str) -> Value {
        let request = Request::builder().method(method).uri(format!("/nyxdiffusion{path}")).header("x-nyxd-engine", session).body(Body::from(body.to_string())).unwrap();
        let answer = app.clone().oneshot(request).await.unwrap();
        let bytes = answer.into_body().collect().await.unwrap().to_bytes();
        serde_json::from_slice(&bytes).unwrap_or(Value::Null)
    }

    /// The jobs an engine held fail when it is gone (the app cleared its port) or when a new
    /// engine asks for work; waiting jobs stay for the next engine; a late word from the one
    /// that stopped changes nothing.
    #[tokio::test]
    async fn jobs_an_engine_held_fail_when_it_stops_and_waiting_ones_stay() {
        let root = scratch("jobs-gone");
        let worker = Worker::default();
        worker.set(9);
        let app = router(config(&root), worker.clone());
        let mut ids = Vec::new();
        for label in ["a", "b", "c", "d"] {
            let made = ask_engine_side(&app, "POST", "/worker/jobs", &json!({"kind": "sheet", "request": {"label": label}, "total": 2}).to_string(), "one").await;
            ids.push(made["job"]["id"].as_str().unwrap().to_string());
        }
        let line = |answer: &Value| answer["jobs"].as_array().unwrap().iter().map(|job| (job["label"].as_str().unwrap().to_string(), job["state"].as_str().unwrap().to_string(), job["error"].as_str().unwrap().to_string())).collect::<Vec<_>>();
        let row = |label: &str, state: &str, error: &str| (label.to_string(), state.to_string(), error.to_string());
        let first = ask_engine_side(&app, "GET", "/worker/jobs/next", "", "one").await;
        assert_eq!(first["job"]["id"], json!(ids[0]));
        let listed = ask_engine_side(&app, "GET", "/jobs", "", "").await;
        assert_eq!(line(&listed)[0], row("a", "running", ""));
        // The app cleared the port: the engine stopped. Its job fails; the others wait.
        worker.clear();
        let listed = ask_engine_side(&app, "GET", "/jobs", "", "").await;
        assert_eq!(line(&listed), vec![row("a", "failed", jobs::STOPPED), row("b", "waiting", ""), row("c", "waiting", ""), row("d", "waiting", "")]);
        // A new engine starts and takes the next one before the app sets its port: the page
        // asking meanwhile fails nothing more.
        let second = ask_engine_side(&app, "GET", "/worker/jobs/next", "", "two").await;
        assert_eq!(second["job"]["id"], json!(ids[1]));
        let listed = ask_engine_side(&app, "GET", "/jobs", "", "").await;
        assert_eq!(line(&listed)[1], row("b", "running", ""), "a starting engine's job is not failed");
        worker.set(9);
        // The old engine's late word: nothing changes, and the new engine's job is not touched.
        let late = json!({"job": {"id": ids[0], "state": "done", "done": 2, "error": "", "pictures": ["p"]}}).to_string();
        ask_engine_side(&app, "POST", &format!("/worker/jobs/{}/said", ids[0]), &late, "one").await;
        let listed = ask_engine_side(&app, "GET", "/jobs", "", "").await;
        assert_eq!(line(&listed)[..2], [row("a", "failed", jobs::STOPPED), row("b", "running", "")]);
        // A sheet lets the next go first: it is paused, the other runs, both in engine two's hands.
        let handed = ask_engine_side(&app, "POST", &format!("/worker/jobs/{}/yield", ids[1]), "{}", "two").await;
        assert_eq!(handed["job"]["id"], json!(ids[2]));
        let yielding = ask_engine_side(&app, "POST", "/worker/jobs", &json!({"kind": "card_pictures", "request": {"label": "e"}, "total": 2}).to_string(), "two").await;
        assert_eq!(yielding["job"]["state"], json!("waiting"));
        // An engine asking with no session is no new engine: nothing fails.
        let none = ask_engine_side(&app, "GET", "/worker/jobs/next", "", "").await;
        assert_eq!(none["job"]["id"], json!(ids[3]));
        let listed = ask_engine_side(&app, "GET", "/jobs", "", "").await;
        assert_eq!(line(&listed)[1..4], [row("b", "paused", ""), row("c", "running", ""), row("d", "running", "")]);
        // Engine three: every job another engine held fails, the paused one with the one it let go.
        let third = ask_engine_side(&app, "GET", "/worker/jobs/next", "", "three").await;
        assert_eq!(third["job"]["label"], json!(null));
        assert_eq!(third["job"]["request"]["label"], json!("e"));
        let listed = ask_engine_side(&app, "GET", "/jobs", "", "").await;
        assert_eq!(line(&listed), vec![row("a", "failed", jobs::STOPPED), row("b", "failed", jobs::STOPPED), row("c", "failed", jobs::STOPPED), row("d", "failed", jobs::STOPPED), row("e", "running", "")]);
        let _ = std::fs::remove_dir_all(root);
    }
}
