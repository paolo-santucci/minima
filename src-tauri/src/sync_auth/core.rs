/* SPDX-License-Identifier: MPL-2.0 */

//! Portable core of the Dropbox authorization-code flow.
//!
//! This module is deliberately host-independent. It owns PKCE S256
//! generation, the authorization-URL and token-exchange builders, callback
//! parsing, single-use state and token-response parsing, and depends only on
//! portable crates. The desktop listener, the mobile deep-link adapter and the
//! HTTP sender live elsewhere and consume these primitives.
//!
//! No value in this module is formatted into an error or a `Debug` output.
//! [`Pkce`], [`PendingFlow`], [`CallbackParams`] and [`TokenResponse`] redact
//! their fields, and the error enums carry no provider text, so a log line or
//! a serialized error can never contain a verifier, a code or a token.

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::fmt;

/// Dropbox authorization endpoint.
pub(crate) const AUTHORIZATION_ENDPOINT: &str = "https://www.dropbox.com/oauth2/authorize";

/// Dropbox token endpoint. The exchange sender must reach it over HTTPS.
pub(crate) const TOKEN_ENDPOINT: &str = "https://api.dropboxapi.com/oauth2/token";

/// Exact path the desktop loopback listener accepts.
pub(crate) const CALLBACK_PATH: &str = "/callback";

/// Upper bound for the callback query string, excluding the `?`.
pub(crate) const MAX_CALLBACK_QUERY: usize = 8 * 1024;

/// Upper bound for one token-endpoint reply body.
pub(crate) const MAX_TOKEN_REPLY: usize = 64 * 1024;

/// Mobile callback address, opened by the operating system.
#[cfg(any(target_os = "android", target_os = "ios", test))]
pub(crate) const DEEP_LINK_REDIRECT_URI: &str = "minima://oauth";

/// The single redirect URI shared by the authorization URL and the exchange.
/// The Dropbox app must list the value of every platform it is used on.
#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub(crate) const REDIRECT_URI: &str = "http://127.0.0.1:53682/callback";
#[cfg(any(target_os = "android", target_os = "ios"))]
pub(crate) const REDIRECT_URI: &str = DEEP_LINK_REDIRECT_URI;

const PKCE_BYTES: usize = 32;
const PKCE_ENTROPY_BYTES: usize = PKCE_BYTES * 2;
const HEX_UPPER: &[u8; 16] = b"0123456789ABCDEF";

/// System entropy could not fill the PKCE buffers.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct EntropyError;

/// A PKCE verifier/challenge pair and the matching single-use state.
///
/// Fields are private and `Debug` is redacted; the values leave the type only
/// through the named accessors or [`PendingFlow`].
#[derive(Clone)]
pub(crate) struct Pkce {
    verifier: String,
    challenge: String,
    state: String,
}

impl Pkce {
    /// Unpadded base64url PKCE code verifier.
    pub(crate) fn code_verifier(&self) -> &str {
        &self.verifier
    }

    /// Unpadded base64url S256 challenge for [`Self::code_verifier`].
    pub(crate) fn code_challenge(&self) -> &str {
        &self.challenge
    }

    /// Unpadded base64url single-use state.
    pub(crate) fn state(&self) -> &str {
        &self.state
    }
}

impl fmt::Debug for Pkce {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Pkce(<redacted>)")
    }
}

/// Generate a fresh PKCE pair and state from the system entropy source.
///
/// # Errors
///
/// Returns [`EntropyError`] when the operating system cannot produce 64 random
/// bytes. No partially filled value is returned.
pub(crate) fn pkce() -> Result<Pkce, EntropyError> {
    pkce_with(|entropy| getrandom::fill(entropy).map_err(|_| EntropyError))
}

/// Generate a PKCE pair and state through an injected entropy source.
///
/// # Errors
///
/// Propagates the injected source's [`EntropyError`] unchanged.
pub(crate) fn pkce_with(
    fill: impl FnOnce(&mut [u8; PKCE_ENTROPY_BYTES]) -> Result<(), EntropyError>,
) -> Result<Pkce, EntropyError> {
    let mut entropy = [0u8; PKCE_ENTROPY_BYTES];
    fill(&mut entropy)?;
    Ok(pkce_from_entropy(&entropy))
}

/// Build a PKCE pair from 64 caller-supplied bytes.
///
/// The first 32 bytes become the verifier and the last 32 become the state.
/// This is the deterministic seam used by tests; production code calls
/// [`pkce`].
pub(crate) fn pkce_from_entropy(entropy: &[u8; PKCE_ENTROPY_BYTES]) -> Pkce {
    let (verifier_bytes, state_bytes) = entropy.split_at(PKCE_BYTES);
    let verifier = base64url(verifier_bytes);
    let challenge = s256_challenge(&verifier);
    Pkce {
        verifier,
        challenge,
        state: base64url(state_bytes),
    }
}

/// Unpadded base64url SHA-256 digest of `verifier`.
pub(crate) fn s256_challenge(verifier: &str) -> String {
    base64url(Sha256::digest(verifier.as_bytes()).as_slice())
}

/// Build the Dropbox authorization URL for a pending flow.
///
/// The URL carries the public app key, the S256 challenge, the offline access
/// type and the shared [`REDIRECT_URI`]. It never carries a client secret.
pub(crate) fn authorization_url(app_key: &str, challenge: &str, state: &str) -> String {
    format!(
        concat!(
            "{}?client_id={}&response_type=code",
            "&code_challenge={}&code_challenge_method=S256",
            "&token_access_type=offline&redirect_uri={}&state={}"
        ),
        AUTHORIZATION_ENDPOINT,
        form_encode(app_key),
        form_encode(challenge),
        REDIRECT_URI,
        form_encode(state)
    )
}

/// Build the `application/x-www-form-urlencoded` token-exchange body.
///
/// The body binds the authorization code to the pending verifier and the same
/// [`REDIRECT_URI`] used by [`authorization_url`]; it never carries a client
/// secret.
pub(crate) fn exchange_form(app_key: &str, code: &str, verifier: &str) -> String {
    format!(
        concat!(
            "grant_type=authorization_code&code={}&code_verifier={}",
            "&client_id={}&redirect_uri={}"
        ),
        form_encode(code),
        form_encode(verifier),
        form_encode(app_key),
        REDIRECT_URI
    )
}

/// Accepted callback parameters.
#[derive(Clone, PartialEq, Eq)]
pub(crate) struct CallbackParams {
    code: String,
    state: String,
}

impl CallbackParams {
    /// Authorization code to exchange.
    pub(crate) fn code(&self) -> &str {
        &self.code
    }

    /// Single-use state to compare with the pending flow.
    pub(crate) fn state(&self) -> &str {
        &self.state
    }
}

impl fmt::Debug for CallbackParams {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("CallbackParams(<redacted>)")
    }
}

/// Why a callback was rejected. Variants carry no provider text.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CallbackError {
    /// Request target was not exactly [`CALLBACK_PATH`].
    WrongPath,
    /// Query string exceeded [`MAX_CALLBACK_QUERY`].
    QueryTooLarge,
    /// The request carried a body.
    BodyPresent,
    /// The request target carried a fragment.
    FragmentPresent,
    /// No `code` parameter was present.
    MissingCode,
    /// No `state` parameter was present.
    MissingState,
    /// `code` appeared more than once.
    DuplicateCode,
    /// `state` appeared more than once.
    DuplicateState,
    /// The provider reported `error=access_denied`.
    AuthorizationDenied,
    /// The provider reported a different `error` value.
    AuthorizationError,
    /// A query parameter was structurally invalid or not UTF-8.
    Malformed,
}

/// Parse one loopback callback request target.
///
/// `target` is the request target (`path[?query]`) and `has_body` reports
/// whether the request advertised a body. Only [`CALLBACK_PATH`] with exactly
/// one `code` and one `state` is accepted; an `error` value maps to
/// [`CallbackError::AuthorizationDenied`] or
/// [`CallbackError::AuthorizationError`] before any code is considered.
///
/// # Errors
///
/// Returns the matching [`CallbackError`] for a wrong path, an oversized or
/// malformed query, a body or fragment, a missing or duplicated parameter, or
/// a provider error.
pub(crate) fn parse_callback(
    target: &str,
    has_body: bool,
) -> Result<CallbackParams, CallbackError> {
    if has_body {
        return Err(CallbackError::BodyPresent);
    }
    if target.contains('#') {
        return Err(CallbackError::FragmentPresent);
    }
    let (path, query) = match target.split_once('?') {
        Some((path, query)) => (path, query),
        None => (target, ""),
    };
    if path != CALLBACK_PATH {
        return Err(CallbackError::WrongPath);
    }
    if query.len() > MAX_CALLBACK_QUERY {
        return Err(CallbackError::QueryTooLarge);
    }

    let mut code: Option<String> = None;
    let mut state: Option<String> = None;
    let mut error: Option<String> = None;
    for pair in query.split('&').filter(|pair| !pair.is_empty()) {
        let (raw_key, raw_value) = pair.split_once('=').ok_or(CallbackError::Malformed)?;
        let key = percent_decode(raw_key)?;
        let value = percent_decode(raw_value)?;
        match key.as_str() {
            "code" => {
                if code.replace(value).is_some() {
                    return Err(CallbackError::DuplicateCode);
                }
            }
            "state" => {
                if state.replace(value).is_some() {
                    return Err(CallbackError::DuplicateState);
                }
            }
            "error" => {
                if error.replace(value).is_some() {
                    return Err(CallbackError::AuthorizationError);
                }
            }
            _ => {}
        }
    }

    if let Some(error) = error {
        return if error == "access_denied" {
            Err(CallbackError::AuthorizationDenied)
        } else {
            Err(CallbackError::AuthorizationError)
        };
    }
    let code = code.ok_or(CallbackError::MissingCode)?;
    let state = state.ok_or(CallbackError::MissingState)?;
    Ok(CallbackParams { code, state })
}

/// One pending authorization flow.
///
/// It owns the challenge needed to build the URL and the verifier until a
/// matching state consumes it. `Debug` is redacted.
pub(crate) struct PendingFlow {
    state: String,
    challenge: String,
    verifier: Option<String>,
}

impl PendingFlow {
    /// Start a flow from a freshly generated [`Pkce`].
    pub(crate) fn begin(pkce: Pkce) -> Self {
        Self {
            state: pkce.state,
            challenge: pkce.challenge,
            verifier: Some(pkce.verifier),
        }
    }

    /// The state value this flow accepts.
    pub(crate) fn state(&self) -> &str {
        &self.state
    }

    /// Build the authorization URL for this flow.
    pub(crate) fn authorization_url(&self, app_key: &str) -> String {
        authorization_url(app_key, &self.challenge, &self.state)
    }

    /// Consume the flow when `candidate` matches, returning the verifier once.
    ///
    /// A non-matching candidate returns `None` and leaves the pending verifier
    /// intact, so the correct state can still complete the flow. A second call
    /// with the right value returns `None` because the verifier was taken.
    pub(crate) fn consume(&mut self, candidate: &str) -> Option<String> {
        if self.state != candidate {
            return None;
        }
        self.verifier.take()
    }
}

impl fmt::Debug for PendingFlow {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("PendingFlow(<redacted>)")
    }
}

/// Parsed Dropbox token-endpoint reply.
///
/// The two tokens are held only in native memory and `Debug` is redacted. The
/// type implements neither `Display` nor `Serialize`, so it cannot be rendered
/// into a log line or an IPC response by accident.
#[derive(Clone)]
pub(crate) struct TokenResponse {
    access_token: String,
    refresh_token: String,
    expires_in: Option<u64>,
}

impl TokenResponse {
    /// Short-lived access token. Callers keep it in native memory only.
    pub(crate) fn access_token(&self) -> &str {
        &self.access_token
    }

    /// Long-lived refresh token. Callers write it only to credential storage.
    pub(crate) fn refresh_token(&self) -> &str {
        &self.refresh_token
    }

    /// Lifetime in seconds reported by the provider, when present.
    pub(crate) fn expires_in(&self) -> Option<u64> {
        self.expires_in
    }
}

impl fmt::Debug for TokenResponse {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("TokenResponse(<redacted>)")
    }
}

/// Why a token-endpoint reply was rejected. Variants carry no reply text.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum TokenError {
    /// The endpoint answered 401/403 or omitted a required token.
    ReauthorizationRequired,
    /// The endpoint answered with a redirect status.
    Redirected,
    /// The endpoint URL was not HTTPS.
    NonHttpsEndpoint,
    /// The reply body exceeded [`MAX_TOKEN_REPLY`].
    ReplyTooLarge,
    /// The reply was not a JSON object with the expected field types.
    Malformed,
    /// The endpoint answered with an unexpected status.
    UnexpectedStatus,
}

#[derive(Deserialize)]
struct RawTokenResponse {
    access_token: Option<String>,
    refresh_token: Option<String>,
    expires_in: Option<u64>,
}

/// Parse one bounded token-endpoint reply.
///
/// `token_url` must be HTTPS, and `body` must not exceed [`MAX_TOKEN_REPLY`].
/// A 401/403 or a missing/empty token maps to
/// [`TokenError::ReauthorizationRequired`]. The returned [`TokenResponse`]
/// redacts its values from `Debug`; errors never echo the body.
///
/// # Errors
///
/// Returns the matching [`TokenError`] for a non-HTTPS endpoint, an oversized
/// reply, a redirect or unexpected status, a reauthorization response, or a
/// malformed body.
pub(crate) fn parse_token_response(
    status: u16,
    token_url: &str,
    body: &[u8],
) -> Result<TokenResponse, TokenError> {
    if !token_url.starts_with("https://") {
        return Err(TokenError::NonHttpsEndpoint);
    }
    if body.len() > MAX_TOKEN_REPLY {
        return Err(TokenError::ReplyTooLarge);
    }
    match status {
        401 | 403 => return Err(TokenError::ReauthorizationRequired),
        300..=399 => return Err(TokenError::Redirected),
        200..=299 => {}
        _ => return Err(TokenError::UnexpectedStatus),
    }

    let raw: RawTokenResponse = serde_json::from_slice(body).map_err(|_| TokenError::Malformed)?;
    let access_token = raw
        .access_token
        .filter(|value| !value.is_empty())
        .ok_or(TokenError::ReauthorizationRequired)?;
    let refresh_token = raw
        .refresh_token
        .filter(|value| !value.is_empty())
        .ok_or(TokenError::ReauthorizationRequired)?;
    Ok(TokenResponse {
        access_token,
        refresh_token,
        expires_in: raw.expires_in,
    })
}

fn base64url(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

/// Percent-encode one form value. Unreserved bytes plus `:` and `/` stay
/// literal so the shared [`REDIRECT_URI`] remains legible and valid in a query.
fn form_encode(value: &str) -> String {
    let mut encoded = String::with_capacity(value.len());
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' | b':' | b'/' => {
                encoded.push(char::from(byte));
            }
            _ => {
                encoded.push('%');
                encoded.push(char::from(HEX_UPPER[usize::from(byte >> 4)]));
                encoded.push(char::from(HEX_UPPER[usize::from(byte & 0x0f)]));
            }
        }
    }
    encoded
}

fn percent_decode(input: &str) -> Result<String, CallbackError> {
    let bytes = input.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        match bytes[index] {
            b'%' => {
                let high = hex_value(*bytes.get(index + 1).ok_or(CallbackError::Malformed)?)?;
                let low = hex_value(*bytes.get(index + 2).ok_or(CallbackError::Malformed)?)?;
                decoded.push((high << 4) | low);
                index += 3;
            }
            b'+' => {
                decoded.push(b' ');
                index += 1;
            }
            byte => {
                decoded.push(byte);
                index += 1;
            }
        }
    }
    String::from_utf8(decoded).map_err(|_| CallbackError::Malformed)
}

fn hex_value(byte: u8) -> Result<u8, CallbackError> {
    match byte {
        b'0'..=b'9' => Ok(byte - b'0'),
        b'a'..=b'f' => Ok(byte - b'a' + 10),
        b'A'..=b'F' => Ok(byte - b'A' + 10),
        _ => Err(CallbackError::Malformed),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // RFC 7636 Appendix B verifier/challenge pair.
    const RFC_VERIFIER: &str = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    const RFC_CHALLENGE: &str = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

    const ACCESS_TOKEN: &str = "sl.ACCESS_TOKEN_SENTINEL";
    const REFRESH_TOKEN: &str = "REFRESH_TOKEN_SENTINEL";

    fn decoded_len(value: &str) -> usize {
        URL_SAFE_NO_PAD
            .decode(value)
            .map(|bytes| bytes.len())
            .unwrap_or(0)
    }

    fn valid_token_body() -> Vec<u8> {
        format!(
            concat!(
                r#"{{"access_token":"{}","refresh_token":"{}","#,
                r#""expires_in":14400,"token_type":"bearer"}}"#
            ),
            ACCESS_TOKEN, REFRESH_TOKEN
        )
        .into_bytes()
    }

    fn callback_with_query_len(len: usize) -> String {
        let prefix = "code=abc&state=xyz&pad=";
        let pad = len.saturating_sub(prefix.len());
        format!("/callback?{prefix}{}", "a".repeat(pad))
    }

    #[test]
    fn rfc7636_appendix_b_vector_reproduces() {
        assert_eq!(s256_challenge(RFC_VERIFIER), RFC_CHALLENGE);
    }

    #[test]
    fn pkce_entropy_is_32_bytes_in_unpadded_base64url() {
        let pkce = pkce_from_entropy(&[7u8; 64]);
        assert_eq!(decoded_len(pkce.code_verifier()), 32);
        assert_eq!(decoded_len(pkce.state()), 32);
        assert_eq!(pkce.code_verifier().len(), 43);
        assert_eq!(pkce.state().len(), 43);
        assert!(!pkce.code_verifier().contains('='));
        assert!(!pkce.state().contains('='));
        assert_eq!(pkce.code_challenge(), s256_challenge(pkce.code_verifier()));
    }

    #[test]
    fn pkce_two_flows_differ() {
        let first = pkce_from_entropy(&[1u8; 64]);
        let second = pkce_from_entropy(&[2u8; 64]);
        assert_ne!(first.code_verifier(), second.code_verifier());
        assert_ne!(first.state(), second.state());
        assert_ne!(first.code_challenge(), second.code_challenge());
    }

    #[test]
    fn live_pkce_generates_two_distinct_flows() {
        let first = match pkce() {
            Ok(value) => value,
            Err(error) => panic!("system entropy unavailable: {error:?}"),
        };
        let second = match pkce() {
            Ok(value) => value,
            Err(error) => panic!("system entropy unavailable: {error:?}"),
        };
        assert_eq!(decoded_len(first.code_verifier()), 32);
        assert_eq!(decoded_len(first.state()), 32);
        assert_ne!(first.code_verifier(), second.code_verifier());
        assert_ne!(first.state(), second.state());
    }

    #[test]
    fn pkce_reports_entropy_failure_without_panicking() {
        let outcome = pkce_with(|_| Err(EntropyError));
        assert!(matches!(outcome, Err(EntropyError)));
    }

    #[test]
    fn authorization_url_has_required_parameters() {
        let pkce = pkce_from_entropy(&[3u8; 64]);
        let url = authorization_url("app-key", pkce.code_challenge(), pkce.state());

        assert!(url.starts_with(AUTHORIZATION_ENDPOINT));
        assert!(url.contains("client_id=app-key"));
        assert!(url.contains("response_type=code"));
        assert!(url.contains("code_challenge_method=S256"));
        assert!(url.contains("token_access_type=offline"));
        assert!(url.contains(&format!("code_challenge={}", pkce.code_challenge())));
        assert!(url.contains(&format!("redirect_uri={REDIRECT_URI}")));
        assert!(!url.contains("client_secret"));
        assert!(!url.contains("client-secret"));
    }

    #[test]
    fn callback_accepts_exact_path_with_code_and_state() {
        let params = match parse_callback("/callback?code=abc&state=xyz", false) {
            Ok(params) => params,
            Err(error) => panic!("accepted callback rejected: {error:?}"),
        };
        assert_eq!(params.code(), "abc");
        assert_eq!(params.state(), "xyz");
    }

    #[test]
    fn callback_ignores_unrelated_query_parameters() {
        let params = match parse_callback("/callback?state=xyz&foo=bar&code=abc&baz=1", false) {
            Ok(params) => params,
            Err(error) => panic!("accepted callback rejected: {error:?}"),
        };
        assert_eq!(params.code(), "abc");
        assert_eq!(params.state(), "xyz");
    }

    #[test]
    fn callback_rejects_wrong_path() {
        for target in [
            "/other?code=abc&state=xyz",
            "/callback/extra?code=abc&state=xyz",
            "/?code=abc&state=xyz",
            "/callback/extra",
        ] {
            assert_eq!(
                parse_callback(target, false),
                Err(CallbackError::WrongPath),
                "target {target}"
            );
        }
    }

    #[test]
    fn callback_rejects_missing_state() {
        assert_eq!(
            parse_callback("/callback?code=abc", false),
            Err(CallbackError::MissingState)
        );
    }

    #[test]
    fn callback_rejects_missing_code() {
        assert_eq!(
            parse_callback("/callback?state=xyz", false),
            Err(CallbackError::MissingCode)
        );
    }

    #[test]
    fn callback_rejects_repeated_state() {
        assert_eq!(
            parse_callback("/callback?code=abc&state=xyz&state=xyz", false),
            Err(CallbackError::DuplicateState)
        );
    }

    #[test]
    fn callback_rejects_repeated_code() {
        assert_eq!(
            parse_callback("/callback?code=abc&code=abc&state=xyz", false),
            Err(CallbackError::DuplicateCode)
        );
    }

    #[test]
    fn callback_rejects_oversized_query_at_the_exact_bound() {
        assert!(parse_callback(&callback_with_query_len(MAX_CALLBACK_QUERY), false).is_ok());
        assert_eq!(
            parse_callback(&callback_with_query_len(MAX_CALLBACK_QUERY + 1), false),
            Err(CallbackError::QueryTooLarge)
        );
    }

    #[test]
    fn callback_rejects_a_request_with_a_body() {
        assert_eq!(
            parse_callback("/callback?code=abc&state=xyz", true),
            Err(CallbackError::BodyPresent)
        );
    }

    #[test]
    fn callback_rejects_a_fragment() {
        assert_eq!(
            parse_callback("/callback?code=abc&state=xyz#fragment", false),
            Err(CallbackError::FragmentPresent)
        );
    }

    #[test]
    fn callback_maps_access_denied_to_a_typed_denial() {
        assert_eq!(
            parse_callback("/callback?error=access_denied", false),
            Err(CallbackError::AuthorizationDenied)
        );
        assert_eq!(
            parse_callback("/callback?error=access_denied&state=xyz", false),
            Err(CallbackError::AuthorizationDenied)
        );
    }

    #[test]
    fn callback_maps_unknown_error_to_a_typed_failure() {
        assert_eq!(
            parse_callback("/callback?error=server_error", false),
            Err(CallbackError::AuthorizationError)
        );
        assert_eq!(
            parse_callback("/callback?error=access_denied&error=access_denied", false),
            Err(CallbackError::AuthorizationError)
        );
    }

    #[test]
    fn callback_percent_decodes_values() {
        let params = match parse_callback("/callback?code=a%2Db&state=x%2Dy", false) {
            Ok(params) => params,
            Err(error) => panic!("accepted callback rejected: {error:?}"),
        };
        assert_eq!(params.code(), "a-b");
        assert_eq!(params.state(), "x-y");
    }

    #[test]
    fn state_is_single_use() {
        let pkce = pkce_from_entropy(&[4u8; 64]);
        let state = pkce.state().to_owned();
        let expected_verifier = pkce.code_verifier().to_owned();
        let mut flow = PendingFlow::begin(pkce);

        assert_eq!(flow.state(), state);
        assert_eq!(flow.consume(&state), Some(expected_verifier));
        assert_eq!(flow.consume(&state), None);
    }

    #[test]
    fn wrong_state_does_not_consume_the_pending_flow() {
        let pkce = pkce_from_entropy(&[5u8; 64]);
        let state = pkce.state().to_owned();
        let expected_verifier = pkce.code_verifier().to_owned();
        let mut flow = PendingFlow::begin(pkce);

        assert_eq!(flow.consume("wrong-state"), None);
        assert_eq!(flow.consume(""), None);
        assert_eq!(flow.consume(&state), Some(expected_verifier));
        assert_eq!(flow.consume(&state), None);
    }

    #[test]
    fn pending_flow_builds_the_authorization_url_from_its_challenge() {
        let pkce = pkce_from_entropy(&[6u8; 64]);
        let challenge = pkce.code_challenge().to_owned();
        let state = pkce.state().to_owned();
        let flow = PendingFlow::begin(pkce);

        let url = flow.authorization_url("app-key");
        assert!(url.contains(&format!("code_challenge={challenge}")));
        assert!(url.contains(&format!("state={state}")));
    }

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    #[test]
    fn desktop_redirect_is_one_constant_shared_by_builder_and_exchange() {
        assert_eq!(REDIRECT_URI, "http://127.0.0.1:53682/callback");

        let pkce = pkce_from_entropy(&[8u8; 64]);
        let url = authorization_url("app-key", pkce.code_challenge(), pkce.state());
        let form = exchange_form("app-key", "code", pkce.code_verifier());

        assert!(url.contains(&format!("redirect_uri={REDIRECT_URI}")));
        assert!(form.contains(&format!("redirect_uri={REDIRECT_URI}")));
        assert!(!form.contains("client_secret"));
    }

    #[test]
    fn token_response_parses_the_pair_and_redacts_debug() {
        let token = match parse_token_response(200, TOKEN_ENDPOINT, &valid_token_body()) {
            Ok(token) => token,
            Err(error) => panic!("valid token response rejected: {error:?}"),
        };
        assert_eq!(token.access_token(), ACCESS_TOKEN);
        assert_eq!(token.refresh_token(), REFRESH_TOKEN);
        assert_eq!(token.expires_in(), Some(14400));

        let debug = format!("{token:?}");
        assert!(!debug.contains(ACCESS_TOKEN));
        assert!(!debug.contains(REFRESH_TOKEN));
    }

    #[test]
    fn token_response_missing_access_requires_reauthorization() {
        let body = format!(r#"{{"refresh_token":"{REFRESH_TOKEN}"}}"#);
        assert_eq!(
            parse_token_response(200, TOKEN_ENDPOINT, body.as_bytes()).err(),
            Some(TokenError::ReauthorizationRequired)
        );
        assert_eq!(
            parse_token_response(
                200,
                TOKEN_ENDPOINT,
                format!(r#"{{"access_token":"","refresh_token":"{REFRESH_TOKEN}"}}"#).as_bytes()
            )
            .err(),
            Some(TokenError::ReauthorizationRequired)
        );
    }

    #[test]
    fn token_response_missing_refresh_requires_reauthorization() {
        let body = format!(r#"{{"access_token":"{ACCESS_TOKEN}"}}"#);
        assert_eq!(
            parse_token_response(200, TOKEN_ENDPOINT, body.as_bytes()).err(),
            Some(TokenError::ReauthorizationRequired)
        );
    }

    #[test]
    fn token_response_rejects_an_oversized_reply() {
        let body = vec![b'a'; MAX_TOKEN_REPLY + 1];
        assert_eq!(
            parse_token_response(200, TOKEN_ENDPOINT, &body).err(),
            Some(TokenError::ReplyTooLarge)
        );
        let debug = format!("{:?}", TokenError::ReplyTooLarge);
        assert!(!debug.contains("aaaa"));
    }

    #[test]
    fn token_response_rejects_a_non_json_body() {
        let body = format!("not-json {ACCESS_TOKEN}");
        assert_eq!(
            parse_token_response(200, TOKEN_ENDPOINT, body.as_bytes()).err(),
            Some(TokenError::Malformed)
        );
        let debug = format!("{:?}", TokenError::Malformed);
        assert!(!debug.contains(ACCESS_TOKEN));
    }

    #[test]
    fn token_response_rejects_a_non_https_endpoint() {
        assert_eq!(
            parse_token_response(
                200,
                "http://api.dropboxapi.com/oauth2/token",
                &valid_token_body()
            )
            .err(),
            Some(TokenError::NonHttpsEndpoint)
        );
    }

    #[test]
    fn token_response_rejects_a_redirect_status() {
        assert_eq!(
            parse_token_response(302, TOKEN_ENDPOINT, &valid_token_body()).err(),
            Some(TokenError::Redirected)
        );
    }

    #[test]
    fn token_response_maps_401_and_403_to_reauthorization() {
        for status in [401u16, 403] {
            assert_eq!(
                parse_token_response(status, TOKEN_ENDPOINT, &valid_token_body()).err(),
                Some(TokenError::ReauthorizationRequired),
                "status {status}"
            );
        }
    }

    #[test]
    fn token_response_rejects_other_non_success_statuses() {
        assert_eq!(
            parse_token_response(500, TOKEN_ENDPOINT, &valid_token_body()).err(),
            Some(TokenError::UnexpectedStatus)
        );
    }

    #[test]
    fn core_module_imports_only_portable_apis() {
        let source = include_str!("core.rs");
        let production = source
            .split_once("#[cfg(test)]")
            .map(|(production, _)| production)
            .unwrap_or(source);
        for forbidden in [
            "tauri",
            "std::fs",
            "std::net",
            "std::process",
            "std::os::unix",
            "reqwest",
            "tokio",
            "tauri_plugin",
            "TcpListener",
            "TcpStream",
            "File::open",
            "Command::new",
            "client_secret",
        ] {
            assert!(
                !production.contains(forbidden),
                "host-independent core must not reference {forbidden}"
            );
        }
    }
}
