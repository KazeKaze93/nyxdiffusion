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
    assert_eq!(way(), Way::Through("http://me:top%40secret@proxy.example:8080".into()));
    // Read again at the next start.
    *kept().write().unwrap() = Kept::default();
    open(&data);
    assert_eq!(way(), Way::Through("http://me:top%40secret@proxy.example:8080".into()));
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
        open(&data);
        assert_eq!(shown()["mode"], "system", "{broken}");
    }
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
    let through = variables(&Way::Through("http://p:1".into()));
    assert!(through.contains(&("HTTPS_PROXY", Some("http://p:1".into()))) && through.iter().any(|(name, value)| *name == "NO_PROXY" && value.as_deref().is_some_and(|list| list.contains("127.0.0.1"))));
    assert!(variables(&Way::Straight).contains(&("HTTPS_PROXY", None)) && variables(&Way::AsItIs).is_empty());
}
