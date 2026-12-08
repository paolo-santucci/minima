/* SPDX-License-Identifier: MPL-2.0 */
use reqwest::{header::{HeaderMap, HeaderName, HeaderValue}, Client, Method, Url};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, time::Duration};

const MAX_BYTES: usize = 8 * 1024 * 1024;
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

fn webdav_url(folder: &str) -> Result<Url, String> {
    let mut url = secure_url(folder)?;
    let path = format!("{}/{}", url.path().trim_end_matches('/'), JOURNAL);
    url.set_path(&path);
    Ok(url)
}

fn dropbox_path(folder: &str) -> Result<String, String> {
    let folder = folder.trim_end_matches('/');
    if !folder.is_empty() && (!folder.starts_with('/') ||
        folder[1..].split('/').any(|p| p.is_empty() || p == "." || p == "..") ||
        folder.chars().any(|c| c.is_control() || c == '\\')) {
        return Err(invalid());
    }
    Ok(format!("{folder}/{JOURNAL}"))
}

fn strong_etag(value: &str) -> bool {
    value.len() >= 2 && value.starts_with('"') && value.ends_with('"') &&
        !value[1..value.len()-1].contains('"') && !value.chars().any(char::is_control)
}
fn valid_revision(value: &str) -> bool {
    !value.is_empty() && value.len() <= 128 && value.bytes().all(|b| b.is_ascii_alphanumeric())
}

fn validate(scope: &Scope, request: &Request) -> Result<(Method, Url, HeaderMap), String> {
    if request.body.as_ref().is_some_and(|s| s.len() > MAX_BYTES) || request.headers.len() > 5 {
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
            if url != webdav_url(folder)? || get("dropbox-api-arg").is_some() ||
                !(auth.starts_with("Basic ") || auth.starts_with("Bearer ")) {
                return Err(invalid());
            }
            if method == Method::GET {
                if request.body.is_some() || get("if-match").is_some() || get("if-none-match").is_some() {
                    return Err(invalid());
                }
            } else if method == Method::PUT {
                let conditional = match (get("if-match"), get("if-none-match")) {
                    (Some(etag), None) => strong_etag(etag),
                    (None, Some("*")) => true,
                    _ => false,
                };
                if !conditional || request.body.is_none() ||
                    get("content-type") != Some("application/json;charset=utf-8") { return Err(invalid()); }
            } else { return Err(invalid()); }
        }
        Scope::Dropbox { folder } => {
            if method != Method::POST || !auth.starts_with("Bearer ") ||
                get("if-match").is_some() || get("if-none-match").is_some() {
                return Err(invalid());
            }
            let arg: serde_json::Value = serde_json::from_str(get("dropbox-api-arg").ok_or_else(invalid)?)
                .map_err(|_| invalid())?;
            let path = dropbox_path(folder)?;
            if arg.get("path").and_then(|v| v.as_str()) != Some(path.as_str()) {
                return Err(invalid());
            }
            let fields = arg.as_object().ok_or_else(invalid)?;
            if url.as_str() == format!("{DROPBOX_HOST}download") {
                if fields.len() != 1 || request.body.is_some() { return Err(invalid()); }
            } else if url.as_str() == format!("{DROPBOX_HOST}upload") {
                let mode = arg.get("mode").ok_or_else(invalid)?;
                let valid_mode = mode.as_str() == Some("add") ||
                    (mode.as_object().is_some_and(|o| o.len() == 2) &&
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
        let mut response = builder.send().await.map_err(|_| "Sync HTTP request failed".to_string())?;
        let status = response.status().as_u16();
        let mut headers = BTreeMap::new();
        for name in ["etag","dropbox-api-result"] {
            if let Some(value) = response.headers().get(name).and_then(|v| v.to_str().ok()) {
                if value.len() <= 16384 { headers.insert(name.to_string(), value.to_string()); }
            }
        }
        if response.content_length().is_some_and(|n| n > MAX_BYTES as u64) {
            return Err("Sync HTTP response exceeds byte limit".into());
        }
        let mut body = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| "Sync HTTP response failed".to_string())? {
            if chunk.len() > MAX_BYTES.saturating_sub(body.len()) { return Err("Sync HTTP response exceeds byte limit".into()); }
            body.extend_from_slice(&chunk);
        }
        let body = if (200..300).contains(&status) {
            String::from_utf8(body).map_err(|_| "Invalid UTF-8 sync response".to_string())?
        } else {
            // The provider distinguishes JSON errors; do not expose credentials in error logs.
            String::from_utf8_lossy(&body).into_owned()
        };
        Ok(Response { status, headers, body })
    }
}

#[tauri::command]
pub async fn sync_http_request(scope: Scope, request: Request, client: tauri::State<'_, SyncHttp>) -> Result<Response, String> {
    client.request(scope,request).await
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
