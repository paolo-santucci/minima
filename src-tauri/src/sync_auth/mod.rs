/* SPDX-License-Identifier: MPL-2.0 */

//! Host-independent Dropbox authorization primitives.
//!
//! [`core`] holds the portable half of the authorization-code flow: PKCE S256
//! generation, the authorization-URL and token-exchange builders, callback
//! parsing, single-use state and token-response parsing. It depends only on
//! portable crates, so it unit-tests in `cargo test --lib` on Linux without a
//! platform shell, listener, browser or host API.
//!
//! The desktop loopback listener and the mobile deep-link adapter live beside
//! this module and are wired by their own tasks; they consume [`core`] rather
//! than reimplementing the redirect, state or error rules.

pub(crate) mod core;
