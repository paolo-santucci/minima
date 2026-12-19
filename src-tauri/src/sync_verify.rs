/* SPDX-License-Identifier: MPL-2.0 */

//! Conditional-semantics verification probe.
//!
//! A provider is usable only after this module proves that the approved folder
//! implements conditional writes. The probe creates exactly one isolated
//! `minima-probe-<32 lowercase hex>` object with create-only semantics, reads
//! it back, requires a strong `ETag` (WebDAV) or a strong Dropbox revision,
//! performs a conditional update with the observed validator, then proves that
//! the superseded validator is rejected with 412/409. The object is deleted
//! with at most two attempts on every exit path, including timeout, transport
//! failure and a failing phase.
//!
//! # Transport and authentication
//!
//! Every request is produced by the crate-private native builder in
//! [`crate::sync_http`]; this module never widens the caller-facing allowlist
//! or accepts a caller-supplied operation. The [`ProbeSender`] port carries the
//! request to the provider and adds the single `Authorization` header for the
//! credential. [`NativeProbeSender`] is the production implementation:
//! HTTPS-only, redirects disabled, 10 s connect and 60 s total timeouts, and a
//! reply bound of [`MAX_PROBE_REPLY`]. Tests inject a recording sender or a
//! `tiny_http` loopback sender.
//!
//! # Dropbox conditional updates
//!
//! Dropbox has no `If-Match` header. The probe proves conditional semantics
//! with the crate-private [`NativeOperation::DropboxProbeUpdate`] operation,
//! which sends `files/upload` with `mode: {".tag":"update","update":<rev>}`,
//! `autorename: false` and `strict_conflict: true` for the probe object only.
//! After the readback, the probe updates with the read revision and then
//! repeats the update with that now-superseded revision. Only a `409` carrying
//! a `path/conflict` error (or a bare conflict status) is accepted; any other
//! answer to the stale write, including a success status, fails verification.

use crate::sync_http::{
    authorization_header, content_range_matches, native_probe, native_propfind, NativeOperation,
    NativeRequest, Precondition, SyncError, SyncErrorCode, PROBE_RANGE_LAST,
};
use crate::sync_provider::ProviderKind;
use crate::sync_secret::SecretCredential;
use reqwest::{
    header::{HeaderMap, HeaderName, HeaderValue, AUTHORIZATION},
    Client, Method, Url,
};
use std::{
    collections::BTreeMap,
    fmt,
    future::Future,
    time::{Duration, Instant},
};

/// Prefix of the single object a probe may create.
const PROBE_PREFIX: &str = "minima-probe-";

/// Entropy bytes behind the 32 lowercase hex characters of the probe name.
const PROBE_ENTROPY_BYTES: usize = 16;

const HEX: &[u8; 16] = b"0123456789abcdef";

/// Upper bound for one probe reply body.
pub(crate) const MAX_PROBE_REPLY: usize = 64 * 1024;

/// Upper bound for the whole probe exchange.
pub(crate) const PROBE_BUDGET: Duration = Duration::from_secs(60);

/// Cleanup attempts per exit path, including the final failing one.
const CLEANUP_ATTEMPTS: usize = 2;

/// Payload written by the create-only phase.
const PROBE_CREATE_BODY: &str = "minima-probe-create";

/// Payload written by the conditional-update phase.
const PROBE_UPDATE_BODY: &str = "minima-probe-update";

/// Payload the stale conditional write attempts. It must never be stored.
const PROBE_STALE_BODY: &str = "minima-probe-stale";

/// Largest interesting response header retained by the sender.
const MAX_INTERESTING_HEADER: usize = 16 * 1024;

/// Whether ranged reads of the folder work (DAV-005): the probe asks for the first
/// bytes of its own object and the folder either answers the exact `206` or it
/// does not. Discovery works either way; an `Unsupported` folder is read by the
/// transient full download instead. Dropbox is assumed to support ranges from its
/// documentation (`Range` on `files/download`); it is not probed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RangeReads {
    Supported,
    Unsupported,
}

/// Bounded reply produced by a [`ProbeSender`].
///
/// Header names are lowercase; only the validators the probe needs are kept.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ProbeReply {
    pub(crate) status: u16,
    pub(crate) headers: BTreeMap<String, String>,
    pub(crate) body: Vec<u8>,
}

/// Transport used by the probe.
///
/// An implementation must send exactly the request it receives, authenticate
/// it with the credential resolved by native code, disable redirects, bound
/// the reply to [`MAX_PROBE_REPLY`] bytes and map a transport, TLS or timeout
/// failure to [`SyncErrorCode::ProviderRequestFailed`] (or `TimedOut` when the
/// failure is a deadline). It must not synthesize, widen or rewrite the
/// request.
pub(crate) trait ProbeSender {
    fn send(
        &self,
        request: NativeRequest,
    ) -> impl Future<Output = Result<ProbeReply, SyncError>> + Send;
}

/// Entropy source could not fill the probe-name buffer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct ProbeEntropyError;

/// Production sender: one bounded, HTTPS-only, no-redirect client and the
/// credential's single `Authorization` header.
pub(crate) struct NativeProbeSender {
    client: Client,
    authorization: HeaderValue,
}

impl NativeProbeSender {
    /// Build the sender for one provider credential.
    ///
    /// The credential shape must belong to the provider kind. The value is
    /// rendered into one sensitive `Authorization` header and kept only in
    /// memory; no credential is formatted in [`fmt::Debug`].
    ///
    /// # Errors
    ///
    /// Returns `InvalidCredential` when the credential shape does not belong
    /// to the provider kind, and `ProviderRequestFailed` when the HTTP client
    /// cannot be constructed. No network I/O happens here.
    pub(crate) fn new(
        kind: ProviderKind,
        credential: &SecretCredential,
    ) -> Result<Self, SyncError> {
        let authorization = authorization_header(kind, credential)?;
        let client = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(10))
            .timeout(PROBE_BUDGET)
            .https_only(true)
            .build()
            .map_err(|_| SyncError::new(SyncErrorCode::ProviderRequestFailed))?;
        Ok(Self {
            client,
            authorization,
        })
    }
}

impl fmt::Debug for NativeProbeSender {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("NativeProbeSender(<redacted>)")
    }
}

impl ProbeSender for NativeProbeSender {
    async fn send(&self, request: NativeRequest) -> Result<ProbeReply, SyncError> {
        let method = Method::from_bytes(request.method.as_bytes())
            .map_err(|_| SyncError::new(SyncErrorCode::InvalidRequest))?;
        let url =
            Url::parse(&request.url).map_err(|_| SyncError::new(SyncErrorCode::InvalidRequest))?;

        let mut headers = HeaderMap::new();
        for (name, value) in &request.headers {
            let name = HeaderName::from_bytes(name.as_bytes())
                .map_err(|_| SyncError::new(SyncErrorCode::InvalidRequest))?;
            // The builder never supplies `Authorization`; refuse to overwrite
            // the single native credential if a future change tried to.
            if name == AUTHORIZATION || headers.contains_key(&name) {
                return Err(SyncError::new(SyncErrorCode::InvalidRequest));
            }
            let value = HeaderValue::from_str(value)
                .map_err(|_| SyncError::new(SyncErrorCode::InvalidRequest))?;
            headers.insert(name, value);
        }
        headers.insert(AUTHORIZATION, self.authorization.clone());

        let mut builder = self.client.request(method, url).headers(headers);
        if let Some(body) = request.body {
            builder = builder.body(body);
        }
        let mut response = builder
            .send()
            .await
            .map_err(|_| SyncError::new(SyncErrorCode::ProviderRequestFailed))?;
        let status = response.status().as_u16();
        if response
            .content_length()
            .is_some_and(|length| length > MAX_PROBE_REPLY as u64)
        {
            return Err(SyncError::new(SyncErrorCode::ProviderRequestFailed));
        }

        let mut headers = BTreeMap::new();
        for name in ["etag", "dropbox-api-result", "content-range"] {
            if let Some(value) = response
                .headers()
                .get(name)
                .and_then(|value| value.to_str().ok())
            {
                if value.len() <= MAX_INTERESTING_HEADER {
                    headers.insert(name.to_string(), value.to_string());
                }
            }
        }

        let mut body = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| SyncError::new(SyncErrorCode::ProviderRequestFailed))?
        {
            if chunk.len() > MAX_PROBE_REPLY.saturating_sub(body.len()) {
                return Err(SyncError::new(SyncErrorCode::ProviderRequestFailed));
            }
            body.extend_from_slice(&chunk);
        }
        Ok(ProbeReply {
            status,
            headers,
            body,
        })
    }
}

/// Generate the isolated probe object name from injected entropy.
///
/// # Errors
///
/// Returns `VerificationFailed` when the injected entropy source fails; no
/// object name exists in that case, so no cleanup is attempted.
fn probe_name<F>(fill: F) -> Result<String, SyncError>
where
    F: FnOnce(&mut [u8; PROBE_ENTROPY_BYTES]) -> Result<(), ProbeEntropyError>,
{
    let mut entropy = [0u8; PROBE_ENTROPY_BYTES];
    fill(&mut entropy).map_err(|_| SyncError::new(SyncErrorCode::VerificationFailed))?;
    let mut name = String::with_capacity(PROBE_PREFIX.len() + PROBE_ENTROPY_BYTES * 2);
    name.push_str(PROBE_PREFIX);
    for byte in entropy {
        name.push(HEX[usize::from(byte >> 4)] as char);
        name.push(HEX[usize::from(byte & 0x0f)] as char);
    }
    Ok(name)
}

/// Check an approved WebDAV folder with an authenticated `PROPFIND Depth: 0`.
///
/// # Errors
///
/// `InvalidDestination` for a non-canonical folder, `InvalidCredential` for a
/// credential shape the provider kind does not permit, `WebdavFolderUnusable`
/// for any reply other than 207 (including 200, 301 and 404),
/// `ReauthorizationRequired` for 401/403, and `ProviderRequestFailed` for a
/// transport, TLS, timeout or oversized-reply failure.
pub(crate) async fn verify_webdav_folder(
    destination: &str,
    credential: &SecretCredential,
) -> Result<(), SyncError> {
    let sender = NativeProbeSender::new(ProviderKind::Webdav, credential)?;
    check_folder_with(destination, &sender).await
}

/// Run the conditional-semantics probe for one provider.
///
/// # Errors
///
/// `InvalidDestination`/`InvalidCredential` for input or credential shapes the
/// kind does not permit, `VerificationFailed` for every conditional-semantics
/// violation (create conflict, missing or non-matching readback, weak or
/// missing validator, rejected conditional update, accepted stale write,
/// failed cleanup), `ReauthorizationRequired` for 401/403,
/// `ProviderRequestFailed` for a transport or oversized-reply failure, and
/// `TimedOut` when the clock exhausts [`PROBE_BUDGET`]. Cleanup is attempted
/// before any error is returned.
pub(crate) async fn verify_probe(
    kind: ProviderKind,
    destination: &str,
    credential: &SecretCredential,
) -> Result<(), SyncError> {
    let sender = NativeProbeSender::new(kind, credential)?;
    probe_with(kind, destination, &sender, Instant::now, |entropy| {
        getrandom::fill(entropy).map_err(|_| ProbeEntropyError)
    })
    .await
    .map(|_| ())
}

/// Injected seam for the WebDAV folder check.
///
/// # Errors
///
/// Same mapping as [`verify_webdav_folder`] from the point of the request
/// onwards.
pub(crate) async fn check_folder_with<S>(destination: &str, sender: &S) -> Result<(), SyncError>
where
    S: ProbeSender + Sync,
{
    let request = native_propfind(destination)?;
    let reply = bounded_reply(sender.send(request).await?)?;
    if reply.status == 207 {
        Ok(())
    } else {
        Err(SyncError::new(SyncErrorCode::WebdavFolderUnusable))
    }
}

/// Injected seam for the probe state machine.
///
/// The name is generated before the first send, the clock bounds the whole
/// exchange, and the isolated object is deleted with at most
/// [`CLEANUP_ATTEMPTS`] attempts on every exit path after the name exists.
///
/// # Errors
///
/// Same mapping as [`verify_probe`], for every step but the last. On success,
/// whether the folder served the ranged read of the probe object as asked (see
/// [`RangeReads`]); that optional step never fails the probe, whatever the folder
/// answers or however the request fails.
pub(crate) async fn probe_with<S, C, F>(
    kind: ProviderKind,
    destination: &str,
    sender: &S,
    clock: C,
    fill: F,
) -> Result<RangeReads, SyncError>
where
    S: ProbeSender + Sync,
    C: Fn() -> Instant,
    F: FnOnce(&mut [u8; PROBE_ENTROPY_BYTES]) -> Result<(), ProbeEntropyError>,
{
    let name = probe_name(fill)?;
    let started = clock();
    let primary = match kind {
        ProviderKind::Webdav => probe_webdav(destination, &name, sender, &clock, started).await,
        ProviderKind::Dropbox => probe_dropbox(destination, &name, sender, &clock, started)
            .await
            .map(|()| RangeReads::Supported),
    };
    let cleanup = delete_object(kind, destination, &name, sender).await;
    match primary {
        Err(error) => Err(error),
        Ok(reads) => cleanup
            .map(|()| reads)
            .map_err(|_| SyncError::new(SyncErrorCode::VerificationFailed)),
    }
}

/// Keep a reply within the probe bound and map the statuses every phase
/// handles the same way.
fn bounded_reply(reply: ProbeReply) -> Result<ProbeReply, SyncError> {
    if reply.body.len() > MAX_PROBE_REPLY {
        return Err(SyncError::new(SyncErrorCode::ProviderRequestFailed));
    }
    match reply.status {
        401 | 403 => Err(SyncError::new(SyncErrorCode::ReauthorizationRequired)),
        500..=599 => Err(SyncError::new(SyncErrorCode::ProviderRequestFailed)),
        _ => Ok(reply),
    }
}

fn budget_exhausted<C>(clock: &C, started: Instant) -> bool
where
    C: Fn() -> Instant,
{
    clock().saturating_duration_since(started) > PROBE_BUDGET
}

async fn send_checked<S, C>(
    sender: &S,
    clock: &C,
    started: Instant,
    request: NativeRequest,
) -> Result<ProbeReply, SyncError>
where
    S: ProbeSender + Sync,
    C: Fn() -> Instant,
{
    if budget_exhausted(clock, started) {
        return Err(SyncError::new(SyncErrorCode::TimedOut));
    }
    let reply = bounded_reply(sender.send(request).await?)?;
    if budget_exhausted(clock, started) {
        return Err(SyncError::new(SyncErrorCode::TimedOut));
    }
    Ok(reply)
}

fn require_status(reply: &ProbeReply, accepted: &[u16]) -> Result<(), SyncError> {
    if accepted.contains(&reply.status) {
        Ok(())
    } else {
        Err(SyncError::new(SyncErrorCode::VerificationFailed))
    }
}

/// A strong entity tag: quoted, no weak marker, no inner quote or control
/// character. The builder applies the same rule to `If-Match`; this check runs
/// first so a weak validator never becomes a conditional request.
fn strong_etag(value: &str) -> bool {
    !value.starts_with("W/")
        && value.len() >= 2
        && value.starts_with('"')
        && value.ends_with('"')
        && !value[1..value.len() - 1].contains('"')
        && !value.chars().any(char::is_control)
}

/// A strong Dropbox revision is a short non-empty alphanumeric token.
fn strong_revision(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value.bytes().all(|byte| byte.is_ascii_alphanumeric())
}

/// Extract the strong revision from a Dropbox API result header.
///
/// # Errors
///
/// Returns `VerificationFailed` when the header is absent, is not JSON, has no
/// `rev` string, or carries a non-strong revision.
fn revision(headers: &BTreeMap<String, String>) -> Result<String, SyncError> {
    let raw = headers
        .get("dropbox-api-result")
        .ok_or_else(|| SyncError::new(SyncErrorCode::VerificationFailed))?;
    let value: serde_json::Value =
        serde_json::from_str(raw).map_err(|_| SyncError::new(SyncErrorCode::VerificationFailed))?;
    let rev = value
        .get("rev")
        .and_then(|value| value.as_str())
        .ok_or_else(|| SyncError::new(SyncErrorCode::VerificationFailed))?;
    if !strong_revision(rev) {
        return Err(SyncError::new(SyncErrorCode::VerificationFailed));
    }
    Ok(rev.to_string())
}

async fn probe_webdav<S, C>(
    destination: &str,
    name: &str,
    sender: &S,
    clock: &C,
    started: Instant,
) -> Result<RangeReads, SyncError>
where
    S: ProbeSender + Sync,
    C: Fn() -> Instant,
{
    let create = native_probe(
        ProviderKind::Webdav,
        destination,
        NativeOperation::ProbePut,
        name,
        Some(PROBE_CREATE_BODY),
        Precondition::CreateOnly,
    )?;
    let created = send_checked(sender, clock, started, create).await?;
    require_status(&created, &[200, 201, 204])?;

    let read = native_probe(
        ProviderKind::Webdav,
        destination,
        NativeOperation::ProbeGet,
        name,
        None,
        Precondition::None,
    )?;
    let read = send_checked(sender, clock, started, read).await?;
    require_status(&read, &[200])?;
    if read.body != PROBE_CREATE_BODY.as_bytes() {
        return Err(SyncError::new(SyncErrorCode::VerificationFailed));
    }
    let etag = read
        .headers
        .get("etag")
        .ok_or_else(|| SyncError::new(SyncErrorCode::VerificationFailed))?;
    if !strong_etag(etag) {
        return Err(SyncError::new(SyncErrorCode::VerificationFailed));
    }

    let update = native_probe(
        ProviderKind::Webdav,
        destination,
        NativeOperation::ProbePut,
        name,
        Some(PROBE_UPDATE_BODY),
        Precondition::Match(etag),
    )?;
    let updated = send_checked(sender, clock, started, update).await?;
    require_status(&updated, &[200, 204])?;

    let stale = native_probe(
        ProviderKind::Webdav,
        destination,
        NativeOperation::ProbePut,
        name,
        Some(PROBE_STALE_BODY),
        Precondition::Match(etag),
    )?;
    let stale = send_checked(sender, clock, started, stale).await?;
    if !matches!(stale.status, 412 | 409) {
        return Err(SyncError::new(SyncErrorCode::VerificationFailed));
    }

    Ok(probe_range_read(destination, name, sender, clock, started).await)
}

/// DAV-005: ask for the first bytes of the probe object, which now holds the
/// update body. The step is optional: a folder that cannot serve a range is still
/// usable, so any failure here (a transport error, a timeout, a refusal such as
/// 401, 403, 405, 501 or a 5xx, an exhausted budget) is the answer
/// `Unsupported` and never an error. The overall probe budget is a real error
/// only before this step (see [`send_checked`]).
async fn probe_range_read<S, C>(
    destination: &str,
    name: &str,
    sender: &S,
    clock: &C,
    started: Instant,
) -> RangeReads
where
    S: ProbeSender + Sync,
    C: Fn() -> Instant,
{
    if budget_exhausted(clock, started) {
        return RangeReads::Unsupported;
    }
    let Ok(request) = native_probe(
        ProviderKind::Webdav,
        destination,
        NativeOperation::ProbeGetRange,
        name,
        None,
        Precondition::None,
    ) else {
        return RangeReads::Unsupported;
    };
    match sender.send(request).await {
        Ok(reply) if !budget_exhausted(clock, started) => range_verdict(&reply),
        // A failed or late optional step proves nothing, so ranges are not relied on.
        Ok(_) | Err(_) => RangeReads::Unsupported,
    }
}

/// `Supported` only for a `206` whose `Content-Range` and body are exactly the
/// first bytes of the update body.
fn range_verdict(reply: &ProbeReply) -> RangeReads {
    let total = PROBE_UPDATE_BODY.len();
    let first = PROBE_RANGE_LAST + 1;
    let expected = format!("bytes 0-{PROBE_RANGE_LAST}/{total}");
    let exact = reply.status == 206
        && content_range_matches(
            reply.headers.get("content-range").map(String::as_str),
            &expected,
        )
        && reply.body.as_slice() == &PROBE_UPDATE_BODY.as_bytes()[..first];
    if exact {
        RangeReads::Supported
    } else {
        RangeReads::Unsupported
    }
}

async fn probe_dropbox<S, C>(
    destination: &str,
    name: &str,
    sender: &S,
    clock: &C,
    started: Instant,
) -> Result<(), SyncError>
where
    S: ProbeSender + Sync,
    C: Fn() -> Instant,
{
    let create = native_probe(
        ProviderKind::Dropbox,
        destination,
        NativeOperation::DropboxProbeUpload,
        name,
        Some(PROBE_CREATE_BODY),
        Precondition::None,
    )?;
    let created = send_checked(sender, clock, started, create).await?;
    require_status(&created, &[200])?;
    let created_rev = revision(&created.headers)?;

    let read = native_probe(
        ProviderKind::Dropbox,
        destination,
        NativeOperation::DropboxProbeDownload,
        name,
        None,
        Precondition::None,
    )?;
    let read = send_checked(sender, clock, started, read).await?;
    require_status(&read, &[200])?;
    if read.body != PROBE_CREATE_BODY.as_bytes() {
        return Err(SyncError::new(SyncErrorCode::VerificationFailed));
    }
    let read_rev = revision(&read.headers)?;
    if read_rev != created_rev {
        return Err(SyncError::new(SyncErrorCode::VerificationFailed));
    }

    // The readback revision is the only acceptable conditional token: the
    // update must succeed against it, and the same token must then be
    // rejected once the update has superseded it.
    let update = native_probe(
        ProviderKind::Dropbox,
        destination,
        NativeOperation::DropboxProbeUpdate { rev: &read_rev },
        name,
        Some(PROBE_UPDATE_BODY),
        Precondition::None,
    )?;
    let updated = send_checked(sender, clock, started, update).await?;
    require_status(&updated, &[200])?;

    let stale = native_probe(
        ProviderKind::Dropbox,
        destination,
        NativeOperation::DropboxProbeUpdate { rev: &created_rev },
        name,
        Some(PROBE_STALE_BODY),
        Precondition::None,
    )?;
    let stale = send_checked(sender, clock, started, stale).await?;
    if !stale_revision_rejected(&stale) {
        return Err(SyncError::new(SyncErrorCode::VerificationFailed));
    }
    Ok(())
}

/// A stale Dropbox update must be answered by a conflict.
///
/// Dropbox reports a superseded revision as `409` with a `path/conflict` error
/// summary. The status alone is not enough: a `409` describing another path
/// error (for example `path/not_found`) is not evidence that the conditional
/// write was refused, so it fails verification. A bare `409` is accepted
/// because that status is the conflict answer `strict_conflict` produces; a
/// success status never is.
fn stale_revision_rejected(reply: &ProbeReply) -> bool {
    if reply.status != 409 {
        return false;
    }
    match serde_json::from_slice::<serde_json::Value>(&reply.body) {
        Ok(value) => path_conflict(&value),
        Err(_) => true,
    }
}

fn path_conflict(value: &serde_json::Value) -> bool {
    let summary = value
        .get("error_summary")
        .and_then(|summary| summary.as_str());
    if summary.is_some_and(|summary| summary.contains("path/conflict")) {
        return true;
    }
    let error_tag = value.pointer("/error/.tag").and_then(|tag| tag.as_str());
    let path_tag = value
        .pointer("/error/path/.tag")
        .and_then(|tag| tag.as_str());
    error_tag == Some("path") && path_tag == Some("conflict")
}

async fn delete_object<S>(
    kind: ProviderKind,
    destination: &str,
    name: &str,
    sender: &S,
) -> Result<(), SyncError>
where
    S: ProbeSender + Sync,
{
    let operation = match kind {
        ProviderKind::Webdav => NativeOperation::ProbeDelete,
        ProviderKind::Dropbox => NativeOperation::DropboxProbeDelete,
    };
    let request = native_probe(kind, destination, operation, name, None, Precondition::None)?;
    let mut last = SyncError::new(SyncErrorCode::VerificationFailed);
    for _ in 0..CLEANUP_ATTEMPTS {
        match sender.send(request.clone()).await {
            Ok(reply) => match bounded_reply(reply) {
                Ok(reply) if matches!(reply.status, 200 | 202 | 204 | 404) => return Ok(()),
                Ok(_) => last = SyncError::new(SyncErrorCode::VerificationFailed),
                Err(error) => last = error,
            },
            Err(error) => last = error,
        }
    }
    Err(last)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::{BTreeSet, VecDeque};
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};
    use std::thread;
    use tauri::async_runtime::block_on;

    const DAV: &str = "https://dav.example.test/books";
    const DROPBOX: &str = "/Books";
    const ETAG_V1: &str = "\"probe-v1\"";
    const ETAG_V2: &str = "\"probe-v2\"";

    fn probe_object() -> String {
        format!("{PROBE_PREFIX}{}", "ab".repeat(16))
    }

    fn fixed_fill(entropy: &mut [u8; PROBE_ENTROPY_BYTES]) -> Result<(), ProbeEntropyError> {
        entropy.fill(0xab);
        Ok(())
    }

    fn reply(status: u16) -> ProbeReply {
        ProbeReply {
            status,
            headers: BTreeMap::new(),
            body: Vec::new(),
        }
    }

    fn read_reply(body: &str, etag: &str) -> ProbeReply {
        let mut reply = reply(200);
        reply.headers.insert("etag".to_string(), etag.to_string());
        reply.body = body.as_bytes().to_vec();
        reply
    }

    fn rev_reply(status: u16, rev: &str) -> ProbeReply {
        let mut reply = reply(status);
        reply.headers.insert(
            "dropbox-api-result".to_string(),
            format!("{{\"rev\":\"{rev}\"}}"),
        );
        reply
    }

    fn dropbox_read_reply(body: &str, rev: &str) -> ProbeReply {
        let mut reply = rev_reply(200, rev);
        reply.body = body.as_bytes().to_vec();
        reply
    }

    fn ok(reply: ProbeReply) -> Result<ProbeReply, SyncError> {
        Ok(reply)
    }

    fn error(code: SyncErrorCode) -> Result<ProbeReply, SyncError> {
        Err(SyncError::new(code))
    }

    struct ScriptedSender {
        script: Mutex<VecDeque<Result<ProbeReply, SyncError>>>,
        requests: Mutex<Vec<NativeRequest>>,
    }

    impl ScriptedSender {
        fn new(script: Vec<Result<ProbeReply, SyncError>>) -> Self {
            Self {
                script: Mutex::new(script.into()),
                requests: Mutex::new(Vec::new()),
            }
        }

        fn requests(&self) -> Vec<NativeRequest> {
            self.requests.lock().unwrap().clone()
        }

        fn cleanup_count(&self) -> usize {
            self.requests()
                .iter()
                .filter(|request| {
                    request.method == "DELETE" || request.url.ends_with("files/delete_v2")
                })
                .count()
        }
    }

    impl ProbeSender for ScriptedSender {
        async fn send(&self, request: NativeRequest) -> Result<ProbeReply, SyncError> {
            self.requests.lock().unwrap().push(request);
            self.script
                .lock()
                .unwrap()
                .pop_front()
                .unwrap_or_else(|| Err(SyncError::new(SyncErrorCode::ProviderRequestFailed)))
        }
    }

    fn run_probe(
        kind: ProviderKind,
        script: Vec<Result<ProbeReply, SyncError>>,
    ) -> (Result<RangeReads, SyncError>, ScriptedSender) {
        let sender = ScriptedSender::new(script);
        let destination = match kind {
            ProviderKind::Webdav => DAV,
            ProviderKind::Dropbox => DROPBOX,
        };
        let result = block_on(probe_with(
            kind,
            destination,
            &sender,
            Instant::now,
            fixed_fill,
        ));
        (result, sender)
    }

    /// The exact `206` a range-capable folder answers the probe's ranged read with.
    fn range_reply() -> ProbeReply {
        let mut reply = reply(206);
        reply.headers.insert(
            "content-range".to_string(),
            format!("bytes 0-3/{}", PROBE_UPDATE_BODY.len()),
        );
        reply.body = PROBE_UPDATE_BODY.as_bytes()[..4].to_vec();
        reply
    }

    fn webdav_success_script() -> Vec<Result<ProbeReply, SyncError>> {
        vec![
            ok(reply(201)),
            ok(read_reply(PROBE_CREATE_BODY, ETAG_V1)),
            ok(reply(204)),
            ok(reply(412)),
            ok(range_reply()),
            ok(reply(204)),
        ]
    }

    fn dropbox_success_script() -> Vec<Result<ProbeReply, SyncError>> {
        vec![
            ok(rev_reply(200, "rev1")),
            ok(dropbox_read_reply(PROBE_CREATE_BODY, "rev1")),
            ok(rev_reply(200, "rev2")),
            ok(path_conflict_reply()),
            ok(reply(200)),
        ]
    }

    /// Dropbox refuses a superseded revision with `409` and a `path/conflict`
    /// error summary.
    fn path_conflict_reply() -> ProbeReply {
        let mut reply = reply(409);
        reply.body = br#"{"error_summary":"path/conflict/file/...","error":{".tag":"path","path":{".tag":"conflict"}}}"#.to_vec();
        reply
    }

    /// A `409` shaped as another path error proves nothing about the
    /// conditional write and must not be accepted as a conflict.
    fn path_not_found_reply() -> ProbeReply {
        let mut reply = reply(409);
        reply.body =
            br#"{"error_summary":"path/not_found/...","error":{".tag":"path","path":{".tag":"not_found"}}}"#
                .to_vec();
        reply
    }

    #[test]
    fn probe_name_is_32_lowercase_hex_and_rejects_hostile_names() {
        let name = probe_name(fixed_fill).unwrap();
        assert_eq!(name, probe_object());
        assert_eq!(name.len(), PROBE_PREFIX.len() + 32);
        assert!(name[PROBE_PREFIX.len()..]
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)));
        assert!(native_probe(
            ProviderKind::Webdav,
            DAV,
            NativeOperation::ProbeGet,
            &name,
            None,
            Precondition::None,
        )
        .is_ok());

        for hostile in [
            format!("{PROBE_PREFIX}{}", "A".repeat(32)),
            format!("{PROBE_PREFIX}abc"),
            "minima-probe-".to_string(),
            "minima-journal-v2.json".to_string(),
            "minima-journal-v1.json".to_string(),
        ] {
            assert_eq!(
                native_probe(
                    ProviderKind::Webdav,
                    DAV,
                    NativeOperation::ProbeGet,
                    &hostile,
                    None,
                    Precondition::None,
                )
                .unwrap_err()
                .code,
                SyncErrorCode::InvalidRequest,
                "{hostile:?}"
            );
        }
    }

    #[test]
    fn webdav_probe_runs_create_read_validate_update_stale_delete_in_order() {
        let (result, sender) = run_probe(ProviderKind::Webdav, webdav_success_script());
        assert!(result.is_ok(), "{result:?}");

        assert_eq!(result.unwrap(), RangeReads::Supported);
        let requests = sender.requests();
        assert_eq!(requests.len(), 6);
        let url = format!("{DAV}/{}", probe_object());
        assert_eq!(requests[0].method, "PUT");
        assert_eq!(requests[0].url, url);
        assert_eq!(
            requests[0].headers.get("if-none-match").map(String::as_str),
            Some("*")
        );
        assert_eq!(requests[0].body.as_deref(), Some(PROBE_CREATE_BODY));
        assert_eq!(requests[1].method, "GET");
        assert_eq!(requests[1].url, url);
        assert_eq!(requests[2].method, "PUT");
        assert_eq!(
            requests[2].headers.get("if-match").map(String::as_str),
            Some(ETAG_V1)
        );
        assert_eq!(requests[2].body.as_deref(), Some(PROBE_UPDATE_BODY));
        assert_eq!(requests[3].method, "PUT");
        assert_eq!(
            requests[3].headers.get("if-match").map(String::as_str),
            Some(ETAG_V1)
        );
        assert_eq!(requests[3].body.as_deref(), Some(PROBE_STALE_BODY));
        assert_eq!(requests[4].method, "GET");
        assert_eq!(requests[4].url, url);
        assert_eq!(
            requests[4].headers,
            BTreeMap::from([("range".to_string(), "bytes=0-3".to_string())]),
            "the ranged read carries only its range"
        );
        assert_eq!(requests[5].method, "DELETE");
        assert_eq!(requests[5].url, url);

        let distinct: BTreeSet<_> = requests.iter().map(|request| request.url.clone()).collect();
        assert_eq!(distinct.len(), 1);
        assert!(url.starts_with(&format!("{DAV}/")));
    }

    #[test]
    fn the_probe_records_whether_the_folder_serves_the_exact_partial_reply() {
        let with_range = |ranged: ProbeReply| {
            let mut script = webdav_success_script();
            script[4] = ok(ranged);
            run_probe(ProviderKind::Webdav, script)
        };
        let mut wrong_range = range_reply();
        wrong_range
            .headers
            .insert("content-range".to_string(), "bytes 0-3/20".to_string());
        let mut other_unit = range_reply();
        other_unit
            .headers
            .insert("content-range".to_string(), "items 0-3/19".to_string());
        let mut missing_range = range_reply();
        missing_range.headers.clear();
        let mut wrong_body = range_reply();
        wrong_body.body = b"nope".to_vec();
        let mut whole = read_reply(PROBE_UPDATE_BODY, ETAG_V2);
        whole.headers.clear();
        let unsupported = [
            ("a whole body", whole),
            ("an unmatched total", wrong_range),
            ("another unit", other_unit),
            ("no Content-Range", missing_range),
            ("other bytes", wrong_body),
            ("416", reply(416)),
            ("a 404", reply(404)),
        ];
        for (label, ranged) in unsupported {
            let (result, sender) = with_range(ranged);
            assert_eq!(result.unwrap(), RangeReads::Unsupported, "{label}");
            assert_eq!(
                sender.cleanup_count(),
                1,
                "{label}: the probe still cleans up"
            );
        }
        // The ranged read is optional: no refusal and no transport failure of it
        // fails the setup (BUG-002), whatever the status means for a required step.
        for status in [401, 403, 405, 501, 500, 503] {
            let (result, sender) = with_range(reply(status));
            assert_eq!(result.unwrap(), RangeReads::Unsupported, "{status}");
            assert_eq!(sender.cleanup_count(), 1, "{status}");
        }
        let mut upper_unit = range_reply();
        upper_unit.headers.insert(
            "content-range".to_string(),
            format!(" BYTES 0-3/{} ", PROBE_UPDATE_BODY.len()),
        );
        let (result, _) = with_range(upper_unit);
        assert_eq!(
            result.unwrap(),
            RangeReads::Supported,
            "unit case and spaces"
        );
        for code in [
            SyncErrorCode::Offline,
            SyncErrorCode::TimedOut,
            SyncErrorCode::ProviderRequestFailed,
        ] {
            let mut script = webdav_success_script();
            script[4] = Err(SyncError::new(code));
            let (result, sender) = run_probe(ProviderKind::Webdav, script);
            assert_eq!(result.unwrap(), RangeReads::Unsupported, "{code:?}");
            assert_eq!(sender.cleanup_count(), 1, "{code:?}");
        }
        // Dropbox ranges are always available and need no extra request.
        let (result, sender) = run_probe(ProviderKind::Dropbox, dropbox_success_script());
        assert_eq!(result.unwrap(), RangeReads::Supported);
        assert_eq!(sender.requests().len(), 5);
    }

    #[test]
    fn a_budget_that_runs_out_during_the_optional_step_records_unsupported() {
        let run = |exhausted_from: usize| {
            let calls = std::rc::Rc::new(std::cell::Cell::new(0usize));
            let base = Instant::now();
            let counter = std::rc::Rc::clone(&calls);
            let clock = move || {
                let n = counter.get();
                counter.set(n + 1);
                if n >= exhausted_from {
                    base + PROBE_BUDGET + Duration::from_secs(1)
                } else {
                    base
                }
            };
            let sender = ScriptedSender::new(webdav_success_script());
            let result = block_on(probe_with(
                ProviderKind::Webdav,
                DAV,
                &sender,
                clock,
                fixed_fill,
            ));
            (result, calls.get(), sender.requests().len())
        };
        let (result, total, requests) = run(usize::MAX);
        assert_eq!(result.unwrap(), RangeReads::Supported);
        assert_eq!(requests, 6);
        // Wherever the budget ends: before the optional step it is a real error;
        // during or after the ranged read it is only the answer "unsupported".
        let mut timed_out = 0;
        let mut unsupported = 0;
        for exhausted_from in 1..total {
            let (result, _, sent) = run(exhausted_from);
            match result {
                Err(error) => {
                    assert_eq!(error.code, SyncErrorCode::TimedOut, "{exhausted_from}");
                    timed_out += 1;
                }
                Ok(reads) => {
                    assert_eq!(reads, RangeReads::Unsupported, "{exhausted_from}");
                    assert!(sent >= 5, "{exhausted_from}: the cleanup still ran");
                    unsupported += 1;
                }
            }
        }
        assert!(
            timed_out > 0 && unsupported >= 2,
            "{timed_out} {unsupported}"
        );
    }

    #[test]
    fn weak_or_missing_etag_fails_before_the_conditional_update() {
        for etag in [Some("W/\"probe-v1\""), Some("probe-v1"), None] {
            let mut read = reply(200);
            read.body = PROBE_CREATE_BODY.as_bytes().to_vec();
            if let Some(value) = etag {
                read.headers.insert("etag".to_string(), value.to_string());
            }
            let script = vec![ok(reply(201)), ok(read), ok(reply(204))];
            let (result, sender) = run_probe(ProviderKind::Webdav, script);
            assert_eq!(
                result.unwrap_err().code,
                SyncErrorCode::VerificationFailed,
                "{etag:?}"
            );
            let requests = sender.requests();
            assert_eq!(requests.len(), 3, "{etag:?}");
            assert!(requests
                .iter()
                .all(|request| request.headers.get("if-match").is_none()));
            assert_eq!(requests[2].method, "DELETE");
        }
    }

    #[test]
    fn an_accepted_stale_write_is_a_failure() {
        for status in [200, 204] {
            let script = vec![
                ok(reply(201)),
                ok(read_reply(PROBE_CREATE_BODY, ETAG_V1)),
                ok(reply(204)),
                ok(reply(status)),
                ok(reply(204)),
            ];
            let (result, sender) = run_probe(ProviderKind::Webdav, script);
            assert_eq!(
                result.unwrap_err().code,
                SyncErrorCode::VerificationFailed,
                "{status}"
            );
            assert_eq!(sender.cleanup_count(), 1);
        }
    }

    #[test]
    fn cleanup_runs_with_at_most_two_attempts_on_every_failing_phase() {
        let phases = [
            ("create conflict", vec![ok(reply(412)), ok(reply(204))]),
            (
                "readback failure",
                vec![ok(reply(201)), ok(reply(404)), ok(reply(204))],
            ),
            (
                "weak validator",
                vec![
                    ok(reply(201)),
                    ok(read_reply(PROBE_CREATE_BODY, "W/\"probe-v1\"")),
                    ok(reply(204)),
                ],
            ),
            (
                "conditional rejection",
                vec![
                    ok(reply(201)),
                    ok(read_reply(PROBE_CREATE_BODY, ETAG_V1)),
                    ok(reply(412)),
                    ok(reply(204)),
                ],
            ),
            (
                "stale acceptance",
                vec![
                    ok(reply(201)),
                    ok(read_reply(PROBE_CREATE_BODY, ETAG_V1)),
                    ok(reply(204)),
                    ok(reply(200)),
                    ok(reply(204)),
                ],
            ),
            (
                "cleanup failure",
                vec![
                    ok(reply(201)),
                    ok(read_reply(PROBE_CREATE_BODY, ETAG_V1)),
                    ok(reply(204)),
                    ok(reply(412)),
                    ok(reply(500)),
                    ok(reply(500)),
                ],
            ),
        ];

        for (label, script) in phases {
            let (result, sender) = run_probe(ProviderKind::Webdav, script);
            assert!(result.is_err(), "{label}");
            let deletes = sender.cleanup_count();
            assert!(
                (1..=CLEANUP_ATTEMPTS).contains(&deletes),
                "{label}: {deletes} DELETE attempts"
            );
            assert_eq!(
                sender
                    .requests()
                    .last()
                    .map(|request| request.method.as_str()),
                Some("DELETE"),
                "{label}"
            );
        }
    }

    #[test]
    fn cleanup_retries_once_and_succeeds_on_the_second_attempt() {
        let script = vec![
            ok(reply(201)),
            ok(read_reply(PROBE_CREATE_BODY, ETAG_V1)),
            ok(reply(204)),
            ok(reply(412)),
            ok(range_reply()),
            ok(reply(500)),
            ok(reply(204)),
        ];
        let (result, sender) = run_probe(ProviderKind::Webdav, script);
        assert!(result.is_ok(), "{result:?}");
        assert_eq!(sender.cleanup_count(), 2);
    }

    #[test]
    fn cleanup_failure_never_turns_success_into_success() {
        let script = vec![
            ok(reply(201)),
            ok(read_reply(PROBE_CREATE_BODY, ETAG_V1)),
            ok(reply(204)),
            ok(reply(412)),
            ok(range_reply()),
            ok(reply(500)),
            ok(reply(500)),
        ];
        let (result, _) = run_probe(ProviderKind::Webdav, script);
        assert_eq!(result.unwrap_err().code, SyncErrorCode::VerificationFailed);
    }

    #[test]
    fn oversized_reply_is_a_bounded_failure_with_cleanup() {
        let mut big = reply(200);
        big.headers.insert("etag".to_string(), ETAG_V1.to_string());
        big.body = vec![b'x'; MAX_PROBE_REPLY + 1];
        let script = vec![ok(reply(201)), ok(big), ok(reply(204))];
        let (result, sender) = run_probe(ProviderKind::Webdav, script);
        assert_eq!(
            result.unwrap_err().code,
            SyncErrorCode::ProviderRequestFailed
        );
        assert_eq!(sender.cleanup_count(), 1);
    }

    #[test]
    fn exhausted_budget_is_a_typed_failure_and_still_cleans_up() {
        let sender = ScriptedSender::new(vec![ok(reply(201)), ok(reply(204))]);
        let ticks = AtomicUsize::new(0);
        let clock = || {
            let tick = ticks.fetch_add(1, Ordering::SeqCst);
            if tick < 2 {
                Instant::now()
            } else {
                Instant::now() + PROBE_BUDGET + Duration::from_secs(1)
            }
        };
        let result = block_on(probe_with(
            ProviderKind::Webdav,
            DAV,
            &sender,
            clock,
            fixed_fill,
        ));
        assert_eq!(result.unwrap_err().code, SyncErrorCode::TimedOut);
        assert_eq!(sender.cleanup_count(), 1);
    }

    #[test]
    fn transport_timeout_is_typed_and_still_cleans_up() {
        let script = vec![
            ok(reply(201)),
            error(SyncErrorCode::TimedOut),
            ok(reply(204)),
        ];
        let (result, sender) = run_probe(ProviderKind::Webdav, script);
        assert_eq!(result.unwrap_err().code, SyncErrorCode::TimedOut);
        assert_eq!(sender.cleanup_count(), 1);
    }

    #[test]
    fn propfind_requires_depth_zero_and_accepts_only_207() {
        let sender = ScriptedSender::new(vec![ok(reply(207))]);
        let result = block_on(check_folder_with(DAV, &sender));
        assert!(result.is_ok(), "{result:?}");
        let requests = sender.requests();
        assert_eq!(requests.len(), 1);
        assert_eq!(requests[0].method, "PROPFIND");
        assert_eq!(requests[0].url, DAV);
        assert_eq!(
            requests[0].headers.get("depth").map(String::as_str),
            Some("0")
        );

        for status in [200, 301, 404] {
            let sender = ScriptedSender::new(vec![ok(reply(status))]);
            let result = block_on(check_folder_with(DAV, &sender));
            assert_eq!(
                result.unwrap_err().code,
                SyncErrorCode::WebdavFolderUnusable,
                "{status}"
            );
        }

        for status in [401, 403] {
            let sender = ScriptedSender::new(vec![ok(reply(status))]);
            let result = block_on(check_folder_with(DAV, &sender));
            assert_eq!(
                result.unwrap_err().code,
                SyncErrorCode::ReauthorizationRequired,
                "{status}"
            );
        }

        let sender = ScriptedSender::new(vec![error(SyncErrorCode::ProviderRequestFailed)]);
        let result = block_on(check_folder_with(DAV, &sender));
        assert_eq!(
            result.unwrap_err().code,
            SyncErrorCode::ProviderRequestFailed
        );
    }

    #[test]
    fn dropbox_probe_uploads_reads_updates_rejects_the_stale_revision_and_deletes() {
        let (result, sender) = run_probe(ProviderKind::Dropbox, dropbox_success_script());
        assert!(result.is_ok(), "{result:?}");
        let requests = sender.requests();
        assert_eq!(requests.len(), 5);

        let expected = format!("{DROPBOX}/{}", probe_object());
        let upload = "https://content.dropboxapi.com/2/files/upload";
        let download = "https://content.dropboxapi.com/2/files/download";
        let arg = |index: usize| -> serde_json::Value {
            serde_json::from_str(requests[index].headers.get("dropbox-api-arg").unwrap()).unwrap()
        };
        for index in 0..requests.len() {
            assert_eq!(
                arg(index)["path"].as_str(),
                Some(expected.as_str()),
                "request {index}"
            );
        }

        assert_eq!(requests[0].method, "POST");
        assert_eq!(requests[0].url, upload);
        assert_eq!(arg(0)["mode"], "add");
        assert_eq!(arg(0)["autorename"], false);
        assert_eq!(arg(0)["strict_conflict"], true);
        assert_eq!(requests[0].body.as_deref(), Some(PROBE_CREATE_BODY));

        assert_eq!(requests[1].method, "POST");
        assert_eq!(requests[1].url, download);

        assert_eq!(requests[2].method, "POST");
        assert_eq!(requests[2].url, upload);
        assert_eq!(arg(2)["mode"][".tag"], "update");
        assert_eq!(arg(2)["mode"]["update"], "rev1");
        assert_eq!(arg(2)["autorename"], false);
        assert_eq!(arg(2)["strict_conflict"], true);
        assert_eq!(requests[2].body.as_deref(), Some(PROBE_UPDATE_BODY));

        assert_eq!(requests[3].method, "POST");
        assert_eq!(requests[3].url, upload);
        assert_eq!(arg(3)["mode"][".tag"], "update");
        assert_eq!(arg(3)["mode"]["update"], "rev1");
        assert_eq!(requests[3].body.as_deref(), Some(PROBE_STALE_BODY));

        assert_eq!(requests[4].method, "POST");
        assert_eq!(
            requests[4].url,
            "https://api.dropboxapi.com/2/files/delete_v2"
        );
    }

    #[test]
    fn dropbox_missing_or_mismatched_revision_is_a_failure() {
        let scripts = [
            vec![ok(reply(200)), ok(reply(200))],
            vec![
                ok(rev_reply(200, "rev1")),
                ok(dropbox_read_reply(PROBE_CREATE_BODY, "rev2")),
                ok(reply(200)),
            ],
        ];
        for script in scripts {
            let (result, sender) = run_probe(ProviderKind::Dropbox, script);
            assert_eq!(result.unwrap_err().code, SyncErrorCode::VerificationFailed);
            assert_eq!(sender.cleanup_count(), 1);
        }
    }

    #[test]
    fn dropbox_stale_update_must_be_a_conflict() {
        for stale in [reply(200), reply(204), path_not_found_reply()] {
            let script = vec![
                ok(rev_reply(200, "rev1")),
                ok(dropbox_read_reply(PROBE_CREATE_BODY, "rev1")),
                ok(rev_reply(200, "rev2")),
                ok(stale),
                ok(reply(200)),
            ];
            let (result, sender) = run_probe(ProviderKind::Dropbox, script);
            assert_eq!(result.unwrap_err().code, SyncErrorCode::VerificationFailed);
            assert_eq!(sender.cleanup_count(), 1);
        }
    }

    #[test]
    fn dropbox_update_failure_is_reported_and_still_cleans_up() {
        let script = vec![
            ok(rev_reply(200, "rev1")),
            ok(dropbox_read_reply(PROBE_CREATE_BODY, "rev1")),
            ok(path_not_found_reply()),
            ok(reply(200)),
        ];
        let (result, sender) = run_probe(ProviderKind::Dropbox, script);
        assert_eq!(result.unwrap_err().code, SyncErrorCode::VerificationFailed);
        assert_eq!(sender.cleanup_count(), 1);

        let script = vec![
            ok(rev_reply(200, "rev1")),
            ok(dropbox_read_reply(PROBE_CREATE_BODY, "rev1")),
            ok(path_not_found_reply()),
            ok(reply(500)),
            ok(reply(200)),
        ];
        let (result, sender) = run_probe(ProviderKind::Dropbox, script);
        assert_eq!(result.unwrap_err().code, SyncErrorCode::VerificationFailed);
        assert_eq!(sender.cleanup_count(), 2);
    }

    #[test]
    fn shared_authorization_helper_matches_the_previous_mapping() {
        use crate::sync_http::authorization_header;

        // Byte-identical to the mapping this module previously duplicated:
        // Basic for a WebDAV Basic credential, Bearer for both token shapes.
        let basic = authorization_header(
            ProviderKind::Webdav,
            &SecretCredential::WebdavBasic {
                username: "user".to_string(),
                password: "pass".to_string(),
            },
        )
        .unwrap();
        assert_eq!(basic.to_str().unwrap(), "Basic dXNlcjpwYXNz");
        assert!(basic.is_sensitive());

        let webdav_bearer = authorization_header(
            ProviderKind::Webdav,
            &SecretCredential::WebdavBearer("SENTINEL-TOKEN".to_string()),
        )
        .unwrap();
        assert_eq!(webdav_bearer.to_str().unwrap(), "Bearer SENTINEL-TOKEN");

        let dropbox = authorization_header(
            ProviderKind::Dropbox,
            &SecretCredential::DropboxRefreshToken("SENTINEL-ACCESS".to_string()),
        )
        .unwrap();
        assert_eq!(dropbox.to_str().unwrap(), "Bearer SENTINEL-ACCESS");

        assert_eq!(
            authorization_header(
                ProviderKind::Dropbox,
                &SecretCredential::WebdavBearer("token".to_string()),
            )
            .unwrap_err()
            .code,
            SyncErrorCode::InvalidCredential
        );
        assert_eq!(
            authorization_header(
                ProviderKind::Webdav,
                &SecretCredential::WebdavBasic {
                    username: "user:name".to_string(),
                    password: "pass".to_string(),
                },
            )
            .unwrap_err()
            .code,
            SyncErrorCode::InvalidCredential
        );
    }

    #[test]
    fn native_sender_never_echoes_the_credential() {
        let sender = NativeProbeSender::new(
            ProviderKind::Webdav,
            &SecretCredential::WebdavBasic {
                username: "SENTINEL-USER".to_string(),
                password: "SENTINEL-PASSWORD".to_string(),
            },
        )
        .unwrap();
        let debug = format!("{sender:?}");
        assert!(!debug.contains("SENTINEL"));
        assert!(!debug.contains("Basic"));

        let error = NativeProbeSender::new(
            ProviderKind::Dropbox,
            &SecretCredential::WebdavBearer("SENTINEL-BEARER".to_string()),
        )
        .unwrap_err();
        assert!(!format!("{error:?}").contains("SENTINEL"));
    }

    #[test]
    fn native_sender_refuses_plaintext_http_transport() {
        let sender = NativeProbeSender::new(
            ProviderKind::Webdav,
            &SecretCredential::WebdavBearer("token".to_string()),
        )
        .unwrap();
        let request = NativeRequest {
            method: "PROPFIND".to_string(),
            url: "http://127.0.0.1:9/books".to_string(),
            headers: BTreeMap::new(),
            body: None,
        };
        let result = block_on(sender.send(request));
        assert_eq!(
            result.unwrap_err().code,
            SyncErrorCode::ProviderRequestFailed
        );

        let mut headers = BTreeMap::new();
        headers.insert("authorization".to_string(), "Bearer caller".to_string());
        let request = NativeRequest {
            method: "PROPFIND".to_string(),
            url: "https://dav.example.test/books".to_string(),
            headers,
            body: None,
        };
        let result = block_on(sender.send(request));
        assert_eq!(result.unwrap_err().code, SyncErrorCode::InvalidRequest);
    }

    // ------------------------------------------------------------------
    // tiny_http loopback fixture: the injected sender drives the real probe
    // state machine against real HTTP conditional semantics. The production
    // client is HTTPS-only (asserted above), so the fixture sender is plain
    // HTTP and exists only in this test module (OQ-19).
    // ------------------------------------------------------------------

    #[derive(Default)]
    struct Fixture {
        object: Option<(Vec<u8>, String)>,
    }

    struct Observed {
        method: String,
        url: String,
        headers: BTreeMap<String, String>,
        status: u16,
    }

    struct LoopbackSender {
        client: Client,
        origin: String,
        observed: Mutex<Vec<Observed>>,
    }

    impl LoopbackSender {
        fn new(origin: &str) -> Self {
            Self {
                client: Client::builder()
                    .redirect(reqwest::redirect::Policy::none())
                    .build()
                    .unwrap(),
                origin: origin.to_string(),
                observed: Mutex::new(Vec::new()),
            }
        }

        fn observed(&self) -> Vec<Observed> {
            let mut observed = self.observed.lock().unwrap();
            std::mem::take(&mut *observed)
        }
    }

    impl ProbeSender for LoopbackSender {
        async fn send(&self, request: NativeRequest) -> Result<ProbeReply, SyncError> {
            let url = request
                .url
                .replacen("https://dav.example.test", &self.origin, 1);
            let method = Method::from_bytes(request.method.as_bytes())
                .map_err(|_| SyncError::new(SyncErrorCode::ProviderRequestFailed))?;
            let mut builder = self
                .client
                .request(method, &url)
                .header(AUTHORIZATION, "Bearer fixture");
            for (name, value) in &request.headers {
                builder = builder.header(name, value);
            }
            if let Some(body) = &request.body {
                builder = builder.body(body.clone());
            }
            let response = builder
                .send()
                .await
                .map_err(|_| SyncError::new(SyncErrorCode::ProviderRequestFailed))?;
            let status = response.status().as_u16();
            let mut headers = BTreeMap::new();
            for name in ["etag", "content-range"] {
                if let Some(value) = response
                    .headers()
                    .get(name)
                    .and_then(|value| value.to_str().ok())
                {
                    headers.insert(name.to_string(), value.to_string());
                }
            }
            let body = response
                .bytes()
                .await
                .map_err(|_| SyncError::new(SyncErrorCode::ProviderRequestFailed))?
                .to_vec();
            let mut sent_headers = request.headers;
            sent_headers.insert("authorization".to_string(), "Bearer fixture".to_string());
            self.observed.lock().unwrap().push(Observed {
                method: request.method,
                url,
                headers: sent_headers,
                status,
            });
            Ok(ProbeReply {
                status,
                headers,
                body,
            })
        }
    }

    fn header(request: &tiny_http::Request, name: &str) -> Option<String> {
        request
            .headers()
            .iter()
            .find(|header| header.field.as_str().as_str().eq_ignore_ascii_case(name))
            .map(|header| header.value.as_str().to_string())
    }

    fn fixture_response(
        status: u16,
        body: Vec<u8>,
        etag: Option<&str>,
    ) -> tiny_http::Response<std::io::Cursor<Vec<u8>>> {
        let mut response = tiny_http::Response::from_data(body).with_status_code(status);
        if let Some(etag) = etag {
            response = response
                .with_header(tiny_http::Header::from_bytes("ETag", etag).expect("fixture header"));
        }
        response
    }

    fn handle_fixture(mut request: tiny_http::Request, state: &Mutex<Fixture>) {
        let method = request.method().as_str().to_string();
        let depth = header(&request, "depth");
        let none_match = header(&request, "if-none-match");
        let if_match = header(&request, "if-match");
        let range = header(&request, "range");
        let authenticated = header(&request, "authorization").is_some();
        let mut body = Vec::new();
        let _ = request.as_reader().read_to_end(&mut body);

        let response = match method.as_str() {
            "PROPFIND" if authenticated && depth.as_deref() == Some("0") => {
                fixture_response(207, Vec::new(), None)
            }
            "PROPFIND" => fixture_response(401, Vec::new(), None),
            "PUT" if none_match.as_deref() == Some("*") => {
                let mut state = state.lock().unwrap();
                if state.object.is_some() {
                    fixture_response(412, Vec::new(), None)
                } else {
                    state.object = Some((body, ETAG_V1.to_string()));
                    fixture_response(201, Vec::new(), Some(ETAG_V1))
                }
            }
            "PUT" => {
                let mut state = state.lock().unwrap();
                let matches = match (&mut state.object, if_match.as_deref()) {
                    (Some((stored, current)), Some(etag)) if current == etag => {
                        *stored = body;
                        *current = ETAG_V2.to_string();
                        true
                    }
                    _ => false,
                };
                if matches {
                    fixture_response(204, Vec::new(), Some(ETAG_V2))
                } else {
                    fixture_response(412, Vec::new(), None)
                }
            }
            "GET" => {
                let state = state.lock().unwrap();
                match (&state.object, range.as_deref()) {
                    (Some((stored, etag)), Some("bytes=0-3")) => {
                        let total = stored.len();
                        fixture_response(206, stored[..4].to_vec(), Some(etag)).with_header(
                            tiny_http::Header::from_bytes(
                                "Content-Range",
                                format!("bytes 0-3/{total}"),
                            )
                            .expect("fixture header"),
                        )
                    }
                    (Some((stored, etag)), _) => fixture_response(200, stored.clone(), Some(etag)),
                    (None, _) => fixture_response(404, Vec::new(), None),
                }
            }
            "DELETE" => {
                state.lock().unwrap().object.take();
                fixture_response(204, Vec::new(), None)
            }
            _ => fixture_response(405, Vec::new(), None),
        };
        let _ = request.respond(response);
    }

    #[test]
    fn tiny_http_fixture_accepts_the_full_conditional_round_trip() {
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let address = server.server_addr().to_ip().unwrap();
        let state = Arc::new(Mutex::new(Fixture::default()));
        let stop = Arc::new(AtomicBool::new(false));
        let fixture = {
            let state = Arc::clone(&state);
            let stop = Arc::clone(&stop);
            thread::spawn(move || {
                while !stop.load(Ordering::SeqCst) {
                    match server.recv_timeout(Duration::from_millis(25)) {
                        Ok(Some(request)) => handle_fixture(request, &state),
                        Ok(None) => continue,
                        Err(_) => break,
                    }
                }
            })
        };

        let origin = format!("http://{address}");
        let sender = LoopbackSender::new(&origin);
        let result = block_on(async {
            check_folder_with(DAV, &sender).await?;
            probe_with(ProviderKind::Webdav, DAV, &sender, Instant::now, fixed_fill).await
        });

        stop.store(true, Ordering::SeqCst);
        fixture.join().unwrap();
        assert_eq!(result.unwrap(), RangeReads::Supported);

        let observed = sender.observed();
        let statuses: Vec<u16> = observed.iter().map(|entry| entry.status).collect();
        assert_eq!(statuses, vec![207, 201, 200, 204, 412, 206, 204]);

        assert_eq!(observed[0].method, "PROPFIND");
        assert_eq!(
            observed[0].headers.get("depth").map(String::as_str),
            Some("0")
        );
        assert_eq!(observed[0].url, format!("{origin}/books"));
        assert!(observed[0].headers.contains_key("authorization"));

        let paths: BTreeSet<String> = observed[1..]
            .iter()
            .map(|entry| entry.url.clone())
            .collect();
        assert_eq!(paths.len(), 1);
        let probe_path = paths.into_iter().next().unwrap();
        assert!(probe_path.starts_with(&format!("{origin}/books/{PROBE_PREFIX}")));
        assert_eq!(
            observed[1].headers.get("if-none-match").map(String::as_str),
            Some("*")
        );
        assert_eq!(
            observed[3].headers.get("if-match").map(String::as_str),
            Some(ETAG_V1)
        );
        assert_eq!(
            observed[4].headers.get("if-match").map(String::as_str),
            Some(ETAG_V1)
        );
        assert_eq!(
            observed[5].headers.get("range").map(String::as_str),
            Some("bytes=0-3")
        );
        let fixture = state.lock().unwrap();
        assert!(fixture.object.is_none());
    }
}
