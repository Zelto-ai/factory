use axum::{
    http::{StatusCode, Uri, header},
    response::{IntoResponse, Response},
};

include!(concat!(env!("OUT_DIR"), "/editor.rs"));

pub async fn file(uri: Uri) -> Response {
    let path = uri.path().trim_start_matches('/');
    let name = if path.is_empty() { "index.html" } else { path };
    match asset(name){
        Some((mime,bytes))=>([(header::CONTENT_TYPE,mime)],bytes).into_response(),
        None if path.is_empty()=>"Factory is running in headless mode. The API is at /api/v1/state. To include the canvas, run npm ci and npm run build in ui/, then rebuild Factory with Cargo.".into_response(),
        None=>StatusCode::NOT_FOUND.into_response(),
    }
}

pub fn embedded() -> bool {
    asset("index.html").is_some()
}
