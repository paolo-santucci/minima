/* SPDX-License-Identifier: MPL-2.0 */
//! Native-resolved provider transport.
//!
//! This module owns the boundary between the WebView and provider traffic. The
//! caller-scoped `sync_http_request`/`sync_binary_request` commands and the IPC
//! `Scope` type are gone: a caller names a provider kind, a session generation
//! and a destination hint, and native code resolves the approved row, the
//! stored credential and the endpoint. A caller-supplied `Authorization` header
//! is rejected in every casing before any other check.
//!
//! The caller-facing allowlist is unchanged: HTTPS only, no redirects, the same
//! timeouts and bounds, `accept`/`content-type`/`if-match`/`if-none-match`/
//! `dropbox-api-arg` as the only caller headers, and the journal/publication
//! object sets. Verification-only operations (PROPFIND, DELETE, probe objects,
//! Dropbox `delete_v2`) are reachable only through the crate-private native
//! builder, never from IPC.
//!
//! # Ordering guarantee
//!
//! `SyncRequestState::prepare` applies the normative order: caller
//! authorization, session generation, provider state, destination policy and
//! exact match, publication disclosure, request policy with no credential
//! present, one credential load on the blocking pool, generation re-check,
//! Dropbox access-token resolution, generation re-check again, then one
//! synthesised header. No mutex guard is held across an `await`, a
//! `spawn_blocking` call, a credential load, a token refresh or a network send,
//! and an invalid request performs zero credential loads and zero token
//! exchanges.
//!
//! The disclosure gate is native authority, not a caller claim: a row from the
//! pre-disclosure setup flow, or one whose consent is not the exact current
//! version/destination/category tuple, cannot reach provider I/O even when the
//! transport command is invoked directly.
//!
//! The stored Dropbox credential is a refresh token, so it is never injected as
//! a bearer value: the request gate resolves a short-lived access token through
//! the shared [`AccessTokenCache`] (EC-20) and injects only that. WebDAV keeps
//! its stored Basic/Bearer credential unchanged.
//!
//! # Wiring (TASK-05)
//!
//! The composition root constructs and `manage`s:
//!
//! ```text
//! let session = SyncSessionCounter::new(1);
//! let secrets = Arc::new(SecretStore::platform());
//! let tokens = Arc::clone(&seams.tokens);
//! let sender = Arc::new(NativeTokenSender::new()?);
//! let requests = SyncRequestState::new(
//!     provider_store,
//!     Arc::clone(&secrets),
//!     session.clone(),
//!     tokens,
//!     sender,
//! )?;
//! app.manage(session.clone());
//! app.manage(Arc::clone(&secrets));
//! app.manage(requests);
//! ```
//!
//! and registers `sync_provider_request` and `sync_provider_binary` in
//! `generate_handler!`. The former `sync_http_request`/`sync_binary_request`
//! names must not remain.
use crate::content_store::{
    invalidate_content_evidence, migrate, read_book_record, read_content_state,
    record_content_evidence, ContentAvailability, VerifiedRemoteCopy,
};
use crate::materialization_store::{DeferredReason, Outcome, RefusedReason};
use crate::reading_store::validate_id;
use crate::sync_auth::{AccessTokenCache, ExchangeError, NativeTokenSender, TokenSender};
use crate::sync_foreground::{
    CallerIdentity, SyncForegroundState, VerificationAdmission, VerificationTicket,
};
use crate::sync_provider::{
    content_scope_admits_evidence, stored_consent, ContentVerificationScope, ProviderKind,
    SyncProviderRow, SyncProviderStore, Verification,
};
use crate::sync_secret::{
    CredentialAddress, ProviderKey, SecretCredential, SecretOutcome, SecretStore,
};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use reqwest::{
    header::{HeaderMap, HeaderName, HeaderValue, AUTHORIZATION},
    Client, Method, Url,
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashSet},
    path::Path,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};

const MAX_BYTES: usize = 8 * 1024 * 1024;
pub(crate) const MAX_PUBLICATION_BYTES: usize = 50 * 1024 * 1024;
const MAX_ENCODED_PUBLICATION: usize = ((MAX_PUBLICATION_BYTES + 2) / 3) * 4;
const MAX_PROVIDER_REPLY: usize = 64 * 1024;
/// The only journal object Minima writes (journal format v2).
const JOURNAL: &str = "minima-journal-v2.json";
/// The legacy v1 journal object. It is READ-ONLY: a v2 client may download it
/// to upgrade a v1 journal in memory, but it must never be written, deleted or
/// overwritten. Leaving it untouched does NOT stop an un-upgraded v1 client: it
/// keeps reading and conditionally rewriting this file and silently diverges
/// from the v2 clients, because it never sees the v2 object.
const JOURNAL_V1_READ_ONLY: &str = "minima-journal-v1.json";
const DROPBOX_HOST: &str = "https://content.dropboxapi.com/2/files/";
const DROPBOX_API_DELETE: &str = "https://api.dropboxapi.com/2/files/delete_v2";
/// Dropbox listing endpoints, reachable only through the native discovery builders.
pub(crate) const DROPBOX_LIST_FOLDER: &str = "https://api.dropboxapi.com/2/files/list_folder";
pub(crate) const DROPBOX_LIST_FOLDER_CONTINUE: &str =
    "https://api.dropboxapi.com/2/files/list_folder/continue";
/// Dropbox download endpoint, reachable only through the native read builders.
pub(crate) const DROPBOX_DOWNLOAD: &str = "https://content.dropboxapi.com/2/files/download";
/// Largest span of one ranged read (spec §11.4: 5 MiB per call).
pub(crate) const MAX_RANGE_READ: usize = 5 * 1024 * 1024;
/// Largest native request body (a PROPFIND or a Dropbox listing argument).
const MAX_NATIVE_BODY: usize = 16 * 1024;
const PROBE_PREFIX: &str = "minima-probe-";
const MAX_PROBE_BODY: usize = 64 * 1024;
const MAX_DESTINATION: usize = 4096;
/// Largest generation that round-trips through a JavaScript number.
const MAX_SESSION: u64 = (1 << 53) - 1;
/// Last byte of the ranged read the WebDAV probe makes of its own object
/// (DAV-005): `bytes=0-<this>`.
pub(crate) const PROBE_RANGE_LAST: usize = 3;
/// A whole-file read gives up when the server sends nothing for this long.
const READ_IDLE_TIMEOUT: Duration = Duration::from_secs(30);
/// Total deadline of a ranged read, and the base of a whole-file read's.
const READ_BASE_DEADLINE: Duration = Duration::from_secs(60);
/// What a whole-file read may take in all, however large the file.
const READ_MAX_DEADLINE: Duration = Duration::from_secs(600);
/// Largest error body kept to tell one kind of 409 from another.
const MAX_ERROR_DETAIL: usize = 4096;
/// Largest revision accepted from JavaScript without integer loss.
const MAX_SAFE_REVISION: i64 = (1 << 53) - 1;
/// Total wall-clock budget for one recoverability verification exchange.
const VERIFICATION_BUDGET: Duration = Duration::from_secs(60);

// `sync_provider::ProviderKind` is the single kind enum. The persistence
// module is outside this task's scope and carries no serde derives, so the IPC
// representation lives here, at the seam that owns it. The strings are the
// frontend contract (`'dropbox' | 'webdav'`).
impl<'de> Deserialize<'de> for ProviderKind {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let value = String::deserialize(deserializer)?;
        match value.as_str() {
            "dropbox" => Ok(Self::Dropbox),
            "webdav" => Ok(Self::Webdav),
            other => Err(serde::de::Error::unknown_variant(
                other,
                &["dropbox", "webdav"],
            )),
        }
    }
}

impl Serialize for ProviderKind {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(match self {
            Self::Dropbox => "dropbox",
            Self::Webdav => "webdav",
        })
    }
}

impl From<ProviderKind> for ProviderKey {
    fn from(value: ProviderKind) -> Self {
        match value {
            ProviderKind::Dropbox => Self::Dropbox,
            ProviderKind::Webdav => Self::Webdav,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum SyncErrorCode {
    InvalidDestination,
    InvalidCredential,
    InvalidAppKey,
    InvalidRequest,
    CallerAuthorizationRejected,
    DestinationMismatch,
    StaleSession,
    Unapproved,
    Unverified,
    VerificationFailed,
    Inactive,
    CredentialAbsent,
    SecureStorageUnavailable,
    SecureStorageDenied,
    SecureStorageError,
    ReauthorizationRequired,
    WebdavFolderUnusable,
    ProviderRequestFailed,
    Offline,
    JournalContention,
    AuthorizationInProgress,
    AuthorizationDenied,
    Cancelled,
    TimedOut,
    PortUnavailable,
    Contention,
    StorageError,
    RuntimeUnavailable,
    /// Remote discovery stopped at a bound of LIB-008; what was found stays.
    LibraryTooLarge,
    /// The provider answered a range read with something other than the exact
    /// partial reply that was asked for (LIB-009).
    RangeUnsupported,
    /// The remote file no longer has the revision that was listed.
    RevisionChanged,
    /// The remote file is gone.
    RemoteFileGone,
    /// A remote path failed the path rules of LIB-008.
    InvalidRemotePath,
}

impl SyncErrorCode {
    fn message(self) -> &'static str {
        match self {
            Self::InvalidDestination => "The sync destination is not a valid folder.",
            Self::InvalidCredential => "The synchronization credential is not usable.",
            Self::InvalidAppKey => "The Dropbox app key is not valid.",
            Self::InvalidRequest => "The synchronization request is not permitted.",
            Self::CallerAuthorizationRejected => {
                "A caller-supplied authorization header is rejected."
            }
            Self::DestinationMismatch => {
                "The request destination does not match the approved folder."
            }
            Self::StaleSession => "The synchronization session is no longer current.",
            Self::Unapproved => "No provider folder has been approved.",
            Self::Unverified => "The provider folder has not been verified.",
            Self::VerificationFailed => "Provider verification failed.",
            Self::Inactive => "The provider is not active.",
            Self::CredentialAbsent => "No credential is stored for the provider.",
            Self::SecureStorageUnavailable => "Secure credential storage is unavailable.",
            Self::SecureStorageDenied => "Secure credential storage access was denied.",
            Self::SecureStorageError => "Secure credential storage failed.",
            Self::ReauthorizationRequired => "The provider must be reauthorized.",
            Self::WebdavFolderUnusable => "The WebDAV folder is not usable.",
            Self::ProviderRequestFailed => "The provider request failed.",
            Self::Offline => "The provider cannot be reached; check the connection and retry.",
            Self::JournalContention => {
                "The synchronization journal changed concurrently; retry the synchronization."
            }
            Self::AuthorizationInProgress => "An authorization is already in progress.",
            Self::AuthorizationDenied => "The authorization was denied.",
            Self::Cancelled => "The authorization was cancelled.",
            Self::TimedOut => "The authorization timed out.",
            Self::PortUnavailable => "The authorization callback port is unavailable.",
            Self::Contention => "The synchronization state changed concurrently.",
            Self::StorageError => "The synchronization state could not be stored.",
            Self::RuntimeUnavailable => {
                "Synchronization is unavailable on this system; no provider request was sent."
            }
            Self::LibraryTooLarge => {
                "The remote folder holds more books than Minima lists; discovery stopped early."
            }
            Self::RangeUnsupported => "The provider does not support partial reads of this file.",
            Self::RevisionChanged => "The remote file changed after it was listed.",
            Self::RemoteFileGone => "The remote file is no longer available.",
            Self::InvalidRemotePath => "The remote path is not valid.",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct SyncError {
    pub code: SyncErrorCode,
    pub message: &'static str,
}

impl SyncError {
    pub fn new(code: SyncErrorCode) -> Self {
        Self {
            code,
            message: code.message(),
        }
    }
}

fn invalid_request() -> SyncError {
    SyncError::new(SyncErrorCode::InvalidRequest)
}

fn invalid_destination() -> SyncError {
    SyncError::new(SyncErrorCode::InvalidDestination)
}

/// Map one provider transport failure to the fixed taxonomy.
///
/// A deadline is [`SyncErrorCode::TimedOut`], a proven connection failure
/// (DNS, refused connection or TLS setup) is [`SyncErrorCode::Offline`], and a
/// redirect, reply-read or request construction failure keeps the generic
/// provider code, so an unknown fault is never guessed to be unreachability
/// (EC-10, EC-23).
fn classify_transport(error: &reqwest::Error) -> SyncError {
    if error.is_timeout() {
        SyncError::new(SyncErrorCode::TimedOut)
    } else if error.is_connect() {
        SyncError::new(SyncErrorCode::Offline)
    } else {
        SyncError::new(SyncErrorCode::ProviderRequestFailed)
    }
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
    pub(crate) status: u16,
    pub(crate) headers: BTreeMap<String, String>,
    pub(crate) body: String,
}

#[derive(Serialize)]
pub struct BinaryResponse {
    pub(crate) status: u16,
    pub(crate) encoded: String,
}

/// Explicit recoverability verification request bound to a foreground ticket.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct VerifyRequest {
    pub(crate) book_id: String,
    pub(crate) revision: i64,
    pub(crate) book_head_id: String,
    pub(crate) run_id: String,
}

impl Outcome {
    fn refused(reason: RefusedReason) -> Self {
        Self::Refused { reason }
    }
}

fn storage_error() -> SyncError {
    SyncError::new(SyncErrorCode::StorageError)
}

fn is_lower_uuid(raw: &str) -> bool {
    raw.len() == 36
        && raw.bytes().enumerate().all(|(index, byte)| {
            if matches!(index, 8 | 13 | 18 | 23) {
                byte == b'-'
            } else {
                byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)
            }
        })
}

/// Canonicalise and validate an approved synchronization destination.
///
/// This is the single destination policy: approval calls it before writing the
/// provider row and request resolution calls it on the stored value before any
/// credential load, so both paths reject hostile input with the same code and
/// produce the same canonical string.
///
/// # Errors
///
/// Returns `InvalidDestination` for an empty, oversized, control-character,
/// whitespace or backslash-bearing value, a malformed URL, a non-HTTPS WebDAV
/// folder, userinfo, query or fragment, traversal, an empty segment, or a
/// Dropbox folder without the leading slash or with a trailing slash.
pub(crate) fn validate_destination(kind: ProviderKind, raw: &str) -> Result<String, SyncError> {
    if raw.is_empty()
        || raw.chars().count() > MAX_DESTINATION
        || raw.chars().any(|c| c.is_control() || c.is_whitespace())
        || raw.contains('\\')
    {
        return Err(invalid_destination());
    }
    match kind {
        ProviderKind::Dropbox => dropbox_destination(raw),
        ProviderKind::Webdav => webdav_destination(raw),
    }
}

fn dropbox_destination(raw: &str) -> Result<String, SyncError> {
    if raw == "/" {
        return Ok("/".to_string());
    }
    if !raw.starts_with('/') || raw.ends_with('/') || raw.contains('?') || raw.contains('#') {
        return Err(invalid_destination());
    }
    if raw[1..]
        .split('/')
        .any(|segment| segment.is_empty() || segment == "." || segment == "..")
    {
        return Err(invalid_destination());
    }
    Ok(raw.to_string())
}

fn webdav_destination(raw: &str) -> Result<String, SyncError> {
    let url = Url::parse(raw).map_err(|_| invalid_destination())?;
    if url.scheme() != "https"
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(invalid_destination());
    }
    // Inspect the raw path: the URL parser resolves literal dot segments and
    // collapses duplicate slashes, so a traversal or an empty segment must be
    // rejected before that normalisation hides it.
    let after_scheme = raw
        .split_once("://")
        .map(|(_, rest)| rest)
        .ok_or_else(invalid_destination)?;
    // The URL parser recovers an empty authority by promoting the first path
    // segment to the host; reject that malformed spelling instead.
    if after_scheme.starts_with('/') {
        return Err(invalid_destination());
    }
    let raw_path = after_scheme
        .find('/')
        .map_or("", |index| &after_scheme[index..]);
    // A run of slashes right after the authority is an artifact of a folder
    // written as `//books`; trim it. Any other empty segment is ambiguous.
    let path = raw_path.trim_start_matches('/');
    let path = path.strip_suffix('/').unwrap_or(path);
    if !path.is_empty() && path.split('/').any(hostile_segment) {
        return Err(invalid_destination());
    }
    let origin = url.origin().ascii_serialization();
    if path.is_empty() {
        Ok(origin)
    } else {
        Ok(format!("{origin}/{path}"))
    }
}

/// Reject a path segment that is empty, a dot segment or a percent-encoded
/// dot segment a WebDAV server could normalise into traversal.
fn hostile_segment(segment: &str) -> bool {
    if segment.is_empty() {
        return true;
    }
    let decoded = segment.to_ascii_lowercase().replace("%2e", ".");
    decoded == "." || decoded == ".."
}

/// Reject a caller-supplied `Authorization` header in any casing.
///
/// This runs before every URL, method and header check, both at the start of
/// request resolution and at the start of the caller validator.
fn reject_caller_authorization(request: &Request) -> Result<(), SyncError> {
    if request
        .headers
        .keys()
        .any(|name| name.eq_ignore_ascii_case("authorization"))
    {
        return Err(SyncError::new(SyncErrorCode::CallerAuthorizationRejected));
    }
    Ok(())
}

fn secure_url(raw: &str) -> Result<Url, SyncError> {
    let url = Url::parse(raw).map_err(|_| invalid_request())?;
    if url.scheme() != "https"
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(invalid_request());
    }
    Ok(url)
}

fn webdav_url(folder: &str, name: &str) -> Result<Url, SyncError> {
    let mut url = secure_url(folder)?;
    let path = format!("{}/{}", url.path().trim_end_matches('/'), name);
    url.set_path(&path);
    Ok(url)
}

fn dropbox_path(folder: &str, name: &str) -> Result<String, SyncError> {
    let folder = folder.trim_end_matches('/');
    if !folder.is_empty()
        && (!folder.starts_with('/')
            || folder[1..]
                .split('/')
                .any(|p| p.is_empty() || p == "." || p == "..")
            || folder.chars().any(|c| c.is_control() || c == '\\'))
    {
        return Err(invalid_request());
    }
    Ok(format!("{folder}/{name}"))
}

pub(crate) fn strong_etag(value: &str) -> bool {
    value.len() >= 2
        && value.starts_with('"')
        && value.ends_with('"')
        && !value[1..value.len() - 1].contains('"')
        && !value.chars().any(char::is_control)
}

pub(crate) fn valid_revision(value: &str) -> bool {
    !value.is_empty() && value.len() <= 128 && value.bytes().all(|b| b.is_ascii_alphanumeric())
}

/// Resolve the object a request may address, from the last path segment.
///
/// `read_only` is true only for a download. The v1 journal name is accepted
/// for that case alone; any write, delete or overwrite of it is refused with
/// `InvalidRequest`, like every other unlisted name.
fn object_name(path: &str, publication: bool, read_only: bool) -> Result<&str, SyncError> {
    if !publication {
        return match path.rsplit('/').next() {
            Some(JOURNAL) => Ok(JOURNAL),
            Some(JOURNAL_V1_READ_ONLY) if read_only => Ok(JOURNAL_V1_READ_ONLY),
            _ => Err(invalid_request()),
        };
    }
    let name = path.rsplit('/').next().ok_or_else(invalid_request)?;
    let id = name
        .strip_prefix("minima-book-v1-")
        .and_then(|s| s.strip_suffix(".epub"))
        .ok_or_else(invalid_request)?;
    if id.len() != 64
        || !id
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(invalid_request());
    }
    Ok(name)
}

fn decode_publication(encoded: &str) -> Result<Vec<u8>, SyncError> {
    if encoded.is_empty() || encoded.len() > MAX_ENCODED_PUBLICATION {
        return Err(invalid_request());
    }
    let bytes = STANDARD.decode(encoded).map_err(|_| invalid_request())?;
    if bytes.is_empty() || bytes.len() > MAX_PUBLICATION_BYTES {
        return Err(invalid_request());
    }
    Ok(bytes)
}

/// The preserved caller-side request policy.
///
/// The rules are unchanged from the caller-scoped transport: HTTPS only, the
/// five accepted headers, the journal/publication object sets and the
/// conditional-write requirements. Only the credential moved out: a caller
/// `Authorization` header is rejected first and the native credential is added
/// after this function returns.
fn validate_for(
    kind: ProviderKind,
    destination: &str,
    request: &Request,
    publication: bool,
) -> Result<(Method, Url, HeaderMap), SyncError> {
    reject_caller_authorization(request)?;
    let limit = if publication {
        MAX_ENCODED_PUBLICATION
    } else {
        MAX_BYTES
    };
    if request.body.as_ref().is_some_and(|s| s.len() > limit) || request.headers.len() > 5 {
        return Err(invalid_request());
    }
    let url = secure_url(&request.url)?;
    let method = Method::from_bytes(request.method.as_bytes()).map_err(|_| invalid_request())?;
    let mut headers = HeaderMap::new();
    for (name, value) in &request.headers {
        let name = HeaderName::from_bytes(name.as_bytes()).map_err(|_| invalid_request())?;
        if !matches!(
            name.as_str(),
            "accept" | "content-type" | "if-match" | "if-none-match" | "dropbox-api-arg"
        ) || headers.contains_key(&name)
            || value.len() > 16384
        {
            return Err(invalid_request());
        }
        let header = HeaderValue::from_str(value).map_err(|_| invalid_request())?;
        headers.insert(name, header);
    }
    let get = |name: &str| headers.get(name).and_then(|v| v.to_str().ok());
    match kind {
        ProviderKind::Webdav => {
            let name = object_name(url.path(), publication, method == Method::GET)?;
            if url != webdav_url(destination, name)? || get("dropbox-api-arg").is_some() {
                return Err(invalid_request());
            }
            if method == Method::GET {
                if request.body.is_some()
                    || get("if-match").is_some()
                    || get("if-none-match").is_some()
                {
                    return Err(invalid_request());
                }
            } else if method == Method::PUT {
                let conditional = match (get("if-match"), get("if-none-match")) {
                    (Some(etag), None) => !publication && strong_etag(etag),
                    (None, Some("*")) => true,
                    _ => false,
                };
                if !conditional
                    || request.body.is_none()
                    || get("content-type")
                        != Some(if publication {
                            "application/epub+zip"
                        } else {
                            "application/json;charset=utf-8"
                        })
                {
                    return Err(invalid_request());
                }
            } else {
                return Err(invalid_request());
            }
        }
        ProviderKind::Dropbox => {
            if method != Method::POST || get("if-match").is_some() || get("if-none-match").is_some()
            {
                return Err(invalid_request());
            }
            let arg: serde_json::Value =
                serde_json::from_str(get("dropbox-api-arg").ok_or_else(invalid_request)?)
                    .map_err(|_| invalid_request())?;
            let supplied_path = arg
                .get("path")
                .and_then(|v| v.as_str())
                .ok_or_else(invalid_request)?;
            let download = url.as_str() == format!("{DROPBOX_HOST}download");
            let path = dropbox_path(
                destination,
                object_name(supplied_path, publication, download)?,
            )?;
            if arg.get("path").and_then(|v| v.as_str()) != Some(path.as_str()) {
                return Err(invalid_request());
            }
            let fields = arg.as_object().ok_or_else(invalid_request)?;
            if download {
                if fields.len() != 1 || request.body.is_some() {
                    return Err(invalid_request());
                }
            } else if url.as_str() == format!("{DROPBOX_HOST}upload") {
                let mode = arg.get("mode").ok_or_else(invalid_request)?;
                let valid_mode = mode.as_str() == Some("add")
                    || (!publication
                        && mode.as_object().is_some_and(|o| o.len() == 2)
                        && mode.get(".tag").and_then(|v| v.as_str()) == Some("update")
                        && mode
                            .get("update")
                            .and_then(|v| v.as_str())
                            .is_some_and(valid_revision));
                if fields.len() != 4
                    || !valid_mode
                    || arg.get("autorename").and_then(|v| v.as_bool()) != Some(false)
                    || arg.get("strict_conflict").and_then(|v| v.as_bool()) != Some(true)
                    || request.body.is_none()
                    || get("content-type") != Some("application/octet-stream")
                {
                    return Err(invalid_request());
                }
            } else {
                return Err(invalid_request());
            }
        }
    }
    Ok((method, url, headers))
}

/// Synthesise the single native `Authorization` header for a credential.
///
/// The scheme is fixed by the provider kind: `Bearer` for Dropbox and a WebDAV
/// bearer token, `Basic` for a WebDAV Basic credential. A credential whose
/// shape does not belong to the kind is `InvalidCredential` without echoing the
/// value. The header is marked sensitive so it never appears in a log.
///
/// This is the only scheme mapping in the crate: the verification probe and the
/// WebDAV request gate consume it, so those paths cannot drift.
///
/// The Dropbox value passed here is a short-lived access token supplied by the
/// token layer: the request gate resolves the stored refresh token through
/// [`AccessTokenCache`] and uses [`bearer_header`] directly, so the refresh
/// token is never injected as a bearer value.
pub(crate) fn authorization_header(
    kind: ProviderKind,
    credential: &SecretCredential,
) -> Result<HeaderValue, SyncError> {
    match (kind, credential) {
        (ProviderKind::Dropbox, SecretCredential::DropboxRefreshToken(token))
            if !token.is_empty() =>
        {
            bearer_header(token)
        }
        (ProviderKind::Webdav, SecretCredential::WebdavBearer(token)) if !token.is_empty() => {
            bearer_header(token)
        }
        (ProviderKind::Webdav, SecretCredential::WebdavBasic { username, password })
            if !username.is_empty() && !username.contains(':') =>
        {
            let value = format!(
                "Basic {}",
                STANDARD.encode(format!("{username}:{password}"))
            );
            let mut header = HeaderValue::from_str(&value)
                .map_err(|_| SyncError::new(SyncErrorCode::InvalidCredential))?;
            header.set_sensitive(true);
            Ok(header)
        }
        _ => Err(SyncError::new(SyncErrorCode::InvalidCredential)),
    }
}

/// Synthesise the single sensitive `Bearer` header for a resolved token.
///
/// An empty value is `InvalidCredential` without echoing it.
fn bearer_header(token: &str) -> Result<HeaderValue, SyncError> {
    if token.is_empty() {
        return Err(SyncError::new(SyncErrorCode::InvalidCredential));
    }
    let mut header = HeaderValue::from_str(&format!("Bearer {token}"))
        .map_err(|_| SyncError::new(SyncErrorCode::InvalidCredential))?;
    header.set_sensitive(true);
    Ok(header)
}

/// Operations the native verification path may perform.
///
/// The enum is crate-private and is never deserialized from IPC, so a WebView
/// cannot introduce an operation. `DropboxProbeUpdate` carries the revision a
/// conditional `files/upload` must still match; it exists only so the probe
/// can prove that a superseded revision is rejected, and it is valid only for
/// the isolated probe object.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum NativeOperation<'a> {
    ProbePut,
    ProbeGet,
    /// A ranged read of the first bytes of the probe object (DAV-005).
    ProbeGetRange,
    ProbeDelete,
    DropboxProbeUpload,
    DropboxProbeDownload,
    DropboxProbeDelete,
    DropboxProbeUpdate {
        rev: &'a str,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Precondition<'a> {
    None,
    CreateOnly,
    Match(&'a str),
}

/// A request produced only by [`native_propfind`] or [`native_probe`].
///
/// The fields are crate-visible so the verification module can inspect and
/// send it; no IPC command accepts this type.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct NativeRequest {
    pub(crate) method: String,
    pub(crate) url: String,
    pub(crate) headers: BTreeMap<String, String>,
    pub(crate) body: Option<String>,
}

/// Build the native `PROPFIND` `Depth: 0` folder check.
///
/// # Errors
///
/// Returns `InvalidDestination` when the folder is not a canonical HTTPS
/// WebDAV destination.
pub(crate) fn native_propfind(destination: &str) -> Result<NativeRequest, SyncError> {
    let destination = validate_destination(ProviderKind::Webdav, destination)?;
    let mut headers = BTreeMap::new();
    headers.insert("depth".to_string(), "0".to_string());
    Ok(NativeRequest {
        method: "PROPFIND".to_string(),
        url: destination,
        headers,
        body: None,
    })
}

fn probe_object(name: &str) -> bool {
    name.strip_prefix(PROBE_PREFIX).is_some_and(|hex| {
        hex.len() == 32
            && hex
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    })
}

/// Build a native probe request for an isolated `minima-probe-<32 hex>` object.
///
/// # Errors
///
/// Returns `InvalidDestination` for a non-canonical folder and `InvalidRequest`
/// for an operation the kind does not permit, a non-probe object name, a wrong
/// method/body/precondition combination, an empty or malformed revision on
/// [`NativeOperation::DropboxProbeUpdate`] or a body over [`MAX_PROBE_BODY`].
pub(crate) fn native_probe(
    kind: ProviderKind,
    destination: &str,
    operation: NativeOperation<'_>,
    object: &str,
    body: Option<&str>,
    precondition: Precondition<'_>,
) -> Result<NativeRequest, SyncError> {
    let destination = validate_destination(kind, destination)?;
    if !probe_object(object) {
        return Err(invalid_request());
    }
    if body.is_some_and(|value| value.len() > MAX_PROBE_BODY) {
        return Err(invalid_request());
    }
    match (kind, operation) {
        (
            ProviderKind::Webdav,
            NativeOperation::ProbeGet
            | NativeOperation::ProbeGetRange
            | NativeOperation::ProbeDelete,
        ) => {
            if body.is_some() || precondition != Precondition::None {
                return Err(invalid_request());
            }
            let url = webdav_url(&destination, object)?;
            let method = if operation == NativeOperation::ProbeDelete {
                "DELETE"
            } else {
                "GET"
            };
            let mut headers = BTreeMap::new();
            if operation == NativeOperation::ProbeGetRange {
                headers.insert("range".to_string(), format!("bytes=0-{PROBE_RANGE_LAST}"));
            }
            Ok(NativeRequest {
                method: method.to_string(),
                url: url.to_string(),
                headers,
                body: None,
            })
        }
        (ProviderKind::Webdav, NativeOperation::ProbePut) => {
            let body = body.ok_or_else(invalid_request)?;
            let mut headers = BTreeMap::new();
            headers.insert(
                "content-type".to_string(),
                "application/octet-stream".to_string(),
            );
            match precondition {
                Precondition::CreateOnly => {
                    headers.insert("if-none-match".to_string(), "*".to_string());
                }
                Precondition::Match(etag) if strong_etag(etag) => {
                    headers.insert("if-match".to_string(), etag.to_string());
                }
                _ => return Err(invalid_request()),
            }
            let url = webdav_url(&destination, object)?;
            Ok(NativeRequest {
                method: "PUT".to_string(),
                url: url.to_string(),
                headers,
                body: Some(body.to_string()),
            })
        }
        (ProviderKind::Dropbox, NativeOperation::DropboxProbeUpload) => {
            let body = body.ok_or_else(invalid_request)?;
            if precondition != Precondition::None {
                return Err(invalid_request());
            }
            let arg = serde_json::json!({
                "path": format!("{}/{}", destination.trim_end_matches('/'), object),
                "mode": "add",
                "autorename": false,
                "strict_conflict": true,
            });
            let mut headers = BTreeMap::new();
            headers.insert(
                "content-type".to_string(),
                "application/octet-stream".to_string(),
            );
            headers.insert("dropbox-api-arg".to_string(), arg.to_string());
            Ok(NativeRequest {
                method: "POST".to_string(),
                url: format!("{DROPBOX_HOST}upload"),
                headers,
                body: Some(body.to_string()),
            })
        }
        (ProviderKind::Dropbox, NativeOperation::DropboxProbeUpdate { rev }) => {
            let body = body.ok_or_else(invalid_request)?;
            if !valid_revision(rev) || precondition != Precondition::None {
                return Err(invalid_request());
            }
            // `update` plus `strict_conflict` makes the write strictly
            // conditional: a superseded revision must be refused with a
            // conflict instead of being written or silently accepted.
            let arg = serde_json::json!({
                "path": format!("{}/{}", destination.trim_end_matches('/'), object),
                "mode": { ".tag": "update", "update": rev },
                "autorename": false,
                "strict_conflict": true,
            });
            let mut headers = BTreeMap::new();
            headers.insert(
                "content-type".to_string(),
                "application/octet-stream".to_string(),
            );
            headers.insert("dropbox-api-arg".to_string(), arg.to_string());
            Ok(NativeRequest {
                method: "POST".to_string(),
                url: format!("{DROPBOX_HOST}upload"),
                headers,
                body: Some(body.to_string()),
            })
        }
        (
            ProviderKind::Dropbox,
            NativeOperation::DropboxProbeDownload | NativeOperation::DropboxProbeDelete,
        ) => {
            if body.is_some() || precondition != Precondition::None {
                return Err(invalid_request());
            }
            let arg = serde_json::json!({
                "path": format!("{}/{}", destination.trim_end_matches('/'), object)
            });
            let mut headers = BTreeMap::new();
            headers.insert("dropbox-api-arg".to_string(), arg.to_string());
            let url = if operation == NativeOperation::DropboxProbeDownload {
                format!("{DROPBOX_HOST}download")
            } else {
                DROPBOX_API_DELETE.to_string()
            };
            Ok(NativeRequest {
                method: "POST".to_string(),
                url,
                headers,
                body: None,
            })
        }
        _ => Err(invalid_request()),
    }
}

/// One bounded native reply. `over_limit` means the body exceeded the per-call
/// limit: it was not read, and `body` is empty.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct NativeReply {
    pub(crate) status: u16,
    pub(crate) body: Vec<u8>,
    pub(crate) over_limit: bool,
}

/// What a native read expects of the reply head, decided before any body byte
/// is read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ReadMode<'a> {
    /// A ranged read: only a `206` whose `Content-Range` is exactly this value
    /// has its body read.
    Range { content_range: &'a str },
    /// A whole-file read: only a `200` has its body read.
    Whole,
}

/// What became of the body of a native read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum ReadBody {
    /// The expected reply, read within the limit.
    Read(Vec<u8>),
    /// The head was not the expected one: no body byte was read and the
    /// connection was dropped.
    Skipped,
    /// The body was larger than the limit; the rest of it was not read.
    OverLimit,
    /// The head was not the expected one but was a `409`, whose small error body
    /// (at most 4 KiB) tells what conflicted. Only a Dropbox read needs it.
    Detail(Vec<u8>),
}

/// One bounded native read reply.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ReadReply {
    pub(crate) status: u16,
    /// The `Content-Range` header as sent, if any (at most 128 bytes).
    pub(crate) content_range: Option<String>,
    /// The `ETag` header as sent, if any (at most 256 bytes). A WebDAV read is
    /// pinned to its listed revision by it, because a server that ignores
    /// `If-Match` would serve a replacement without a 412.
    pub(crate) etag: Option<String>,
    pub(crate) body: ReadBody,
}

/// The `(first, last, total)` of a `Content-Range` value of the form
/// `bytes <first>-<last>/<total>`: the unit is matched case-insensitively and
/// surrounding whitespace is tolerated (RFC 9110 makes the unit case-insensitive),
/// but the numbers are plain decimal digits.
pub(crate) fn parse_content_range(value: &str) -> Option<(u64, u64, u64)> {
    let (unit, span) = value.trim().split_once(' ')?;
    if !unit.eq_ignore_ascii_case("bytes") {
        return None;
    }
    let (first, rest) = span.split_once('-')?;
    let (last, total) = rest.split_once('/')?;
    let number = |text: &str| -> Option<u64> {
        if (1..=15).contains(&text.len()) && text.bytes().all(|b| b.is_ascii_digit()) {
            text.parse().ok()
        } else {
            None
        }
    };
    Some((number(first)?, number(last)?, number(total)?))
}

/// Whether the reply's `Content-Range` names exactly the bytes of `expected`
/// (itself a canonical `bytes <first>-<last>/<total>`), numbers and all.
pub(crate) fn content_range_matches(actual: Option<&str>, expected: &str) -> bool {
    match (
        actual.and_then(parse_content_range),
        parse_content_range(expected),
    ) {
        (Some(actual), Some(expected)) => actual == expected,
        _ => false,
    }
}

/// How long a read may take in all: a minute for a range, and for a whole file a
/// minute plus a second per MiB of the limit, never more than ten minutes. A hung
/// server is ended sooner by the idle timeout of the read client.
fn read_deadline(mode: ReadMode<'_>, limit: usize) -> Duration {
    match mode {
        ReadMode::Range { .. } => READ_BASE_DEADLINE,
        ReadMode::Whole => {
            let mebibytes = u64::try_from(limit / (1024 * 1024)).unwrap_or(u64::MAX);
            READ_BASE_DEADLINE
                .saturating_add(Duration::from_secs(mebibytes))
                .min(READ_MAX_DEADLINE)
        }
    }
}

/// What a native request is allowed to be, decided once by [`native_parts`].
#[derive(Clone, Copy, PartialEq, Eq)]
enum NativeClass {
    Listing,
    Read,
}

/// Confine a [`NativeRequest`] to what remote discovery lists and what a
/// discovered file's read needs, and nothing else.
///
/// Enforced here, and only this:
///
/// - **Dropbox listing**: a `POST` to `files/list_folder` whose JSON body names exactly the
///   approved folder as its `path` (`""` for the root) and only listing options, or
///   to `files/list_folder/continue` whose body is exactly one non-empty `cursor`.
/// - **Dropbox read**: a body-less `POST` to `files/download` whose `dropbox-api-arg`
///   header is exactly `{"path":"rev:<valid revision>"}`: a file is addressed by the
///   revision that was listed, never by a caller-chosen path.
/// - **WebDAV listing**: a `PROPFIND` (exact upper-case method) on the origin of the
///   approved folder, at or below its path, where no segment as written is a dot
///   segment or hides a slash or backslash behind percent-encoding.
/// - **WebDAV read**: a body-less `GET` of such a URL whose last segment ends in
///   `.epub` (any case).
/// - Headers: lower-case `content-type` and `accept`; on a `PROPFIND` a `depth` of 0
///   or 1; on a read only, `range` (`bytes=<first>-<last>` spanning at most
///   [`MAX_RANGE_READ`]), plus `if-match` with a strong ETag (WebDAV) or
///   `dropbox-api-arg` (Dropbox). Each at most 256 bytes. So no other conditional
///   header and no caller-chosen `authorization`.
/// - No body over [`MAX_NATIVE_BODY`].
///
/// `destination` is the canonical stored one.
fn native_parts(
    kind: ProviderKind,
    destination: &str,
    request: &NativeRequest,
) -> Result<(Method, Url, HeaderMap), SyncError> {
    let method = Method::from_bytes(request.method.as_bytes()).map_err(|_| invalid_request())?;
    let url = secure_url(&request.url)?;
    if request.body.as_ref().map_or(0, String::len) > MAX_NATIVE_BODY {
        return Err(invalid_request());
    }
    let class = match kind {
        ProviderKind::Dropbox if method == Method::POST => {
            if dropbox_listing_body_matches(url.as_str(), destination, request.body.as_deref()) {
                Some(NativeClass::Listing)
            } else if url.as_str() == DROPBOX_DOWNLOAD
                && request.body.is_none()
                && request
                    .headers
                    .get("dropbox-api-arg")
                    .is_some_and(|arg| dropbox_download_arg_matches(arg))
            {
                Some(NativeClass::Read)
            } else {
                None
            }
        }
        ProviderKind::Dropbox => None,
        ProviderKind::Webdav => {
            let folder = secure_url(destination)?;
            if request.method == "PROPFIND"
                && webdav_listing_url_matches(&request.url, &url, &folder)
            {
                Some(NativeClass::Listing)
            } else if request.method == "GET"
                && request.body.is_none()
                && url.path().to_ascii_lowercase().ends_with(".epub")
                && webdav_listing_url_matches(&request.url, &url, &folder)
            {
                Some(NativeClass::Read)
            } else {
                None
            }
        }
    }
    .ok_or_else(invalid_request)?;
    let mut headers = HeaderMap::new();
    for (name, value) in &request.headers {
        let read = class == NativeClass::Read;
        let allowed = match name.as_str() {
            "content-type" => !read,
            "accept" => true,
            "depth" => request.method == "PROPFIND" && matches!(value.as_str(), "0" | "1"),
            "range" => read && range_header_matches(value),
            "if-match" => read && kind == ProviderKind::Webdav && strong_etag(value),
            "dropbox-api-arg" => read && kind == ProviderKind::Dropbox,
            _ => false,
        };
        if !allowed || value.len() > 256 {
            return Err(invalid_request());
        }
        let header = HeaderValue::from_str(value).map_err(|_| invalid_request())?;
        headers.insert(
            HeaderName::from_bytes(name.as_bytes()).map_err(|_| invalid_request())?,
            header,
        );
    }
    Ok((method, url, headers))
}

/// Whether the native policy admits `request` for `kind` in `destination`; lets the
/// read builders' tests prove that what they build is what the transport allows.
#[cfg(test)]
pub(crate) fn request_in_native_policy(
    kind: ProviderKind,
    destination: &str,
    request: &NativeRequest,
) -> bool {
    native_parts(kind, destination, request).is_ok()
}

/// Whether `value` is `bytes=<first>-<last>` (decimal digits only, `first <= last`)
/// spanning at most [`MAX_RANGE_READ`] bytes.
fn range_header_matches(value: &str) -> bool {
    let Some((first, last)) = value
        .strip_prefix("bytes=")
        .and_then(|span| span.split_once('-'))
    else {
        return false;
    };
    let number = |text: &str| -> Option<u64> {
        if (1..=15).contains(&text.len()) && text.bytes().all(|b| b.is_ascii_digit()) {
            text.parse().ok()
        } else {
            None
        }
    };
    match (number(first), number(last)) {
        (Some(first), Some(last)) => {
            first <= last && last - first < u64::try_from(MAX_RANGE_READ).unwrap_or(u64::MAX)
        }
        _ => false,
    }
}

/// Whether a `dropbox-api-arg` header is exactly `{"path":"rev:<revision>"}`.
fn dropbox_download_arg_matches(arg: &str) -> bool {
    let Ok(Value::Object(fields)) = serde_json::from_str::<Value>(arg) else {
        return false;
    };
    fields.len() == 1
        && fields
            .get("path")
            .and_then(Value::as_str)
            .and_then(|path| path.strip_prefix("rev:"))
            .is_some_and(valid_revision)
}

/// Whether `body` is a listing request for exactly the approved Dropbox folder (or
/// a bare continuation) at `url`.
fn dropbox_listing_body_matches(url: &str, destination: &str, body: Option<&str>) -> bool {
    let Some(Ok(Value::Object(fields))) = body.map(serde_json::from_str::<Value>) else {
        return false;
    };
    match url {
        DROPBOX_LIST_FOLDER => {
            let folder = if destination == "/" { "" } else { destination };
            fields.get("path").and_then(Value::as_str) == Some(folder)
                && fields.keys().all(|name| {
                    matches!(
                        name.as_str(),
                        "path"
                            | "recursive"
                            | "include_deleted"
                            | "include_non_downloadable_files"
                            | "limit"
                    )
                })
        }
        DROPBOX_LIST_FOLDER_CONTINUE => {
            fields.len() == 1
                && fields
                    .get("cursor")
                    .and_then(Value::as_str)
                    .is_some_and(|cursor| !cursor.is_empty() && cursor.len() <= 8192)
        }
        _ => false,
    }
}

/// Whether a parsed WebDAV `url` is on the folder's origin at or below its path
/// and its path, as written in `raw`, is plain: the URL parser resolves dot
/// segments and decodes some escapes before any prefix check could see them.
fn webdav_listing_url_matches(raw: &str, url: &Url, folder: &Url) -> bool {
    let after_scheme = raw.split_once("://").map_or(raw, |(_, rest)| rest);
    let written = after_scheme
        .find('/')
        .map_or("", |index| &after_scheme[index..]);
    let plain = written.split('/').all(|segment| {
        let lower = segment.to_ascii_lowercase();
        !lower.contains("%2f")
            && !lower.contains("%5c")
            && !lower.contains('\\')
            && !matches!(
                lower.as_str(),
                "." | ".." | "%2e" | ".%2e" | "%2e." | "%2e%2e"
            )
    });
    let base = folder.path().trim_end_matches('/');
    let below = url
        .path()
        .strip_prefix(base)
        .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'));
    plain && below && url.origin() == folder.origin()
}

#[derive(Debug)]
pub(crate) struct PreparedRequest {
    method: Method,
    url: Url,
    headers: HeaderMap,
    body: Option<Vec<u8>>,
}

#[derive(Clone)]
pub(crate) struct SyncSessionCounter {
    value: Arc<AtomicU64>,
}

impl SyncSessionCounter {
    /// Create a counter holding `initial`, clamped into `1..=2^53-1` so the
    /// value always round-trips through a JavaScript number.
    pub fn new(initial: u64) -> Self {
        Self {
            value: Arc::new(AtomicU64::new(normalize_generation(initial))),
        }
    }

    /// The generation a request must carry to pass the session gate.
    pub fn current(&self) -> u64 {
        self.value.load(Ordering::Relaxed)
    }

    /// Advance to the next generation and return it, wrapping to `1` at the
    /// JavaScript-safe ceiling.
    pub fn advance(&self) -> u64 {
        let mut current = self.current();
        loop {
            let next = if current >= MAX_SESSION {
                1
            } else {
                current + 1
            };
            match self.value.compare_exchange_weak(
                current,
                next,
                Ordering::Relaxed,
                Ordering::Relaxed,
            ) {
                Ok(_) => return next,
                Err(observed) => current = observed,
            }
        }
    }
}

fn normalize_generation(value: u64) -> u64 {
    if (1..=MAX_SESSION).contains(&value) {
        value
    } else {
        1
    }
}

pub(crate) struct SyncRequestState<S = NativeTokenSender> {
    provider: Mutex<SyncProviderStore>,
    secrets: Arc<SecretStore>,
    session: SyncSessionCounter,
    tokens: Arc<AccessTokenCache>,
    sender: Arc<S>,
    client: SyncHttp,
}

impl<S> SyncRequestState<S>
where
    S: TokenSender + Send + Sync + 'static,
{
    /// Build the managed request state from explicit dependencies.
    ///
    /// `tokens` is the access-token cache shared with the provider lifecycle,
    /// so a connect or reauthorize seeds it and a disconnect or reauthorize
    /// clears it for this path too. `sender` is the bounded token transport
    /// used only when the cache is empty or expired.
    ///
    /// # Errors
    ///
    /// Returns the `reqwest` client construction error when the TLS backend
    /// cannot be initialised. No provider, credential or network I/O happens
    /// here.
    pub(crate) fn new(
        store: SyncProviderStore,
        secrets: Arc<SecretStore>,
        session: SyncSessionCounter,
        tokens: Arc<AccessTokenCache>,
        sender: Arc<S>,
    ) -> Result<Self, reqwest::Error> {
        Ok(Self {
            provider: Mutex::new(store),
            secrets,
            session,
            tokens,
            sender,
            client: SyncHttp::new()?,
        })
    }

    /// Read the provider row under a short lock and enforce the state gate.
    ///
    /// The guard is released before returning; no caller holds it across an
    /// `await`, credential load or network call.
    fn approved_row(&self, kind: ProviderKind) -> Result<SyncProviderRow, SyncError> {
        let rows = {
            let guard = self
                .provider
                .lock()
                .map_err(|_| SyncError::new(SyncErrorCode::StorageError))?;
            guard
                .snapshot()
                .map_err(|_| SyncError::new(SyncErrorCode::StorageError))?
        };
        let row = rows
            .into_iter()
            .find(|row| row.kind == kind)
            .ok_or_else(|| SyncError::new(SyncErrorCode::Unapproved))?;
        match row.verification {
            Verification::Unverified => return Err(SyncError::new(SyncErrorCode::Unverified)),
            Verification::Failed => return Err(SyncError::new(SyncErrorCode::VerificationFailed)),
            Verification::Verified => {}
        }
        if !row.active {
            return Err(SyncError::new(SyncErrorCode::Inactive));
        }
        Ok(row)
    }

    /// Load the credential recorded on the current native grant.
    ///
    /// The address comes from the approved row's `grant_id`, never from a
    /// provider-wide key. A row without a grant (an un-reapproved M2 row) or a
    /// corrupted id fails closed as `CredentialAbsent`; it can never read a
    /// legacy entry or another attempt's credential.
    ///
    /// # Errors
    ///
    /// Maps the credential port outcome to its typed code: `absent` to
    /// `CredentialAbsent`, `unavailable`/`denied`/backend failure to their
    /// secure-storage codes, and a malformed stored envelope to
    /// `ReauthorizationRequired`. A panic inside the blocking task is
    /// `SecureStorageError`. No outcome echoes a credential.
    async fn load_credential(&self, row: &SyncProviderRow) -> Result<SecretCredential, SyncError> {
        let address = row
            .grant_id
            .as_deref()
            .and_then(|id| CredentialAddress::new(row.kind.into(), id))
            .ok_or_else(|| SyncError::new(SyncErrorCode::CredentialAbsent))?;
        let secrets = Arc::clone(&self.secrets);
        let outcome = tauri::async_runtime::spawn_blocking(move || secrets.load(&address))
            .await
            .map_err(|_| SyncError::new(SyncErrorCode::SecureStorageError))?;
        match outcome {
            SecretOutcome::Loaded(credential) => Ok(credential),
            SecretOutcome::Absent => Err(SyncError::new(SyncErrorCode::CredentialAbsent)),
            SecretOutcome::Unavailable => {
                Err(SyncError::new(SyncErrorCode::SecureStorageUnavailable))
            }
            SecretOutcome::Denied => Err(SyncError::new(SyncErrorCode::SecureStorageDenied)),
            SecretOutcome::BackendFailure => Err(SyncError::new(SyncErrorCode::SecureStorageError)),
            SecretOutcome::Malformed => Err(SyncError::new(SyncErrorCode::ReauthorizationRequired)),
            // `store` and `delete` outcomes cannot come from `load`; fail closed.
            SecretOutcome::Stored | SecretOutcome::Deleted => {
                Err(SyncError::new(SyncErrorCode::ReauthorizationRequired))
            }
        }
    }

    /// Resolve the short-lived Dropbox access token for `refresh_token`.
    ///
    /// The cache shared with the provider lifecycle is consulted by the exact
    /// native grant id; only a miss or an expired entry for that grant runs one
    /// refresh grant through the bounded token sender. A refresh that returns
    /// after that grant was replaced can neither seed nor clear the new grant's
    /// entry because every cache operation is keyed by the actual grant. No
    /// guard is held across the `await`. A rejected grant means the stored
    /// refresh token was revoked (EC-20); every other bounded failure is a
    /// provider-request failure. Neither carries a token.
    ///
    /// # Errors
    ///
    /// `ReauthorizationRequired` for a 400/401/403 refresh and
    /// `ProviderRequestFailed` for a redirect, transport, oversized or
    /// malformed reply.
    async fn access_token(
        &self,
        grant: &str,
        app_key: &str,
        refresh_token: &str,
    ) -> Result<String, SyncError> {
        self.tokens
            .access_token(grant, self.sender.as_ref(), app_key, refresh_token)
            .await
            .map_err(|error| {
                let code = match error {
                    ExchangeError::ReauthorizationRequired => {
                        SyncErrorCode::ReauthorizationRequired
                    }
                    _ => SyncErrorCode::ProviderRequestFailed,
                };
                SyncError::new(code)
            })
    }

    /// The gates every provider request passes first, in the normative order:
    /// session generation, provider row state, destination policy and exact
    /// match, then publication disclosure. No credential is touched. Returns the
    /// approved row and its canonical destination.
    ///
    /// # Errors
    ///
    /// `StaleSession`, the provider state code, `InvalidDestination`,
    /// `DestinationMismatch` or `Unapproved`, in that order.
    fn gate(
        &self,
        kind: ProviderKind,
        session: u64,
        destination: &str,
    ) -> Result<(SyncProviderRow, String), SyncError> {
        if session != self.session.current() {
            return Err(SyncError::new(SyncErrorCode::StaleSession));
        }
        let row = self.approved_row(kind)?;
        let stored = validate_destination(kind, &row.destination)?;
        if destination != stored {
            return Err(SyncError::new(SyncErrorCode::DestinationMismatch));
        }
        // Publication approval is native durable state, not a frontend claim. A
        // row from the pre-disclosure setup flow, or one whose consent columns
        // no longer form the exact current disclosure, may not address a
        // provider object - even when a caller invokes the transport command
        // directly instead of going through an admitted foreground run.
        if stored_consent(&row).is_none() {
            return Err(SyncError::new(SyncErrorCode::Unapproved));
        }
        Ok((row, stored))
    }

    /// Load the credential and build the single synthesised `Authorization`
    /// header, re-checking the session generation after the load and again after
    /// the Dropbox access token is resolved. No guard is held across an `await`.
    ///
    /// # Errors
    ///
    /// The credential-load code, `StaleSession`, `CredentialAbsent`, the
    /// token-resolution code or `InvalidCredential`.
    async fn authorization_for(
        &self,
        kind: ProviderKind,
        row: &SyncProviderRow,
        session: u64,
    ) -> Result<HeaderValue, SyncError> {
        let credential = self.load_credential(row).await?;
        if session != self.session.current() {
            return Err(SyncError::new(SyncErrorCode::StaleSession));
        }
        let grant = row
            .grant_id
            .clone()
            .ok_or_else(|| SyncError::new(SyncErrorCode::CredentialAbsent))?;
        let authorization = match (kind, &credential) {
            (ProviderKind::Dropbox, SecretCredential::DropboxRefreshToken(refresh_token))
                if !refresh_token.is_empty() =>
            {
                // The schema guarantees an app key for a Dropbox row; fail
                // closed rather than refresh an unaddressable grant.
                let app_key = row
                    .app_key
                    .as_deref()
                    .ok_or_else(|| SyncError::new(SyncErrorCode::ReauthorizationRequired))?;
                let access_token = self.access_token(&grant, app_key, refresh_token).await;
                // A reauthorization or disconnect during the refresh must not
                // inject a token minted for the previous grant, whether or not
                // the refresh itself succeeded.
                if session != self.session.current() {
                    return Err(SyncError::new(SyncErrorCode::StaleSession));
                }
                bearer_header(&access_token?)?
            }
            _ => authorization_header(kind, &credential)?,
        };
        Ok(authorization)
    }

    /// Resolve one provider-scoped request up to the point of sending.
    ///
    /// The order is normative (spec §5.1): caller authorization, session
    /// generation, provider row state, destination policy and exact match,
    /// publication disclosure, request policy with no credential present,
    /// credential load, generation re-check, Dropbox access-token resolution,
    /// generation re-check again, then exactly one synthesised header. No guard
    /// is held across an `await`, and policy failure performs zero credential
    /// loads and zero token exchanges.
    ///
    /// # Errors
    ///
    /// Returns the first failing gate in that order: `CallerAuthorizationRejected`,
    /// `StaleSession`, the provider state code, `InvalidDestination`,
    /// `DestinationMismatch`, `Unapproved` for a missing or non-current
    /// disclosure, `InvalidRequest`, the credential-load code, `StaleSession`
    /// again after the load or after token resolution, the token-resolution code
    /// (`ReauthorizationRequired` or `ProviderRequestFailed`), or
    /// `InvalidCredential` when the stored shape does not belong to the kind.
    async fn prepare(
        &self,
        kind: ProviderKind,
        session: u64,
        destination: &str,
        request: &Request,
        publication: bool,
    ) -> Result<PreparedRequest, SyncError> {
        reject_caller_authorization(request)?;
        let (row, stored) = self.gate(kind, session, destination)?;
        let (method, url, headers) = validate_for(kind, &stored, request, publication)?;
        let body = match (request.body.as_ref(), publication) {
            (Some(encoded), true) => Some(decode_publication(encoded)?),
            (Some(raw), false) => Some(raw.clone().into_bytes()),
            (None, _) => None,
        };
        let authorization = self.authorization_for(kind, &row, session).await?;
        let mut headers = headers;
        headers.insert(AUTHORIZATION, authorization);
        Ok(PreparedRequest {
            method,
            url,
            headers,
            body,
        })
    }

    /// Resolve and send one text provider request.
    ///
    /// # Errors
    ///
    /// Returns every `prepare` code plus `StaleSession` when the generation was
    /// invalidated while the transport was awaited, `ReauthorizationRequired`
    /// for a 401/403 reply and `ProviderRequestFailed` for transport, TLS,
    /// timeout, oversized-reply or invalid-UTF-8 failures.
    pub(crate) async fn provider_request(
        &self,
        kind: ProviderKind,
        session: u64,
        destination: &str,
        request: &Request,
    ) -> Result<Response, SyncError> {
        let prepared = self
            .prepare(kind, session, destination, request, false)
            .await?;
        let result = self.client.send_text(prepared).await;
        // The request may already have committed remotely. A disconnect,
        // reauthorize or switch during the transport await makes the reply and
        // its fixed error/status unusable; the caller reconciles with a later
        // read instead of reporting a stale outcome (FR-13, EC-17/18).
        self.ensure_current(session)?;
        result
    }

    /// Resolve and send one bounded Base64 provider request.
    ///
    /// # Errors
    ///
    /// Same set as [`Self::provider_request`], including `StaleSession` after
    /// the transport await; the reply is bounded to the publication limit only
    /// for a 200 download and to the provider-reply limit otherwise.
    pub(crate) async fn provider_binary(
        &self,
        kind: ProviderKind,
        session: u64,
        destination: &str,
        request: &Request,
    ) -> Result<BinaryResponse, SyncError> {
        let prepared = self
            .prepare(kind, session, destination, request, true)
            .await?;
        let result = self.client.send_binary(prepared).await;
        self.ensure_current(session)?;
        result
    }

    /// Resolve a request built by a native builder (remote discovery) up to the
    /// point of sending.
    ///
    /// The gate order is the one of [`Self::prepare`]: session generation,
    /// provider row state, destination policy and exact match, disclosure, then
    /// request policy with no credential present, one credential load, the
    /// generation re-checks and one synthesised header. The request is a
    /// crate-private [`NativeRequest`], never an IPC value, and
    /// [`native_parts`] confines it to the approved folder, so this entry does
    /// not widen what [`Self::prepare`] accepts from the WebView.
    ///
    /// # Errors
    ///
    /// The same codes as [`Self::prepare`]; `InvalidRequest` for a request outside
    /// the native policy.
    async fn prepare_native(
        &self,
        kind: ProviderKind,
        session: u64,
        destination: &str,
        request: &NativeRequest,
    ) -> Result<PreparedRequest, SyncError> {
        let (row, stored) = self.gate(kind, session, destination)?;
        let (method, url, mut headers) = native_parts(kind, &stored, request)?;
        let authorization = self.authorization_for(kind, &row, session).await?;
        headers.insert(AUTHORIZATION, authorization);
        Ok(PreparedRequest {
            method,
            url,
            headers,
            body: request.body.clone().map(String::into_bytes),
        })
    }

    /// Resolve and send one native listing request, reading at most `limit`
    /// reply bytes.
    ///
    /// # Errors
    ///
    /// Every [`Self::prepare_native`] code, `StaleSession` when the generation
    /// was invalidated while the transport was awaited (checked before the reply
    /// is looked at), `ReauthorizationRequired` for a 401 reply and the transport
    /// codes. A 403 is returned as a reply: it means "this object is forbidden" for
    /// one WebDAV collection and "reauthorize" for the folder itself, which only the
    /// caller can tell. A reply over `limit` is not an error: it is
    /// `NativeReply::over_limit`.
    pub(crate) async fn native_send(
        &self,
        kind: ProviderKind,
        session: u64,
        destination: &str,
        request: &NativeRequest,
        limit: usize,
    ) -> Result<NativeReply, SyncError> {
        let prepared = self
            .prepare_native(kind, session, destination, request)
            .await?;
        let result = self.client.send_bounded(prepared, limit).await;
        self.ensure_current(session)?;
        let reply = result?;
        if reply.status == 401 {
            return Err(SyncError::new(SyncErrorCode::ReauthorizationRequired));
        }
        Ok(reply)
    }

    /// Resolve and send one native read of a discovered file: a ranged read when
    /// `mode` is [`ReadMode::Range`], the whole file otherwise.
    ///
    /// The request passes the same gates, in the same order, as a listing, and
    /// the policy of [`native_parts`]. The reply head decides whether the body
    /// is read at all (see [`ReadMode`]), and a body is read up to `limit`
    /// bytes, which may not exceed [`MAX_RANGE_READ`] for a ranged read or
    /// [`MAX_PUBLICATION_BYTES`] for a whole one.
    ///
    /// # Errors
    ///
    /// `InvalidRequest` for a zero or too large `limit` (before any gate), every
    /// [`Self::prepare_native`] code, `StaleSession` when the generation was
    /// invalidated while the transport was awaited (checked before the reply is
    /// looked at), `ReauthorizationRequired` for a 401 reply and the transport
    /// codes. Every other status is a reply: what a 404, 412 or 416 means belongs
    /// to the caller, who knows the file.
    #[allow(clippy::too_many_arguments)] // the gate inputs, the read and its sink
    pub(crate) async fn native_read(
        &self,
        kind: ProviderKind,
        session: u64,
        destination: &str,
        request: &NativeRequest,
        mode: ReadMode<'_>,
        limit: usize,
        received: ReceivedSink<'_>,
    ) -> Result<ReadReply, SyncError> {
        let ceiling = match mode {
            ReadMode::Range { .. } => MAX_RANGE_READ,
            ReadMode::Whole => MAX_PUBLICATION_BYTES,
        };
        if limit == 0 || limit > ceiling {
            return Err(invalid_request());
        }
        let prepared = self
            .prepare_native(kind, session, destination, request)
            .await?;
        let result = self.client.send_read(prepared, mode, limit, received).await;
        self.ensure_current(session)?;
        let reply = result?;
        if reply.status == 401 {
            return Err(SyncError::new(SyncErrorCode::ReauthorizationRequired));
        }
        Ok(reply)
    }

    /// Read the whole publication object of `book_id`, at most 50 MiB, as
    /// [`Self::native_read`] reads a discovered file. The request and its policy are
    /// those of the other publication reads; the native read policy stays as it is.
    ///
    /// # Errors
    ///
    /// Every [`Self::prepare`] code, `StaleSession`, `ReauthorizationRequired` for a
    /// 401 and the transport codes. Every other status is a reply.
    pub(crate) async fn object_read(
        &self,
        kind: ProviderKind,
        session: u64,
        destination: &str,
        book_id: &str,
        received: ReceivedSink<'_>,
    ) -> Result<ReadReply, SyncError> {
        let request = publication_read_request(kind, destination, book_id)?;
        let prepared = self
            .prepare(kind, session, destination, &request, true)
            .await?;
        let result = self
            .client
            .send_read(prepared, ReadMode::Whole, MAX_PUBLICATION_BYTES, received)
            .await;
        self.ensure_current(session)?;
        let reply = result?;
        if reply.status == 401 {
            return Err(SyncError::new(SyncErrorCode::ReauthorizationRequired));
        }
        Ok(reply)
    }

    /// Script the reply of the next native read, replacing the network call (tests
    /// only). Everything before the transport, the gates and the request policy,
    /// still runs.
    #[cfg(test)]
    pub(crate) fn script_native_read(&self, reply: Result<ReadReply, SyncError>) {
        *self.client.stub.lock().unwrap() = Some(StubReply {
            entered: None,
            release: Mutex::new(None),
            reply: StubResult::Read(reply),
        });
    }

    /// A hash naming what saved discovery progress belongs to: the provider, the
    /// approved destination and the approved grant. After a change of folder or of
    /// account the hash differs, so the saved cursor, ETags and walk are discarded
    /// (see `remote_files_store::bind_scope`). It passes the same gates as a request
    /// up to the consent check and loads no credential.
    ///
    /// # Errors
    ///
    /// `StaleSession`, the provider state code, `InvalidDestination`,
    /// `DestinationMismatch`, `Unapproved` or `CredentialAbsent` (a row with no grant).
    pub(crate) fn approved_scope(
        &self,
        kind: ProviderKind,
        session: u64,
        destination: &str,
    ) -> Result<String, SyncError> {
        let (row, stored) = self.gate(kind, session, destination)?;
        let grant = row
            .grant_id
            .ok_or_else(|| SyncError::new(SyncErrorCode::CredentialAbsent))?;
        Ok(discovery_scope(kind, &stored, &grant))
    }

    /// [`Self::approved_scope`] of the stored configuration, for local reads of what
    /// discovery recorded: no session, no destination from the caller, no credential
    /// and no request. `None` when there is no active, verified row of `kind` with a
    /// grant, so nothing listed earlier is shown.
    ///
    /// # Errors
    ///
    /// `StorageError`.
    pub(crate) fn configured_scope(&self, kind: ProviderKind) -> Result<Option<String>, SyncError> {
        let row = match self.approved_row(kind) {
            Ok(row) => row,
            Err(error) if error.code == SyncErrorCode::StorageError => return Err(error),
            Err(_no_usable_row) => return Ok(None),
        };
        let (Some(grant), Ok(stored)) =
            (&row.grant_id, validate_destination(kind, &row.destination))
        else {
            return Ok(None);
        };
        Ok(Some(discovery_scope(kind, &stored, grant)))
    }

    /// Reject a transport result that completes after the generation it was
    /// dispatched under was invalidated.
    ///
    /// Only a still-current generation may return a usable reply; neither a
    /// success nor a fixed transport error/status survives a disconnect,
    /// reauthorize or switch.
    pub(crate) fn ensure_current(&self, session: u64) -> Result<(), SyncError> {
        if session == self.session.current() {
            Ok(())
        } else {
            Err(SyncError::new(SyncErrorCode::StaleSession))
        }
    }
}

/// The hash behind [`SyncRequestState::approved_scope`] and
/// [`SyncRequestState::configured_scope`]; one definition, so they cannot differ.
fn discovery_scope(kind: ProviderKind, destination: &str, grant: &str) -> String {
    let scope = format!("minima-discovery-scope\0{kind:?}\0{destination}\0{grant}");
    format!("{:x}", Sha256::digest(scope.as_bytes()))
}

pub(crate) struct SyncHttp {
    client: Client,
    /// The client of native reads: no total timeout (each read sets its own, see
    /// [`read_deadline`]) and an idle timeout, so a stalled download is ended.
    read_client: Client,
    #[cfg(test)]
    sends: std::sync::atomic::AtomicUsize,
    #[cfg(test)]
    stub: Mutex<Option<StubReply>>,
}

/// Scripted transport reply used only by tests.
///
/// It replaces the network call at the `send_text`/`send_binary` boundary, so a
/// test can change the session generation while the transport is in flight
/// without opening a socket or widening the request policy.
#[cfg(test)]
struct StubReply {
    entered: Option<std::sync::mpsc::Sender<()>>,
    release: Mutex<Option<std::sync::mpsc::Receiver<()>>>,
    reply: StubResult,
}

#[cfg(test)]
enum StubResult {
    Text(Result<Response, SyncError>),
    Binary(Result<BinaryResponse, SyncError>),
    Native(Result<NativeReply, SyncError>),
    Read(Result<ReadReply, SyncError>),
}

#[cfg(test)]
impl StubReply {
    /// Signal that the transport is in flight and wait for the test to change
    /// authority before releasing the scripted reply.
    fn wait(&self) {
        if let Some(entered) = &self.entered {
            let _ = entered.send(());
        }
        let release = self.release.lock().unwrap().take();
        if let Some(release) = release {
            let _ = release.recv();
        }
    }
}

impl SyncHttp {
    pub(crate) fn new() -> Result<Self, reqwest::Error> {
        let client = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(60))
            .https_only(true)
            .build()?;
        let read_client = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(10))
            .read_timeout(READ_IDLE_TIMEOUT)
            .https_only(true)
            .build()?;
        Ok(Self {
            client,
            read_client,
            #[cfg(test)]
            sends: std::sync::atomic::AtomicUsize::new(0),
            #[cfg(test)]
            stub: Mutex::new(None),
        })
    }

    #[cfg(test)]
    fn sent(&self) -> usize {
        self.sends.load(Ordering::Relaxed)
    }

    /// Send a prepared request and return the reply head and the unread body,
    /// whatever the status.
    async fn dispatch(
        &self,
        prepared: PreparedRequest,
    ) -> Result<(u16, BTreeMap<String, String>, reqwest::Response), SyncError> {
        self.dispatch_with(&self.client, None, prepared).await
    }

    /// [`Self::dispatch`] on a chosen client, with a total deadline of its own
    /// when `deadline` is given.
    async fn dispatch_with(
        &self,
        client: &Client,
        deadline: Option<Duration>,
        prepared: PreparedRequest,
    ) -> Result<(u16, BTreeMap<String, String>, reqwest::Response), SyncError> {
        let mut builder = client
            .request(prepared.method, prepared.url)
            .headers(prepared.headers);
        if let Some(deadline) = deadline {
            builder = builder.timeout(deadline);
        }
        if let Some(body) = prepared.body {
            builder = builder.body(body);
        }
        #[cfg(test)]
        self.sends.fetch_add(1, Ordering::Relaxed);
        let response = builder
            .send()
            .await
            .map_err(|error| classify_transport(&error))?;
        let status = response.status().as_u16();
        let mut headers = BTreeMap::new();
        for name in ["etag", "dropbox-api-result"] {
            if let Some(value) = response.headers().get(name).and_then(|v| v.to_str().ok()) {
                if value.len() <= 16384 {
                    headers.insert(name.to_string(), value.to_string());
                }
            }
        }
        Ok((status, headers, response))
    }

    /// [`Self::dispatch`] for the provider requests whose 401 and 403 mean
    /// `ReauthorizationRequired`.
    async fn send_raw(
        &self,
        prepared: PreparedRequest,
    ) -> Result<(u16, BTreeMap<String, String>, reqwest::Response), SyncError> {
        let (status, headers, response) = self.dispatch(prepared).await?;
        if status == 401 || status == 403 {
            return Err(SyncError::new(SyncErrorCode::ReauthorizationRequired));
        }
        Ok((status, headers, response))
    }

    async fn send_text(&self, prepared: PreparedRequest) -> Result<Response, SyncError> {
        #[cfg(test)]
        let stub = self.stub.lock().unwrap().take();
        #[cfg(test)]
        if let Some(stub) = stub {
            stub.wait();
            return match stub.reply {
                StubResult::Text(result) => result,
                _ => panic!("a binary or native stub used for a text request"),
            };
        }
        let (status, headers, response) = self.send_raw(prepared).await?;
        let body = bounded_body(response, MAX_BYTES).await?;
        let body = if (200..300).contains(&status) {
            String::from_utf8(body)
                .map_err(|_| SyncError::new(SyncErrorCode::ProviderRequestFailed))?
        } else {
            // The provider distinguishes JSON errors; never forward a body as
            // a typed error and never log it.
            String::from_utf8_lossy(&body).into_owned()
        };
        Ok(Response {
            status,
            headers,
            body,
        })
    }

    async fn send_binary(&self, prepared: PreparedRequest) -> Result<BinaryResponse, SyncError> {
        #[cfg(test)]
        let stub = self.stub.lock().unwrap().take();
        #[cfg(test)]
        if let Some(stub) = stub {
            stub.wait();
            return match stub.reply {
                StubResult::Binary(result) => result,
                _ => panic!("a text or native stub used for a binary request"),
            };
        }
        let download = prepared.body.is_none();
        let (status, _, response) = self.send_raw(prepared).await?;
        let limit = if download && status == 200 {
            MAX_PUBLICATION_BYTES
        } else {
            MAX_PROVIDER_REPLY
        };
        let body = bounded_body(response, limit).await?;
        Ok(BinaryResponse {
            status,
            encoded: STANDARD.encode(body),
        })
    }

    /// Send one prepared native listing request, reading at most `limit` bytes.
    /// Every status is a reply: a 403 on one WebDAV collection is not a reason to
    /// reauthorize, so the caller decides (see [`SyncRequestState::native_send`]).
    async fn send_bounded(
        &self,
        prepared: PreparedRequest,
        limit: usize,
    ) -> Result<NativeReply, SyncError> {
        #[cfg(test)]
        let stub = self.stub.lock().unwrap().take();
        #[cfg(test)]
        if let Some(stub) = stub {
            stub.wait();
            return match stub.reply {
                StubResult::Native(result) => result,
                _ => panic!("a text or binary stub used for a native request"),
            };
        }
        let (status, _headers, response) = self.dispatch(prepared).await?;
        let reply = match bounded_body_or_overflow(response, limit, 0, None).await? {
            Some(body) => NativeReply {
                status,
                body,
                over_limit: false,
            },
            None => NativeReply {
                status,
                body: Vec::new(),
                over_limit: true,
            },
        };
        Ok(reply)
    }

    /// Send one prepared native read and decide on its head whether the body is
    /// worth reading (see [`read_response`]).
    async fn send_read(
        &self,
        prepared: PreparedRequest,
        mode: ReadMode<'_>,
        limit: usize,
        received: ReceivedSink<'_>,
    ) -> Result<ReadReply, SyncError> {
        #[cfg(test)]
        let stub = self.stub.lock().unwrap().take();
        #[cfg(test)]
        if let Some(stub) = stub {
            stub.wait();
            return match stub.reply {
                StubResult::Read(result) => result,
                _ => panic!("a text, binary or listing stub used for a native read"),
            };
        }
        let deadline = read_deadline(mode, limit);
        let (_, _, response) = self
            .dispatch_with(&self.read_client, Some(deadline), prepared)
            .await?;
        read_response(response, mode, limit, received).await
    }

    /// Send one prepared publication read with the bounded immutable-read
    /// limit and the same HTTPS-only/no-redirect client policy.
    async fn send_publication_read(
        &self,
        prepared: PreparedRequest,
    ) -> Result<ImmutableReadReply, SyncError> {
        let (status, _headers, response) = self.send_raw(prepared).await?;
        let body = bounded_body(response, MAX_PUBLICATION_BYTES).await?;
        Ok(ImmutableReadReply { status, body })
    }
}

async fn bounded_body(response: reqwest::Response, limit: usize) -> Result<Vec<u8>, SyncError> {
    bounded_body_or_overflow(response, limit, 0, None)
        .await?
        .ok_or_else(|| SyncError::new(SyncErrorCode::ProviderRequestFailed))
}

/// Told how many body bytes of a native read have arrived, and the declared
/// Content-Length: once with 0 before the first chunk, then after each one.
pub(crate) type ReceivedSink<'a> = Option<&'a (dyn Fn(u64, Option<u64>) + Send + Sync)>;

/// Read the body of a native read only if the reply head is the expected one.
///
/// The decision is made on the status and the `Content-Range` header alone. A
/// server that ignores a `Range` header and answers `200` with the whole file is
/// therefore never read: the response is dropped, which closes the connection
/// instead of draining it, so a 50 MiB file costs a few kilobytes. A body that
/// does match is still read through [`bounded_body_or_overflow`], which stops at
/// `limit` whatever the server declares.
async fn read_response(
    response: reqwest::Response,
    mode: ReadMode<'_>,
    limit: usize,
    received: ReceivedSink<'_>,
) -> Result<ReadReply, SyncError> {
    let status = response.status().as_u16();
    let header = |name: reqwest::header::HeaderName, longest: usize| {
        response
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
            .filter(|value| value.len() <= longest)
            .map(str::to_owned)
    };
    let content_range = header(reqwest::header::CONTENT_RANGE, 128);
    let etag = header(reqwest::header::ETAG, 256);
    let encoding = header(reqwest::header::CONTENT_ENCODING, 64);
    let expected = match mode {
        ReadMode::Range {
            content_range: wanted,
        } => status == 206 && content_range_matches(content_range.as_deref(), wanted),
        ReadMode::Whole => status == 200,
    };
    // A body in another coding is not the file's bytes (this client does not
    // decode), so it is refused before any of it is read.
    if expected
        && encoding
            .as_deref()
            .is_some_and(|coding| !coding.trim().eq_ignore_ascii_case("identity"))
    {
        return Err(SyncError::new(SyncErrorCode::ProviderRequestFailed));
    }
    let body = if expected {
        match bounded_body_or_overflow(response, limit, limit, received).await? {
            Some(bytes) => ReadBody::Read(bytes),
            None => ReadBody::OverLimit,
        }
    } else if status == 409 {
        match bounded_body_or_overflow(response, MAX_ERROR_DETAIL, 0, None).await? {
            Some(detail) => ReadBody::Detail(detail),
            None => ReadBody::Skipped,
        }
    } else {
        ReadBody::Skipped
    };
    Ok(ReadReply {
        status,
        content_range,
        etag,
        body,
    })
}

/// Read a reply of at most `limit` bytes; `None` means it was larger, and the
/// rest of it is not read.
///
/// `capacity` is how much to reserve up front: a caller that knows the size it
/// expects passes it, so a large body is filled without regrowing and copying.
async fn bounded_body_or_overflow(
    mut response: reqwest::Response,
    limit: usize,
    capacity: usize,
    received: ReceivedSink<'_>,
) -> Result<Option<Vec<u8>>, SyncError> {
    let declared = response.content_length();
    if declared.is_some_and(|n| n > limit as u64) {
        return Ok(None);
    }
    if let Some(received) = received {
        received(0, declared);
    }
    let mut body = Vec::with_capacity(capacity.min(limit));
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| SyncError::new(SyncErrorCode::ProviderRequestFailed))?
    {
        if chunk.len() > limit.saturating_sub(body.len()) {
            return Ok(None);
        }
        body.extend_from_slice(&chunk);
        if let Some(received) = received {
            received(body.len() as u64, declared);
        }
    }
    Ok(Some(body))
}

/// One bounded immutable publication read reply.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ImmutableReadReply {
    pub(crate) status: u16,
    pub(crate) body: Vec<u8>,
}

/// Injected sender for a prepared immutable publication read.
pub(crate) trait ImmutableReadSender {
    fn send(
        &self,
        request: PreparedRequest,
    ) -> impl std::future::Future<Output = Result<ImmutableReadReply, SyncError>> + Send;
}

impl<S> ImmutableReadSender for SyncRequestState<S>
where
    S: TokenSender + Send + Sync + 'static,
{
    async fn send(&self, request: PreparedRequest) -> Result<ImmutableReadReply, SyncError> {
        self.client.send_publication_read(request).await
    }
}

/// Result of the synchronous durable review guard.
enum ReviewOutcome {
    Ready { byte_length: i64 },
    Outcome(Outcome),
}

/// Owns the short-lived SQLite connection and foreground ticket source used by
/// recoverability verification.
///
/// The SQLite connection mutex is taken only inside synchronous guard
/// transactions; neither the mutex nor a SQL transaction spans an await.
pub(crate) struct RecoverabilityState {
    foreground: Arc<SyncForegroundState>,
    connection: Mutex<Connection>,
}

impl RecoverabilityState {
    /// Open the shared library database and apply the content schema migration.
    ///
    /// # Errors
    ///
    /// Returns `storage-error` when the database cannot be opened, the
    /// migration fails or the schema is invalid.
    pub(crate) fn open(
        path: &Path,
        foreground: Arc<SyncForegroundState>,
    ) -> Result<Self, SyncError> {
        let mut connection = Connection::open(path).map_err(|_| storage_error())?;
        connection
            .busy_timeout(Duration::from_secs(5))
            .map_err(|_| storage_error())?;
        migrate(&mut connection).map_err(|_| storage_error())?;
        Ok(Self {
            foreground,
            connection: Mutex::new(connection),
        })
    }

    fn preflight(&self, input: &VerifyRequest) -> Result<ReviewOutcome, SyncError> {
        let connection = self.connection.lock().map_err(|_| storage_error())?;
        review_guard(&connection, input)
    }

    fn provider_scope_current(&self, scope: &ContentVerificationScope) -> Result<bool, SyncError> {
        let connection = self.connection.lock().map_err(|_| storage_error())?;
        content_scope_admits_evidence(&connection, scope).map_err(|_| storage_error())
    }

    fn record_evidence(
        &self,
        input: &VerifyRequest,
        scope: &ContentVerificationScope,
        expected_length: i64,
        evidence_id: &str,
    ) -> Result<Outcome, SyncError> {
        let mut connection = self.connection.lock().map_err(|_| storage_error())?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| storage_error())?;
        let byte_length = match review_guard(&transaction, input)? {
            ReviewOutcome::Outcome(outcome) => return Ok(outcome),
            ReviewOutcome::Ready { byte_length } if byte_length == expected_length => byte_length,
            ReviewOutcome::Ready { .. } => return Ok(Outcome::refused(RefusedReason::StaleReview)),
        };
        if !content_scope_admits_evidence(&transaction, scope).map_err(|_| storage_error())? {
            return Ok(Outcome::refused(RefusedReason::StaleReview));
        }
        let copy = VerifiedRemoteCopy {
            evidence_id,
            book_id: &input.book_id,
            fingerprint: &input.book_id,
            byte_length,
        };
        let recorded =
            record_content_evidence(&transaction, scope, &copy).map_err(|_| storage_error())?;
        if !recorded {
            return Ok(Outcome::refused(RefusedReason::StaleReview));
        }
        transaction.commit().map_err(|_| storage_error())?;
        Ok(Outcome::Applied {
            revision: input.revision,
        })
    }

    fn invalidate_evidence(
        &self,
        input: &VerifyRequest,
        scope: &ContentVerificationScope,
    ) -> Result<Outcome, SyncError> {
        let mut connection = self.connection.lock().map_err(|_| storage_error())?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| storage_error())?;
        match review_guard(&transaction, input)? {
            ReviewOutcome::Outcome(outcome) => return Ok(outcome),
            ReviewOutcome::Ready { .. } => {}
        }
        if !content_scope_admits_evidence(&transaction, scope).map_err(|_| storage_error())? {
            return Ok(Outcome::refused(RefusedReason::StaleReview));
        }
        invalidate_content_evidence(&transaction, &input.book_id).map_err(|_| storage_error())?;
        transaction.commit().map_err(|_| storage_error())?;
        Ok(Outcome::refused(RefusedReason::Unavailable))
    }
}

/// Durable review guards shared by preflight, final evidence admission and
/// missing/corrupt invalidation. The caller supplies the same connection or
/// transaction that owns the write (or the synchronous preflight read).
fn review_guard(
    connection: &Connection,
    input: &VerifyRequest,
) -> Result<ReviewOutcome, SyncError> {
    let document_row: Option<(i64, Option<String>)> = connection
        .query_row(
            "SELECT revision, document FROM sync_document WHERE singleton = 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|_| storage_error())?;
    let Some((revision, document)) = document_row else {
        return Err(storage_error());
    };
    if revision != input.revision {
        return Ok(ReviewOutcome::Outcome(Outcome::refused(
            RefusedReason::StaleReview,
        )));
    }
    let pending: bool = connection
        .query_row("SELECT EXISTS(SELECT 1 FROM sync_outbox)", [], |row| {
            row.get(0)
        })
        .map_err(|_| storage_error())?;
    if pending {
        return Ok(ReviewOutcome::Outcome(Outcome::Deferred {
            reason: DeferredReason::PendingCapture,
        }));
    }
    let Some(record) = read_book_record(connection, &input.book_id).map_err(|_| storage_error())?
    else {
        return Ok(ReviewOutcome::Outcome(Outcome::refused(
            RefusedReason::Unavailable,
        )));
    };
    if record.removed {
        return Ok(ReviewOutcome::Outcome(Outcome::refused(
            RefusedReason::Removed,
        )));
    }
    let Some(document) = document else {
        return Ok(ReviewOutcome::Outcome(Outcome::refused(
            RefusedReason::StaleReview,
        )));
    };
    let value: Value = serde_json::from_str(&document).map_err(|_| storage_error())?;
    if value.get("version").and_then(Value::as_u64) != Some(1) {
        return Err(storage_error());
    }
    let journal = value.get("journal").ok_or_else(storage_error)?;
    // The outer document stays at version 1; the journal inside is v1 or v2.
    if !matches!(journal.get("version").and_then(Value::as_u64), Some(1 | 2)) {
        return Err(storage_error());
    }
    let operations = journal
        .get("operations")
        .and_then(Value::as_array)
        .ok_or_else(storage_error)?;
    let mut superseded = HashSet::new();
    for operation in operations {
        let parents = operation
            .get("parents")
            .and_then(Value::as_array)
            .ok_or_else(storage_error)?;
        for parent in parents {
            superseded.insert(parent.as_str().ok_or_else(storage_error)?);
        }
    }
    let mut heads = Vec::new();
    for operation in operations {
        let id = operation
            .get("id")
            .and_then(Value::as_str)
            .ok_or_else(storage_error)?;
        if superseded.contains(id) {
            continue;
        }
        if operation.get("kind").and_then(Value::as_str) != Some("book")
            || operation.get("bookId").and_then(Value::as_str) != Some(input.book_id.as_str())
        {
            continue;
        }
        let value = operation.get("value").ok_or_else(storage_error)?;
        if !value.is_null() && !value.is_object() {
            return Err(storage_error());
        }
        heads.push((id, value.is_null()));
    }
    if heads.len() > 1 {
        return Ok(ReviewOutcome::Outcome(Outcome::refused(
            RefusedReason::BookConflict,
        )));
    }
    let Some((head_id, tombstone)) = heads.first() else {
        return Ok(ReviewOutcome::Outcome(Outcome::refused(
            RefusedReason::StaleReview,
        )));
    };
    if *tombstone {
        return Ok(ReviewOutcome::Outcome(Outcome::refused(
            RefusedReason::Removed,
        )));
    }
    if *head_id != input.book_head_id.as_str() {
        return Ok(ReviewOutcome::Outcome(Outcome::refused(
            RefusedReason::StaleReview,
        )));
    }
    let Some(content) =
        read_content_state(connection, &input.book_id).map_err(|_| storage_error())?
    else {
        return Ok(ReviewOutcome::Outcome(Outcome::refused(
            RefusedReason::Unavailable,
        )));
    };
    match content.availability {
        ContentAvailability::Absent { .. } => Ok(ReviewOutcome::Outcome(Outcome::refused(
            RefusedReason::ContentAbsent,
        ))),
        ContentAvailability::Present { byte_length, .. } => {
            if byte_length <= 0 || byte_length > MAX_PUBLICATION_BYTES as i64 {
                return Err(storage_error());
            }
            Ok(ReviewOutcome::Ready { byte_length })
        }
    }
}

fn valid_run_id(raw: &str) -> bool {
    !raw.is_empty() && raw.len() <= 128 && raw.bytes().all(|byte| byte.is_ascii_graphic())
}

fn validate_verify_request(input: &VerifyRequest) -> Result<(), SyncError> {
    if validate_id(&input.book_id).is_err()
        || input.revision < 0
        || input.revision > MAX_SAFE_REVISION
        || !is_lower_uuid(&input.book_head_id)
        || !valid_run_id(&input.run_id)
    {
        return Err(invalid_request());
    }
    Ok(())
}

fn publication_read_request(
    kind: ProviderKind,
    destination: &str,
    book_id: &str,
) -> Result<Request, SyncError> {
    let destination = validate_destination(kind, destination)?;
    let object = format!("minima-book-v1-{book_id}.epub");
    match kind {
        ProviderKind::Webdav => {
            let url = webdav_url(&destination, &object)?;
            Ok(Request {
                method: "GET".to_owned(),
                url: url.to_string(),
                headers: BTreeMap::new(),
                body: None,
            })
        }
        ProviderKind::Dropbox => {
            let path = dropbox_path(&destination, &object)?;
            let mut headers = BTreeMap::new();
            headers.insert(
                "dropbox-api-arg".to_owned(),
                serde_json::json!({"path": path}).to_string(),
            );
            Ok(Request {
                method: "POST".to_owned(),
                url: format!("{DROPBOX_HOST}download"),
                headers,
                body: None,
            })
        }
    }
}

fn body_matches_book(body: &[u8], book_id: &str) -> bool {
    format!("{:x}", Sha256::digest(body)) == book_id
}

fn generate_uuid() -> Result<String, SyncError> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(|_| storage_error())?;
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut text = String::with_capacity(36);
    for (index, byte) in bytes.iter().enumerate() {
        if matches!(index, 4 | 6 | 8 | 10) {
            text.push('-');
        }
        text.push(HEX[usize::from(byte >> 4)] as char);
        text.push(HEX[usize::from(byte & 0x0f)] as char);
    }
    Ok(text)
}

fn verification_expired<C>(clock: &C, started: Instant) -> bool
where
    C: Fn() -> Instant,
{
    clock().saturating_duration_since(started) > VERIFICATION_BUDGET
}

enum Checkpoint {
    Ready,
    Cancelled,
    StaleReview,
}

fn verification_checkpoint<C>(
    verification: &RecoverabilityState,
    caller: &CallerIdentity,
    ticket: &VerificationTicket,
    clock: &C,
    started: Instant,
) -> Result<Checkpoint, SyncError>
where
    C: Fn() -> Instant,
{
    if verification.foreground.check_verification(caller, ticket)? {
        return Ok(Checkpoint::Cancelled);
    }
    if !verification.provider_scope_current(ticket.scope())? {
        return Ok(Checkpoint::StaleReview);
    }
    if verification_expired(clock, started) {
        return Err(SyncError::new(SyncErrorCode::TimedOut));
    }
    Ok(Checkpoint::Ready)
}

fn finish_unproven(
    verification: &RecoverabilityState,
    caller: &CallerIdentity,
    ticket: &VerificationTicket,
    input: &VerifyRequest,
) -> Result<Outcome, SyncError> {
    let admitted = verification
        .foreground
        .admit_verification(caller, ticket, || {
            verification.invalidate_evidence(input, ticket.scope())
        })?;
    match admitted {
        VerificationAdmission::Cancelled => Ok(Outcome::refused(RefusedReason::Cancelled)),
        VerificationAdmission::Admitted(outcome) => Ok(outcome),
    }
}

fn apply_checkpoint(checkpoint: Checkpoint) -> Option<Outcome> {
    match checkpoint {
        Checkpoint::Ready => None,
        Checkpoint::Cancelled => Some(Outcome::refused(RefusedReason::Cancelled)),
        Checkpoint::StaleReview => Some(Outcome::refused(RefusedReason::StaleReview)),
    }
}

/// Verify one immutable remote publication copy for an admitted foreground
/// ticket and record provider-scoped recoverability evidence.
///
/// The sender and clock are injected for deterministic tests; the trusted
/// caller, request schema, ticket admission, durable journal guards, provider
/// scope and final evidence transaction are native authority. No local body is
/// installed and no journal completion is recorded.
///
/// # Errors
///
/// Returns `invalid-request`, `runtime-unavailable`, ticket rejection codes
/// (`stale-session`, `invalid-request`), `timed-out`, provider transport
/// categories (`offline` is returned as the refused `offline` outcome,
/// `timed-out` as the typed timeout) and `storage-error`. Expected durable
/// guard states use the closed `Outcome` vocabulary.
pub(crate) async fn verify_recoverability_with<S, R, C>(
    requests: &SyncRequestState<S>,
    verification: &RecoverabilityState,
    caller: &CallerIdentity,
    input: &VerifyRequest,
    sender: &R,
    clock: C,
) -> Result<Outcome, SyncError>
where
    S: TokenSender + Send + Sync + 'static,
    R: ImmutableReadSender + Sync,
    C: Fn() -> Instant,
{
    let started = clock();
    if !caller.is_trusted() {
        return Err(SyncError::new(SyncErrorCode::CallerAuthorizationRejected));
    }
    if !verification.foreground.verification_runtime_supported() {
        return Err(SyncError::new(SyncErrorCode::RuntimeUnavailable));
    }
    validate_verify_request(input)?;
    let ticket = verification
        .foreground
        .inspect_verification(caller, &input.run_id)?;
    if ticket.cancelled() {
        return Ok(Outcome::refused(RefusedReason::Cancelled));
    }
    if verification_expired(&clock, started) {
        return Err(SyncError::new(SyncErrorCode::TimedOut));
    }
    let expected_length = match verification.preflight(input)? {
        ReviewOutcome::Outcome(outcome) => return Ok(outcome),
        ReviewOutcome::Ready { byte_length } => byte_length,
    };
    let read_request = publication_read_request(
        ticket.scope().kind,
        &ticket.scope().destination,
        &input.book_id,
    )?;
    let prepared = requests
        .prepare(
            ticket.scope().kind,
            ticket.session(),
            &ticket.scope().destination,
            &read_request,
            true,
        )
        .await?;
    if let Some(outcome) = apply_checkpoint(verification_checkpoint(
        verification,
        caller,
        &ticket,
        &clock,
        started,
    )?) {
        return Ok(outcome);
    }
    let reply = sender.send(prepared).await;
    if let Some(outcome) = apply_checkpoint(verification_checkpoint(
        verification,
        caller,
        &ticket,
        &clock,
        started,
    )?) {
        return Ok(outcome);
    }
    let reply = match reply {
        Ok(reply) => reply,
        Err(error) if error.code == SyncErrorCode::Offline => {
            return Ok(Outcome::refused(RefusedReason::Offline));
        }
        Err(error) => return Err(error),
    };
    if matches!(reply.status, 401 | 403) {
        return Err(SyncError::new(SyncErrorCode::ReauthorizationRequired));
    }
    if matches!(reply.status, 404 | 410) {
        return finish_unproven(verification, caller, &ticket, input);
    }
    if reply.status != 200 {
        return Err(SyncError::new(SyncErrorCode::ProviderRequestFailed));
    }
    let valid = reply.body.len() <= MAX_PUBLICATION_BYTES
        && i64::try_from(reply.body.len()) == Ok(expected_length)
        && body_matches_book(&reply.body, &input.book_id);
    if let Some(outcome) = apply_checkpoint(verification_checkpoint(
        verification,
        caller,
        &ticket,
        &clock,
        started,
    )?) {
        return Ok(outcome);
    }
    if !valid {
        return finish_unproven(verification, caller, &ticket, input);
    }
    let evidence_id = generate_uuid()?;
    let admitted = verification
        .foreground
        .admit_verification(caller, &ticket, || {
            verification.record_evidence(input, ticket.scope(), expected_length, &evidence_id)
        })?;
    match admitted {
        VerificationAdmission::Cancelled => Ok(Outcome::refused(RefusedReason::Cancelled)),
        VerificationAdmission::Admitted(outcome) => Ok(outcome),
    }
}

/// Verify one immutable remote publication copy for the trusted caller.
///
/// No caller URL, header, scope or credential exists in the request: native
/// code derives the provider, approved destination and stored credential from
/// the admitted foreground ticket and provider state.
///
/// # Errors
///
/// Same closed `{code, message}` and `Outcome` contract as
/// [`verify_recoverability_with`].
#[tauri::command]
pub(crate) async fn verify_sync_recoverability<R: tauri::Runtime>(
    webview: tauri::WebviewWindow<R>,
    requests: tauri::State<'_, SyncRequestState>,
    verification: tauri::State<'_, Arc<RecoverabilityState>>,
    input: VerifyRequest,
) -> Result<Outcome, SyncError> {
    let caller = CallerIdentity::from_webview(&webview);
    verify_recoverability_with(
        requests.inner(),
        verification.inner().as_ref(),
        &caller,
        &input,
        requests.inner(),
        Instant::now,
    )
    .await
}

/// Provider-scoped text transport command.
///
/// # Errors
///
/// Returns the closed `{code, message}` contract; no provider body, path,
/// credential or keyring identifier is interpolated.
#[tauri::command]
pub(crate) async fn sync_provider_request(
    kind: ProviderKind,
    session: u64,
    destination: String,
    request: Request,
    state: tauri::State<'_, SyncRequestState>,
) -> Result<Response, SyncError> {
    state
        .provider_request(kind, session, &destination, &request)
        .await
}

/// Provider-scoped binary transport command.
///
/// # Errors
///
/// Same contract as [`sync_provider_request`].
#[tauri::command]
pub(crate) async fn sync_provider_binary(
    kind: ProviderKind,
    session: u64,
    destination: String,
    request: Request,
    state: tauri::State<'_, SyncRequestState>,
) -> Result<BinaryResponse, SyncError> {
    state
        .provider_binary(kind, session, &destination, &request)
        .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sync_auth::{
        AccessTokenCache, ExchangeError, MonotonicClock, TokenReply, TokenSender,
    };
    use crate::sync_foreground::{
        AdmissionWatermark, CallerIdentity, FinishInput, FinishResult, RunTargetInput,
        SyncForegroundState,
    };
    use crate::sync_provider::{DisclosureConsent, DISCLOSURE_CATEGORIES, DISCLOSURE_VERSION};
    use crate::sync_secret::{BackendError, SecretBackend};
    use std::collections::HashMap;
    use std::path::Path;
    use std::sync::atomic::AtomicUsize;
    use std::time::{Duration, Instant};

    const DAV: &str = "https://dav.example.test/books";
    const DROPBOX: &str = "/Books";

    /// Manual monotonic clock for the access-token cache expiry.
    struct TestClock {
        now: Mutex<Instant>,
    }

    impl TestClock {
        fn new() -> Arc<Self> {
            Arc::new(Self {
                now: Mutex::new(Instant::now()),
            })
        }

        fn advance(&self, amount: Duration) {
            *self.now.lock().unwrap() += amount;
        }
    }

    impl MonotonicClock for TestClock {
        fn now(&self) -> Instant {
            *self.now.lock().unwrap()
        }
    }

    /// Token-endpoint fixture.
    ///
    /// A successful reply requires a `TokenReply`, whose fields are private to
    /// [`crate::sync_auth`], so the gate tests seed the shared cache with a
    /// parsed fixture response (the same value a completed exchange stores) and
    /// use this sender to observe and fail a refresh attempt.
    struct TestTokenSender {
        calls: AtomicUsize,
        forms: Mutex<Vec<String>>,
        reply: Mutex<ExchangeError>,
        delay_ms: AtomicU64,
    }

    impl TestTokenSender {
        fn new() -> Arc<Self> {
            Arc::new(Self {
                calls: AtomicUsize::new(0),
                forms: Mutex::new(Vec::new()),
                reply: Mutex::new(ExchangeError::Transport),
                delay_ms: AtomicU64::new(0),
            })
        }

        fn calls(&self) -> usize {
            self.calls.load(Ordering::Relaxed)
        }

        fn form(&self, index: usize) -> String {
            self.forms.lock().unwrap()[index].clone()
        }

        fn set_reply(&self, reply: ExchangeError) {
            *self.reply.lock().unwrap() = reply;
        }

        fn set_delay(&self, millis: u64) {
            self.delay_ms.store(millis, Ordering::Relaxed);
        }
    }

    impl TokenSender for TestTokenSender {
        fn post(
            &self,
            _endpoint: &str,
            form: String,
        ) -> impl std::future::Future<Output = Result<TokenReply, ExchangeError>> + Send {
            self.calls.fetch_add(1, Ordering::Relaxed);
            self.forms.lock().unwrap().push(form);
            let millis = self.delay_ms.load(Ordering::Relaxed);
            if millis > 0 {
                std::thread::sleep(Duration::from_millis(millis));
            }
            let reply = *self.reply.lock().unwrap();
            std::future::ready(Err(reply))
        }
    }

    struct TestBackend {
        reads: AtomicUsize,
        delay_ms: AtomicU64,
        entries: Mutex<HashMap<String, Vec<u8>>>,
    }

    impl TestBackend {
        fn new() -> Arc<Self> {
            Arc::new(Self {
                reads: AtomicUsize::new(0),
                delay_ms: AtomicU64::new(0),
                entries: Mutex::new(HashMap::new()),
            })
        }

        fn reads(&self) -> usize {
            self.reads.load(Ordering::Relaxed)
        }

        fn set_delay(&self, millis: u64) {
            self.delay_ms.store(millis, Ordering::Relaxed);
        }

        fn stalled(&self) {
            let millis = self.delay_ms.load(Ordering::Relaxed);
            if millis > 0 {
                std::thread::sleep(Duration::from_millis(millis));
            }
        }
    }

    impl SecretBackend for TestBackend {
        fn read(&self, account: &str) -> Result<Option<Vec<u8>>, BackendError> {
            self.reads.fetch_add(1, Ordering::Relaxed);
            self.stalled();
            Ok(self.entries.lock().unwrap().get(account).cloned())
        }

        fn supports_noninteractive_read(&self) -> bool {
            true
        }

        fn peek(&self, account: &str) -> Result<Option<Vec<u8>>, BackendError> {
            Ok(self.entries.lock().unwrap().get(account).cloned())
        }

        fn write(&self, account: &str, secret: &[u8]) -> Result<(), BackendError> {
            self.entries
                .lock()
                .unwrap()
                .insert(account.to_string(), secret.to_vec());
            Ok(())
        }

        fn erase(&self, account: &str) -> Result<(), BackendError> {
            self.entries.lock().unwrap().remove(account);
            Ok(())
        }

        fn label(&self) -> &'static str {
            "test"
        }
    }

    struct Harness {
        state: SyncRequestState<TestTokenSender>,
        backend: Arc<TestBackend>,
        session: SyncSessionCounter,
        tokens: Arc<AccessTokenCache>,
        sender: Arc<TestTokenSender>,
        clock: Arc<TestClock>,
    }

    fn basic() -> SecretCredential {
        SecretCredential::WebdavBasic {
            username: "user".into(),
            password: "pass".into(),
        }
    }

    fn bearer() -> SecretCredential {
        SecretCredential::WebdavBearer("sentinel-bearer".into())
    }

    fn refresh() -> SecretCredential {
        SecretCredential::DropboxRefreshToken("sentinel-refresh".into())
    }

    fn credential(kind: ProviderKind) -> SecretCredential {
        match kind {
            ProviderKind::Dropbox => refresh(),
            ProviderKind::Webdav => basic(),
        }
    }

    /// Resolve the credential address the store recorded for `kind`.
    fn grant_address(store: &mut SyncProviderStore, kind: ProviderKind) -> CredentialAddress {
        let row = store
            .snapshot()
            .unwrap()
            .into_iter()
            .find(|row| row.kind == kind)
            .expect("provider row");
        let key: ProviderKey = kind.into();
        CredentialAddress::new(key, row.grant_id.as_deref().expect("grant id"))
            .expect("valid grant address")
    }

    fn backend_and_secrets() -> (Arc<TestBackend>, SecretStore) {
        let backend = TestBackend::new();
        let secrets = SecretStore::with_backend(
            Arc::clone(&backend) as Arc<dyn SecretBackend>,
            Duration::from_secs(2),
        );
        (backend, secrets)
    }

    /// Build the request state with the injected cache clock and token sender.
    fn request_state(
        store: SyncProviderStore,
        secrets: SecretStore,
        session: SyncSessionCounter,
    ) -> (
        SyncRequestState<TestTokenSender>,
        Arc<AccessTokenCache>,
        Arc<TestTokenSender>,
        Arc<TestClock>,
    ) {
        let clock = TestClock::new();
        let tokens = Arc::new(AccessTokenCache::new({
            let trait_clock: Arc<dyn MonotonicClock> = clock.clone();
            trait_clock
        }));
        let sender = TestTokenSender::new();
        let state = SyncRequestState::new(
            store,
            Arc::new(secrets),
            session.clone(),
            Arc::clone(&tokens),
            Arc::clone(&sender),
        )
        .unwrap();
        (state, tokens, sender, clock)
    }

    fn harness(
        kind: ProviderKind,
        destination: &str,
        verification: Verification,
        generation: u64,
        credential: Option<&SecretCredential>,
    ) -> Harness {
        build_harness(
            kind,
            destination,
            verification,
            generation,
            credential,
            true,
        )
    }

    /// A row from the pre-disclosure setup flow: approved, maybe verified, but
    /// with no publication consent.
    fn legacy_harness(
        kind: ProviderKind,
        destination: &str,
        verification: Verification,
        generation: u64,
        credential: Option<&SecretCredential>,
    ) -> Harness {
        build_harness(
            kind,
            destination,
            verification,
            generation,
            credential,
            false,
        )
    }

    fn build_harness(
        kind: ProviderKind,
        destination: &str,
        verification: Verification,
        generation: u64,
        credential: Option<&SecretCredential>,
        consented: bool,
    ) -> Harness {
        let mut store = SyncProviderStore::open(Path::new(":memory:")).unwrap();
        let app_key = matches!(kind, ProviderKind::Dropbox).then_some("public-client-key");
        if consented {
            let consent = DisclosureConsent {
                destination: destination.to_string(),
                disclosure_version: DISCLOSURE_VERSION,
                categories: DISCLOSURE_CATEGORIES,
            };
            let grant = store.allocate_grant_id().unwrap();
            assert!(store
                .approve_grant_disclosed_owned(
                    kind,
                    destination,
                    app_key,
                    &grant,
                    Some(&consent),
                    None,
                )
                .unwrap()
                .is_some());
        } else {
            assert!(store.approve(kind, destination, app_key, None).unwrap());
        }
        let expected = store.snapshot().unwrap().remove(0);
        match verification {
            Verification::Unverified => {}
            Verification::Verified => {
                assert!(store.record_verification_success(&expected).unwrap());
            }
            Verification::Failed => {
                assert!(store.record_verification_failure(&expected).unwrap());
            }
        }
        let (backend, secrets) = backend_and_secrets();
        let address = grant_address(&mut store, kind);
        if let Some(credential) = credential {
            assert_eq!(secrets.store(&address, credential), SecretOutcome::Stored);
        }
        let session = SyncSessionCounter::new(generation);
        let (state, tokens, sender, clock) = request_state(store, secrets, session.clone());
        Harness {
            state,
            backend,
            session,
            tokens,
            sender,
            clock,
        }
    }

    fn empty_harness(_kind: ProviderKind, generation: u64) -> Harness {
        let store = SyncProviderStore::open(Path::new(":memory:")).unwrap();
        let (backend, secrets) = backend_and_secrets();
        // No row exists, so the state gate rejects before any credential load;
        // no credential is seeded intentionally.
        let session = SyncSessionCounter::new(generation);
        let (state, tokens, sender, clock) = request_state(store, secrets, session.clone());
        Harness {
            state,
            backend,
            session,
            tokens,
            sender,
            clock,
        }
    }

    fn inactive_harness(kind: ProviderKind, generation: u64) -> Harness {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("minima.sqlite3");
        let mut store = SyncProviderStore::open(&path).unwrap();
        let app_key = matches!(kind, ProviderKind::Dropbox).then_some("public-client-key");
        assert!(store.approve(kind.into(), DAV, app_key, None).unwrap());
        let expected = store.snapshot().unwrap().remove(0);
        assert!(store.record_verification_success(&expected).unwrap());
        let address = grant_address(&mut store, kind);
        let raw = rusqlite::Connection::open(&path).unwrap();
        raw.execute("UPDATE sync_provider SET active = 0", [])
            .unwrap();
        drop(raw);
        let (backend, secrets) = backend_and_secrets();
        secrets.store(&address, &credential(kind));
        let session = SyncSessionCounter::new(generation);
        let (state, tokens, sender, clock) = request_state(store, secrets, session.clone());
        Harness {
            state,
            backend,
            session,
            tokens,
            sender,
            clock,
        }
    }

    fn request(method: &str, url: &str, headers: &[(&str, &str)], body: Option<&str>) -> Request {
        Request {
            method: method.into(),
            url: url.into(),
            headers: headers
                .iter()
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect(),
            body: body.map(str::to_string),
        }
    }

    fn validate(
        kind: ProviderKind,
        destination: &str,
        request: &Request,
    ) -> Result<(Method, Url, HeaderMap), SyncError> {
        validate_for(kind, destination, request, false)
    }

    fn journal_get(destination: &str) -> Request {
        request(
            "GET",
            &format!("{}/{}", destination.trim_end_matches('/'), JOURNAL),
            &[],
            None,
        )
    }

    fn dropbox_download(destination: &str, name: &str) -> Request {
        let arg = serde_json::json!({
            "path": format!("{}/{}", destination.trim_end_matches('/'), name)
        })
        .to_string();
        request(
            "POST",
            "https://content.dropboxapi.com/2/files/download",
            &[("Dropbox-API-Arg", arg.as_str())],
            None,
        )
    }

    fn probe_name() -> String {
        format!("{PROBE_PREFIX}{}", "a".repeat(32))
    }

    fn block_on<F: std::future::Future>(future: F) -> F::Output {
        tauri::async_runtime::block_on(future)
    }

    /// Install one scripted transport reply and return the gate handles.
    ///
    /// The reply replaces the network call at the `send_text`/`send_binary`
    /// boundary; `SyncHttp::sent()` stays zero, so the test proves no socket
    /// was opened or provider policy widened.
    fn stub_transport(
        client: &SyncHttp,
        reply: StubResult,
    ) -> (std::sync::mpsc::Receiver<()>, std::sync::mpsc::Sender<()>) {
        let (entered, entered_events) = std::sync::mpsc::channel();
        let (release, release_events) = std::sync::mpsc::channel();
        *client.stub.lock().unwrap() = Some(StubReply {
            entered: Some(entered),
            release: Mutex::new(Some(release_events)),
            reply,
        });
        (entered_events, release)
    }

    /// Advance the generation once the transport is in flight, then release it.
    fn advance_while_in_flight(
        session: SyncSessionCounter,
        entered: std::sync::mpsc::Receiver<()>,
        release: std::sync::mpsc::Sender<()>,
    ) -> std::thread::JoinHandle<u64> {
        std::thread::spawn(move || {
            entered
                .recv_timeout(Duration::from_secs(5))
                .expect("the transport is in flight");
            let next = session.advance();
            release.send(()).expect("release the transport");
            next
        })
    }

    /// A token response parsed from a fixture reply body, i.e. exactly the value
    /// a completed authorization-code exchange stores in the shared cache.
    fn fixture_token(
        access_token: &str,
        expires_in: Option<u64>,
    ) -> crate::sync_auth::core::TokenResponse {
        let lifetime = expires_in
            .map(|seconds| format!(r#","expires_in":{seconds}"#))
            .unwrap_or_default();
        let body = format!(
            r#"{{"access_token":"{access_token}","refresh_token":"sentinel-refresh","token_type":"bearer"{lifetime}}}"#
        );
        crate::sync_auth::core::parse_token_response(
            200,
            crate::sync_auth::core::TOKEN_ENDPOINT,
            body.as_bytes(),
        )
        .unwrap()
    }

    // ------------------------------------------------------------------
    // Destination policy
    // ------------------------------------------------------------------

    #[test]
    fn dropbox_destination_policy_accepts_and_rejects() {
        for raw in ["/", "/Books", "/a/b"] {
            assert_eq!(
                validate_destination(ProviderKind::Dropbox, raw),
                Ok(raw.to_string()),
                "{raw:?}"
            );
        }
        for raw in [
            "", "Books", "/Books/", "//Books", "/a//b", "/.", "/..", "/a/../b", "/a\\b", "/a\tb",
            "/a b", "/a?b", "/a#b",
        ] {
            assert_eq!(
                validate_destination(ProviderKind::Dropbox, raw)
                    .unwrap_err()
                    .code,
                SyncErrorCode::InvalidDestination,
                "{raw:?}"
            );
        }
        let boundary = format!("/{}", "a".repeat(MAX_DESTINATION - 1));
        assert!(validate_destination(ProviderKind::Dropbox, &boundary).is_ok());
        let oversized = format!("/{}", "a".repeat(MAX_DESTINATION));
        assert_eq!(
            validate_destination(ProviderKind::Dropbox, &oversized)
                .unwrap_err()
                .code,
            SyncErrorCode::InvalidDestination
        );
    }

    #[test]
    fn webdav_destination_policy_canonicalises_and_rejects() {
        assert_eq!(
            validate_destination(ProviderKind::Webdav, DAV),
            Ok(DAV.to_string())
        );
        for (raw, expected) in [
            ("https://dav.example.test/books/", DAV),
            ("HTTPS://DAV.Example.Test:443//books/", DAV),
            ("https://dav.example.test:443/books", DAV),
            (
                "https://dav.example.test:8443/books",
                "https://dav.example.test:8443/books",
            ),
            ("https://dav.example.test", "https://dav.example.test"),
            ("https://dav.example.test/", "https://dav.example.test"),
        ] {
            assert_eq!(
                validate_destination(ProviderKind::Webdav, raw),
                Ok(expected.to_string()),
                "{raw}"
            );
        }
        for raw in [
            "http://dav.example.test/books",
            "https://user:pw@dav.example.test/books",
            "https://user@dav.example.test/books",
            "https://dav.example.test/books?a=1",
            "https://dav.example.test/books#frag",
            "https://dav.example.test/a\\b",
            "https://dav.example.test/../x",
            "https://dav.example.test/a//b",
            "https://dav.example.test/a/./b",
            "https://dav.example.test/a b",
            "https://dav.example.test/a\tb",
            "dav.example.test/books",
            "https:///books",
            "",
        ] {
            assert_eq!(
                validate_destination(ProviderKind::Webdav, raw)
                    .unwrap_err()
                    .code,
                SyncErrorCode::InvalidDestination,
                "{raw:?}"
            );
        }
        let oversized = format!("https://dav.example.test/{}", "a".repeat(MAX_DESTINATION));
        assert_eq!(
            validate_destination(ProviderKind::Webdav, &oversized)
                .unwrap_err()
                .code,
            SyncErrorCode::InvalidDestination
        );
    }

    #[test]
    fn destination_policy_is_identical_for_approval_and_resolution() {
        const HOSTILE: &[(ProviderKind, &str, Option<&str>)] = &[
            (ProviderKind::Dropbox, "/", Some("/")),
            (ProviderKind::Dropbox, "/Books", Some("/Books")),
            (ProviderKind::Dropbox, "/a/b", Some("/a/b")),
            (ProviderKind::Dropbox, "Books", None),
            (ProviderKind::Dropbox, "/Books/", None),
            (ProviderKind::Dropbox, "//Books", None),
            (ProviderKind::Dropbox, "/a//b", None),
            (ProviderKind::Dropbox, "/.", None),
            (ProviderKind::Dropbox, "/..", None),
            (ProviderKind::Dropbox, "/a/../b", None),
            (ProviderKind::Dropbox, "/a\\b", None),
            (ProviderKind::Dropbox, "/a\tb", None),
            (ProviderKind::Dropbox, "/a b", None),
            (ProviderKind::Dropbox, "/a?b", None),
            (ProviderKind::Dropbox, "/a#b", None),
            (ProviderKind::Webdav, DAV, Some(DAV)),
            (
                ProviderKind::Webdav,
                "https://dav.example.test/books/",
                Some(DAV),
            ),
            (
                ProviderKind::Webdav,
                "HTTPS://DAV.Example.Test:443//books/",
                Some(DAV),
            ),
            (
                ProviderKind::Webdav,
                "https://dav.example.test:8443/books",
                Some("https://dav.example.test:8443/books"),
            ),
            (
                ProviderKind::Webdav,
                "https://dav.example.test",
                Some("https://dav.example.test"),
            ),
            (ProviderKind::Webdav, "http://dav.example.test/books", None),
            (
                ProviderKind::Webdav,
                "https://user:pw@dav.example.test/books",
                None,
            ),
            (
                ProviderKind::Webdav,
                "https://dav.example.test/books?a=1",
                None,
            ),
            (
                ProviderKind::Webdav,
                "https://dav.example.test/books#frag",
                None,
            ),
            (ProviderKind::Webdav, "https://dav.example.test/a\\b", None),
            (ProviderKind::Webdav, "https://dav.example.test/../x", None),
            (ProviderKind::Webdav, "https://dav.example.test/a//b", None),
            (ProviderKind::Webdav, "https://dav.example.test/a/./b", None),
            (ProviderKind::Webdav, "https://dav.example.test/a b", None),
            (ProviderKind::Webdav, "dav.example.test/books", None),
            (ProviderKind::Webdav, "https:///books", None),
        ];

        for &(kind, raw, expected) in HOSTILE {
            // The approval path calls this policy before writing the row.
            let approval = validate_destination(kind, raw);
            match expected {
                Some(canonical) => {
                    assert_eq!(approval, Ok(canonical.to_string()), "approval {raw:?}");
                    // The resolution path re-validates the stored canonical value.
                    assert_eq!(
                        validate_destination(kind, canonical),
                        Ok(canonical.to_string()),
                        "resolution {raw:?}"
                    );
                }
                None => {
                    assert_eq!(
                        approval.unwrap_err().code,
                        SyncErrorCode::InvalidDestination,
                        "approval {raw:?}"
                    );
                    // The resolution path re-validates the stored raw value and
                    // must reject it with the identical code before any load.
                    let harness = harness(
                        kind,
                        raw,
                        Verification::Verified,
                        1,
                        Some(&credential(kind)),
                    );
                    let request = request("GET", "https://example.test/", &[], None);
                    let error =
                        block_on(harness.state.prepare(kind, 1, raw, &request, false)).unwrap_err();
                    assert_eq!(
                        error.code,
                        SyncErrorCode::InvalidDestination,
                        "resolution {raw:?}"
                    );
                    assert_eq!(harness.backend.reads(), 0, "resolution {raw:?}");
                }
            }
        }
    }

    // ------------------------------------------------------------------
    // Caller authorization and the preserved caller allowlist
    // ------------------------------------------------------------------

    #[test]
    fn caller_authorization_is_rejected_before_any_other_check() {
        for name in [
            "authorization",
            "Authorization",
            "AUTHORIZATION",
            "aUtHoRiZaTiOn",
        ] {
            let request = request(
                "POST",
                "http://insecure.example.test/not-a-valid-request",
                &[(name, "Bearer leaked-value ")],
                None,
            );
            let error = validate(ProviderKind::Webdav, DAV, &request).unwrap_err();
            assert_eq!(
                error.code,
                SyncErrorCode::CallerAuthorizationRejected,
                "{name}"
            );
            assert!(!format!("{error:?}").contains("leaked-value"));
        }

        let harness = harness(
            ProviderKind::Webdav,
            DAV,
            Verification::Verified,
            1,
            Some(&basic()),
        );
        let request = request(
            "GET",
            &format!("{DAV}/{JOURNAL}"),
            &[("Authorization", "Basic c2VjcmV0")],
            None,
        );
        let error = block_on(
            harness
                .state
                .prepare(ProviderKind::Webdav, 1, DAV, &request, false),
        )
        .unwrap_err();
        assert_eq!(error.code, SyncErrorCode::CallerAuthorizationRejected);
        assert_eq!(harness.backend.reads(), 0);
        assert_eq!(harness.state.client.sent(), 0);
    }

    #[test]
    fn caller_allowlist_remains_closed() {
        let name = probe_name();
        let journal = format!("{DAV}/{JOURNAL}");
        assert!(validate(
            ProviderKind::Webdav,
            DAV,
            &request("PROPFIND", DAV, &[("Depth", "0")], None)
        )
        .is_err());
        assert!(validate(
            ProviderKind::Webdav,
            DAV,
            &request("DELETE", &format!("{DAV}/{name}"), &[], None)
        )
        .is_err());
        assert!(validate(
            ProviderKind::Webdav,
            DAV,
            &request("GET", &format!("{DAV}/{name}"), &[], None)
        )
        .is_err());
        assert!(validate(
            ProviderKind::Dropbox,
            DROPBOX,
            &dropbox_download(DROPBOX, &name)
        )
        .is_err());

        let delete = serde_json::json!({"path": format!("{DROPBOX}/{JOURNAL}")}).to_string();
        assert!(validate(
            ProviderKind::Dropbox,
            DROPBOX,
            &request(
                "POST",
                DROPBOX_API_DELETE,
                &[("Dropbox-API-Arg", delete.as_str())],
                None
            )
        )
        .is_err());
        assert!(validate(
            ProviderKind::Dropbox,
            DROPBOX,
            &request("POST", "https://api.dropboxapi.com/oauth2/token", &[], None)
        )
        .is_err());

        let content = ("Content-Type", "application/json;charset=utf-8");
        assert!(validate(
            ProviderKind::Webdav,
            DAV,
            &request(
                "PUT",
                &journal,
                &[
                    content,
                    ("If-None-Match", "*"),
                    ("Accept", "application/json")
                ],
                Some("{}")
            )
        )
        .is_ok());
        assert!(validate(
            ProviderKind::Webdav,
            DAV,
            &request(
                "PUT",
                &journal,
                &[content, ("If-None-Match", "*"), ("X-Custom", "value")],
                Some("{}")
            )
        )
        .is_err());
        let upload = serde_json::json!({
            "path": format!("{DROPBOX}/{JOURNAL}"),
            "mode": "add",
            "autorename": false,
            "strict_conflict": true
        })
        .to_string();
        assert!(validate(
            ProviderKind::Dropbox,
            DROPBOX,
            &request(
                "POST",
                "https://content.dropboxapi.com/2/files/upload",
                &[
                    ("Content-Type", "application/octet-stream"),
                    ("Dropbox-API-Arg", upload.as_str()),
                    ("Accept", "application/json"),
                ],
                Some("{}")
            )
        )
        .is_ok());
    }

    #[test]
    fn restricts_webdav_and_requires_conditional_writes() {
        let url = "https://dav.example.test/books/minima-journal-v2.json";
        let content = ("Content-Type", "application/json;charset=utf-8");
        assert!(validate(ProviderKind::Webdav, DAV, &request("GET", url, &[], None)).is_ok());
        assert!(validate(
            ProviderKind::Webdav,
            DAV,
            &request("PUT", url, &[content, ("If-Match", "\"rev\"")], Some("{}"))
        )
        .is_ok());
        assert!(validate(
            ProviderKind::Webdav,
            DAV,
            &request("PUT", url, &[content], Some("{}"))
        )
        .is_err());
        assert!(validate(
            ProviderKind::Webdav,
            DAV,
            &request("PUT", url, &[content, ("If-Match", "*")], Some("{}"))
        )
        .is_err());
        assert!(validate(
            ProviderKind::Webdav,
            DAV,
            &request(
                "GET",
                "https://other.example.test/books/minima-journal-v2.json",
                &[],
                None
            )
        )
        .is_err());
        assert!(validate(
            ProviderKind::Webdav,
            DAV,
            &request("GET", url, &[("Cookie", "secret")], None)
        )
        .is_err());
    }

    #[test]
    fn restricts_binary_webdav_to_immutable_objects() {
        let name = format!("minima-book-v1-{}.epub", "a".repeat(64));
        let url = format!("{DAV}/{name}");
        let content = ("Content-Type", "application/epub+zip");
        assert!(validate_for(
            ProviderKind::Webdav,
            DAV,
            &request("GET", &url, &[], None),
            true
        )
        .is_ok());
        assert!(validate_for(
            ProviderKind::Webdav,
            DAV,
            &request(
                "PUT",
                &url,
                &[content, ("If-None-Match", "*")],
                Some("AA==")
            ),
            true
        )
        .is_ok());
        assert!(validate_for(
            ProviderKind::Webdav,
            DAV,
            &request(
                "PUT",
                &url,
                &[content, ("If-Match", "\"rev\"")],
                Some("AA==")
            ),
            true
        )
        .is_err());
        assert!(validate_for(
            ProviderKind::Webdav,
            DAV,
            &request("PUT", &url, &[content], Some("AA==")),
            true
        )
        .is_err());
        assert!(validate_for(
            ProviderKind::Webdav,
            DAV,
            &request(
                "GET",
                &format!("https://other.example.test/books/{name}"),
                &[],
                None
            ),
            true
        )
        .is_err());
        assert!(validate_for(
            ProviderKind::Webdav,
            DAV,
            &request(
                "GET",
                &format!("https://dav.example.test/other/{name}"),
                &[],
                None
            ),
            true
        )
        .is_err());
        assert!(validate_for(
            ProviderKind::Webdav,
            DAV,
            &request("GET", &format!("{DAV}/{JOURNAL}"), &[], None),
            true
        )
        .is_err());
        assert!(validate_for(
            ProviderKind::Webdav,
            DAV,
            &request("GET", &url, &[], None),
            false
        )
        .is_err());
        assert!(object_name("minima-book-v1-ABC.epub", true, false).is_err());
    }

    #[test]
    fn restricts_binary_dropbox_to_create_only_and_scoped_path() {
        let name = format!("minima-book-v1-{}.epub", "b".repeat(64));
        let content = ("Content-Type", "application/octet-stream");
        let upload = "https://content.dropboxapi.com/2/files/upload";
        let download = "https://content.dropboxapi.com/2/files/download";
        let arg = serde_json::json!({"path":format!("{DROPBOX}/{name}"),"mode":"add","autorename":false,"strict_conflict":true}).to_string();
        let get = serde_json::json!({"path":format!("{DROPBOX}/{name}")}).to_string();
        assert!(validate_for(
            ProviderKind::Dropbox,
            DROPBOX,
            &request(
                "POST",
                upload,
                &[content, ("Dropbox-API-Arg", &arg)],
                Some("AA==")
            ),
            true
        )
        .is_ok());
        assert!(validate_for(
            ProviderKind::Dropbox,
            DROPBOX,
            &request("POST", download, &[("Dropbox-API-Arg", &get)], None),
            true
        )
        .is_ok());
        let update = arg.replace("\"add\"", "{\".tag\":\"update\",\"update\":\"123\"}");
        assert!(validate_for(
            ProviderKind::Dropbox,
            DROPBOX,
            &request(
                "POST",
                upload,
                &[content, ("Dropbox-API-Arg", &update)],
                Some("AA==")
            ),
            true
        )
        .is_err());
        let outside = get.replace("/Books/", "/Other/");
        assert!(validate_for(
            ProviderKind::Dropbox,
            DROPBOX,
            &request("POST", download, &[("Dropbox-API-Arg", &outside)], None),
            true
        )
        .is_err());
        assert!(validate_for(
            ProviderKind::Dropbox,
            DROPBOX,
            &request("POST", upload, &[content, ("Dropbox-API-Arg", &arg)], None),
            true
        )
        .is_err());
    }

    #[test]
    fn binary_payload_is_not_interpreted_as_utf8() {
        assert_eq!(decode_publication("AP+A").unwrap(), vec![0, 255, 128]);
        assert!(decode_publication("").is_err());
        assert!(decode_publication("invalid!").is_err());
    }

    #[test]
    fn legacy_v1_journal_is_download_only_on_both_providers() {
        let v1_dav = format!("{DAV}/{JOURNAL_V1_READ_ONLY}");
        let json = ("Content-Type", "application/json;charset=utf-8");
        // WebDAV: a download is allowed; PUT (conditional or create-only) and
        // DELETE of the v1 name are refused with the typed InvalidRequest code.
        assert!(validate(
            ProviderKind::Webdav,
            DAV,
            &request("GET", &v1_dav, &[], None)
        )
        .is_ok());
        for refused in [
            request("PUT", &v1_dav, &[json, ("If-Match", "\"rev\"")], Some("{}")),
            request("PUT", &v1_dav, &[json, ("If-None-Match", "*")], Some("{}")),
            request("DELETE", &v1_dav, &[], None),
        ] {
            assert_eq!(
                validate(ProviderKind::Webdav, DAV, &refused)
                    .unwrap_err()
                    .code,
                SyncErrorCode::InvalidRequest
            );
        }
        // v2 stays writable with its existing preconditions.
        let v2_dav = format!("{DAV}/{JOURNAL}");
        assert!(validate(
            ProviderKind::Webdav,
            DAV,
            &request("PUT", &v2_dav, &[json, ("If-None-Match", "*")], Some("{}"))
        )
        .is_ok());
        // Any other journal-looking name is still refused, for reads too.
        for other in [
            "minima-journal-v3.json",
            "minima-journal.json",
            "minima-journal-v1.json.bak",
        ] {
            let url = format!("{DAV}/{other}");
            assert_eq!(
                validate(ProviderKind::Webdav, DAV, &request("GET", &url, &[], None))
                    .unwrap_err()
                    .code,
                SyncErrorCode::InvalidRequest,
                "{other}"
            );
        }

        // Dropbox: download allowed, upload (add or update) and delete refused.
        let content = ("Content-Type", "application/octet-stream");
        let download_url = "https://content.dropboxapi.com/2/files/download";
        let upload_url = "https://content.dropboxapi.com/2/files/upload";
        let read = format!(r#"{{"path":"{DROPBOX}/{JOURNAL_V1_READ_ONLY}"}}"#);
        assert!(validate(
            ProviderKind::Dropbox,
            DROPBOX,
            &request(
                "POST",
                download_url,
                &[("Dropbox-API-Arg", read.as_str())],
                None
            )
        )
        .is_ok());
        let add = format!(
            r#"{{"path":"{DROPBOX}/{JOURNAL_V1_READ_ONLY}","mode":"add","autorename":false,"strict_conflict":true}}"#
        );
        let update = format!(
            r#"{{"path":"{DROPBOX}/{JOURNAL_V1_READ_ONLY}","mode":{{".tag":"update","update":"rev1"}},"autorename":false,"strict_conflict":true}}"#
        );
        for arg in [add.as_str(), update.as_str()] {
            assert_eq!(
                validate(
                    ProviderKind::Dropbox,
                    DROPBOX,
                    &request(
                        "POST",
                        upload_url,
                        &[content, ("Dropbox-API-Arg", arg)],
                        Some("{}")
                    )
                )
                .unwrap_err()
                .code,
                SyncErrorCode::InvalidRequest
            );
        }
        assert_eq!(
            validate(
                ProviderKind::Dropbox,
                DROPBOX,
                &request(
                    "POST",
                    DROPBOX_API_DELETE,
                    &[content, ("Dropbox-API-Arg", read.as_str())],
                    Some("{}")
                )
            )
            .unwrap_err()
            .code,
            SyncErrorCode::InvalidRequest
        );
    }

    #[test]
    fn restricts_dropbox_to_journal_and_strict_creation() {
        let content = ("Content-Type", "application/octet-stream");
        let url = "https://content.dropboxapi.com/2/files/upload";
        let good = r#"{"path":"/Books/minima-journal-v2.json","mode":"add","autorename":false,"strict_conflict":true}"#;
        let bad = r#"{"path":"/Books/minima-journal-v2.json","mode":"overwrite","autorename":false,"strict_conflict":true}"#;
        assert!(validate(
            ProviderKind::Dropbox,
            DROPBOX,
            &request(
                "POST",
                url,
                &[content, ("Dropbox-API-Arg", good)],
                Some("{}")
            )
        )
        .is_ok());
        assert!(validate(
            ProviderKind::Dropbox,
            DROPBOX,
            &request(
                "POST",
                url,
                &[content, ("Dropbox-API-Arg", bad)],
                Some("{}")
            )
        )
        .is_err());
        assert!(validate(
            ProviderKind::Dropbox,
            DROPBOX,
            &request(
                "POST",
                DROPBOX_API_DELETE,
                &[content, ("Dropbox-API-Arg", good)],
                Some("{}")
            )
        )
        .is_err());
    }

    // ------------------------------------------------------------------
    // Native-only builder
    // ------------------------------------------------------------------

    #[test]
    fn native_builder_allows_propfind_and_probe_objects_only() {
        let propfind = native_propfind("HTTPS://DAV.Example.Test:443//books/").unwrap();
        assert_eq!(propfind.method, "PROPFIND");
        assert_eq!(propfind.url, DAV);
        assert_eq!(propfind.headers.get("depth").map(String::as_str), Some("0"));
        assert!(propfind.body.is_none());

        let name = probe_name();
        let put = native_probe(
            ProviderKind::Webdav,
            DAV,
            NativeOperation::ProbePut,
            &name,
            Some("{}"),
            Precondition::CreateOnly,
        )
        .unwrap();
        assert_eq!(put.method, "PUT");
        assert_eq!(put.url, format!("{DAV}/{name}"));
        assert_eq!(
            put.headers.get("if-none-match").map(String::as_str),
            Some("*")
        );
        assert_eq!(put.body.as_deref(), Some("{}"));

        let conditional = native_probe(
            ProviderKind::Webdav,
            DAV,
            NativeOperation::ProbePut,
            &name,
            Some("{}"),
            Precondition::Match("\"rev\""),
        )
        .unwrap();
        assert_eq!(
            conditional.headers.get("if-match").map(String::as_str),
            Some("\"rev\"")
        );

        assert_eq!(
            native_probe(
                ProviderKind::Webdav,
                DAV,
                NativeOperation::ProbeGet,
                &name,
                None,
                Precondition::None,
            )
            .unwrap()
            .method,
            "GET"
        );
        assert_eq!(
            native_probe(
                ProviderKind::Webdav,
                DAV,
                NativeOperation::ProbeDelete,
                &name,
                None,
                Precondition::None,
            )
            .unwrap()
            .method,
            "DELETE"
        );

        let upload = native_probe(
            ProviderKind::Dropbox,
            DROPBOX,
            NativeOperation::DropboxProbeUpload,
            &name,
            Some("probe"),
            Precondition::None,
        )
        .unwrap();
        assert_eq!(upload.method, "POST");
        assert_eq!(upload.url, "https://content.dropboxapi.com/2/files/upload");
        assert_eq!(upload.body.as_deref(), Some("probe"));
        let arg: serde_json::Value =
            serde_json::from_str(upload.headers.get("dropbox-api-arg").unwrap()).unwrap();
        assert_eq!(arg["path"], format!("{DROPBOX}/{name}"));

        let download = native_probe(
            ProviderKind::Dropbox,
            DROPBOX,
            NativeOperation::DropboxProbeDownload,
            &name,
            None,
            Precondition::None,
        )
        .unwrap();
        assert_eq!(
            download.url,
            "https://content.dropboxapi.com/2/files/download"
        );

        let delete = native_probe(
            ProviderKind::Dropbox,
            DROPBOX,
            NativeOperation::DropboxProbeDelete,
            &name,
            None,
            Precondition::None,
        )
        .unwrap();
        assert_eq!(delete.url, DROPBOX_API_DELETE);
        let arg: serde_json::Value =
            serde_json::from_str(delete.headers.get("dropbox-api-arg").unwrap()).unwrap();
        assert_eq!(arg["path"], format!("{DROPBOX}/{name}"));

        let uppercase = format!("{PROBE_PREFIX}{}", "A".repeat(32));
        let short = format!("{PROBE_PREFIX}abc");
        for object in [uppercase.as_str(), short.as_str(), JOURNAL, ""] {
            assert_eq!(
                native_probe(
                    ProviderKind::Webdav,
                    DAV,
                    NativeOperation::ProbeGet,
                    object,
                    None,
                    Precondition::None,
                )
                .unwrap_err()
                .code,
                SyncErrorCode::InvalidRequest,
                "{object:?}"
            );
        }

        let oversized = "x".repeat(MAX_PROBE_BODY + 1);
        assert_eq!(
            native_probe(
                ProviderKind::Webdav,
                DAV,
                NativeOperation::ProbePut,
                &name,
                Some(&oversized),
                Precondition::CreateOnly,
            )
            .unwrap_err()
            .code,
            SyncErrorCode::InvalidRequest
        );

        assert_eq!(
            native_probe(
                ProviderKind::Webdav,
                DAV,
                NativeOperation::DropboxProbeDelete,
                &name,
                None,
                Precondition::None,
            )
            .unwrap_err()
            .code,
            SyncErrorCode::InvalidRequest
        );
        assert_eq!(
            native_probe(
                ProviderKind::Dropbox,
                DROPBOX,
                NativeOperation::ProbeGet,
                &name,
                None,
                Precondition::None,
            )
            .unwrap_err()
            .code,
            SyncErrorCode::InvalidRequest
        );
    }

    #[test]
    fn native_builder_accepts_a_probe_revision_update_only_for_the_probe_object() {
        let name = probe_name();
        let update = native_probe(
            ProviderKind::Dropbox,
            DROPBOX,
            NativeOperation::DropboxProbeUpdate { rev: "rev1" },
            &name,
            Some("probe-update"),
            Precondition::None,
        )
        .unwrap();
        assert_eq!(update.method, "POST");
        assert_eq!(update.url, "https://content.dropboxapi.com/2/files/upload");
        assert_eq!(
            update.headers.get("content-type").map(String::as_str),
            Some("application/octet-stream")
        );
        assert_eq!(update.body.as_deref(), Some("probe-update"));
        let arg: serde_json::Value =
            serde_json::from_str(update.headers.get("dropbox-api-arg").unwrap()).unwrap();
        assert_eq!(arg["path"], format!("{DROPBOX}/{name}"));
        assert_eq!(arg["mode"][".tag"], "update");
        assert_eq!(arg["mode"]["update"], "rev1");
        assert_eq!(arg["autorename"], false);
        assert_eq!(arg["strict_conflict"], true);

        for (rev, object, body, precondition) in [
            ("", name.as_str(), Some("probe-update"), Precondition::None),
            (
                "rev with space",
                name.as_str(),
                Some("probe-update"),
                Precondition::None,
            ),
            ("rev1", JOURNAL, Some("probe-update"), Precondition::None),
            ("rev1", name.as_str(), None, Precondition::None),
            (
                "rev1",
                name.as_str(),
                Some("probe-update"),
                Precondition::Match("\"rev1\""),
            ),
        ] {
            assert_eq!(
                native_probe(
                    ProviderKind::Dropbox,
                    DROPBOX,
                    NativeOperation::DropboxProbeUpdate { rev },
                    object,
                    body,
                    precondition,
                )
                .unwrap_err()
                .code,
                SyncErrorCode::InvalidRequest,
                "{rev:?} {object:?}"
            );
        }

        assert_eq!(
            native_probe(
                ProviderKind::Webdav,
                DAV,
                NativeOperation::DropboxProbeUpdate { rev: "rev1" },
                &name,
                Some("probe-update"),
                Precondition::None,
            )
            .unwrap_err()
            .code,
            SyncErrorCode::InvalidRequest
        );

        // The create-only upload cannot be turned into a conditional update by
        // attaching a precondition; that is a separate crate-private operation.
        assert_eq!(
            native_probe(
                ProviderKind::Dropbox,
                DROPBOX,
                NativeOperation::DropboxProbeUpload,
                &name,
                Some("probe-update"),
                Precondition::Match("\"rev1\""),
            )
            .unwrap_err()
            .code,
            SyncErrorCode::InvalidRequest
        );
    }

    #[test]
    fn caller_validation_cannot_reach_the_probe_object_or_native_delete() {
        let content = ("Content-Type", "application/octet-stream");
        let upload = "https://content.dropboxapi.com/2/files/upload";
        let name = probe_name();
        for mode in [
            serde_json::json!("add"),
            serde_json::json!({ ".tag": "update", "update": "rev1" }),
        ] {
            let arg = serde_json::json!({
                "path": format!("{DROPBOX}/{name}"),
                "mode": mode,
                "autorename": false,
                "strict_conflict": true,
            })
            .to_string();
            assert_eq!(
                validate(
                    ProviderKind::Dropbox,
                    DROPBOX,
                    &request(
                        "POST",
                        upload,
                        &[content, ("Dropbox-API-Arg", &arg)],
                        Some("{}")
                    )
                )
                .unwrap_err()
                .code,
                SyncErrorCode::InvalidRequest
            );
        }
        let delete = serde_json::json!({"path": format!("{DROPBOX}/{name}")}).to_string();
        assert_eq!(
            validate(
                ProviderKind::Dropbox,
                DROPBOX,
                &request(
                    "POST",
                    DROPBOX_API_DELETE,
                    &[("Dropbox-API-Arg", &delete)],
                    None
                )
            )
            .unwrap_err()
            .code,
            SyncErrorCode::InvalidRequest
        );
    }

    // ------------------------------------------------------------------
    // Resolution: policy before credential, header synthesis, session
    // ------------------------------------------------------------------

    #[test]
    fn policy_failure_returns_invalid_request_without_loading_a_credential() {
        let harness = harness(
            ProviderKind::Webdav,
            DAV,
            Verification::Verified,
            1,
            Some(&basic()),
        );
        let journal = format!("{DAV}/{JOURNAL}");
        let invalid_requests = [
            request(
                "GET",
                "https://other.example.test/books/minima-journal-v2.json",
                &[],
                None,
            ),
            request(
                "PUT",
                &journal,
                &[("Content-Type", "application/json;charset=utf-8")],
                Some("{}"),
            ),
            request("GET", &journal, &[("Cookie", "secret")], None),
            request("GET", &journal, &[("If-Match", "\"rev\"")], None),
        ];
        for invalid in invalid_requests {
            let error =
                block_on(
                    harness
                        .state
                        .prepare(ProviderKind::Webdav, 1, DAV, &invalid, false),
                )
                .unwrap_err();
            assert_eq!(
                error.code,
                SyncErrorCode::InvalidRequest,
                "{:?}",
                invalid.url
            );
        }
        assert_eq!(harness.backend.reads(), 0);
    }

    #[test]
    fn valid_request_loads_one_credential_and_synthesises_one_sensitive_header() {
        let harness_basic = harness(
            ProviderKind::Webdav,
            DAV,
            Verification::Verified,
            1,
            Some(&basic()),
        );
        let prepared = block_on(harness_basic.state.prepare(
            ProviderKind::Webdav,
            1,
            DAV,
            &journal_get(DAV),
            false,
        ))
        .unwrap();
        assert_eq!(harness_basic.backend.reads(), 1);
        assert_eq!(harness_basic.sender.calls(), 0);
        let values: Vec<&HeaderValue> = prepared.headers.get_all(AUTHORIZATION).iter().collect();
        assert_eq!(values.len(), 1);
        assert!(values[0].is_sensitive());
        assert_eq!(
            values[0].to_str().unwrap(),
            format!("Basic {}", STANDARD.encode("user:pass"))
        );

        let harness_bearer = harness(
            ProviderKind::Webdav,
            DAV,
            Verification::Verified,
            1,
            Some(&bearer()),
        );
        let prepared = block_on(harness_bearer.state.prepare(
            ProviderKind::Webdav,
            1,
            DAV,
            &journal_get(DAV),
            false,
        ))
        .unwrap();
        assert_eq!(harness_bearer.backend.reads(), 1);
        assert_eq!(harness_bearer.sender.calls(), 0);
        assert_eq!(
            prepared
                .headers
                .get(AUTHORIZATION)
                .unwrap()
                .to_str()
                .unwrap(),
            "Bearer sentinel-bearer"
        );

        let harness_dropbox = harness(
            ProviderKind::Dropbox,
            DROPBOX,
            Verification::Verified,
            1,
            Some(&refresh()),
        );
        let grant = current_grant(&harness_dropbox.state, ProviderKind::Dropbox);
        harness_dropbox
            .tokens
            .store(&grant, &fixture_token("sl.FIXTURE-ACCESS", Some(14_400)));
        let prepared = block_on(harness_dropbox.state.prepare(
            ProviderKind::Dropbox,
            1,
            DROPBOX,
            &dropbox_download(DROPBOX, JOURNAL),
            false,
        ))
        .unwrap();
        assert_eq!(harness_dropbox.backend.reads(), 1);
        assert_eq!(harness_dropbox.sender.calls(), 0);
        let header = prepared.headers.get(AUTHORIZATION).unwrap();
        assert!(header.is_sensitive());
        assert_eq!(header.to_str().unwrap(), "Bearer sl.FIXTURE-ACCESS");
    }

    #[test]
    fn dropbox_request_injects_the_resolved_access_token_never_the_refresh_token() {
        let harness = harness(
            ProviderKind::Dropbox,
            DROPBOX,
            Verification::Verified,
            1,
            Some(&refresh()),
        );
        let grant = current_grant(&harness.state, ProviderKind::Dropbox);
        harness
            .tokens
            .store(&grant, &fixture_token("sl.FIXTURE-ACCESS", Some(14_400)));
        let prepared = block_on(harness.state.prepare(
            ProviderKind::Dropbox,
            1,
            DROPBOX,
            &dropbox_download(DROPBOX, JOURNAL),
            false,
        ))
        .unwrap();
        assert_eq!(harness.sender.calls(), 0);
        let header = prepared.headers.get(AUTHORIZATION).unwrap();
        assert!(header.is_sensitive());
        assert_eq!(header.to_str().unwrap(), "Bearer sl.FIXTURE-ACCESS");
        assert!(!header.to_str().unwrap().contains("sentinel-refresh"));
    }

    #[test]
    fn dropbox_access_token_is_reused_until_expiry_then_refreshed_once() {
        let harness = harness(
            ProviderKind::Dropbox,
            DROPBOX,
            Verification::Verified,
            1,
            Some(&refresh()),
        );
        let grant = current_grant(&harness.state, ProviderKind::Dropbox);
        harness
            .tokens
            .store(&grant, &fixture_token("sl.FIXTURE-ACCESS", Some(10)));
        for _ in 0..2 {
            let prepared = block_on(harness.state.prepare(
                ProviderKind::Dropbox,
                1,
                DROPBOX,
                &dropbox_download(DROPBOX, JOURNAL),
                false,
            ))
            .unwrap();
            assert_eq!(
                prepared
                    .headers
                    .get(AUTHORIZATION)
                    .unwrap()
                    .to_str()
                    .unwrap(),
                "Bearer sl.FIXTURE-ACCESS"
            );
        }
        assert_eq!(harness.sender.calls(), 0);

        harness.clock.advance(Duration::from_secs(11));
        harness.sender.set_reply(ExchangeError::Transport);
        let error = block_on(harness.state.provider_request(
            ProviderKind::Dropbox,
            1,
            DROPBOX,
            &dropbox_download(DROPBOX, JOURNAL),
        ))
        .err()
        .expect("the expired token forces a failed refresh");
        assert_eq!(error.code, SyncErrorCode::ProviderRequestFailed);
        assert_eq!(harness.sender.calls(), 1);
        assert_eq!(harness.state.client.sent(), 0);
        let form = harness.sender.form(0);
        assert!(form.contains("grant_type=refresh_token"));
        assert!(form.contains("refresh_token=sentinel-refresh"));
        assert!(form.contains("client_id=public-client-key"));
    }

    #[test]
    fn dropbox_refresh_failures_map_to_reauthorization_or_provider_failure() {
        let reauthorization = harness(
            ProviderKind::Dropbox,
            DROPBOX,
            Verification::Verified,
            1,
            Some(&refresh()),
        );
        reauthorization
            .sender
            .set_reply(ExchangeError::ReauthorizationRequired);
        let error = block_on(reauthorization.state.provider_request(
            ProviderKind::Dropbox,
            1,
            DROPBOX,
            &dropbox_download(DROPBOX, JOURNAL),
        ))
        .err()
        .expect("a revoked grant fails the refresh");
        assert_eq!(error.code, SyncErrorCode::ReauthorizationRequired);
        assert_eq!(reauthorization.sender.calls(), 1);
        assert_eq!(reauthorization.state.client.sent(), 0);

        let transport = harness(
            ProviderKind::Dropbox,
            DROPBOX,
            Verification::Verified,
            1,
            Some(&refresh()),
        );
        transport.sender.set_reply(ExchangeError::Transport);
        let error = block_on(transport.state.provider_request(
            ProviderKind::Dropbox,
            1,
            DROPBOX,
            &dropbox_download(DROPBOX, JOURNAL),
        ))
        .err()
        .expect("a transport failure fails the refresh");
        assert_eq!(error.code, SyncErrorCode::ProviderRequestFailed);
        assert_eq!(transport.sender.calls(), 1);
        assert_eq!(transport.state.client.sent(), 0);
    }

    #[test]
    fn session_change_during_token_resolution_is_stale_without_sending() {
        let harness = harness(
            ProviderKind::Dropbox,
            DROPBOX,
            Verification::Verified,
            1,
            Some(&refresh()),
        );
        harness.sender.set_delay(60);
        let session = harness.session.clone();
        let advanced = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(15));
            session.advance()
        });
        let error = block_on(harness.state.prepare(
            ProviderKind::Dropbox,
            1,
            DROPBOX,
            &dropbox_download(DROPBOX, JOURNAL),
            false,
        ))
        .unwrap_err();
        assert_eq!(error.code, SyncErrorCode::StaleSession);
        assert_eq!(harness.sender.calls(), 1);
        assert_eq!(harness.state.client.sent(), 0);
        assert_eq!(advanced.join().unwrap(), 2);
    }

    /// Resolve the native grant currently published by the request state.
    fn current_grant(state: &SyncRequestState<TestTokenSender>, kind: ProviderKind) -> String {
        let guard = state.provider.lock().unwrap();
        guard
            .snapshot()
            .unwrap()
            .into_iter()
            .find(|row| row.kind == kind)
            .and_then(|row| row.grant_id)
            .expect("a current grant")
    }

    #[test]
    fn request_uses_the_current_grant_key_and_ignores_a_stale_grant_token() {
        let harness = harness(
            ProviderKind::Dropbox,
            DROPBOX,
            Verification::Verified,
            1,
            Some(&refresh()),
        );
        let old_grant = current_grant(&harness.state, ProviderKind::Dropbox);
        let replacement = "b".repeat(32);
        {
            let mut store = harness.state.provider.lock().unwrap();
            let row = store
                .snapshot()
                .unwrap()
                .into_iter()
                .find(|row| row.kind == ProviderKind::Dropbox)
                .unwrap();
            assert!(store
                .activate_grant_owned(&row, &replacement)
                .unwrap()
                .is_some());
        }
        let address = CredentialAddress::new(ProviderKey::Dropbox, &replacement).unwrap();
        assert_eq!(
            harness.state.secrets.store(&address, &refresh()),
            SecretOutcome::Stored
        );
        harness
            .tokens
            .seed(&replacement, &fixture_token("sl.REPLACEMENT", Some(60)));
        // A stale lifecycle seeding the previous grant must not displace the
        // replacement's slot, and a request for the replacement must not read
        // the old grant's token.
        harness
            .tokens
            .store(&old_grant, &fixture_token("sl.STALE", Some(60)));

        let prepared = block_on(harness.state.prepare(
            ProviderKind::Dropbox,
            1,
            DROPBOX,
            &dropbox_download(DROPBOX, JOURNAL),
            false,
        ))
        .unwrap();
        assert_eq!(
            prepared
                .headers
                .get(AUTHORIZATION)
                .unwrap()
                .to_str()
                .unwrap(),
            "Bearer sl.REPLACEMENT"
        );
        assert_eq!(
            harness.sender.calls(),
            0,
            "the current grant token is reused"
        );
        assert_eq!(harness.state.client.sent(), 0);
    }

    #[test]
    fn stale_text_success_is_suppressed() {
        let harness = harness(
            ProviderKind::Dropbox,
            DROPBOX,
            Verification::Verified,
            1,
            Some(&refresh()),
        );
        let grant = current_grant(&harness.state, ProviderKind::Dropbox);
        harness
            .tokens
            .store(&grant, &fixture_token("sl.FIXTURE-ACCESS", Some(60)));
        let (entered, release) = stub_transport(
            &harness.state.client,
            StubResult::Text(Ok(Response {
                status: 200,
                headers: BTreeMap::new(),
                body: "provider-body-sentinel".to_owned(),
            })),
        );
        let changer = advance_while_in_flight(harness.session.clone(), entered, release);

        let error = match block_on(harness.state.provider_request(
            ProviderKind::Dropbox,
            1,
            DROPBOX,
            &dropbox_download(DROPBOX, JOURNAL),
        )) {
            Ok(_) => panic!("a stale text success must not be returned"),
            Err(error) => error,
        };
        assert_eq!(changer.join().unwrap(), 2);
        assert_eq!(error.code, SyncErrorCode::StaleSession);
        assert!(!error.message.contains("provider-body-sentinel"));
        // The preflight gate still resolved the cached token and credential.
        assert_eq!(harness.sender.calls(), 0);
        assert_eq!(
            harness.state.client.sent(),
            0,
            "the seam opens no provider socket"
        );
    }

    #[test]
    fn stale_transport_error_is_suppressed() {
        let harness = harness(
            ProviderKind::Dropbox,
            DROPBOX,
            Verification::Verified,
            1,
            Some(&refresh()),
        );
        let grant = current_grant(&harness.state, ProviderKind::Dropbox);
        harness
            .tokens
            .store(&grant, &fixture_token("sl.FIXTURE-ACCESS", Some(60)));
        let (entered, release) = stub_transport(
            &harness.state.client,
            StubResult::Text(Err(SyncError::new(SyncErrorCode::Offline))),
        );
        let changer = advance_while_in_flight(harness.session.clone(), entered, release);

        let error = match block_on(harness.state.provider_request(
            ProviderKind::Dropbox,
            1,
            DROPBOX,
            &dropbox_download(DROPBOX, JOURNAL),
        )) {
            Ok(_) => panic!("a stale transport error must not be returned"),
            Err(error) => error,
        };
        changer.join().unwrap();
        assert_eq!(error.code, SyncErrorCode::StaleSession);
        assert_ne!(
            error.code,
            SyncErrorCode::Offline,
            "a stale offline classification is replaced, not trusted"
        );
        assert_eq!(harness.state.client.sent(), 0);
    }

    #[test]
    fn stale_binary_result_is_suppressed() {
        let name = format!("minima-book-v1-{}.epub", "b".repeat(64));
        for (label, reply) in [
            (
                "success",
                Ok(BinaryResponse {
                    status: 200,
                    encoded: "AP+A".to_owned(),
                }),
            ),
            (
                "provider status",
                Ok(BinaryResponse {
                    status: 409,
                    encoded: String::new(),
                }),
            ),
        ] {
            let harness = harness(
                ProviderKind::Dropbox,
                DROPBOX,
                Verification::Verified,
                1,
                Some(&refresh()),
            );
            let grant = current_grant(&harness.state, ProviderKind::Dropbox);
            harness
                .tokens
                .store(&grant, &fixture_token("sl.FIXTURE-ACCESS", Some(60)));
            let (entered, release) =
                stub_transport(&harness.state.client, StubResult::Binary(reply));
            let changer = advance_while_in_flight(harness.session.clone(), entered, release);

            let error = match block_on(harness.state.provider_binary(
                ProviderKind::Dropbox,
                1,
                DROPBOX,
                &dropbox_download(DROPBOX, &name),
            )) {
                Ok(_) => panic!("{label}: a stale binary result must not be returned"),
                Err(error) => error,
            };
            changer.join().unwrap();
            assert_eq!(error.code, SyncErrorCode::StaleSession, "{label}");
            assert!(!error.message.contains("AP+A"), "{label}");
            assert_eq!(
                harness.state.client.sent(),
                0,
                "{label}: the seam opens no provider socket"
            );
        }
    }

    #[test]
    fn classified_connection_failure_maps_to_offline() {
        // Bind and drop a loopback port so the connection attempt is refused
        // locally; no provider or internet destination is contacted.
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        let prepared = PreparedRequest {
            method: Method::GET,
            url: Url::parse(&format!("https://127.0.0.1:{port}/")).unwrap(),
            headers: HeaderMap::new(),
            body: None,
        };
        let error = block_on(SyncHttp::new().unwrap().send_raw(prepared)).unwrap_err();
        let value = serde_json::to_value(&error).unwrap();
        assert_eq!(value["code"], "offline");
        assert!(!error.message.contains("127.0.0.1"));
        assert!(!error.message.contains(&port.to_string()));

        // An unknown failure (here a request-builder rejection) is not guessed
        // to be unreachability and keeps the generic provider code.
        let builder_error =
            block_on(SyncHttp::new().unwrap().client.get("not a url").send()).unwrap_err();
        assert!(!builder_error.is_connect());
        assert_eq!(
            classify_transport(&builder_error).code,
            SyncErrorCode::ProviderRequestFailed
        );
    }

    #[test]
    fn offline_and_journal_contention_are_fixed_distinct_codes() {
        let offline = SyncError::new(SyncErrorCode::Offline);
        let contention = SyncError::new(SyncErrorCode::Contention);
        let journal = SyncError::new(SyncErrorCode::JournalContention);
        assert!(!offline.message.is_empty());
        assert!(!journal.message.is_empty());
        assert!(offline.message.len() <= 256);
        assert_eq!(serde_json::to_value(offline).unwrap()["code"], "offline");
        assert_eq!(
            serde_json::to_value(journal).unwrap()["code"],
            "journal-contention"
        );
        assert_ne!(
            journal.message, contention.message,
            "exhausted journal CAS is not the settings contention code"
        );
    }

    #[test]
    fn the_refresh_token_is_never_rendered_or_injected() {
        let harness = harness(
            ProviderKind::Dropbox,
            DROPBOX,
            Verification::Verified,
            1,
            Some(&refresh()),
        );
        harness
            .sender
            .set_reply(ExchangeError::ReauthorizationRequired);
        let error = block_on(harness.state.prepare(
            ProviderKind::Dropbox,
            1,
            DROPBOX,
            &dropbox_download(DROPBOX, JOURNAL),
            false,
        ))
        .unwrap_err();
        assert!(!format!("{error:?}").contains("sentinel-refresh"));
        assert!(!error.message.contains("sentinel-refresh"));
        // The refresh token leaves the process only in the refresh-grant form.
        assert!(harness
            .sender
            .form(0)
            .contains("refresh_token=sentinel-refresh"));

        let grant = current_grant(&harness.state, ProviderKind::Dropbox);
        harness
            .tokens
            .store(&grant, &fixture_token("sl.ACCESS", Some(60)));
        let prepared = block_on(harness.state.prepare(
            ProviderKind::Dropbox,
            1,
            DROPBOX,
            &dropbox_download(DROPBOX, JOURNAL),
            false,
        ))
        .unwrap();
        let header = prepared
            .headers
            .get(AUTHORIZATION)
            .unwrap()
            .to_str()
            .unwrap();
        assert_eq!(header, "Bearer sl.ACCESS");
        assert!(!header.contains("sentinel-refresh"));
        assert!(!format!("{:?}", harness.tokens).contains("sl.ACCESS"));
    }

    #[test]
    fn request_credential_uses_the_current_grant_and_never_the_legacy_entry() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("minima.sqlite3");
        let mut store = SyncProviderStore::open(&path).unwrap();
        assert!(store
            .approve(ProviderKind::Webdav, DAV, None, None)
            .unwrap());
        let first = store.snapshot().unwrap().remove(0);
        assert!(store.record_verification_success(&first).unwrap());
        let first_address = grant_address(&mut store, ProviderKind::Webdav);

        let (backend, secrets) = backend_and_secrets();
        let old = SecretCredential::WebdavBasic {
            username: "old".into(),
            password: "old".into(),
        };
        assert_eq!(secrets.store(&first_address, &old), SecretOutcome::Stored);

        // A replacement grant at the same destination gets its own address.
        let current = store.snapshot().unwrap().remove(0);
        assert!(store
            .approve(ProviderKind::Webdav, DAV, None, Some(&current))
            .unwrap());
        let second = store.snapshot().unwrap().remove(0);
        assert!(store.record_verification_success(&second).unwrap());
        let second_address = grant_address(&mut store, ProviderKind::Webdav);
        assert_ne!(first_address.id(), second_address.id());
        assert_eq!(
            secrets.store(&second_address, &basic()),
            SecretOutcome::Stored
        );

        // A legacy provider-wide entry with the old bytes must not be consulted.
        let legacy_payload = backend
            .entries
            .lock()
            .unwrap()
            .get(&first_address.account())
            .cloned()
            .expect("old entry exists");
        backend
            .entries
            .lock()
            .unwrap()
            .insert(ProviderKey::Webdav.account().to_string(), legacy_payload);

        let (state, _, _, _) = request_state(store, secrets, SyncSessionCounter::new(1));
        let row = state.approved_row(ProviderKind::Webdav).unwrap();
        assert_eq!(block_on(state.load_credential(&row)).unwrap(), basic());
    }

    #[test]
    fn a_grantless_row_never_falls_back_to_the_legacy_entry() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("minima.sqlite3");
        let mut store = SyncProviderStore::open(&path).unwrap();
        assert!(store
            .approve(ProviderKind::Webdav, DAV, None, None)
            .unwrap());
        let row = store.snapshot().unwrap().remove(0);
        assert!(store.record_verification_success(&row).unwrap());
        rusqlite::Connection::open(&path)
            .unwrap()
            .execute("UPDATE sync_provider SET grant_id = NULL", [])
            .unwrap();

        let (backend, secrets) = backend_and_secrets();
        let decoy = CredentialAddress::new(ProviderKey::Webdav, "decoy").unwrap();
        assert_eq!(secrets.store(&decoy, &basic()), SecretOutcome::Stored);
        let payload = backend
            .entries
            .lock()
            .unwrap()
            .get(&decoy.account())
            .cloned()
            .unwrap();
        backend
            .entries
            .lock()
            .unwrap()
            .insert(ProviderKey::Webdav.account().to_string(), payload);

        let (state, _, _, _) = request_state(store, secrets, SyncSessionCounter::new(1));
        let row = state.approved_row(ProviderKind::Webdav).unwrap();
        let error = block_on(state.load_credential(&row)).unwrap_err();
        assert_eq!(error.code, SyncErrorCode::CredentialAbsent);
    }

    #[test]
    fn credential_scheme_must_match_the_provider_kind() {
        assert_eq!(
            authorization_header(ProviderKind::Dropbox, &bearer())
                .unwrap_err()
                .code,
            SyncErrorCode::InvalidCredential
        );
        assert_eq!(
            authorization_header(ProviderKind::Webdav, &refresh())
                .unwrap_err()
                .code,
            SyncErrorCode::InvalidCredential
        );
    }

    #[test]
    fn stale_session_is_rejected_without_loading_a_credential_or_sending() {
        let harness = harness(
            ProviderKind::Webdav,
            DAV,
            Verification::Verified,
            1,
            Some(&basic()),
        );
        let error =
            block_on(
                harness
                    .state
                    .prepare(ProviderKind::Webdav, 0, DAV, &journal_get(DAV), false),
            )
            .unwrap_err();
        assert_eq!(error.code, SyncErrorCode::StaleSession);
        assert_eq!(harness.backend.reads(), 0);
        assert_eq!(harness.state.client.sent(), 0);
    }

    fn native(
        method: &str,
        url: &str,
        headers: &[(&str, &str)],
        body: Option<&str>,
    ) -> NativeRequest {
        NativeRequest {
            method: method.to_string(),
            url: url.to_string(),
            headers: headers
                .iter()
                .map(|(name, value)| (name.to_string(), value.to_string()))
                .collect(),
            body: body.map(str::to_string),
        }
    }

    fn propfind(url: &str) -> NativeRequest {
        native("PROPFIND", url, &[("depth", "1")], None)
    }

    #[test]
    fn native_requests_pass_the_same_gates_in_the_same_order_before_any_credential() {
        let request = propfind("https://dav.example.test/books/");
        let stale = harness(
            ProviderKind::Webdav,
            DAV,
            Verification::Verified,
            1,
            Some(&basic()),
        );
        let error = block_on(
            stale
                .state
                .prepare_native(ProviderKind::Webdav, 0, DAV, &request),
        )
        .unwrap_err();
        assert_eq!(error.code, SyncErrorCode::StaleSession);

        let mismatch = block_on(stale.state.prepare_native(
            ProviderKind::Webdav,
            1,
            "https://dav.example.test/other",
            &request,
        ))
        .unwrap_err();
        assert_eq!(mismatch.code, SyncErrorCode::DestinationMismatch);

        let unverified = harness(
            ProviderKind::Webdav,
            DAV,
            Verification::Unverified,
            1,
            Some(&basic()),
        );
        let error = block_on(unverified.state.prepare_native(
            ProviderKind::Webdav,
            1,
            DAV,
            &request,
        ))
        .unwrap_err();
        assert_eq!(error.code, SyncErrorCode::Unverified);

        let legacy = legacy_harness(
            ProviderKind::Webdav,
            DAV,
            Verification::Verified,
            1,
            Some(&basic()),
        );
        let error = block_on(
            legacy
                .state
                .prepare_native(ProviderKind::Webdav, 1, DAV, &request),
        )
        .unwrap_err();
        assert_eq!(error.code, SyncErrorCode::Unapproved);

        let absent = harness(ProviderKind::Webdav, DAV, Verification::Verified, 1, None);
        let error = block_on(
            absent
                .state
                .prepare_native(ProviderKind::Webdav, 1, DAV, &request),
        )
        .unwrap_err();
        assert_eq!(error.code, SyncErrorCode::CredentialAbsent);

        for harness in [&stale, &unverified, &legacy] {
            assert_eq!(harness.backend.reads(), 0);
            assert_eq!(harness.state.client.sent(), 0);
        }
    }

    #[test]
    fn a_native_request_outside_the_listing_policy_is_refused_before_any_credential() {
        let dav = harness(
            ProviderKind::Webdav,
            DAV,
            Verification::Verified,
            1,
            Some(&basic()),
        );
        let inside = "https://dav.example.test/books/a/";
        let hostile = [
            native("PUT", inside, &[], Some("x")),
            native("DELETE", inside, &[], None),
            native("POST", inside, &[], None),
            native("GET", inside, &[], Some("x")),
            native("MKCOL", inside, &[], None),
            native(
                "PROPFIND",
                "https://other.example.test/books/",
                &[("depth", "1")],
                None,
            ),
            native(
                "PROPFIND",
                "http://dav.example.test/books/",
                &[("depth", "1")],
                None,
            ),
            native(
                "PROPFIND",
                "https://dav.example.test:8443/books/",
                &[("depth", "1")],
                None,
            ),
            native(
                "PROPFIND",
                "https://dav.example.test/books-evil/",
                &[("depth", "1")],
                None,
            ),
            native(
                "PROPFIND",
                "https://dav.example.test/other/",
                &[("depth", "1")],
                None,
            ),
            native(
                "PROPFIND",
                "https://dav.example.test/books/%2e%2e/other/",
                &[("depth", "1")],
                None,
            ),
            native(
                "PROPFIND",
                "https://dav.example.test/books/?x=1",
                &[("depth", "1")],
                None,
            ),
            native(
                "PROPFIND",
                "https://user@dav.example.test/books/",
                &[("depth", "1")],
                None,
            ),
            native("PROPFIND", inside, &[("depth", "infinity")], None),
            native(
                "PROPFIND",
                inside,
                &[("depth", "1"), ("authorization", "Bearer x")],
                None,
            ),
            native("GET", inside, &[("range", "bytes=0-9")], None),
            native("GET", inside, &[("if-match", "\"e\"")], None),
            native(
                "PROPFIND",
                inside,
                &[("depth", "1")],
                Some(&"x".repeat(MAX_NATIVE_BODY + 1)),
            ),
            native("GET", inside, &[("depth", "1")], None),
        ];
        for request in &hostile {
            let error = block_on(
                dav.state
                    .prepare_native(ProviderKind::Webdav, 1, DAV, request),
            )
            .unwrap_err();
            assert_eq!(error.code, SyncErrorCode::InvalidRequest, "{request:?}");
        }
        let dropbox = harness(
            ProviderKind::Dropbox,
            DROPBOX,
            Verification::Verified,
            1,
            Some(&refresh()),
        );
        for request in [
            native(
                "POST",
                "https://content.dropboxapi.com/2/files/download",
                &[],
                None,
            ),
            native("POST", DROPBOX_API_DELETE, &[], None),
            native(
                "POST",
                "https://api.dropboxapi.com/2/files/list_folder/get_latest_cursor",
                &[],
                None,
            ),
            native("GET", DROPBOX_LIST_FOLDER, &[], None),
            native("PROPFIND", DROPBOX_LIST_FOLDER, &[("depth", "1")], None),
        ] {
            let error = block_on(dropbox.state.prepare_native(
                ProviderKind::Dropbox,
                1,
                DROPBOX,
                &request,
            ))
            .unwrap_err();
            assert_eq!(error.code, SyncErrorCode::InvalidRequest, "{request:?}");
        }
        assert_eq!(dav.backend.reads(), 0);
        assert_eq!(dropbox.backend.reads(), 0);
        assert_eq!(dav.state.client.sent(), 0);
    }

    #[test]
    fn a_native_listing_request_gets_one_sensitive_authorization_header() {
        let dav = harness(
            ProviderKind::Webdav,
            DAV,
            Verification::Verified,
            1,
            Some(&basic()),
        );
        for request in [
            propfind("https://dav.example.test/books"),
            native(
                "PROPFIND",
                "https://dav.example.test/books/Calibre/",
                &[("depth", "1"), ("content-type", "application/xml")],
                Some("<propfind/>"),
            ),
            native(
                "PROPFIND",
                "https://dav.example.test/books/a%20b/",
                &[("depth", "0")],
                None,
            ),
        ] {
            let prepared =
                block_on(
                    dav.state
                        .prepare_native(ProviderKind::Webdav, 1, DAV, &request),
                )
                .unwrap();
            let authorization = prepared.headers.get(AUTHORIZATION).unwrap();
            assert!(authorization.is_sensitive());
            assert_eq!(prepared.headers.get_all(AUTHORIZATION).iter().count(), 1);
            assert_eq!(prepared.body, request.body.clone().map(String::into_bytes));
        }
        assert_eq!(dav.backend.reads(), 3);
    }

    /// Release a stubbed transport once it is in flight, without changing authority.
    fn release_when_in_flight(
        entered: std::sync::mpsc::Receiver<()>,
        release: std::sync::mpsc::Sender<()>,
    ) -> std::thread::JoinHandle<()> {
        std::thread::spawn(move || {
            entered
                .recv_timeout(Duration::from_secs(5))
                .expect("the transport is in flight");
            release.send(()).expect("release the transport");
        })
    }

    fn native_reply(status: u16) -> NativeReply {
        NativeReply {
            status,
            body: b"body".to_vec(),
            over_limit: false,
        }
    }

    fn dav_harness() -> Harness {
        harness(
            ProviderKind::Webdav,
            DAV,
            Verification::Verified,
            1,
            Some(&basic()),
        )
    }

    #[test]
    fn a_native_reply_passes_through_whatever_its_status_except_401() {
        for status in [200, 207, 403, 404, 423, 429, 500] {
            let harness = dav_harness();
            let (entered, release) = stub_transport(
                &harness.state.client,
                StubResult::Native(Ok(native_reply(status))),
            );
            let released = release_when_in_flight(entered, release);
            let reply = block_on(harness.state.native_send(
                ProviderKind::Webdav,
                1,
                DAV,
                &propfind("https://dav.example.test/books/"),
                1024,
            ))
            .unwrap();
            released.join().unwrap();
            assert_eq!(
                reply,
                native_reply(status),
                "a {status} is the caller's to read"
            );
        }
        let harness = dav_harness();
        let (entered, release) = stub_transport(
            &harness.state.client,
            StubResult::Native(Ok(native_reply(401))),
        );
        let released = release_when_in_flight(entered, release);
        let error = block_on(harness.state.native_send(
            ProviderKind::Webdav,
            1,
            DAV,
            &propfind("https://dav.example.test/books/"),
            1024,
        ))
        .unwrap_err();
        released.join().unwrap();
        assert_eq!(error.code, SyncErrorCode::ReauthorizationRequired);
    }

    #[test]
    fn an_over_limit_native_reply_is_a_reply_not_an_error() {
        let harness = dav_harness();
        let over = NativeReply {
            status: 207,
            body: Vec::new(),
            over_limit: true,
        };
        let (entered, release) =
            stub_transport(&harness.state.client, StubResult::Native(Ok(over.clone())));
        let released = release_when_in_flight(entered, release);
        let reply = block_on(harness.state.native_send(
            ProviderKind::Webdav,
            1,
            DAV,
            &propfind("https://dav.example.test/books/"),
            16,
        ))
        .unwrap();
        released.join().unwrap();
        assert_eq!(reply, over);
    }

    #[test]
    fn a_native_result_that_completes_after_the_session_changed_is_discarded() {
        let results = [
            Ok(native_reply(207)),
            Ok(native_reply(401)),
            Ok(native_reply(403)),
            Err(SyncError::new(SyncErrorCode::Offline)),
            Err(SyncError::new(SyncErrorCode::ProviderRequestFailed)),
        ];
        for scripted in results {
            let harness = dav_harness();
            let (entered, release) =
                stub_transport(&harness.state.client, StubResult::Native(scripted.clone()));
            let changer = advance_while_in_flight(harness.session.clone(), entered, release);
            let error = match block_on(harness.state.native_send(
                ProviderKind::Webdav,
                1,
                DAV,
                &propfind("https://dav.example.test/books/"),
                1024,
            )) {
                Ok(_) => panic!("a stale native success must not be returned: {scripted:?}"),
                Err(error) => error,
            };
            assert_eq!(changer.join().unwrap(), 2);
            assert_eq!(error.code, SyncErrorCode::StaleSession, "{scripted:?}");
            assert_eq!(harness.state.client.sent(), 0, "the seam opens no socket");
        }
    }

    fn dropbox_read(arg: &str, headers: &[(&str, &str)]) -> NativeRequest {
        let mut request = native("POST", DROPBOX_DOWNLOAD, headers, None);
        request
            .headers
            .insert("dropbox-api-arg".to_string(), arg.to_string());
        request
    }

    #[test]
    fn the_native_policy_accepts_exactly_the_read_requests() {
        let arg = r#"{"path":"rev:0a1B2c"}"#;
        for ok in [
            dropbox_read(arg, &[]),
            dropbox_read(arg, &[("range", "bytes=0-0")]),
            dropbox_read(arg, &[("range", "bytes=100-5242979")]),
            dropbox_read(arg, &[("accept", "*/*")]),
        ] {
            assert!(
                native_parts(ProviderKind::Dropbox, "/Books", &ok).is_ok(),
                "{ok:?}"
            );
        }
        let span = MAX_RANGE_READ;
        let too_wide = format!("bytes=0-{span}");
        let dropbox_bad = [
            dropbox_read(r#"{"path":"/Books/a.epub"}"#, &[]),
            dropbox_read(r#"{"path":"rev:"}"#, &[]),
            dropbox_read(r#"{"path":"rev:a b"}"#, &[]),
            dropbox_read(r#"{"path":"rev:a/b"}"#, &[]),
            dropbox_read(r#"{"path":"id:abc"}"#, &[]),
            dropbox_read(r#"{"path":"rev:abc","rev":"x"}"#, &[]),
            dropbox_read(r#"["rev:abc"]"#, &[]),
            dropbox_read("not json", &[]),
            dropbox_read(arg, &[("range", too_wide.as_str())]),
            dropbox_read(arg, &[("range", "bytes=5-4")]),
            dropbox_read(arg, &[("range", "bytes=0-")]),
            dropbox_read(arg, &[("range", "bytes=-5")]),
            dropbox_read(arg, &[("range", "bytes=0-1,4-5")]),
            dropbox_read(arg, &[("range", "BYTES=0-1")]),
            dropbox_read(arg, &[("range", "items=0-1")]),
            dropbox_read(arg, &[("range", "bytes=1000000000000000-1000000000000001")]),
            dropbox_read(arg, &[("if-match", "\"e\"")]),
            dropbox_read(arg, &[("content-type", "application/json")]),
            dropbox_read(arg, &[("authorization", "Bearer x")]),
            native("POST", DROPBOX_DOWNLOAD, &[], Some("x")),
            native("POST", DROPBOX_DOWNLOAD, &[], None),
            native("GET", DROPBOX_DOWNLOAD, &[("dropbox-api-arg", arg)], None),
            native(
                "POST",
                "https://content.dropboxapi.com/2/files/upload",
                &[("dropbox-api-arg", arg)],
                None,
            ),
            native(
                "POST",
                "https://content.dropboxapi.com/2/files/get_temporary_link",
                &[("dropbox-api-arg", arg)],
                None,
            ),
        ];
        for request in &dropbox_bad {
            assert!(
                native_parts(ProviderKind::Dropbox, "/Books", request).is_err(),
                "{request:?}"
            );
        }
        // A listing request may not borrow the read headers.
        assert!(native_parts(
            ProviderKind::Dropbox,
            "/Books",
            &native(
                "POST",
                DROPBOX_LIST_FOLDER,
                &[("range", "bytes=0-1")],
                Some(r#"{"path":"/Books"}"#)
            )
        )
        .is_err());

        let file = "https://dav.example.test/books/A/B%20C/d.EPUB";
        for ok in [
            native("GET", file, &[], None),
            native("GET", file, &[("range", "bytes=0-9")], None),
            native(
                "GET",
                file,
                &[
                    ("range", "bytes=0-9"),
                    ("if-match", "\"abc\""),
                    ("accept", "*/*"),
                ],
                None,
            ),
            native("GET", "https://dav.example.test/books/a.epub", &[], None),
        ] {
            assert!(
                native_parts(ProviderKind::Webdav, DAV, &ok).is_ok(),
                "{ok:?}"
            );
        }
        for bad in [
            native("GET", file, &[("if-match", "W/\"abc\"")], None),
            native("GET", file, &[("if-match", "abc")], None),
            native("GET", file, &[("if-match", "*")], None),
            native("GET", file, &[("if-none-match", "*")], None),
            native("GET", file, &[("range", too_wide.as_str())], None),
            native("GET", file, &[("range", "bytes=0-1,5-6")], None),
            native("GET", file, &[("content-type", "text/plain")], None),
            native("GET", file, &[("dropbox-api-arg", "{}")], None),
            native("GET", file, &[("depth", "1")], None),
            native("GET", file, &[("authorization", "Basic x")], None),
            native("GET", file, &[], Some("x")),
            native("get", file, &[], None),
            native("HEAD", file, &[], None),
            native("POST", file, &[], None),
        ] {
            assert!(
                native_parts(ProviderKind::Webdav, DAV, &bad).is_err(),
                "{bad:?}"
            );
        }
    }

    fn read_reply(status: u16, body: ReadBody) -> ReadReply {
        ReadReply {
            status,
            content_range: None,
            etag: None,
            body,
        }
    }

    fn webdav_read(range: Option<&str>) -> NativeRequest {
        let mut headers = vec![("if-match", "\"e1\"")];
        if let Some(range) = range {
            headers.push(("range", range));
        }
        native(
            "GET",
            "https://dav.example.test/books/a.epub",
            &headers,
            None,
        )
    }

    #[test]
    fn a_native_read_passes_the_same_gates_and_bounds_its_limit_before_any_credential() {
        let request = webdav_read(Some("bytes=0-9"));
        let range = ReadMode::Range {
            content_range: "bytes 0-9/100",
        };
        // The limit is the caller's own bound, refused before a gate or a credential.
        for (mode, limit) in [
            (range, 0),
            (range, MAX_RANGE_READ + 1),
            (ReadMode::Whole, 0),
            (ReadMode::Whole, MAX_PUBLICATION_BYTES + 1),
        ] {
            let harness = dav_harness();
            let error = block_on(harness.state.native_read(
                ProviderKind::Webdav,
                1,
                DAV,
                &request,
                mode,
                limit,
                None,
            ))
            .unwrap_err();
            assert_eq!(error.code, SyncErrorCode::InvalidRequest, "{limit}");
            assert_eq!(harness.backend.reads(), 0);
        }
        // Then the gates, in the same order as a listing: session first.
        let stale = block_on(dav_harness().state.native_read(
            ProviderKind::Webdav,
            9,
            "https://other.example.test/x",
            &request,
            range,
            10,
            None,
        ))
        .unwrap_err();
        assert_eq!(stale.code, SyncErrorCode::StaleSession);
        // A request outside the policy never reaches a credential or the transport.
        let harness = dav_harness();
        let outside = native("GET", "https://dav.example.test/other/a.epub", &[], None);
        let error = block_on(harness.state.native_read(
            ProviderKind::Webdav,
            1,
            DAV,
            &outside,
            ReadMode::Whole,
            10,
            None,
        ))
        .unwrap_err();
        assert_eq!(error.code, SyncErrorCode::InvalidRequest);
        assert_eq!(harness.backend.reads(), 0);
        assert_eq!(harness.state.client.sent(), 0);
    }

    #[test]
    fn a_native_read_reply_is_the_callers_to_read_except_401_and_a_stale_result() {
        let range = ReadMode::Range {
            content_range: "bytes 0-9/100",
        };
        let replies = [
            read_reply(206, ReadBody::Read(vec![7; 10])),
            read_reply(200, ReadBody::Skipped),
            read_reply(206, ReadBody::OverLimit),
            read_reply(403, ReadBody::Skipped),
            read_reply(404, ReadBody::Skipped),
            read_reply(412, ReadBody::Skipped),
            read_reply(416, ReadBody::Skipped),
        ];
        for scripted in replies {
            let harness = dav_harness();
            let (entered, release) = stub_transport(
                &harness.state.client,
                StubResult::Read(Ok(scripted.clone())),
            );
            let released = release_when_in_flight(entered, release);
            let reply = block_on(harness.state.native_read(
                ProviderKind::Webdav,
                1,
                DAV,
                &webdav_read(Some("bytes=0-9")),
                range,
                10,
                None,
            ))
            .unwrap();
            released.join().unwrap();
            assert_eq!(reply, scripted);
        }
        let harness = dav_harness();
        let (entered, release) = stub_transport(
            &harness.state.client,
            StubResult::Read(Ok(read_reply(401, ReadBody::Skipped))),
        );
        let released = release_when_in_flight(entered, release);
        let error = block_on(harness.state.native_read(
            ProviderKind::Webdav,
            1,
            DAV,
            &webdav_read(None),
            ReadMode::Whole,
            10,
            None,
        ))
        .unwrap_err();
        released.join().unwrap();
        assert_eq!(error.code, SyncErrorCode::ReauthorizationRequired);

        // A result that lands after the generation changed is discarded, success or not.
        let results = [
            Ok(read_reply(206, ReadBody::Read(vec![0; 10]))),
            Ok(read_reply(200, ReadBody::Skipped)),
            Ok(read_reply(401, ReadBody::Skipped)),
            Err(SyncError::new(SyncErrorCode::Offline)),
        ];
        for scripted in results {
            let harness = dav_harness();
            let (entered, release) =
                stub_transport(&harness.state.client, StubResult::Read(scripted.clone()));
            let changer = advance_while_in_flight(harness.session.clone(), entered, release);
            let outcome = block_on(harness.state.native_read(
                ProviderKind::Webdav,
                1,
                DAV,
                &webdav_read(Some("bytes=0-9")),
                range,
                10,
                None,
            ));
            assert_eq!(changer.join().unwrap(), 2);
            assert_eq!(
                outcome.unwrap_err().code,
                SyncErrorCode::StaleSession,
                "{scripted:?}"
            );
        }
    }

    /// A reply head and the start of a body. `declared` is the Content-Length and
    /// `sent` how many body bytes the server writes before it hangs up, so a client
    /// that reads a body it should have skipped fails on the missing bytes.
    fn partial_reply(
        status_line: &str,
        content_range: Option<&str>,
        declared: usize,
        sent: usize,
    ) -> Vec<u8> {
        let mut head = format!(
            "HTTP/1.1 {status_line}\r\nContent-Length: {declared}\r\nConnection: close\r\n"
        );
        if let Some(range) = content_range {
            head.push_str(&format!("Content-Range: {range}\r\n"));
        }
        head.push_str("\r\n");
        let mut out = head.into_bytes();
        out.extend(std::iter::repeat(b'x').take(sent));
        out
    }

    fn read_head(
        response: Vec<u8>,
        mode: ReadMode<'_>,
        limit: usize,
    ) -> Result<ReadReply, SyncError> {
        let url = serve_once(response);
        block_on(async move {
            let reply = reqwest::Client::new().get(url).send().await.unwrap();
            read_response(reply, mode, limit, None).await
        })
    }

    #[test]
    fn a_book_object_read_is_inside_the_publication_policy_of_both_providers() {
        let id = "a".repeat(64);
        for (kind, destination) in [
            (ProviderKind::Dropbox, "/Books"),
            (ProviderKind::Webdav, DAV),
        ] {
            let request = publication_read_request(kind, destination, &id).unwrap();
            assert!(
                validate_for(kind, destination, &request, true).is_ok(),
                "{kind:?}"
            );
        }
        let harness = dav_harness();
        let scripted = read_reply(404, ReadBody::Skipped);
        let (entered, release) = stub_transport(
            &harness.state.client,
            StubResult::Read(Ok(scripted.clone())),
        );
        let released = release_when_in_flight(entered, release);
        let reply = block_on(
            harness
                .state
                .object_read(ProviderKind::Webdav, 1, DAV, &id, None),
        );
        released.join().unwrap();
        assert_eq!(reply.unwrap(), scripted);
    }

    #[test]
    fn the_sink_hears_every_chunk_of_a_whole_read_and_the_declared_length() {
        for (response, declared) in [
            (with_length(60, 60), Some(60)),
            (chunked(&[20, 20, 20]), None),
        ] {
            // The fixtures answer 207; a whole read reads the body of a 200 only.
            let mut response = response;
            response[9..12].copy_from_slice(b"200");
            let url = serve_once(response);
            let heard = Mutex::new(Vec::new());
            let sink = |received: u64, total: Option<u64>| {
                heard.lock().unwrap().push((received, total));
            };
            let reply = block_on(async {
                let reply = reqwest::Client::new().get(url).send().await.unwrap();
                read_response(reply, ReadMode::Whole, 60, Some(&sink)).await
            })
            .unwrap();
            assert_eq!(reply.body, ReadBody::Read(vec![b'x'; 60]));
            let heard = heard.into_inner().unwrap();
            assert_eq!(heard.first(), Some(&(0, declared)));
            assert_eq!(heard.last(), Some(&(60, declared)));
            assert!(heard.windows(2).all(|pair| pair[0].0 <= pair[1].0));
        }
    }

    #[test]
    fn the_head_decides_whether_a_body_is_read_at_all() {
        let range = ReadMode::Range {
            content_range: "bytes 0-9/100",
        };
        // A server that ignores the range and starts a 10 MiB body: nothing is read
        // (the hang-up after 100 bytes would be a provider failure if it were).
        let whole = read_head(
            partial_reply("200 OK", None, 10 * 1024 * 1024, 100),
            range,
            10,
        )
        .unwrap();
        assert_eq!(whole.status, 200);
        assert_eq!(whole.body, ReadBody::Skipped);
        // The exact partial reply is read.
        let exact = read_head(
            partial_reply("206 Partial Content", Some("bytes 0-9/100"), 10, 10),
            range,
            10,
        )
        .unwrap();
        assert_eq!(exact.content_range.as_deref(), Some("bytes 0-9/100"));
        assert_eq!(exact.body, ReadBody::Read(vec![b'x'; 10]));
        // Any other 206 head is not read, and the head is still reported.
        for other in [
            Some("bytes 0-9/101"),
            Some("bytes 1-10/100"),
            Some("bytes */100"),
            None,
        ] {
            let reply = read_head(
                partial_reply("206 Partial Content", other, 10, 3),
                range,
                10,
            )
            .unwrap();
            assert_eq!(reply.status, 206, "{other:?}");
            assert_eq!(reply.content_range.as_deref(), other);
            assert_eq!(reply.body, ReadBody::Skipped, "{other:?}");
        }
        // Errors are heads only.
        for status in [
            "404 Not Found",
            "412 Precondition Failed",
            "416 Range Not Satisfiable",
        ] {
            let reply = read_head(partial_reply(status, None, 500, 5), range, 10).unwrap();
            assert_eq!(reply.body, ReadBody::Skipped, "{status}");
        }
        // A whole read reads a 200 and nothing else.
        let file = read_head(partial_reply("200 OK", None, 40, 40), ReadMode::Whole, 40).unwrap();
        assert_eq!(file.body, ReadBody::Read(vec![b'x'; 40]));
        let ignored = read_head(
            partial_reply("206 Partial Content", Some("bytes 0-9/100"), 10, 2),
            ReadMode::Whole,
            40,
        )
        .unwrap();
        assert_eq!(ignored.body, ReadBody::Skipped);
    }

    /// A canned reply with extra header lines, for the headers a read keeps.
    fn reply_with(status_line: &str, headers: &[&str], body: &[u8]) -> Vec<u8> {
        let mut head = format!(
            "HTTP/1.1 {status_line}\r\nContent-Length: {}\r\nConnection: close\r\n",
            body.len()
        );
        for header in headers {
            head.push_str(header);
            head.push_str("\r\n");
        }
        head.push_str("\r\n");
        let mut out = head.into_bytes();
        out.extend_from_slice(body);
        out
    }

    #[test]
    fn a_read_keeps_the_etag_and_refuses_a_body_in_another_coding() {
        let whole = |headers: &[&str]| {
            read_head(
                reply_with("200 OK", headers, b"0123456789"),
                ReadMode::Whole,
                10,
            )
        };
        let tagged = whole(&["ETag: \"e1\""]).unwrap();
        assert_eq!(tagged.etag.as_deref(), Some("\"e1\""));
        assert_eq!(tagged.body, ReadBody::Read(b"0123456789".to_vec()));
        assert_eq!(whole(&[]).unwrap().etag, None);
        let long = format!("ETag: \"{}\"", "e".repeat(300));
        assert_eq!(whole(&[long.as_str()]).unwrap().etag, None, "bounded");
        // Absent or identity is the file's own bytes; anything else is not.
        assert!(whole(&["Content-Encoding: identity"]).is_ok());
        assert!(whole(&["Content-Encoding: IDENTITY"]).is_ok());
        for coding in ["gzip", "br", "deflate", "identity, gzip", ""] {
            let error = whole(&[&format!("Content-Encoding: {coding}")]).unwrap_err();
            assert_eq!(
                error.code,
                SyncErrorCode::ProviderRequestFailed,
                "{coding:?}"
            );
        }
        // Only a reply that would have been read is judged by its coding.
        let skipped = read_head(
            reply_with("404 Not Found", &["Content-Encoding: gzip"], b"nope"),
            ReadMode::Whole,
            10,
        )
        .unwrap();
        assert_eq!(skipped.body, ReadBody::Skipped);
    }

    #[test]
    fn a_conflict_keeps_its_small_error_body_and_nothing_else_does() {
        let range = ReadMode::Range {
            content_range: "bytes 0-9/100",
        };
        let detail = br#"{"error":{".tag":"path","path":{".tag":"not_found"}}}"#;
        let conflict = read_head(
            reply_with("409 Conflict", &["Content-Type: application/json"], detail),
            range,
            10,
        )
        .unwrap();
        assert_eq!(conflict.status, 409);
        assert_eq!(conflict.body, ReadBody::Detail(detail.to_vec()));
        // An error body over 4 KiB is not kept, whatever it says.
        let huge = vec![b'x'; 5000];
        let skipped = read_head(reply_with("409 Conflict", &[], &huge), range, 10).unwrap();
        assert_eq!(skipped.body, ReadBody::Skipped);
        for status in [
            "404 Not Found",
            "412 Precondition Failed",
            "500 Server Error",
        ] {
            let other = read_head(reply_with(status, &[], b"body"), range, 10).unwrap();
            assert_eq!(other.body, ReadBody::Skipped, "{status}");
        }
    }

    #[test]
    fn the_content_range_unit_is_case_insensitive_and_the_numbers_are_exact() {
        assert_eq!(parse_content_range("bytes 0-9/100"), Some((0, 9, 100)));
        assert_eq!(parse_content_range("BYTES 0-9/100"), Some((0, 9, 100)));
        assert_eq!(parse_content_range("  Bytes 0-9/100 \t"), Some((0, 9, 100)));
        for malformed in [
            "",
            "bytes",
            "bytes 0-9",
            "bytes 0-9/*",
            "bytes */100",
            "bytes -9/100",
            "bytes 0--9/100",
            "bytes 0 - 9/100",
            "bytes 0-9 /100",
            "bytes 0-9/1 00",
            "bytes +0-9/100",
            "bytes 0-9/1e2",
            "items 0-9/100",
            "bytes 0-9/1000000000000000",
            "bytes  0-9/100",
        ] {
            assert_eq!(parse_content_range(malformed), None, "{malformed:?}");
        }
        assert!(content_range_matches(
            Some(" BYTES 0-9/100 "),
            "bytes 0-9/100"
        ));
        for wrong in [
            Some("bytes 0-9/101"),
            Some("bytes 1-9/100"),
            Some("bytes 0-8/100"),
            None,
        ] {
            assert!(!content_range_matches(wrong, "bytes 0-9/100"), "{wrong:?}");
        }
        assert!(!content_range_matches(Some("bytes 0-9/100"), "garbage"));
    }

    #[test]
    fn a_whole_read_may_take_longer_for_a_larger_file_but_never_unboundedly() {
        let range = ReadMode::Range {
            content_range: "bytes 0-9/100",
        };
        assert_eq!(read_deadline(range, 10), Duration::from_secs(60));
        assert_eq!(
            read_deadline(range, MAX_RANGE_READ),
            Duration::from_secs(60)
        );
        let mib = 1024 * 1024;
        assert_eq!(read_deadline(ReadMode::Whole, 1), Duration::from_secs(60));
        assert_eq!(
            read_deadline(ReadMode::Whole, 10 * mib),
            Duration::from_secs(70)
        );
        assert_eq!(
            read_deadline(ReadMode::Whole, MAX_PUBLICATION_BYTES),
            Duration::from_secs(110)
        );
        // Whatever the limit, a read ends within ten minutes.
        assert_eq!(
            read_deadline(ReadMode::Whole, usize::MAX),
            READ_MAX_DEADLINE
        );
        // A stalled server is ended by the idle timeout well before that.
        assert!(READ_IDLE_TIMEOUT < READ_BASE_DEADLINE);
    }

    #[test]
    fn a_body_over_the_limit_is_cut_by_its_declared_length_and_by_the_chunk_loop() {
        let range = ReadMode::Range {
            content_range: "bytes 0-9/100",
        };
        // Declared over the limit although the head is the expected one.
        let declared = read_head(
            partial_reply("206 Partial Content", Some("bytes 0-9/100"), 11, 11),
            range,
            10,
        )
        .unwrap();
        assert_eq!(declared.body, ReadBody::OverLimit);
        // No declared length: the chunks are counted as they arrive.
        let mut chunks = b"HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 0-9/100\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n".to_vec();
        for size in [6usize, 6] {
            chunks.extend_from_slice(format!("{size:x}\r\n").as_bytes());
            chunks.extend(std::iter::repeat(b'x').take(size));
            chunks.extend_from_slice(b"\r\n");
        }
        chunks.extend_from_slice(b"0\r\n\r\n");
        let streamed = read_head(chunks, range, 10).unwrap();
        assert_eq!(streamed.body, ReadBody::OverLimit);
        // A whole read is bounded the same way.
        let whole = read_head(partial_reply("200 OK", None, 41, 41), ReadMode::Whole, 40).unwrap();
        assert_eq!(whole.body, ReadBody::OverLimit);
        // A body that dies mid-way is a provider failure, not a short body.
        let error = read_head(
            partial_reply("206 Partial Content", Some("bytes 0-9/100"), 10, 4),
            range,
            10,
        )
        .unwrap_err();
        assert_eq!(error.code, SyncErrorCode::ProviderRequestFailed);
    }

    /// Serve one canned HTTP response on loopback and return its URL. The
    /// bounded reader is exercised on a real response, so the byte accounting of
    /// the chunk loop is the production code's.
    fn serve_once(response: Vec<u8>) -> String {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            if let Ok((mut socket, _)) = listener.accept() {
                let mut seen = Vec::new();
                let mut buffer = [0u8; 512];
                while !seen.windows(4).any(|window| window == b"\r\n\r\n") {
                    match socket.read(&mut buffer) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => seen.extend_from_slice(&buffer[..n]),
                    }
                }
                let _ = socket.write_all(&response);
            }
        });
        format!("http://{address}/")
    }

    fn chunked(chunks: &[usize]) -> Vec<u8> {
        let mut out =
            b"HTTP/1.1 207 Multi-Status\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n"
                .to_vec();
        for size in chunks {
            out.extend_from_slice(format!("{size:x}\r\n").as_bytes());
            out.extend(std::iter::repeat(b'x').take(*size));
            out.extend_from_slice(b"\r\n");
        }
        out.extend_from_slice(b"0\r\n\r\n");
        out
    }

    fn with_length(length: usize, sent: usize) -> Vec<u8> {
        let mut out = format!(
            "HTTP/1.1 207 Multi-Status\r\nContent-Length: {length}\r\nConnection: close\r\n\r\n"
        )
        .into_bytes();
        out.extend(std::iter::repeat(b'x').take(sent));
        out
    }

    fn read_bounded(response: Vec<u8>, limit: usize) -> Result<Option<Vec<u8>>, SyncError> {
        let url = serve_once(response);
        block_on(async move {
            let reply = reqwest::Client::new().get(url).send().await.unwrap();
            bounded_body_or_overflow(reply, limit, 0, None).await
        })
    }

    #[test]
    fn the_bounded_reader_stops_on_the_declared_length_and_on_the_chunk_loop() {
        // Declared over the limit: refused before a body byte is read.
        assert_eq!(read_bounded(with_length(100, 100), 50).unwrap(), None);
        assert_eq!(read_bounded(with_length(100, 0), 50).unwrap(), None);
        // No declared length: the chunk loop counts what arrives.
        assert_eq!(
            read_bounded(chunked(&[100]), 50).unwrap(),
            None,
            "one chunk over"
        );
        assert_eq!(
            read_bounded(chunked(&[30, 30]), 50).unwrap(),
            None,
            "chunks that add up over"
        );
        // At or under the limit the whole body is returned.
        assert_eq!(
            read_bounded(with_length(50, 50), 50)
                .unwrap()
                .map(|b| b.len()),
            Some(50)
        );
        assert_eq!(
            read_bounded(chunked(&[25, 25]), 50)
                .unwrap()
                .map(|b| b.len()),
            Some(50)
        );
        assert_eq!(read_bounded(chunked(&[]), 50).unwrap(), Some(Vec::new()));
        // A connection that dies mid-body is a provider failure, not a short body.
        let error = read_bounded(with_length(40, 10), 50).unwrap_err();
        assert_eq!(error.code, SyncErrorCode::ProviderRequestFailed);
    }

    #[test]
    fn combined_gate_failures_report_the_first_gate_in_the_normative_order() {
        let wrong = "https://dav.example.test/other";
        let request = propfind("https://dav.example.test/books/");
        let first = |harness: &Harness, session: u64| {
            block_on(
                harness
                    .state
                    .prepare_native(ProviderKind::Webdav, session, wrong, &request),
            )
            .unwrap_err()
            .code
        };
        // A stale session wins over everything behind it.
        let unverified = harness(
            ProviderKind::Webdav,
            DAV,
            Verification::Unverified,
            1,
            Some(&basic()),
        );
        assert_eq!(first(&unverified, 0), SyncErrorCode::StaleSession);
        // Then the provider state, before the destination is compared.
        assert_eq!(first(&unverified, 1), SyncErrorCode::Unverified);
        // Then the destination, before the disclosure consent.
        let legacy = legacy_harness(
            ProviderKind::Webdav,
            DAV,
            Verification::Verified,
            1,
            Some(&basic()),
        );
        assert_eq!(first(&legacy, 1), SyncErrorCode::DestinationMismatch);
        let empty = empty_harness(ProviderKind::Webdav, 1);
        assert_eq!(first(&empty, 0), SyncErrorCode::StaleSession);
        assert_eq!(first(&empty, 1), SyncErrorCode::Unapproved);
        // The same order for the scope that binds saved progress.
        for (harness, session, code) in [
            (&unverified, 0, SyncErrorCode::StaleSession),
            (&unverified, 1, SyncErrorCode::Unverified),
            (&legacy, 1, SyncErrorCode::DestinationMismatch),
            (&empty, 1, SyncErrorCode::Unapproved),
        ] {
            let error = harness
                .state
                .approved_scope(ProviderKind::Webdav, session, wrong)
                .unwrap_err();
            assert_eq!(error.code, code);
        }
        for harness in [&unverified, &legacy, &empty] {
            assert_eq!(
                harness.backend.reads(),
                0,
                "no gate failure loads a credential"
            );
        }
    }

    #[test]
    fn the_scope_names_the_destination_and_the_grant_and_reveals_neither() {
        let one = dav_harness();
        let scope = one
            .state
            .approved_scope(ProviderKind::Webdav, 1, DAV)
            .unwrap();
        assert_eq!(scope.len(), 64);
        assert!(scope.bytes().all(|b| b.is_ascii_hexdigit()));
        assert!(!scope.contains("example") && !scope.contains("books"));
        assert_eq!(
            one.state
                .approved_scope(ProviderKind::Webdav, 1, DAV)
                .unwrap(),
            scope,
            "the same approval gives the same scope"
        );
        assert_eq!(one.backend.reads(), 0, "no credential is loaded");
        let other_account = dav_harness();
        assert_ne!(
            other_account
                .state
                .approved_scope(ProviderKind::Webdav, 1, DAV)
                .unwrap(),
            scope,
            "another grant is another scope"
        );
        let other_folder = harness(
            ProviderKind::Webdav,
            "https://dav.example.test/other",
            Verification::Verified,
            1,
            Some(&basic()),
        );
        assert_ne!(
            other_folder
                .state
                .approved_scope(ProviderKind::Webdav, 1, "https://dav.example.test/other")
                .unwrap(),
            scope
        );
    }

    #[test]
    fn the_native_policy_accepts_exactly_the_listing_requests() {
        let dropbox = |url: &str, body: &str| native("POST", url, &[], Some(body));
        let dropbox_ok = [
            dropbox(
                DROPBOX_LIST_FOLDER,
                r#"{"path":"/Books","recursive":true,"limit":2000}"#,
            ),
            dropbox(DROPBOX_LIST_FOLDER, r#"{"path":"/Books"}"#),
            dropbox(DROPBOX_LIST_FOLDER_CONTINUE, r#"{"cursor":"AAA"}"#),
        ];
        for request in &dropbox_ok {
            assert!(
                native_parts(ProviderKind::Dropbox, "/Books", request).is_ok(),
                "{request:?}"
            );
        }
        assert!(native_parts(
            ProviderKind::Dropbox,
            "/",
            &dropbox(DROPBOX_LIST_FOLDER, r#"{"path":""}"#)
        )
        .is_ok());
        let long_cursor = format!(r#"{{"cursor":"{}"}}"#, "x".repeat(8193));
        let dropbox_bad = [
            dropbox(DROPBOX_LIST_FOLDER, r#"{"path":"/Other"}"#),
            dropbox(DROPBOX_LIST_FOLDER, r#"{"path":"/books"}"#),
            dropbox(DROPBOX_LIST_FOLDER, r#"{"path":"/Books/Sub"}"#),
            dropbox(DROPBOX_LIST_FOLDER, r#"{"path":""}"#),
            dropbox(DROPBOX_LIST_FOLDER, r#"{"recursive":true}"#),
            dropbox(
                DROPBOX_LIST_FOLDER,
                r#"{"path":"/Books","include_media_info":true}"#,
            ),
            dropbox(DROPBOX_LIST_FOLDER, r#"{"path":"/Books","cursor":"x"}"#),
            dropbox(DROPBOX_LIST_FOLDER, r#"{"path":null}"#),
            dropbox(DROPBOX_LIST_FOLDER, r#"["/Books"]"#),
            dropbox(DROPBOX_LIST_FOLDER, "not json"),
            native("POST", DROPBOX_LIST_FOLDER, &[], None),
            dropbox(DROPBOX_LIST_FOLDER_CONTINUE, r#"{"cursor":""}"#),
            dropbox(
                DROPBOX_LIST_FOLDER_CONTINUE,
                r#"{"cursor":"a","path":"/Books"}"#,
            ),
            dropbox(DROPBOX_LIST_FOLDER_CONTINUE, r#"{"path":"/Books"}"#),
            dropbox(DROPBOX_LIST_FOLDER_CONTINUE, r#"{"cursor":7}"#),
            dropbox(DROPBOX_LIST_FOLDER_CONTINUE, &long_cursor),
            native("POST", DROPBOX_LIST_FOLDER_CONTINUE, &[], None),
            native(
                "post",
                DROPBOX_LIST_FOLDER,
                &[],
                Some(r#"{"path":"/Books"}"#),
            ),
        ];
        for request in &dropbox_bad {
            assert!(
                native_parts(ProviderKind::Dropbox, "/Books", request).is_err(),
                "{request:?}"
            );
        }

        let base = "https://dav.example.test/books/";
        for ok in [
            native("PROPFIND", base, &[("depth", "1")], None),
            native("PROPFIND", base, &[("depth", "0")], None),
            native("PROPFIND", "https://dav.example.test/books", &[], None),
            native(
                "PROPFIND",
                "https://dav.example.test/books/A/B%20C/",
                &[("depth", "1"), ("content-type", "application/xml")],
                Some("<propfind/>"),
            ),
            native(
                "PROPFIND",
                "https://dav.example.test/books/a..b/",
                &[("accept", "*/*")],
                None,
            ),
        ] {
            assert!(
                native_parts(ProviderKind::Webdav, DAV, &ok).is_ok(),
                "{ok:?}"
            );
        }
        let hostile = [
            // Encoded separators and dots, in either case of the hex digits.
            "https://dav.example.test/books/a%2fb/",
            "https://dav.example.test/books/a%2Fb/",
            "https://dav.example.test/books/a%5cb/",
            "https://dav.example.test/books/a%5Cb/",
            "https://dav.example.test/books/%2e%2e/",
            "https://dav.example.test/books/%2E%2E/",
            "https://dav.example.test/books/%2e/",
            "https://dav.example.test/books/.%2e/",
            "https://dav.example.test/books/%2e./",
            "https://dav.example.test/books/a/%2e%2e/b/",
            "https://dav.example.test/books/a/../b/",
            "https://dav.example.test/books/a/./b/",
            "https://dav.example.test/books/a\\b/",
            // Not the folder's origin or not below its path.
            "https://dav.example.test/books-evil/",
            "https://dav.example.test/book/",
            "https://dav.example.test/",
            "https://dav.example.test/other/books/",
            "https://dav.example.test:8443/books/",
            "https://other.example.test/books/",
            "http://dav.example.test/books/",
            "https://dav.example.test/books/?q=1",
            "https://dav.example.test/books/#f",
            "https://user:pw@dav.example.test/books/",
        ];
        for url in hostile {
            let request = native("PROPFIND", url, &[("depth", "1")], None);
            assert!(
                native_parts(ProviderKind::Webdav, DAV, &request).is_err(),
                "{url}"
            );
        }
        // Method and header names are matched exactly, in lower or upper case as written.
        for request in [
            native("propfind", base, &[("depth", "1")], None),
            native("Propfind", base, &[("depth", "1")], None),
            native("PROPFIND ", base, &[("depth", "1")], None),
            native("GET", base, &[], None),
            native("HEAD", base, &[], None),
            native("PROPFIND", base, &[("Depth", "1")], None),
            native("PROPFIND", base, &[("DEPTH", "1")], None),
            native("PROPFIND", base, &[("depth", "infinity")], None),
            native("PROPFIND", base, &[("depth", "2")], None),
            native("PROPFIND", base, &[("depth", "")], None),
            native(
                "PROPFIND",
                base,
                &[("Content-Type", "application/xml")],
                None,
            ),
            native("PROPFIND", base, &[("Authorization", "Bearer x")], None),
            native("PROPFIND", base, &[("range", "bytes=0-1")], None),
            native("PROPFIND", base, &[("if-none-match", "*")], None),
            native(
                "PROPFIND",
                base,
                &[("content-type", &"x".repeat(257))],
                None,
            ),
        ] {
            assert!(
                native_parts(ProviderKind::Webdav, DAV, &request).is_err(),
                "{request:?}"
            );
        }
        // A GET names a file, never a collection or a path outside the folder.
        for url in [
            base,
            "https://dav.example.test/books/a.txt",
            "https://dav.example.test/books/a.epub/",
            "https://dav.example.test/books/a.epub?x=1",
            "https://dav.example.test/other/a.epub",
            "https://dav.example.test/books/%2e%2e/a.epub",
            "https://dav.example.test/books/a%2fb.epub",
        ] {
            assert!(
                native_parts(ProviderKind::Webdav, DAV, &native("GET", url, &[], None)).is_err(),
                "{url}"
            );
        }
    }

    #[test]
    fn session_change_during_credential_load_discards_the_credential() {
        let harness = harness(
            ProviderKind::Webdav,
            DAV,
            Verification::Verified,
            1,
            Some(&basic()),
        );
        harness.backend.set_delay(60);
        let session = harness.session.clone();
        let advanced = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(15));
            session.advance()
        });
        let error =
            block_on(
                harness
                    .state
                    .prepare(ProviderKind::Webdav, 1, DAV, &journal_get(DAV), false),
            )
            .unwrap_err();
        assert_eq!(error.code, SyncErrorCode::StaleSession);
        assert_eq!(harness.backend.reads(), 1);
        assert_eq!(advanced.join().unwrap(), 2);
    }

    #[test]
    fn provider_state_gate_reports_each_documented_code() {
        let request = journal_get(DAV);

        let unapproved = empty_harness(ProviderKind::Webdav, 1);
        assert_eq!(
            block_on(
                unapproved
                    .state
                    .prepare(ProviderKind::Webdav, 1, DAV, &request, false)
            )
            .unwrap_err()
            .code,
            SyncErrorCode::Unapproved
        );
        assert_eq!(unapproved.backend.reads(), 0);

        let unverified = harness(
            ProviderKind::Webdav,
            DAV,
            Verification::Unverified,
            1,
            Some(&basic()),
        );
        assert_eq!(
            block_on(
                unverified
                    .state
                    .prepare(ProviderKind::Webdav, 1, DAV, &request, false)
            )
            .unwrap_err()
            .code,
            SyncErrorCode::Unverified
        );
        assert_eq!(unverified.backend.reads(), 0);

        let failed = harness(
            ProviderKind::Webdav,
            DAV,
            Verification::Failed,
            1,
            Some(&basic()),
        );
        assert_eq!(
            block_on(
                failed
                    .state
                    .prepare(ProviderKind::Webdav, 1, DAV, &request, false)
            )
            .unwrap_err()
            .code,
            SyncErrorCode::VerificationFailed
        );
        assert_eq!(failed.backend.reads(), 0);

        let inactive = inactive_harness(ProviderKind::Webdav, 1);
        assert_eq!(
            block_on(
                inactive
                    .state
                    .prepare(ProviderKind::Webdav, 1, DAV, &request, false)
            )
            .unwrap_err()
            .code,
            SyncErrorCode::Inactive
        );
        assert_eq!(inactive.backend.reads(), 0);

        let absent = harness(ProviderKind::Webdav, DAV, Verification::Verified, 1, None);
        assert_eq!(
            block_on(
                absent
                    .state
                    .prepare(ProviderKind::Webdav, 1, DAV, &request, false)
            )
            .unwrap_err()
            .code,
            SyncErrorCode::CredentialAbsent
        );
        assert_eq!(absent.backend.reads(), 1);
    }

    #[test]
    fn unconsented_legacy_configuration_is_rejected_before_any_io() {
        // The M2 setup flow stored no publication consent. Such a row can
        // never upload or read through the transport, even when the caller
        // invokes the command directly.
        let harness = legacy_harness(
            ProviderKind::Webdav,
            DAV,
            Verification::Verified,
            1,
            Some(&basic()),
        );
        let error =
            block_on(
                harness
                    .state
                    .prepare(ProviderKind::Webdav, 1, DAV, &journal_get(DAV), false),
            )
            .unwrap_err();
        assert_eq!(error.code, SyncErrorCode::Unapproved);
        assert_eq!(
            harness.backend.reads(),
            0,
            "the disclosure gate runs before a credential load"
        );
        assert_eq!(harness.sender.calls(), 0);
        assert_eq!(harness.state.client.sent(), 0);

        // The binary dispatch entry point shares the same gate.
        let Err(binary) = block_on(harness.state.provider_binary(
            ProviderKind::Webdav,
            1,
            DAV,
            &journal_get(DAV),
        )) else {
            panic!("an unconsented binary dispatch must not resolve");
        };
        assert_eq!(binary.code, SyncErrorCode::Unapproved);
        assert_eq!(harness.backend.reads(), 0);
        assert_eq!(harness.state.client.sent(), 0);
    }

    #[test]
    fn transport_rejects_a_tampered_or_stale_disclosure() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("minima.sqlite3");
        let mut store = SyncProviderStore::open(&path).unwrap();
        let consent = DisclosureConsent {
            destination: DAV.to_string(),
            disclosure_version: DISCLOSURE_VERSION,
            categories: DISCLOSURE_CATEGORIES,
        };
        let grant = store.allocate_grant_id().unwrap();
        assert!(store
            .approve_grant_disclosed_owned(
                ProviderKind::Webdav,
                DAV,
                None,
                &grant,
                Some(&consent),
                None,
            )
            .unwrap()
            .is_some());
        let row = store.snapshot().unwrap().remove(0);
        assert!(store.record_verification_success(&row).unwrap());
        drop(store);
        let address = CredentialAddress::new(ProviderKey::Webdav, &grant).unwrap();

        // Every part of the disclosure is re-validated on read: a missing
        // version, a different destination or a shortened tuple is not
        // consent.
        for tamper in [
            "UPDATE sync_provider SET consent_version = NULL",
            "UPDATE sync_provider SET consent_destination = 'https://other.example.test/books'",
            "UPDATE sync_provider SET consent_categories = '[\"library-metadata\"]'",
        ] {
            let connection = rusqlite::Connection::open(&path).unwrap();
            connection.execute(tamper, []).unwrap();
            drop(connection);

            let store = SyncProviderStore::open(&path).unwrap();
            let (backend, secrets) = backend_and_secrets();
            assert_eq!(secrets.store(&address, &basic()), SecretOutcome::Stored);
            let (state, _, sender, _) = request_state(store, secrets, SyncSessionCounter::new(1));
            let reads = backend.reads();
            let error =
                block_on(state.prepare(ProviderKind::Webdav, 1, DAV, &journal_get(DAV), false))
                    .unwrap_err();
            assert_eq!(error.code, SyncErrorCode::Unapproved, "{tamper}");
            assert_eq!(backend.reads(), reads, "{tamper}: no credential load");
            assert_eq!(sender.calls(), 0, "{tamper}: no token exchange");
        }
    }

    #[test]
    fn disclosure_gate_keeps_caller_auth_session_and_destination_precedence() {
        let harness = legacy_harness(
            ProviderKind::Webdav,
            DAV,
            Verification::Verified,
            1,
            Some(&basic()),
        );
        let with_auth = request(
            "GET",
            &format!("{DAV}/{JOURNAL}"),
            &[("Authorization", "Bearer leaked")],
            None,
        );
        assert_eq!(
            block_on(
                harness
                    .state
                    .prepare(ProviderKind::Webdav, 0, "wrong", &with_auth, false)
            )
            .unwrap_err()
            .code,
            SyncErrorCode::CallerAuthorizationRejected
        );
        assert_eq!(
            block_on(
                harness
                    .state
                    .prepare(ProviderKind::Webdav, 0, DAV, &journal_get(DAV), false)
            )
            .unwrap_err()
            .code,
            SyncErrorCode::StaleSession
        );
        assert_eq!(
            block_on(harness.state.prepare(
                ProviderKind::Webdav,
                1,
                "wrong",
                &journal_get(DAV),
                false
            ))
            .unwrap_err()
            .code,
            SyncErrorCode::DestinationMismatch
        );
        assert_eq!(
            block_on(
                harness
                    .state
                    .prepare(ProviderKind::Webdav, 1, DAV, &journal_get(DAV), false)
            )
            .unwrap_err()
            .code,
            SyncErrorCode::Unapproved
        );
        assert_eq!(harness.backend.reads(), 0);
    }

    #[test]
    fn destination_hint_must_match_the_stored_destination_exactly() {
        let harness = harness(
            ProviderKind::Webdav,
            DAV,
            Verification::Verified,
            1,
            Some(&basic()),
        );
        for hint in [
            format!("{DAV}/"),
            "HTTPS://DAV.Example.Test/books".to_string(),
            format!("{DAV}/extra"),
        ] {
            let error = block_on(harness.state.prepare(
                ProviderKind::Webdav,
                1,
                &hint,
                &journal_get(DAV),
                false,
            ))
            .unwrap_err();
            assert_eq!(error.code, SyncErrorCode::DestinationMismatch, "{hint}");
        }
        assert_eq!(harness.backend.reads(), 0);
    }

    #[test]
    fn gate_order_is_caller_auth_then_session_then_state_then_destination_then_policy() {
        let valid = journal_get(DAV);
        let harness = harness(
            ProviderKind::Webdav,
            DAV,
            Verification::Verified,
            1,
            Some(&basic()),
        );

        let with_auth = request(
            "GET",
            &format!("{DAV}/{JOURNAL}"),
            &[("Authorization", "Bearer leaked")],
            None,
        );
        assert_eq!(
            block_on(
                harness
                    .state
                    .prepare(ProviderKind::Webdav, 0, "wrong", &with_auth, false)
            )
            .unwrap_err()
            .code,
            SyncErrorCode::CallerAuthorizationRejected
        );

        assert_eq!(
            block_on(
                harness
                    .state
                    .prepare(ProviderKind::Webdav, 0, "wrong", &valid, false)
            )
            .unwrap_err()
            .code,
            SyncErrorCode::StaleSession
        );

        let unapproved = empty_harness(ProviderKind::Webdav, 1);
        assert_eq!(
            block_on(
                unapproved
                    .state
                    .prepare(ProviderKind::Webdav, 1, "wrong", &valid, false)
            )
            .unwrap_err()
            .code,
            SyncErrorCode::Unapproved
        );

        assert_eq!(
            block_on(
                harness
                    .state
                    .prepare(ProviderKind::Webdav, 1, "wrong", &valid, false)
            )
            .unwrap_err()
            .code,
            SyncErrorCode::DestinationMismatch
        );

        let invalid = request("GET", "https://other.example.test/", &[], None);
        assert_eq!(
            block_on(
                harness
                    .state
                    .prepare(ProviderKind::Webdav, 1, DAV, &invalid, false)
            )
            .unwrap_err()
            .code,
            SyncErrorCode::InvalidRequest
        );
        assert_eq!(harness.backend.reads(), 0);
    }

    // ------------------------------------------------------------------
    // Error contract and session counter
    // ------------------------------------------------------------------

    const ALL_CODES: [SyncErrorCode; 33] = [
        SyncErrorCode::InvalidDestination,
        SyncErrorCode::InvalidCredential,
        SyncErrorCode::InvalidAppKey,
        SyncErrorCode::InvalidRequest,
        SyncErrorCode::CallerAuthorizationRejected,
        SyncErrorCode::DestinationMismatch,
        SyncErrorCode::StaleSession,
        SyncErrorCode::Unapproved,
        SyncErrorCode::Unverified,
        SyncErrorCode::VerificationFailed,
        SyncErrorCode::Inactive,
        SyncErrorCode::CredentialAbsent,
        SyncErrorCode::SecureStorageUnavailable,
        SyncErrorCode::SecureStorageDenied,
        SyncErrorCode::SecureStorageError,
        SyncErrorCode::ReauthorizationRequired,
        SyncErrorCode::WebdavFolderUnusable,
        SyncErrorCode::ProviderRequestFailed,
        SyncErrorCode::Offline,
        SyncErrorCode::JournalContention,
        SyncErrorCode::AuthorizationInProgress,
        SyncErrorCode::AuthorizationDenied,
        SyncErrorCode::Cancelled,
        SyncErrorCode::TimedOut,
        SyncErrorCode::PortUnavailable,
        SyncErrorCode::Contention,
        SyncErrorCode::StorageError,
        SyncErrorCode::RuntimeUnavailable,
        SyncErrorCode::LibraryTooLarge,
        SyncErrorCode::RangeUnsupported,
        SyncErrorCode::RevisionChanged,
        SyncErrorCode::RemoteFileGone,
        SyncErrorCode::InvalidRemotePath,
    ];

    fn serialized(code: SyncErrorCode) -> String {
        serde_json::to_value(code)
            .unwrap()
            .as_str()
            .unwrap()
            .to_string()
    }

    #[test]
    fn error_codes_match_the_frontend_union() {
        const SOURCE: &str = include_str!("../../src/lib/sync/provider-session.ts");
        let start = SOURCE.find("SYNC_ERROR_CODES = [").unwrap();
        let rest = &SOURCE[start..];
        let end = rest.find("] as const").unwrap();
        let block = &rest[..end];
        let mut typescript: Vec<String> = block
            .split('\'')
            .skip(1)
            .step_by(2)
            .map(str::to_string)
            .collect();
        let mut rust: Vec<String> = ALL_CODES.iter().copied().map(serialized).collect();
        typescript.sort();
        rust.sort();
        assert_eq!(typescript.len(), 33);
        assert_eq!(typescript, rust);
    }

    #[test]
    fn error_messages_are_static_and_sanitized() {
        let mut seen = std::collections::BTreeSet::new();
        for code in ALL_CODES {
            let error = SyncError::new(code);
            assert!(!error.message.is_empty());
            assert!(seen.insert(error.message));
            assert!(!error.message.contains(':'), "{}", error.message);
            assert!(!error.message.contains('/'), "{}", error.message);
            assert!(!error.message.contains("\\"), "{}", error.message);
            assert!(!error.message.contains("http"), "{}", error.message);
            let lowercase = error.message.to_ascii_lowercase();
            for forbidden in ["token", "password", "bearer", "keyring", "sentinel"] {
                assert!(
                    !lowercase.contains(forbidden),
                    "{} leaks {forbidden}",
                    error.message
                );
            }
            let value = serde_json::to_value(error).unwrap();
            let object = value.as_object().unwrap();
            assert_eq!(object.len(), 2);
            assert_eq!(object["code"], serialized(code).as_str());
            assert_eq!(object["message"], error.message);
        }
        assert_eq!(seen.len(), ALL_CODES.len());
    }

    #[test]
    fn transport_responses_serialize_the_documented_shape() {
        let text = Response {
            status: 200,
            headers: BTreeMap::new(),
            body: "{}".to_string(),
        };
        assert_eq!(
            serde_json::to_value(text).unwrap(),
            serde_json::json!({"status": 200, "headers": {}, "body": "{}"})
        );
        let binary = BinaryResponse {
            status: 200,
            encoded: "AA==".to_string(),
        };
        assert_eq!(
            serde_json::to_value(binary).unwrap(),
            serde_json::json!({"status": 200, "encoded": "AA=="})
        );
    }

    #[test]
    fn session_counter_stays_js_safe() {
        assert_eq!(SyncSessionCounter::new(0).current(), 1);
        assert_eq!(SyncSessionCounter::new(u64::MAX).current(), 1);
        assert_eq!(SyncSessionCounter::new(4).current(), 4);
        let counter = SyncSessionCounter::new(MAX_SESSION);
        assert_eq!(counter.advance(), 1);
        let counter = SyncSessionCounter::new(1);
        assert_eq!(counter.advance(), 2);
        assert_eq!(counter.current(), 2);
    }

    // ------------------------------------------------------------------
    // M4 recoverability verification and cancellation seam
    // ------------------------------------------------------------------

    const VERIFY_HEAD: &str = "11111111-1111-1111-1111-111111111111";
    const VERIFY_REVISION: i64 = 7;

    fn verify_hex(bytes: &[u8]) -> String {
        use sha2::{Digest, Sha256};
        format!("{:x}", Sha256::digest(bytes))
    }

    fn verify_caller() -> CallerIdentity {
        CallerIdentity::from_parts("main", Some("tauri://localhost/index.html"))
    }

    fn verify_remote_caller() -> CallerIdentity {
        CallerIdentity::from_parts("main", Some("https://example.invalid/app"))
    }

    fn journal_document(book_id: &str, heads: &[(&str, bool)]) -> String {
        let operations: Vec<serde_json::Value> = heads
            .iter()
            .map(|(id, tombstone)| {
                let value = if *tombstone {
                    serde_json::Value::Null
                } else {
                    serde_json::json!({
                        "title": "Book",
                        "author": "Author",
                        "filename": "book.epub",
                    })
                };
                serde_json::json!({
                    "id": id,
                    "parents": [],
                    "kind": "book",
                    "bookId": book_id,
                    "value": value,
                })
            })
            .collect();
        let mut observed = serde_json::Map::new();
        observed.insert(format!("{book_id}/book"), serde_json::json!(heads[0].0));
        serde_json::json!({
            "version": 1,
            "deviceId": "22222222-2222-2222-2222-222222222222",
            "journal": {"version": 1, "operations": operations},
            "observed": observed,
        })
        .to_string()
    }

    struct VerifyClock {
        now: Arc<Mutex<Instant>>,
    }

    impl VerifyClock {
        fn new() -> Self {
            Self {
                now: Arc::new(Mutex::new(Instant::now())),
            }
        }

        fn advance(&self, amount: Duration) {
            *self.now.lock().unwrap() += amount;
        }

        fn reader(&self) -> impl Fn() -> Instant {
            let now = Arc::clone(&self.now);
            move || *now.lock().unwrap()
        }
    }

    #[derive(Debug, Clone, PartialEq, Eq)]
    struct CapturedRead {
        method: String,
        url: String,
        authorization: Option<String>,
    }

    struct ScriptedReadSender {
        reply: Arc<Mutex<Result<ImmutableReadReply, SyncError>>>,
        calls: Arc<Mutex<Vec<CapturedRead>>>,
        count: Arc<AtomicUsize>,
        gate: Arc<Mutex<Option<(std::sync::mpsc::Sender<()>, std::sync::mpsc::Receiver<()>)>>>,
    }

    impl ScriptedReadSender {
        fn new(reply: Result<ImmutableReadReply, SyncError>) -> Self {
            Self {
                reply: Arc::new(Mutex::new(reply)),
                calls: Arc::new(Mutex::new(Vec::new())),
                count: Arc::new(AtomicUsize::new(0)),
                gate: Arc::new(Mutex::new(None)),
            }
        }

        fn ok(bytes: &[u8]) -> Self {
            Self::new(Ok(ImmutableReadReply {
                status: 200,
                body: bytes.to_vec(),
            }))
        }

        fn status(status: u16, body: &[u8]) -> Self {
            Self::new(Ok(ImmutableReadReply {
                status,
                body: body.to_vec(),
            }))
        }

        fn failure(code: SyncErrorCode) -> Self {
            Self::new(Err(SyncError::new(code)))
        }

        fn gate(&self) -> (std::sync::mpsc::Receiver<()>, std::sync::mpsc::Sender<()>) {
            let (entered_tx, entered_rx) = std::sync::mpsc::channel();
            let (release_tx, release_rx) = std::sync::mpsc::channel();
            *self.gate.lock().unwrap() = Some((entered_tx, release_rx));
            (entered_rx, release_tx)
        }

        fn calls(&self) -> Vec<CapturedRead> {
            self.calls.lock().unwrap().clone()
        }

        fn count(&self) -> usize {
            self.count.load(Ordering::Relaxed)
        }
    }

    impl ImmutableReadSender for ScriptedReadSender {
        async fn send(&self, request: PreparedRequest) -> Result<ImmutableReadReply, SyncError> {
            self.count.fetch_add(1, Ordering::Relaxed);
            let authorization = request
                .headers
                .get(AUTHORIZATION)
                .and_then(|value| value.to_str().ok())
                .map(str::to_owned);
            self.calls.lock().unwrap().push(CapturedRead {
                method: request.method.to_string(),
                url: request.url.to_string(),
                authorization,
            });
            let gate = { self.gate.lock().unwrap().take() };
            if let Some((entered, release)) = gate {
                let _ = entered.send(());
                let _ = release.recv();
            }
            let reply = self.reply.lock().unwrap().clone();
            reply
        }
    }

    struct VerifyFixture {
        _dir: tempfile::TempDir,
        path: std::path::PathBuf,
        session: SyncSessionCounter,
        foreground: Arc<SyncForegroundState>,
        verification: Arc<RecoverabilityState>,
        requests: SyncRequestState<TestTokenSender>,
        book_id: String,
        bytes: Vec<u8>,
        head_id: String,
    }

    impl VerifyFixture {
        fn new() -> Self {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("verify.sqlite3");
            let (_backend, secrets) = backend_and_secrets();
            let secrets = Arc::new(secrets);
            {
                let mut store = SyncProviderStore::open(&path).unwrap();
                let grant = store.allocate_grant_id().unwrap();
                let consent = DisclosureConsent {
                    destination: DAV.to_owned(),
                    disclosure_version: DISCLOSURE_VERSION,
                    categories: DISCLOSURE_CATEGORIES,
                };
                let approved = store
                    .approve_grant_disclosed_owned(
                        ProviderKind::Webdav,
                        DAV,
                        None,
                        &grant,
                        Some(&consent),
                        None,
                    )
                    .unwrap()
                    .expect("approved row");
                assert!(store.record_verification_success(&approved).unwrap());
                let row = store
                    .snapshot()
                    .unwrap()
                    .into_iter()
                    .find(|row| row.kind == ProviderKind::Webdav)
                    .expect("provider row");
                let address = CredentialAddress::new(
                    ProviderKey::Webdav,
                    row.grant_id.as_deref().expect("grant id"),
                )
                .expect("address");
                assert_eq!(
                    secrets.store(
                        &address,
                        &SecretCredential::WebdavBearer("SENTINEL-VERIFY-BEARER".to_owned())
                    ),
                    SecretOutcome::Stored
                );
            }
            let session = SyncSessionCounter::new(1);
            let foreground = Arc::new(SyncForegroundState::new(
                SyncProviderStore::open(&path).unwrap(),
                Arc::clone(&secrets),
                session.clone(),
                AdmissionWatermark::new(),
            ));
            let verification = Arc::new(
                RecoverabilityState::open(&path, Arc::clone(&foreground))
                    .expect("verification state"),
            );
            let clock = TestClock::new();
            let tokens = Arc::new(AccessTokenCache::new({
                let trait_clock: Arc<dyn MonotonicClock> = clock.clone();
                trait_clock
            }));
            let token_sender = TestTokenSender::new();
            let requests = SyncRequestState::new(
                SyncProviderStore::open(&path).unwrap(),
                Arc::clone(&secrets),
                session.clone(),
                tokens,
                token_sender,
            )
            .unwrap();

            let bytes = b"immutable publication bytes for verification".to_vec();
            let book_id = verify_hex(&bytes);
            let head_id = VERIFY_HEAD.to_owned();
            {
                let conn = rusqlite::Connection::open(&path).unwrap();
                conn.execute(
                    "INSERT INTO books (id, title, author, filename, removed)
                     VALUES (?1, 'Book', 'Author', 'book.epub', 0)",
                    [&book_id],
                )
                .unwrap();
                crate::content_store::install_content(
                    &conn,
                    &book_id,
                    None,
                    &bytes,
                    crate::content_store::ContentOrigin::Import,
                )
                .unwrap();
                conn.execute(
                    "UPDATE sync_document SET revision = ?1, document = ?2",
                    rusqlite::params![
                        VERIFY_REVISION,
                        journal_document(&book_id, &[(&head_id, false)])
                    ],
                )
                .unwrap();
                conn.execute("DELETE FROM sync_outbox", []).unwrap();
            }
            Self {
                _dir: dir,
                path,
                session,
                foreground,
                verification,
                requests,
                book_id,
                bytes,
                head_id,
            }
        }

        fn acquire(&self, request_id: &str) -> crate::sync_foreground::AcquiredRun {
            self.foreground
                .acquire(&verify_caller(), request_id)
                .expect("acquire foreground ticket")
        }

        fn request(&self, run_id: &str) -> VerifyRequest {
            VerifyRequest {
                book_id: self.book_id.clone(),
                revision: VERIFY_REVISION,
                book_head_id: self.head_id.clone(),
                run_id: run_id.to_owned(),
            }
        }

        fn cancel_run(&self, run_id: &str) -> bool {
            self.foreground
                .cancel(
                    &verify_caller(),
                    &RunTargetInput {
                        run_id: Some(run_id.to_owned()),
                        request_id: None,
                    },
                )
                .expect("cancel")
                .cancel_requested
        }

        fn finish_run(&self, run_id: &str, terminal: &str) -> FinishResult {
            self.foreground
                .finish(
                    &verify_caller(),
                    &FinishInput {
                        target: RunTargetInput {
                            run_id: Some(run_id.to_owned()),
                            request_id: None,
                        },
                        terminal: Some(terminal.to_owned()),
                    },
                )
                .expect("finish")
        }

        fn provider_scope(&self) -> (String, i64) {
            let store = SyncProviderStore::open(&self.path).unwrap();
            let row = store
                .snapshot()
                .unwrap()
                .into_iter()
                .find(|row| row.kind == ProviderKind::Webdav)
                .expect("provider row");
            (
                row.configuration_id.expect("configuration id"),
                row.content_verification_epoch,
            )
        }

        fn evidence_rows(&self) -> Vec<(String, String, String, i64, String, i64)> {
            let conn = rusqlite::Connection::open(&self.path).unwrap();
            let mut statement = conn
                .prepare(
                    "SELECT evidence_id, book_id, configuration_id, verification_epoch,
                            fingerprint, byte_length
                     FROM content_recoverability ORDER BY book_id",
                )
                .unwrap();
            let rows = statement
                .query_map([], |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                        row.get(5)?,
                    ))
                })
                .unwrap();
            rows.collect::<rusqlite::Result<Vec<_>>>().unwrap()
        }

        fn seed_evidence(&self, evidence_id: &str) {
            let (configuration_id, epoch) = self.provider_scope();
            let conn = rusqlite::Connection::open(&self.path).unwrap();
            conn.execute(
                "INSERT INTO content_recoverability
                 (evidence_id, book_id, configuration_id, verification_epoch,
                  fingerprint, byte_length, verified_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, '2026-01-01T00:00:00.000Z')
                 ON CONFLICT(book_id) DO UPDATE SET
                    evidence_id = excluded.evidence_id,
                    configuration_id = excluded.configuration_id,
                    verification_epoch = excluded.verification_epoch,
                    fingerprint = excluded.fingerprint,
                    byte_length = excluded.byte_length",
                rusqlite::params![
                    evidence_id,
                    &self.book_id,
                    configuration_id,
                    epoch,
                    &self.book_id,
                    self.bytes.len() as i64
                ],
            )
            .unwrap();
        }

        fn content_snapshot(&self) -> (i64, String, String, i64, Vec<u8>) {
            let conn = rusqlite::Connection::open(&self.path).unwrap();
            conn.query_row(
                "SELECT generation, status, origin, byte_length, data
                 FROM publication_content WHERE book_id = ?1",
                [&self.book_id],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                    ))
                },
            )
            .unwrap()
        }

        fn bump_epoch(&self) {
            let conn = rusqlite::Connection::open(&self.path).unwrap();
            conn.execute(
                "UPDATE sync_provider
                 SET content_verification_epoch = content_verification_epoch + 1",
                [],
            )
            .unwrap();
        }

        fn bump_revision(&self) {
            let conn = rusqlite::Connection::open(&self.path).unwrap();
            conn.execute("UPDATE sync_document SET revision = revision + 1", [])
                .unwrap();
        }

        fn insert_outbox(&self) {
            let conn = rusqlite::Connection::open(&self.path).unwrap();
            conn.execute(
                "INSERT INTO sync_outbox(kind, book_id, payload, captured_at)
                 VALUES ('book', ?1, '{}', '2026-01-01T00:00:00.000Z')",
                [&self.book_id],
            )
            .unwrap();
        }

        fn set_removed(&self) {
            let conn = rusqlite::Connection::open(&self.path).unwrap();
            conn.execute(
                "UPDATE books SET removed = 1 WHERE id = ?1",
                [&self.book_id],
            )
            .unwrap();
        }

        fn set_conflict(&self) {
            let other = "33333333-3333-3333-3333-333333333333";
            let conn = rusqlite::Connection::open(&self.path).unwrap();
            conn.execute(
                "UPDATE sync_document SET document = ?1 WHERE singleton = 1",
                [journal_document(
                    &self.book_id,
                    &[(&self.head_id, false), (other, false)],
                )],
            )
            .unwrap();
        }

        fn set_absent(&self) {
            let conn = rusqlite::Connection::open(&self.path).unwrap();
            crate::content_store::evict_content(&conn, &self.book_id, 0).unwrap();
        }

        fn set_head(&self, head: &str) {
            let conn = rusqlite::Connection::open(&self.path).unwrap();
            conn.execute(
                "UPDATE sync_document SET document = ?1 WHERE singleton = 1",
                [journal_document(&self.book_id, &[(head, false)])],
            )
            .unwrap();
        }

        fn completed_at(&self) -> Option<String> {
            let store = SyncProviderStore::open(&self.path).unwrap();
            store
                .snapshot()
                .unwrap()
                .into_iter()
                .find(|row| row.kind == ProviderKind::Webdav)
                .expect("provider row")
                .journal_completed_at
        }
    }

    fn run_verify_as(
        fixture: &VerifyFixture,
        caller: &CallerIdentity,
        request: &VerifyRequest,
        sender: &ScriptedReadSender,
        clock: &VerifyClock,
    ) -> Result<Outcome, SyncError> {
        block_on(verify_recoverability_with(
            &fixture.requests,
            fixture.verification.as_ref(),
            caller,
            request,
            sender,
            clock.reader(),
        ))
    }

    fn run_verify(
        fixture: &VerifyFixture,
        request: &VerifyRequest,
        sender: &ScriptedReadSender,
        clock: &VerifyClock,
    ) -> Result<Outcome, SyncError> {
        run_verify_as(fixture, &verify_caller(), request, sender, clock)
    }

    #[test]
    fn verification_mints_evidence_for_the_current_scope_without_installing_bytes() {
        let fixture = VerifyFixture::new();
        let acquired = fixture.acquire("1");
        let run_id = acquired.run_id.clone();
        let request = fixture.request(&run_id);
        let sender = ScriptedReadSender::ok(&fixture.bytes);
        let clock = VerifyClock::new();
        let before = fixture.content_snapshot();

        let outcome = run_verify(&fixture, &request, &sender, &clock).expect("verify");
        assert_eq!(
            outcome,
            Outcome::Applied {
                revision: VERIFY_REVISION
            }
        );

        let rows = fixture.evidence_rows();
        assert_eq!(rows.len(), 1);
        let (evidence_id, book_id, configuration_id, epoch, fingerprint, byte_length) = &rows[0];
        assert_eq!(book_id, &fixture.book_id);
        assert_eq!(fingerprint, &fixture.book_id);
        assert_eq!(*byte_length, fixture.bytes.len() as i64);
        let (current_configuration, current_epoch) = fixture.provider_scope();
        assert_eq!(configuration_id, &current_configuration);
        assert_eq!(*epoch, current_epoch);
        assert_eq!(evidence_id.len(), 36);
        assert!(evidence_id.bytes().enumerate().all(|(index, byte)| {
            if matches!(index, 8 | 13 | 18 | 23) {
                byte == b'-'
            } else {
                byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)
            }
        }));

        // Evidence creation installs no local bytes and leaves the journal alone.
        assert_eq!(fixture.content_snapshot(), before);
        assert_eq!(fixture.evidence_rows().len(), 1);

        let calls = sender.calls();
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].method, "GET");
        assert_eq!(
            calls[0].url,
            format!("{DAV}/minima-book-v1-{}.epub", fixture.book_id)
        );
        assert_eq!(
            calls[0].authorization.as_deref(),
            Some("Bearer SENTINEL-VERIFY-BEARER")
        );

        // Completed verification finalizes through the existing deferred
        // terminal and records no journal success.
        assert_eq!(
            fixture.finish_run(&run_id, "deferred"),
            FinishResult::Deferred
        );
        assert_eq!(fixture.completed_at(), None);
    }

    #[test]
    fn verification_cancels_before_dispatch_and_before_final_admission() {
        let fixture = VerifyFixture::new();
        let acquired = fixture.acquire("1");
        let run_id = acquired.run_id.clone();
        let request = fixture.request(&run_id);
        let sender = ScriptedReadSender::ok(&fixture.bytes);
        let clock = VerifyClock::new();
        assert!(fixture.cancel_run(&run_id));

        let outcome = run_verify(&fixture, &request, &sender, &clock).expect("cancelled verify");
        assert_eq!(
            outcome,
            Outcome::Refused {
                reason: RefusedReason::Cancelled
            }
        );
        assert_eq!(sender.count(), 0);
        assert!(fixture.evidence_rows().is_empty());

        let fixture = VerifyFixture::new();
        let acquired = fixture.acquire("1");
        let run_id = acquired.run_id.clone();
        let request = fixture.request(&run_id);
        let sender = ScriptedReadSender::ok(&fixture.bytes);
        let (entered, release) = sender.gate();
        let clock = VerifyClock::new();
        let before = fixture.content_snapshot();
        let caller = verify_caller();
        std::thread::scope(|scope| {
            let handle =
                scope.spawn(|| run_verify_as(&fixture, &caller, &request, &sender, &clock));
            entered
                .recv_timeout(Duration::from_secs(5))
                .expect("sender is in flight");
            // No ticket guard or SQLite connection guard is held across await.
            assert!(fixture.cancel_run(&run_id));
            assert!(fixture.verification.connection.try_lock().is_ok());
            assert!(fixture
                .foreground
                .inspect_verification(&caller, &run_id)
                .is_ok());
            assert!(fixture.evidence_rows().is_empty());
            release.send(()).expect("release sender");
            let outcome = handle.join().unwrap().expect("cancelled verify");
            assert_eq!(
                outcome,
                Outcome::Refused {
                    reason: RefusedReason::Cancelled
                }
            );
        });
        assert_eq!(sender.count(), 1);
        assert!(fixture.evidence_rows().is_empty());
        assert_eq!(fixture.content_snapshot(), before);
        assert_eq!(
            fixture.finish_run(&run_id, "deferred"),
            FinishResult::Cancelled
        );
    }

    #[test]
    fn verification_commit_stays_when_cancellation_arrives_after_commit() {
        let fixture = VerifyFixture::new();
        let acquired = fixture.acquire("1");
        let run_id = acquired.run_id.clone();
        let request = fixture.request(&run_id);
        let sender = ScriptedReadSender::ok(&fixture.bytes);
        let clock = VerifyClock::new();

        let outcome = run_verify(&fixture, &request, &sender, &clock).expect("verify");
        assert_eq!(
            outcome,
            Outcome::Applied {
                revision: VERIFY_REVISION
            }
        );
        assert_eq!(fixture.evidence_rows().len(), 1);
        assert!(fixture.cancel_run(&run_id));
        assert_eq!(
            fixture.finish_run(&run_id, "deferred"),
            FinishResult::Cancelled
        );
        assert_eq!(fixture.evidence_rows().len(), 1);
    }

    #[test]
    fn verification_deadline_is_the_typed_timed_out_error() {
        let fixture = VerifyFixture::new();
        let acquired = fixture.acquire("1");
        let request = fixture.request(&acquired.run_id);
        let sender = ScriptedReadSender::ok(&fixture.bytes);
        let (entered, release) = sender.gate();
        let clock = VerifyClock::new();
        let caller = verify_caller();
        let error = std::thread::scope(|scope| {
            let handle =
                scope.spawn(|| run_verify_as(&fixture, &caller, &request, &sender, &clock));
            entered
                .recv_timeout(Duration::from_secs(5))
                .expect("sender is in flight");
            clock.advance(Duration::from_secs(61));
            release.send(()).expect("release sender");
            handle.join().unwrap().expect_err("deadline expired")
        });
        assert_eq!(error.code, SyncErrorCode::TimedOut);
        assert!(fixture.evidence_rows().is_empty());
    }

    #[test]
    fn verification_offline_provider_errors_and_corrupt_bodies_grant_no_proof() {
        let clock = VerifyClock::new();

        let fixture = VerifyFixture::new();
        let acquired = fixture.acquire("1");
        let request = fixture.request(&acquired.run_id);
        let sender = ScriptedReadSender::failure(SyncErrorCode::Offline);
        let outcome = run_verify(&fixture, &request, &sender, &clock).expect("offline outcome");
        assert_eq!(
            outcome,
            Outcome::Refused {
                reason: RefusedReason::Offline
            }
        );
        assert!(fixture.evidence_rows().is_empty());

        for code in [
            SyncErrorCode::ProviderRequestFailed,
            SyncErrorCode::ReauthorizationRequired,
            SyncErrorCode::TimedOut,
        ] {
            let fixture = VerifyFixture::new();
            let acquired = fixture.acquire("1");
            let request = fixture.request(&acquired.run_id);
            let sender = ScriptedReadSender::failure(code);
            let error = run_verify(&fixture, &request, &sender, &clock).expect_err("typed error");
            assert_eq!(error.code, code);
            assert!(fixture.evidence_rows().is_empty());
        }

        for (label, sender) in [
            ("wrong bytes", ScriptedReadSender::status(200, b"corrupt")),
            ("empty body", ScriptedReadSender::status(200, b"")),
            ("missing object", ScriptedReadSender::status(404, b"")),
        ] {
            let fixture = VerifyFixture::new();
            let acquired = fixture.acquire("1");
            let request = fixture.request(&acquired.run_id);
            let outcome = run_verify(&fixture, &request, &sender, &clock).expect(label);
            assert_eq!(
                outcome,
                Outcome::Refused {
                    reason: RefusedReason::Unavailable
                },
                "{label}"
            );
            assert!(fixture.evidence_rows().is_empty(), "{label}");
        }

        // A known missing remote object invalidates existing evidence.
        let fixture = VerifyFixture::new();
        fixture.seed_evidence("44444444-4444-4444-4444-444444444444");
        assert_eq!(fixture.evidence_rows().len(), 1);
        let acquired = fixture.acquire("1");
        let request = fixture.request(&acquired.run_id);
        let sender = ScriptedReadSender::status(404, b"");
        let outcome = run_verify(&fixture, &request, &sender, &clock).expect("missing");
        assert_eq!(
            outcome,
            Outcome::Refused {
                reason: RefusedReason::Unavailable
            }
        );
        assert!(fixture.evidence_rows().is_empty());
    }

    #[test]
    fn verification_rejects_unknown_foreign_stale_and_malformed_requests() {
        let fixture = VerifyFixture::new();
        let acquired = fixture.acquire("1");
        let request = fixture.request(&acquired.run_id);
        let sender = ScriptedReadSender::ok(&fixture.bytes);
        let clock = VerifyClock::new();

        let unknown = fixture.request("foreground-999");
        let error = run_verify(&fixture, &unknown, &sender, &clock).expect_err("unknown run");
        assert_eq!(error.code, SyncErrorCode::StaleSession);
        assert_eq!(sender.count(), 0);

        let error = run_verify_as(&fixture, &verify_remote_caller(), &request, &sender, &clock)
            .expect_err("foreign caller");
        assert_eq!(error.code, SyncErrorCode::CallerAuthorizationRejected);
        assert_eq!(sender.count(), 0);

        let mut malformed = request.clone();
        malformed.book_id = "ABC".into();
        assert_eq!(
            run_verify(&fixture, &malformed, &sender, &clock)
                .expect_err("bad fingerprint")
                .code,
            SyncErrorCode::InvalidRequest
        );
        malformed = request.clone();
        malformed.revision = -1;
        assert_eq!(
            run_verify(&fixture, &malformed, &sender, &clock)
                .expect_err("negative revision")
                .code,
            SyncErrorCode::InvalidRequest
        );
        malformed = request.clone();
        malformed.revision = 1_i64 << 53;
        assert_eq!(
            run_verify(&fixture, &malformed, &sender, &clock)
                .expect_err("unsafe revision")
                .code,
            SyncErrorCode::InvalidRequest
        );
        malformed = request.clone();
        malformed.book_head_id = "not-a-uuid".into();
        assert_eq!(
            run_verify(&fixture, &malformed, &sender, &clock)
                .expect_err("bad head")
                .code,
            SyncErrorCode::InvalidRequest
        );
        malformed = request.clone();
        malformed.run_id = "bad run id".into();
        assert_eq!(
            run_verify(&fixture, &malformed, &sender, &clock)
                .expect_err("bad run")
                .code,
            SyncErrorCode::InvalidRequest
        );
        assert_eq!(sender.count(), 0);

        let fixture = VerifyFixture::new();
        let acquired = fixture.acquire("1");
        let request = fixture.request(&acquired.run_id);
        let sender = ScriptedReadSender::ok(&fixture.bytes);
        let (entered, release) = sender.gate();
        let clock = VerifyClock::new();
        let caller = verify_caller();
        let error = std::thread::scope(|scope| {
            let handle =
                scope.spawn(|| run_verify_as(&fixture, &caller, &request, &sender, &clock));
            entered
                .recv_timeout(Duration::from_secs(5))
                .expect("sender is in flight");
            fixture.session.advance();
            release.send(()).expect("release sender");
            handle.join().unwrap().expect_err("stale session")
        });
        assert_eq!(error.code, SyncErrorCode::StaleSession);
        assert!(fixture.evidence_rows().is_empty());
    }

    #[test]
    fn review_guard_reads_a_journal_v2_document_written_by_the_typescript_encoder() {
        // Shared fixture: journal format v2 exactly as `encodeJournal` writes it.
        let fixture = VerifyFixture::new();
        let shared: serde_json::Value =
            serde_json::from_str(include_str!("journal_v2_fixture.json")).unwrap();
        let mut journal: serde_json::Value =
            serde_json::from_str(shared["encoded"].as_str().unwrap()).unwrap();
        for operation in journal["operations"].as_array_mut().unwrap() {
            operation["bookId"] = serde_json::json!(fixture.book_id);
        }
        journal["operations"][0]["id"] = serde_json::json!(fixture.head_id);
        let store_document = |journal: &serde_json::Value| {
            let conn = rusqlite::Connection::open(&fixture.path).unwrap();
            conn.execute(
                "UPDATE sync_document SET document = ?1",
                [serde_json::json!({
                    "version": 1,
                    "deviceId": "22222222-2222-2222-2222-222222222222",
                    "journal": journal,
                    "observed": {}
                })
                .to_string()],
            )
            .unwrap();
            conn
        };
        let conn = store_document(&journal);
        let request = fixture.request("run");
        assert!(matches!(
            review_guard(&conn, &request),
            Ok(ReviewOutcome::Ready { .. })
        ));
        // An unknown journal version still fails closed.
        journal["version"] = serde_json::json!(3);
        let conn = store_document(&journal);
        assert!(review_guard(&conn, &request).is_err());
    }

    #[test]
    fn verification_rechecks_provider_scope_and_durable_review_guards() {
        let clock = VerifyClock::new();

        // Provider configuration/epoch changed while the read was in flight.
        let fixture = VerifyFixture::new();
        let acquired = fixture.acquire("1");
        let request = fixture.request(&acquired.run_id);
        let sender = ScriptedReadSender::ok(&fixture.bytes);
        let (entered, release) = sender.gate();
        let caller = verify_caller();
        let outcome = std::thread::scope(|scope| {
            let handle =
                scope.spawn(|| run_verify_as(&fixture, &caller, &request, &sender, &clock));
            entered
                .recv_timeout(Duration::from_secs(5))
                .expect("sender is in flight");
            fixture.bump_epoch();
            release.send(()).expect("release sender");
            handle.join().unwrap().expect("scope outcome")
        });
        assert_eq!(
            outcome,
            Outcome::Refused {
                reason: RefusedReason::StaleReview
            }
        );
        assert!(fixture.evidence_rows().is_empty());

        // Journal revision changed while the read was in flight.
        let fixture = VerifyFixture::new();
        let acquired = fixture.acquire("1");
        let request = fixture.request(&acquired.run_id);
        let sender = ScriptedReadSender::ok(&fixture.bytes);
        let (entered, release) = sender.gate();
        let caller = verify_caller();
        let outcome = std::thread::scope(|scope| {
            let handle =
                scope.spawn(|| run_verify_as(&fixture, &caller, &request, &sender, &clock));
            entered
                .recv_timeout(Duration::from_secs(5))
                .expect("sender is in flight");
            fixture.bump_revision();
            release.send(()).expect("release sender");
            handle.join().unwrap().expect("review outcome")
        });
        assert_eq!(
            outcome,
            Outcome::Refused {
                reason: RefusedReason::StaleReview
            }
        );
        assert!(fixture.evidence_rows().is_empty());

        // Initial durable guards reject without dispatching a read.
        let fixture = VerifyFixture::new();
        let acquired = fixture.acquire("1");
        let mut request = fixture.request(&acquired.run_id);
        let sender = ScriptedReadSender::ok(&fixture.bytes);
        request.revision = VERIFY_REVISION - 1;
        assert_eq!(
            run_verify(&fixture, &request, &sender, &clock).expect("stale revision"),
            Outcome::Refused {
                reason: RefusedReason::StaleReview
            }
        );
        assert_eq!(sender.count(), 0);

        let fixture = VerifyFixture::new();
        let acquired = fixture.acquire("1");
        let request = fixture.request(&acquired.run_id);
        let sender = ScriptedReadSender::ok(&fixture.bytes);
        fixture.insert_outbox();
        assert_eq!(
            run_verify(&fixture, &request, &sender, &clock).expect("pending capture"),
            Outcome::Deferred {
                reason: DeferredReason::PendingCapture
            }
        );
        assert_eq!(sender.count(), 0);

        for apply in [
            VerifyFixture::set_removed as fn(&VerifyFixture),
            VerifyFixture::set_absent as fn(&VerifyFixture),
            VerifyFixture::set_conflict as fn(&VerifyFixture),
        ] {
            let fixture = VerifyFixture::new();
            let acquired = fixture.acquire("1");
            let request = fixture.request(&acquired.run_id);
            let sender = ScriptedReadSender::ok(&fixture.bytes);
            apply(&fixture);
            let outcome = run_verify(&fixture, &request, &sender, &clock).expect("guard outcome");
            assert!(matches!(outcome, Outcome::Refused { .. }));
            assert_eq!(sender.count(), 0);
            assert!(fixture.evidence_rows().is_empty());
        }

        let fixture = VerifyFixture::new();
        let acquired = fixture.acquire("1");
        let mut request = fixture.request(&acquired.run_id);
        let sender = ScriptedReadSender::ok(&fixture.bytes);
        let other = "55555555-5555-5555-5555-555555555555";
        fixture.set_head(other);
        request.book_head_id = VERIFY_HEAD.to_owned();
        assert_eq!(
            run_verify(&fixture, &request, &sender, &clock).expect("changed head"),
            Outcome::Refused {
                reason: RefusedReason::StaleReview
            }
        );
        assert_eq!(sender.count(), 0);
    }

    #[test]
    fn verification_outcomes_and_requests_serialize_the_contract_shape() {
        assert_eq!(
            serde_json::to_value(Outcome::Applied { revision: 7 }).unwrap(),
            serde_json::json!({"kind": "applied", "revision": 7})
        );
        assert_eq!(
            serde_json::to_value(Outcome::Deferred {
                reason: DeferredReason::PendingCapture
            })
            .unwrap(),
            serde_json::json!({"kind": "deferred", "reason": "pending-capture"})
        );
        assert_eq!(
            serde_json::to_value(Outcome::Refused {
                reason: RefusedReason::StaleReview
            })
            .unwrap(),
            serde_json::json!({"kind": "refused", "reason": "stale-review"})
        );
        assert_eq!(
            serde_json::to_value(Outcome::Refused {
                reason: RefusedReason::Offline
            })
            .unwrap(),
            serde_json::json!({"kind": "refused", "reason": "offline"})
        );

        let book_id = verify_hex(b"book");
        let decoded: VerifyRequest = serde_json::from_value(serde_json::json!({
            "bookId": book_id,
            "revision": 7,
            "bookHeadId": VERIFY_HEAD,
            "runId": "foreground-7"
        }))
        .unwrap();
        assert_eq!(decoded.book_id, book_id);
        assert_eq!(decoded.revision, 7);
        assert_eq!(decoded.book_head_id, VERIFY_HEAD);
        assert_eq!(decoded.run_id, "foreground-7");
    }

    #[test]
    fn verification_read_builder_and_production_client_keep_the_transport_policy() {
        let book_id = verify_hex(b"book");
        let object = format!("minima-book-v1-{book_id}.epub");
        let webdav = publication_read_request(ProviderKind::Webdav, DAV, &book_id).unwrap();
        assert_eq!(webdav.method, "GET");
        assert_eq!(webdav.url, format!("{DAV}/{object}"));
        assert!(webdav.headers.is_empty());
        assert!(webdav.body.is_none());

        let dropbox = publication_read_request(ProviderKind::Dropbox, DROPBOX, &book_id).unwrap();
        assert_eq!(dropbox.method, "POST");
        assert_eq!(
            dropbox.url,
            "https://content.dropboxapi.com/2/files/download"
        );
        let arg: serde_json::Value =
            serde_json::from_str(&dropbox.headers["dropbox-api-arg"]).unwrap();
        assert_eq!(
            arg,
            serde_json::json!({"path": format!("{DROPBOX}/{object}")})
        );
        assert!(dropbox.body.is_none());

        let Err(insecure) = publication_read_request(
            ProviderKind::Webdav,
            "http://dav.example.test/books",
            &book_id,
        ) else {
            panic!("plain HTTP stays rejected");
        };
        assert_eq!(insecure.code, SyncErrorCode::InvalidDestination);

        const SOURCE: &str = include_str!("sync_http.rs");
        let production = SOURCE
            .split("\n#[cfg(test)]\nmod tests")
            .next()
            .expect("production half");
        for required in [
            "send_publication_read",
            ".https_only(true)",
            "reqwest::redirect::Policy::none()",
            ".connect_timeout(Duration::from_secs(10))",
            ".timeout(Duration::from_secs(60))",
            "VERIFICATION_BUDGET: Duration = Duration::from_secs(60)",
            "record_content_evidence",
            "content_scope_admits_evidence",
        ] {
            assert!(
                production.contains(required),
                "sync_http.rs production half is missing {required}"
            );
        }
        assert!(!production.contains("http://"));
    }
}
