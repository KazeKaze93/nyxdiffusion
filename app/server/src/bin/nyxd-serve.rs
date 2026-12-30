//! NyxDiffusion's server alone, in front of an engine started by hand: for working on the page
//! and for the end-to-end tests (in front of the fake host).
//!
//!     nyxd-serve --port 8190 --worker 8191 --data FOLDER [--code FOLDER] [--styles FOLDER] [--style-grid FOLDER]
//!
//! --code is NyxDiffusion's code (ui/dist, nyxdiffusion/locales): the repository this was built
//! from when it is not given. NYXD_WORKER_KEY, when set, is the key sent to the worker, which
//! must have been started with the same NYXD_WORKER_KEY.

use std::path::PathBuf;

fn usage() -> ! {
    eprintln!("usage: nyxd-serve --port PORT --worker PORT --data FOLDER [--code FOLDER] [--styles FOLDER] [--style-grid FOLDER]");
    std::process::exit(2)
}

#[tokio::main]
async fn main() {
    let mut args = std::env::args().skip(1);
    let (mut port, mut worker, mut data, mut code) = (None, None, None, None);
    let (mut styles, mut style_grid) = (None, None);
    while let Some(name) = args.next() {
        let value = args.next().unwrap_or_else(|| usage());
        match name.as_str() {
            "--port" => port = value.parse::<u16>().ok(),
            "--worker" => worker = value.parse::<u16>().ok(),
            "--data" => data = Some(PathBuf::from(value)),
            "--code" => code = Some(PathBuf::from(value)),
            "--styles" => styles = Some(PathBuf::from(value)),
            "--style-grid" => style_grid = Some(PathBuf::from(value)),
            _ => usage(),
        }
    }
    let (Some(port), Some(worker_port), Some(data)) = (port, worker, data) else { usage() };
    let code = code.unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join(".."));
    // As in the app before the library is moved.
    let root = data.parent().map(PathBuf::from).unwrap_or_default();
    let worker = nyxd_server::Worker::default();
    worker.set(worker_port);
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port)).await.unwrap_or_else(|error| {
        eprintln!("nyxd-serve: port {port}: {error}");
        std::process::exit(1)
    });
    println!("nyxd-serve: http://127.0.0.1:{port}/ in front of the engine on {worker_port}");
    if let Err(error) = nyxd_server::serve(listener, nyxd_server::Config { code, downloads: std::sync::Arc::new(nyxd_server::downloads::Downloads::new(&data)), exports: Default::default(), root, data, worker_key: std::env::var("NYXD_WORKER_KEY").unwrap_or_default(), styles, style_grid }, worker).await {
        eprintln!("nyxd-serve: {error}");
        std::process::exit(1);
    }
}
