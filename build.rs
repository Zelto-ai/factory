//! The binary remains buildable from a clean checkout without Node.
//! Vite's output, when present, is embedded at compile time.
use std::{
    env, fs,
    path::{Path, PathBuf},
};

fn main() {
    println!("cargo:rerun-if-changed=ui/dist");
    let pi = Path::new("integrations/pi/dist/worker.mjs");
    println!("cargo:rerun-if-changed={}", pi.display());
    let output = PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("pi.mjs");
    if pi.is_file() {
        fs::copy(pi, output).unwrap();
    } else {
        fs::write(output, "").unwrap();
    }
    println!(
        "cargo:rustc-env=FACTORY_TARGET={}",
        env::var("TARGET").unwrap()
    );
    let dir = Path::new("ui/dist");
    let mut source =
        String::from("fn asset(path:&str)->Option<(&'static str,&'static [u8])>{match path {\n");
    if dir.join("index.html").is_file() {
        let mut paths: Vec<_> = [
            "index.html",
            "fonts.txt",
            "manifest.webmanifest",
            "service-worker.js",
            "offline.html",
        ]
        .into_iter()
        .map(|name| dir.join(name))
        .collect();
        paths.extend(
            fs::read_dir(dir.join("assets"))
                .expect("Rebuild the UI with npm run build in ui/")
                .map(|item| item.unwrap().path()),
        );
        paths.sort();
        for path in paths {
            if !path.is_file() || path.is_symlink() {
                continue;
            }
            let mime = match path.extension().and_then(|e| e.to_str()) {
                Some("html") => "text/html; charset=utf-8",
                Some("webmanifest") => "application/manifest+json",
                Some("txt") => "text/plain; charset=utf-8",
                Some("js") => "text/javascript; charset=utf-8",
                Some("css") => "text/css; charset=utf-8",
                Some("woff2") => "font/woff2",
                Some("svg") => "image/svg+xml",
                Some("png") => "image/png",
                _ => continue,
            };
            let route = path
                .strip_prefix(dir)
                .unwrap()
                .to_str()
                .unwrap()
                .replace('\\', "/");
            let file = path.canonicalize().unwrap();
            source.push_str(&format!(
                "{route:?} => Some(({mime:?}, include_bytes!({file:?}))),\n"
            ));
        }
        source.push_str("_=>None,}}");
    } else {
        source = "fn asset(_: &str) -> Option<(&'static str, &'static [u8])> { None }".into();
    }
    fs::write(
        PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("editor.rs"),
        source,
    )
    .unwrap();
}
