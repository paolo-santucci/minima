/* SPDX-License-Identifier: MPL-2.0 */
use reqwest::{header::{HeaderMap, HeaderName, HeaderValue}, Client, Method, Url};
use serde::{Deserialize, Serialize};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use std::{collections::BTreeMap, time::Duration};

const MAX_BYTES: usize = 8 * 1024 * 1024;
const MAX_PUBLICATION_BYTES: usize = 50 * 1024 * 1024;
const MAX_ENCODED_PUBLICATION: usize = ((MAX_PUBLICATION_BYTES + 2) / 3) * 4;
const MAX_PROVIDER_REPLY: usize = 64 * 1024;
const JOURNAL: &str = "minima-journal-v1.json";
const DROPBOX_HOST: &str = "https://content.dropboxapi.com/2/files/";

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Scope {
    Dropbox { folder: String },
    Webdav { folder: String },
}

#[derive(Deserialize)]
pub struct Request {
    method: String,
    url: String,
    headers: BTreeMap<String, String>,
    body: Option<String>,
}

#[derive(Serialize)]
pub struct Response {
    status: u16,
    headers: BTreeMap<String, String>,
    body: String,
}

fn invalid() -> String { "Invalid or out-of-scope sync request".into() }

fn secure_url(raw: &str) -> Result<Url, String> {
    let url = Url::parse(raw).map_err(|_| invalid())?;
    if url.scheme() != "https" || url.host_str().is_none() || !url.username().is_empty() ||
       url.password().is_some() || url.query().is_some() || url.fragment().is_some() {
        return Err(invalid());
    }
    Ok(url)
}

fn webdav_url(folder: &str, name: &str) -> Result<Url, String> {
    let mut url = secure_url(folder)?;
    let path = format!("{}/{}", url.path().trim_end_matches('/'), name);
    url.set_path(&path);
    Ok(url)
}

fn dropbox_path(folder: &str, name: &str) -> Result<String, String> {
    let folder = folder.trim_end_matches('/');
    if !folder.is_empty() && (!folder.starts_with('/') ||
        folder[1..].split('/').any(|p| p.is_empty() || p == "." || p == "..") ||
        folder.chars().any(|c| c.is_control() || c == '\\')) {
        return Err(invalid());
    }
    Ok(format!("{folder}/{name}"))
}

fn strong_etag(value: &str) -> bool {
    value.len() >= 2 && value.starts_with('"') && value.ends_with('"') &&
        !value[1..value.len()-1].contains('"') && !value.chars().any(char::is_control)
}
fn valid_revision(value: &str) -> bool {
    !value.is_empty() && value.len() <= 128 && value.bytes().all(|b| b.is_ascii_alphanumeric())
}

fn object_name(path: &str, publication: bool) -> Result<&str, String> {
    if !publication { return Ok(JOURNAL); }
    let name = path.rsplit('/').next().ok_or_else(invalid)?;
    let id = name.strip_prefix("minima-book-v1-").and_then(|s| s.strip_suffix(".epub")).ok_or_else(invalid)?;
    if id.len() != 64 || !id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
        return Err(invalid());
    }
    Ok(name)
}

fn decode_publication(encoded: &str) -> Result<Vec<u8>, String> {
    if encoded.is_empty() || encoded.len() > MAX_ENCODED_PUBLICATION { return Err(invalid()); }
    let bytes = STANDARD.decode(encoded).map_err(|_| invalid())?;
    if bytes.is_empty() || bytes.len() > MAX_PUBLICATION_BYTES { return Err(invalid()); }
    Ok(bytes)
}

fn validate(scope: &Scope, request: &Request) -> Result<(Method, Url, HeaderMap), String> {
    validate_for(scope, request, false)
}

fn validate_for(scope: &Scope, request: &Request, publication: bool) -> Result<(Method, Url, HeaderMap), String> {
    let limit = if publication { MAX_ENCODED_PUBLICATION } else { MAX_BYTES };
    if request.body.as_ref().is_some_and(|s| s.len() > limit) || request.headers.len() > 5 {
        return Err(invalid());
    }
    let url = secure_url(&request.url)?;
    let method = Method::from_bytes(request.method.as_bytes()).map_err(|_| invalid())?;
    let mut headers = HeaderMap::new();
    for (name, value) in &request.headers {
        let name = HeaderName::from_bytes(name.as_bytes()).map_err(|_| invalid())?;
        if !matches!(name.as_str(), "authorization" | "accept" | "content-type" | "if-match" |
            "if-none-match" | "dropbox-api-arg") || headers.contains_key(&name) || value.len() > 16384 {
            return Err(invalid());
        }
        let mut header = HeaderValue::from_str(value).map_err(|_| invalid())?;
        if name.as_str() == "authorization" { header.set_sensitive(true); }
        headers.insert(name, header);
    }
    let get = |name: &str| headers.get(name).and_then(|v| v.to_str().ok());
    let auth = get("authorization").filter(|s| !s.is_empty()).ok_or_else(invalid)?;
    match scope {
        Scope::Webdav { folder } => {
            if url != webdav_url(folder, object_name(url.path(), publication)?)? || get("dropbox-api-arg").is_some() ||
                !(auth.starts_with("Basic ") || auth.starts_with("Bearer ")) {
                return Err(invalid());
            }
            if method == Method::GET {
                if request.body.is_some() || get("if-match").is_some() || get("if-none-match").is_some() {
                    return Err(invalid());
                }
            } else if method == Method::PUT {
                let conditional = match (get("if-match"), get("if-none-match")) {
                    (Some(etag), None) => !publication && strong_etag(etag),
                    (None, Some("*")) => true,
                    _ => false,
                };
                if !conditional || request.body.is_none() ||
                    get("content-type") != Some(if publication { "application/epub+zip" } else { "application/json;charset=utf-8" }) { return Err(invalid()); }
            } else { return Err(invalid()); }
        }
        Scope::Dropbox { folder } => {
            if method != Method::POST || !auth.starts_with("Bearer ") ||
                get("if-match").is_some() || get("if-none-match").is_some() {
                return Err(invalid());
            }
            let arg: serde_json::Value = serde_json::from_str(get("dropbox-api-arg").ok_or_else(invalid)?)
                .map_err(|_| invalid())?;
            let supplied_path = arg.get("path").and_then(|v| v.as_str()).ok_or_else(invalid)?;
            let path = dropbox_path(folder, object_name(supplied_path, publication)?)?;
            if arg.get("path").and_then(|v| v.as_str()) != Some(path.as_str()) {
                return Err(invalid());
            }
            let fields = arg.as_object().ok_or_else(invalid)?;
            if url.as_str() == format!("{DROPBOX_HOST}download") {
                if fields.len() != 1 || request.body.is_some() { return Err(invalid()); }
            } else if url.as_str() == format!("{DROPBOX_HOST}upload") {
                let mode = arg.get("mode").ok_or_else(invalid)?;
                let valid_mode = mode.as_str() == Some("add") ||
                    (!publication && mode.as_object().is_some_and(|o| o.len() == 2) &&
                     mode.get(".tag").and_then(|v| v.as_str()) == Some("update") &&
                     mode.get("update").and_then(|v| v.as_str()).is_some_and(valid_revision));
                if fields.len() != 4 || !valid_mode || arg.get("autorename").and_then(|v| v.as_bool()) != Some(false) ||
                    arg.get("strict_conflict").and_then(|v| v.as_bool()) != Some(true) ||
                    request.body.is_none() || get("content-type") != Some("application/octet-stream") {
                    return Err(invalid());
                }
            } else { return Err(invalid()); }
        }
    }
    Ok((method, url, headers))
}

async fn bounded_body(mut response: reqwest::Response, limit: usize) -> Result<Vec<u8>, String> {
    if response.content_length().is_some_and(|n| n > limit as u64) {
        return Err("Sync HTTP response exceeds byte limit".into());
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "Sync HTTP response failed".to_string())? {
        if chunk.len() > limit.saturating_sub(body.len()) { return Err("Sync HTTP response exceeds byte limit".into()); }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

#[derive(Serialize)]
pub struct BinaryResponse {
    status: u16,
    encoded: String,
}

pub struct SyncHttp(Client);
impl SyncHttp {
    pub fn new() -> Result<Self, reqwest::Error> {
        Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(60))
            .https_only(true)
            .build().map(Self)
    }

    async fn request(&self, scope: Scope, request: Request) -> Result<Response, String> {
        let (method, url, headers) = validate(&scope, &request)?;
        let mut builder = self.0.request(method,url).headers(headers);
        if let Some(body) = request.body { builder = builder.body(body); }
        let response = builder.send().await.map_err(|_| "Sync HTTP request failed".to_string())?;
        let status = response.status().as_u16();
        let mut headers = BTreeMap::new();
        for name in ["etag","dropbox-api-result"] {
            if let Some(value) = response.headers().get(name).and_then(|v| v.to_str().ok()) {
                if value.len() <= 16384 { headers.insert(name.to_string(), value.to_string()); }
            }
        }
        let body = bounded_body(response, MAX_BYTES).await?;
        let body = if (200..300).contains(&status) {
            String::from_utf8(body).map_err(|_| "Invalid UTF-8 sync response".to_string())?
        } else {
            // The provider distinguishes JSON errors; do not expose credentials in error logs.
            String::from_utf8_lossy(&body).into_owned()
        };
        Ok(Response { status, headers, body })
    }

    async fn binary_request(&self, scope: Scope, request: Request) -> Result<BinaryResponse, String> {
        let (method, url, headers) = validate_for(&scope, &request, true)?;
        let download = request.body.is_none();
        let mut builder = self.0.request(method, url).headers(headers);
        if let Some(encoded) = request.body {
            builder = builder.body(decode_publication(&encoded)?);
        }
        let response = builder.send().await.map_err(|_| "Sync HTTP request failed".to_string())?;
        let status = response.status().as_u16();
        let limit = if download && status == 200 { MAX_PUBLICATION_BYTES } else { MAX_PROVIDER_REPLY };
        let body = bounded_body(response, limit).await?;
        Ok(BinaryResponse { status, encoded: STANDARD.encode(body) })
    }
}

#[tauri::command]
pub async fn sync_http_request(scope: Scope, request: Request, client: tauri::State<'_, SyncHttp>) -> Result<Response, String> {
    client.request(scope,request).await
}

#[tauri::command]
pub async fn sync_binary_request(scope: Scope, request: Request, client: tauri::State<'_, SyncHttp>) -> Result<BinaryResponse, String> {
    client.binary_request(scope, request).await
}

#[cfg(test)]
mod tests {
    use super::*;
    fn request(method: &str, url: &str, headers: &[(&str,&str)], body: Option<&str>) -> Request {
        Request { method:method.into(), url:url.into(), headers:headers.iter().map(|(k,v)|(k.to_string(),v.to_string())).collect(),body:body.map(str::to_string) }
    }
    #[test]
    fn restricts_webdav_and_requires_conditional_writes() {
        let scope = Scope::Webdav { folder:"https://dav.example.test/books".into() };
        let url = "https://dav.example.test/books/minima-journal-v1.json";
        let auth = ("Authorization","Basic dGVzdA==");
        let content = ("Content-Type","application/json;charset=utf-8");
        assert!(validate(&scope,&request("GET",url,&[auth],None)).is_ok());
        assert!(validate(&scope,&request("PUT",url,&[auth,content,("If-Match","\"rev\"")],Some("{}"))).is_ok());
        assert!(validate(&scope,&request("PUT",url,&[auth,content],Some("{}"))).is_err());
        assert!(validate(&scope,&request("PUT",url,&[auth,content,("If-Match","*")],Some("{}"))).is_err());
        assert!(validate(&scope,&request("GET","https://other.example.test/books/minima-journal-v1.json",&[auth],None)).is_err());
        assert!(validate(&scope,&request("GET",url,&[auth,("Cookie","secret")],None)).is_err());
    }
    #[test]
    fn restricts_binary_webdav_to_immutable_objects() {
        let scope = Scope::Webdav { folder:"https://dav.example.test/books".into() };
        let name = format!("minima-book-v1-{}.epub", "a".repeat(64));
        let url = format!("https://dav.example.test/books/{name}");
        let auth = ("Authorization","Basic dGVzdA==");
        let content = ("Content-Type","application/epub+zip");
        assert!(validate_for(&scope,&request("GET",&url,&[auth],None),true).is_ok());
        assert!(validate_for(&scope,&request("PUT",&url,&[auth,content,("If-None-Match","*")],Some("AA==")),true).is_ok());
        assert!(validate_for(&scope,&request("PUT",&url,&[auth,content,("If-Match","\"rev\"")],Some("AA==")),true).is_err());
        assert!(validate_for(&scope,&request("PUT",&url,&[auth,content],Some("AA==")),true).is_err());
        assert!(validate_for(&scope,&request("GET",&format!("https://other.example.test/books/{name}"),&[auth],None),true).is_err());
        assert!(validate_for(&scope,&request("GET",&format!("https://dav.example.test/other/{name}"),&[auth],None),true).is_err());
        assert!(validate_for(&scope,&request("GET","https://dav.example.test/books/minima-journal-v1.json",&[auth],None),true).is_err());
        assert!(validate(&scope,&request("GET",&url,&[auth],None)).is_err());
        assert!(object_name("minima-book-v1-ABC.epub",true).is_err());
    }
    #[test]
    fn restricts_binary_dropbox_to_create_only_and_scoped_path() {
        let scope = Scope::Dropbox { folder:"/Books".into() };
        let name = format!("minima-book-v1-{}.epub", "b".repeat(64));
        let auth = ("Authorization","Bearer test");
        let content = ("Content-Type","application/octet-stream");
        let upload = "https://content.dropboxapi.com/2/files/upload";
        let download = "https://content.dropboxapi.com/2/files/download";
        let arg = serde_json::json!({"path":format!("/Books/{name}"),"mode":"add","autorename":false,"strict_conflict":true}).to_string();
        let get = serde_json::json!({"path":format!("/Books/{name}")}).to_string();
        assert!(validate_for(&scope,&request("POST",upload,&[auth,content,("Dropbox-API-Arg",&arg)],Some("AA==")),true).is_ok());
        assert!(validate_for(&scope,&request("POST",download,&[auth,("Dropbox-API-Arg",&get)],None),true).is_ok());
        let update = arg.replace("\"add\"","{\".tag\":\"update\",\"update\":\"123\"}");
        assert!(validate_for(&scope,&request("POST",upload,&[auth,content,("Dropbox-API-Arg",&update)],Some("AA==")),true).is_err());
        let outside = get.replace("/Books/","/Other/");
        assert!(validate_for(&scope,&request("POST",download,&[auth,("Dropbox-API-Arg",&outside)],None),true).is_err());
        assert!(validate_for(&scope,&request("POST",upload,&[auth,content,("Dropbox-API-Arg",&arg)],None),true).is_err());
    }
    #[test]
    fn binary_payload_is_not_interpreted_as_utf8() {
        assert_eq!(decode_publication("AP+A").unwrap(), vec![0,255,128]);
        assert!(decode_publication("").is_err());
        assert!(decode_publication("invalid!").is_err());
    }
    #[test]
    fn restricts_dropbox_to_journal_and_strict_creation() {
        let scope = Scope::Dropbox { folder:"/Books".into() };
        let auth = ("Authorization","Bearer test");
        let content = ("Content-Type","application/octet-stream");
        let url = "https://content.dropboxapi.com/2/files/upload";
        let good = r#"{"path":"/Books/minima-journal-v1.json","mode":"add","autorename":false,"strict_conflict":true}"#;
        let bad = r#"{"path":"/Books/minima-journal-v1.json","mode":"overwrite","autorename":false,"strict_conflict":true}"#;
        assert!(validate(&scope,&request("POST",url,&[auth,content,("Dropbox-API-Arg",good)],Some("{}"))).is_ok());
        assert!(validate(&scope,&request("POST",url,&[auth,content,("Dropbox-API-Arg",bad)],Some("{}"))).is_err());
        assert!(validate(&scope,&request("POST","https://content.dropboxapi.com/2/files/delete_v2",&[auth,content,("Dropbox-API-Arg",good)],Some("{}"))).is_err());
    }
}
