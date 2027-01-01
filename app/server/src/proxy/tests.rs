use std::sync::{Arc, Mutex, MutexGuard};

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

use super::*;
use crate::civitai::{open_at, Site, Trouble};

/// What is chosen is one for the whole program: these tests go one after another.
fn alone() -> MutexGuard<'static, ()> {
    static TURN: Mutex<()> = Mutex::new(());
    TURN.lock().unwrap_or_else(|broken| broken.into_inner())
}

fn folder(name: &str) -> std::path::PathBuf {
    let path = std::env::temp_dir().join(format!("nyxd-proxy-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&path);
    std::fs::create_dir_all(&path).unwrap();
    path
}

/// `open`, and what it leaves to do beside the start.
fn open_whole(data: &Path) {
    let sealed = begin(data);
    settle(data, sealed);
}

fn set(data: &Path, body: Value) -> (u16, Value) {
    answer_set(data, body.as_object().unwrap())
}

/// A small proxy that asks for `who` ("name:password", "" for nobody), writes down what it is
/// asked and answers for the site itself: no name is looked up and nothing leaves the computer.
async fn small_proxy(who: &'static str) -> (String, Arc<Mutex<Vec<String>>>) {
    use base64::Engine as _;
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let place = listener.local_addr().unwrap().to_string();
    let asked: Arc<Mutex<Vec<String>>> = Default::default();
    let heard = asked.clone();
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            let heard = heard.clone();
            tokio::spawn(async move {
                let first = head(&mut stream).await;
                heard.lock().unwrap().push(first.lines().next().unwrap_or("").to_string());
                let wanted = format!("Basic {}", base64::prelude::BASE64_STANDARD.encode(who));
                if !who.is_empty() && !first.contains(&wanted) {
                    let _ = stream.write_all(b"HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\n\r\n").await;
                    return;
                }
                if first.contains("closed.invalid") {
                    let _ = stream.write_all(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n").await;
                    return;
                }
                let _ = stream.write_all(b"HTTP/1.1 200 Connection established\r\n\r\n").await;
                let second = head(&mut stream).await;
                assert!(!second.to_lowercase().contains("proxy-authorization"), "the site is not told the password");
                let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nhi").await;
            });
        }
    });
    (place, asked)
}

async fn head(stream: &mut TcpStream) -> String {
    let mut data = Vec::new();
    let mut byte = [0u8; 1];
    while !data.ends_with(b"\r\n\r\n") && stream.read(&mut byte).await.is_ok_and(|read| read == 1) {
        data.push(byte[0]);
    }
    String::from_utf8_lossy(&data).into_owned()
}

async fn ask(url: &str) -> Result<(), String> {
    match open_at(url.into(), None, &Site::web("site.example"), std::time::Duration::from_secs(20), 0).await {
        Ok(_) => Ok(()),
        Err(Trouble::Away(why)) => Err(why),
        Err(_) => Err("another kind of trouble".into()),
    }
}

#[tokio::test(flavor = "multi_thread")]
#[allow(clippy::await_holding_lock)]
async fn net_001_a_site_is_asked_through_the_proxy_that_was_set() {
    let _turn = alone();
    let data = folder("through");
    let (place, asked) = small_proxy("me:se cret@1").await;
    let typed = json!({"mode": "own", "address": place, "name": "me", "password": "se cret@1"});
    assert_eq!(set(&data, typed).0, 200);
    assert_eq!(ask("http://site.invalid/a").await, Ok(()));
    assert_eq!(asked.lock().unwrap().as_slice(), ["CONNECT site.invalid:80 HTTP/1.1"], "the proxy looks the name up");

    // This computer itself is asked straight.
    let own = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://{}/", own.local_addr().unwrap());
    let answering = tokio::spawn(async move {
        let (mut stream, _) = own.accept().await.unwrap();
        head(&mut stream).await;
        stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n").await.unwrap();
    });
    assert_eq!(ask(&address).await, Ok(()));
    answering.await.unwrap();
    assert_eq!(asked.lock().unwrap().len(), 1);

    // Every way it can fail names the proxy and never the password.
    let refused = ask("http://closed.invalid/").await.unwrap_err();
    assert!(refused.starts_with(&format!("The proxy {place} refused")) && refused.contains("site.example"), "{refused}");
    set(&data, json!({"mode": "own", "address": place, "name": "me", "password": "wrong-one"}));
    let why = ask("http://site.invalid/").await.unwrap_err();
    assert!(why.starts_with(&format!("The proxy {place} did not take the name and the password")), "{why}");
    set(&data, json!({"mode": "own", "address": place, "name": ""}));
    let why = ask("http://site.invalid/").await.unwrap_err();
    assert!(why.starts_with(&format!("The proxy {place} asks for a name and a password")), "{why}");
    let gone = TcpListener::bind("127.0.0.1:0").await.unwrap().local_addr().unwrap();
    set(&data, json!({"mode": "own", "address": format!("http://me:wrong-one@{gone}")}));
    let why = ask("http://site.invalid/").await.unwrap_err();
    assert!(why.starts_with(&format!("The proxy {gone} does not answer")), "{why}");

    // Off: straight, where there is no such site.
    set(&data, json!({"mode": "off"}));
    let before = asked.lock().unwrap().len();
    assert!(ask("http://site.invalid/").await.is_err());
    assert_eq!(asked.lock().unwrap().len(), before);
    set(&data, json!({"mode": "system", "address": ""}));
    let _ = std::fs::remove_dir_all(&data);
}

#[tokio::test(flavor = "multi_thread")]
#[allow(clippy::await_holding_lock)]
async fn net_002_a_socks_proxy_leads_there_too() {
    let _turn = alone();
    let data = folder("socks");
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let place = listener.local_addr().unwrap();
    let serving = tokio::spawn(async move {
        let mut names = Vec::new();
        for _ in 0..2 {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut two = [0u8; 2];
            stream.read_exact(&mut two).await.unwrap();
            let mut ways = vec![0u8; two[1] as usize];
            stream.read_exact(&mut ways).await.unwrap();
            stream.write_all(&[5, 2]).await.unwrap(); // a name and a password
            let mut one = [0u8; 2];
            stream.read_exact(&mut one).await.unwrap();
            let mut name = vec![0u8; one[1] as usize + 1];
            stream.read_exact(&mut name).await.unwrap();
            let mut password = vec![0u8; name.pop().unwrap() as usize];
            stream.read_exact(&mut password).await.unwrap();
            let right = name == b"me" && password == b"pass";
            stream.write_all(&[1, u8::from(!right)]).await.unwrap();
            if !right {
                continue;
            }
            let mut asked = [0u8; 5];
            stream.read_exact(&mut asked).await.unwrap();
            assert_eq!(asked[3], 3, "the name of the site, not an address looked up here");
            let mut host = vec![0u8; asked[4] as usize + 2];
            stream.read_exact(&mut host).await.unwrap();
            names.push(String::from_utf8_lossy(&host[..host.len() - 2]).into_owned());
            stream.write_all(&[5, 0, 0, 1, 0, 0, 0, 0, 0, 0]).await.unwrap();
            head(&mut stream).await;
            stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await.unwrap();
        }
        names
    });
    set(&data, json!({"mode": "own", "address": format!("socks5://{place}"), "name": "me", "password": "pass"}));
    assert_eq!(ask("http://site.invalid/").await, Ok(()));
    set(&data, json!({"mode": "own", "address": format!("socks5://{place}"), "name": "me", "password": "nope"}));
    let why = ask("http://site.invalid/").await.unwrap_err();
    assert!(why.starts_with(&format!("The proxy {place} did not take the name and the password")), "{why}");
    assert_eq!(serving.await.unwrap(), ["site.invalid"]);
    set(&data, json!({"mode": "system", "address": ""}));
    let _ = std::fs::remove_dir_all(&data);
}

#[test]
fn net_003_the_password_is_kept_and_never_shown() {
    let _turn = alone();
    let data = folder("kept");
    let (status, said) = set(&data, json!({"mode": "own", "address": "http://me:top%40secret@proxy.example:8080/"}));
    assert_eq!((status, &said["address"], &said["name"], &said["password"]), (200, &json!("http://proxy.example:8080"), &json!("me"), &json!(true)));
    assert!(!said.to_string().contains("secret"));
    assert_eq!(way(), Way::Through("http://me:top%40secret@proxy.example:8080".into(), "".into()));
    // [SAFE-039] Not as plain text, where there is a store.
    let stored = crate::vault::tests::has_store();
    let file = std::fs::read_to_string(data.join(FILE)).unwrap();
    assert_eq!((file.contains("secret"), said["plain"] == true), (!stored, !stored), "{file}");
    // Read again at the next start.
    *kept().write().unwrap() = Kept::default();
    open_whole(&data);
    assert_eq!(way(), Way::Through("http://me:top%40secret@proxy.example:8080".into(), "".into()));
    // Saved again without it, it stays; for another proxy or another name it does not.
    set(&data, json!({"mode": "own", "address": "proxy.example:8080", "name": "me"}));
    assert_eq!(shown()["password"], json!(true));
    set(&data, json!({"mode": "own", "address": "other.example:8080", "name": "me"}));
    assert_eq!(shown()["password"], json!(false));
    // Switched off and on: the address waits.
    set(&data, json!({"mode": "off"}));
    assert_eq!((way(), &shown()["address"]), (Way::Straight, &json!("http://other.example:8080")));
    // Nothing is left once it is emptied, and a broken file is as none.
    set(&data, json!({"mode": "system", "address": ""}));
    assert!(!data.join(FILE).exists());
    for broken in ["{", "[]", r#"{"mode": "own"}"#, r#"{"mode": "own", "address": "nonsense"}"#, r#"{"mode": 7}"#] {
        std::fs::write(data.join(FILE), broken).unwrap();
        open_whole(&data);
        assert_eq!(shown()["mode"], "system", "{broken}");
    }
    let _ = std::fs::remove_dir_all(&data);
}

#[test]
fn safe_039_the_password_of_an_older_version_is_taken_over() {
    let _turn = alone();
    let data = folder("older");
    // A space at its end is a part of it.
    std::fs::write(data.join(FILE), r#"{"mode":"own","address":"http://proxy.example:8080","name":"me","password":"made up "}"#).unwrap();
    open_whole(&data);
    let stored = crate::vault::tests::has_store();
    let file = std::fs::read_to_string(data.join(FILE)).unwrap();
    assert_eq!(file.contains("made up"), !stored, "{file}");
    assert_eq!(way(), Way::Through("http://me:made%20up%20@proxy.example:8080".into(), "".into()));
    assert_eq!((&shown()["password"], &shown()["lost"]), (&json!(true), &json!(false)));
    set(&data, json!({"mode": "system", "address": ""}));
    let _ = std::fs::remove_dir_all(&data);
}

/// A keyring that waits for its own password: nobody else waits with it.
#[test]
fn safe_044_a_slow_store_holds_up_neither_the_start_nor_the_server() {
    let _turn = alone();
    if !crate::vault::tests::has_store() {
        return;
    }
    let data = folder("slow");
    let own = |place: &str| json!({"mode": "own", "address": format!("http://{place}"), "name": "me", "password": "made-up"});
    set(&data, own("127.0.0.1:9"));
    let _slow = crate::vault::tests::Slow::by(1500);
    let quick = |began: std::time::Instant| began.elapsed() < std::time::Duration::from_millis(700);
    // The window is made after it.
    let began = std::time::Instant::now();
    open(&data);
    assert!(quick(began), "the start waited");
    assert!(!window_goes_the_same_way() && quick(began), "a question that needs no password waited");
    // A site is asked: the rest of the server goes on.
    let gap = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(async {
        let asked = tokio::spawn(Connector::new().call("https://made-up.example/".parse().unwrap()));
        let (mut last, mut gap) = (std::time::Instant::now(), std::time::Duration::ZERO);
        while !asked.is_finished() {
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            gap = gap.max(last.elapsed());
            last = std::time::Instant::now();
        }
        gap
    });
    assert!(gap < std::time::Duration::from_millis(700), "the server stood still for {gap:?}");
    assert_eq!(way(), Way::Through("http://me:made-up@127.0.0.1:9".into(), "".into()));
    set(&data, json!({"mode": "system", "address": ""}));
    let _ = std::fs::remove_dir_all(&data);
}

#[test]
fn safe_045_a_proxy_saved_while_the_store_is_waited_for_stays() {
    let _turn = alone();
    if !crate::vault::tests::has_store() {
        return;
    }
    let data = folder("meanwhile");
    set(&data, json!({"mode": "own", "address": "http://old.example:1", "name": "me", "password": "made-up"}));
    // Locked at the start, open by now.
    let seal = vault::seal_in(&vault::fields(&data.join(FILE)).unwrap().unwrap());
    let locked = Kept { password: String::new(), lost: true, seal, ..now() };
    *kept().write().unwrap() = locked;
    let slow = crate::vault::tests::Slow::by(1500);
    let asking = std::thread::spawn(way);
    std::thread::sleep(std::time::Duration::from_millis(300));
    drop(slow);
    set(&data, json!({"mode": "own", "address": "http://new.example:2"}));
    asking.join().unwrap();
    std::thread::sleep(std::time::Duration::from_millis(1800));
    assert_eq!(way(), Way::Through("http://new.example:2".into(), "".into()));
    set(&data, json!({"mode": "system", "address": ""}));
    let _ = std::fs::remove_dir_all(&data);
}

#[test]
fn safe_041_a_password_that_cannot_be_opened_is_asked_for_again() {
    let _turn = alone();
    if !crate::vault::tests::has_store() {
        return;
    }
    let data = folder("lost");
    let own = json!({"mode": "own", "address": "http://proxy.example:8080", "name": "me", "password": "made-up"});
    set(&data, own.clone());
    let state = |lost: bool| {
        let said = shown();
        assert_eq!((&said["address"], &said["name"], &said["password"], &said["lost"]), (&json!("http://proxy.example:8080"), &json!("me"), &json!(!lost), &json!(lost)));
    };
    {
        let _none = crate::vault::tests::NoStore::now();
        open_whole(&data);
        state(true);
        assert!(Failed { place: "proxy.example:8080".into(), why: Why::Locked(true) }.said("Civitai").contains("Type the password in again"));
        // Switched off and on, or saved without a word on it: it waits for its store.
        set(&data, json!({"mode": "off"}));
        state(true);
        set(&data, json!({"mode": "own", "address": "http://proxy.example:8080", "name": "me"}));
        state(true);
    }
    state(false);
    assert_eq!(way(), Way::Through("http://me:made-up@proxy.example:8080".into(), "".into()));
    // Put under another address by hand, it does not open; and a password given makes it good.
    let file = std::fs::read_to_string(data.join(FILE)).unwrap();
    std::fs::write(data.join(FILE), file.replace("proxy.example", "other.example")).unwrap();
    open_whole(&data);
    assert_eq!((&shown()["lost"], way()), (&json!(true), Way::Through("http://me:@other.example:8080".into(), "".into())));
    set(&data, own);
    state(false);
    // A file that cannot be read at all is said too, and is gone once something is chosen.
    std::fs::write(data.join(FILE), "{").unwrap();
    open_whole(&data);
    assert_eq!((&shown()["mode"], &shown()["lost"]), (&json!("system"), &json!(true)));
    set(&data, json!({"mode": "system"}));
    assert_eq!(shown()["lost"], json!(false));
    set(&data, json!({"mode": "system", "address": ""}));
    let _ = std::fs::remove_dir_all(&data);
}

#[test]
fn net_004_an_address_that_is_none_is_refused_and_not_repeated() {
    let _turn = alone();
    let data = folder("wrong");
    for typed in ["", "proxy.example", "http://proxy.example", "ftp://me:hidden@proxy.example:21", "http://me:hidden@:80", "http://proxy.example:0", "http://proxy.example:99999", "http://proxy.example:80/x", "a b:80"] {
        let (status, said) = set(&data, json!({"mode": "own", "address": typed}));
        assert_eq!((status, &said["error"]), (400, &json!(FORM)), "{typed}");
    }
    assert_eq!(set(&data, json!({"mode": "sideways"})).0, 400);
    assert_eq!(set(&data, json!({"mode": "own", "address": "h:1", "name": "a\r\nX: y"})).0, 400);
    assert!(!data.join(FILE).exists());
    assert_eq!(parsed("Proxy.example:3128").unwrap().0, "http://Proxy.example:3128");
    assert_eq!(parsed("SOCKS5://[::1]:1080").unwrap().0, "socks5://[::1]:1080");
    let _ = std::fs::remove_dir_all(&data);
}

#[test]
fn net_005_the_settings_of_windows_are_read_as_windows_means_them() {
    let both = |one: &str| (one.to_string(), one.to_string());
    assert_eq!(of_windows("127.0.0.1:7890"), both("127.0.0.1:7890"));
    assert_eq!(of_windows("http=a:1;https=b:2;ftp=c:3"), ("a:1".into(), "b:2".into()));
    assert_eq!(of_windows("socks=127.0.0.1:1080"), both("socks5://127.0.0.1:1080"));
    assert_eq!(of_windows("http=a:1; socks=s:2"), ("a:1".into(), "socks5://s:2".into()));
    assert_eq!(of_windows(""), both(""));
    assert_eq!(past_windows("*.corp.example;10.*;192.168.*;<local>;plain.example; "), "corp.example,10.0.0.0/8,192.168.0.0/16,plain.example");

    let (http, https) = of_windows("http=a:1;https=b:2");
    let found = System { http, https, no: past_windows("*.corp.example;10.*"), from: "windows", script: false }.matcher();
    let through = |url: &str| found.intercept(&url.parse().unwrap()).map(|one| one.uri().to_string());
    assert_eq!(through("https://civitai.com/x").as_deref(), Some("http://b:2/"), "spoken to in plain HTTP");
    assert_eq!(through("http://civitai.com/x").as_deref(), Some("http://a:1/"));
    assert_eq!((through("https://git.corp.example/"), through("https://10.1.2.3/")), (None, None));
}

#[test]
fn net_006_no_password_in_what_another_program_says() {
    for (text, wanted) in [
        ("error: http://me:p%40ss@proxy:80 did not answer", "error: http://proxy:80 did not answer"),
        ("(socks5://me:a@b@proxy:1080)", "(socks5://proxy:1080)"),
        ("https://site/@someone/x and https://a:b@c", "https://site/@someone/x and https://c"),
        ("no address, me@home", "no address, me@home"),
        ("://", "://"),
    ] {
        assert_eq!(without_password(text), wanted);
    }
    let through = variables(&Way::Through("http://p:1".into(), "corp.example".into()));
    assert!(through.contains(&("HTTPS_PROXY", Some("http://p:1".into()))) && through.iter().any(|(name, value)| *name == "NO_PROXY" && value.as_deref() == Some("localhost,127.0.0.1,::1,corp.example")));
    assert!(variables(&Way::Straight).contains(&("HTTPS_PROXY", None)) && variables(&Way::AsItIs).is_empty());
}

/// Behind SOCKS the updater and uv looked the names up on this computer, and the check in Settings
/// (the server's own connections) passed all the same.
#[test]
fn net_008_the_updater_and_uv_leave_the_names_to_a_socks_proxy_as_the_server_does() {
    let _turn = alone();
    let data = folder("names");
    for (typed, told) in [
        ("socks5://127.0.0.1:1080", "socks5h://127.0.0.1:1080"),
        ("SOCKS5://me:a%40b@proxy.example:1080", "socks5h://me:a%40b@proxy.example:1080"),
        ("socks5h://proxy.example:1080", "socks5h://proxy.example:1080"),
        ("socks4://proxy.example:1080", "socks4a://proxy.example:1080"),
        ("socks4a://proxy.example:1080", "socks4a://proxy.example:1080"),
        ("https://proxy.example:443", "https://proxy.example:443"),
    ] {
        assert_eq!(set(&data, json!({"mode": "own", "address": typed})).0, 200, "{typed}");
        assert_eq!(way(), Way::Through(told.into(), "".into()));
    }
    set(&data, json!({"mode": "own", "address": "socks5://127.0.0.1:1080"}));
    assert_eq!(shown()["address"], "socks5://127.0.0.1:1080", "the page shows what was typed");
    set(&data, json!({"mode": "system", "address": ""}));
    let _ = std::fs::remove_dir_all(&data);

    let windows = |server: &str| {
        let (http, https) = of_windows(server);
        way_of(System { http, https, no: "corp.example".into(), from: "windows", script: false })
    };
    let through = |address: &str| Way::Through(address.into(), "corp.example".into());
    assert_eq!(windows("socks=127.0.0.1:1080"), through("socks5h://127.0.0.1:1080"));
    assert_eq!(windows("127.0.0.1:7890"), through("http://127.0.0.1:7890"));
    // One for http addresses alone is not asked for https ones, here as in the server.
    assert_eq!(windows("http=a:1"), Way::Straight);
    let said = |https: &str| way_of(System { https: https.into(), no: "corp.example".into(), from: "environment", ..Default::default() });
    assert_eq!(said("socks5://p:1"), through("socks5h://p:1"));
    assert_eq!((said("http://p:1"), said("p:1"), said("socks5h://p:1"), said("")), (Way::AsItIs, Way::AsItIs, Way::AsItIs, Way::AsItIs));
}

/// The window asked the sites for the Catalog's pictures by itself, past the proxy set by hand.
#[tokio::test(flavor = "multi_thread")]
#[allow(clippy::await_holding_lock)]
async fn net_011_the_pictures_of_the_catalog_go_the_way_that_was_set() {
    use crate::catalog_pictures::{answer, Picture};
    let _turn = alone();
    let data = folder("pictures");
    let url = "https://image.civitai.com/a/b/width=320/1.jpeg";
    let (place, asked) = small_proxy("me:right").await;
    set(&data, json!({"mode": "own", "address": place, "name": "me", "password": "right"}));
    // It gets as far as the site's TLS, which the small proxy does not speak.
    assert!(answer(url).await.is_err());
    assert_eq!(asked.lock().unwrap().as_slice(), ["CONNECT image.civitai.com:443 HTTP/1.1"]);
    set(&data, json!({"mode": "own", "address": place, "name": "me", "password": "wrong"}));
    let (_, said) = answer(url).await.err().unwrap();
    assert!(said["error"].as_str().unwrap().starts_with(&format!("The proxy {place} did not take")), "{said}");
    // Another site's picture is not asked for in the window's place, nor one of the local network.
    let before = asked.lock().unwrap().len();
    for other in ["https://evil.example/x.png", "https://192.168.0.1/x.png", "http://image.civitai.com/x.png", "nonsense", ""] {
        assert_eq!(answer(other).await.err().map(|(status, _)| status), Some(400), "{other}");
    }
    assert_eq!(asked.lock().unwrap().len(), before);
    // The window's own way is the same: it goes there itself.
    set(&data, json!({"mode": "system", "address": ""}));
    if System::now().from != "environment" {
        assert!(matches!(answer(url).await, Ok(Picture::There(there)) if there == url));
        // [PRIVACY-004] A picture of another site is not asked for by the window either.
        for other in ["https://pictures.example/x.png", "https://huggingface.co.example/x.png", "https://huggingface.co@pictures.example/x.png", "https://192.168.0.1/x.png"] {
            assert_eq!(answer(other).await.err().map(|(status, _)| status), Some(400), "{other}");
        }
    }
    set(&data, json!({"mode": "off"}));
    assert!(!window_goes_the_same_way());
    set(&data, json!({"mode": "system", "address": ""}));
    let _ = std::fs::remove_dir_all(&data);
}
