// SPDX-License-Identifier: MPL-2.0
//! The two provider setup commands, `connect_sync_provider` and
//! `reauthorize_sync_provider`, and the one thing they add to the lifecycle:
//! recording what the connection probe learned about ranged reads (DAV-005).
//!
//! The lifecycle (`sync_provider.rs`) proves a provider and reports the probe's
//! answer in the session it returns; it does not know the discovery listing. This
//! composition layer, which knows both, writes the answer beside the listing it
//! governs (`discovery_state.range_supported`), so the provider connection is not the
//! writer of discovery state.
//!
//! # Order
//!
//! The earlier answer is forgotten before the probe runs, and the new one is
//! written only after the setup has been activated. A failed probe, a failed
//! activation or a failed write therefore leaves the answer unknown (`NULL`), never a
//! stale `supported` from a previous account or folder: unknown just means the first
//! ranged read learns it from the folder's own reply.

use crate::remote_discovery::{set_range_reads, SharedStore};
use crate::remote_discovery_commands::RemoteDiscovery;
use crate::sync_http::SyncError;
use crate::sync_provider::{
    ConnectRequest, NativeLifecycle, ProviderKind, ProviderSession, ReauthorizeInput,
};
use crate::sync_verify::RangeReads;
use std::sync::Arc;

/// Write the probe's answer after a successful setup.
///
/// A failed write is discarded on purpose: the answer is only a hint, it was
/// forgotten before the probe, so a failure leaves it unknown and fails neither the
/// setup nor its caller.
async fn remember(store: &SharedStore, kind: ProviderKind, reads: Option<RangeReads>) {
    let supported = reads.map(|reads| reads == RangeReads::Supported);
    match set_range_reads(store, kind, supported).await {
        Ok(()) => {}
        Err(_unknown_stays_unknown) => {}
    }
}

/// Approve, authorize, verify and activate one provider.
///
/// The optional disclosure is validated before any setup work; omitting it
/// keeps the legacy invoke shape but records no foreground publication
/// approval. The command keeps the established `{input: …}` invoke envelope:
/// the argument is named `input`, and the optional `consent` field travels
/// inside that same object.
#[tauri::command]
pub(crate) async fn connect_sync_provider(
    state: tauri::State<'_, Arc<NativeLifecycle>>,
    discovery: tauri::State<'_, RemoteDiscovery>,
    input: ConnectRequest,
) -> Result<ProviderSession, SyncError> {
    let lifecycle = Arc::clone(state.inner());
    let (input, consent) = input.into_parts();
    let store = discovery.store();
    // Forget the earlier answer first (see the module docs, "Order").
    remember(&store, input.kind(), None).await;
    let session = lifecycle.connect_disclosed(input, consent).await?;
    remember(&store, session.kind, session.range_reads).await;
    Ok(session)
}

/// Replace the credential of the approved provider without committing anything
/// unless authorization and verification both succeed.
#[tauri::command]
pub(crate) async fn reauthorize_sync_provider(
    state: tauri::State<'_, Arc<NativeLifecycle>>,
    discovery: tauri::State<'_, RemoteDiscovery>,
    input: ReauthorizeInput,
) -> Result<ProviderSession, SyncError> {
    let lifecycle = Arc::clone(state.inner());
    let store = discovery.store();
    remember(&store, input.kind(), None).await;
    let session = lifecycle.reauthorize(input).await?;
    remember(&store, session.kind, session.range_reads).await;
    Ok(session)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::remote_files_store::{load_range_support, RemoteFilesStore};
    use std::sync::Mutex;
    use tauri::async_runtime::block_on;

    const W: ProviderKind = ProviderKind::Webdav;

    fn store() -> SharedStore {
        Arc::new(Mutex::new(RemoteFilesStore::memory()))
    }

    fn recorded(store: &SharedStore) -> Option<bool> {
        load_range_support(store.lock().unwrap().connection(), W).unwrap()
    }

    #[test]
    fn the_answer_is_written_after_the_forgetting_and_replaces_it() {
        let store = store();
        block_on(remember(&store, W, Some(RangeReads::Supported)));
        assert_eq!(recorded(&store), Some(true));
        block_on(remember(&store, W, None));
        assert_eq!(recorded(&store), None, "forgotten before the probe");
        block_on(remember(&store, W, Some(RangeReads::Unsupported)));
        assert_eq!(recorded(&store), Some(false));
        block_on(remember(
            &store,
            ProviderKind::Dropbox,
            Some(RangeReads::Supported),
        ));
        assert_eq!(recorded(&store), Some(false), "per provider");
    }

    #[test]
    fn a_failed_write_leaves_the_answer_unknown_not_stale() {
        let store = store();
        block_on(remember(&store, W, Some(RangeReads::Supported)));
        block_on(remember(&store, W, None));
        // From here on the discovery state cannot be written.
        store
            .lock()
            .unwrap()
            .connection()
            .execute_batch(
                "CREATE TRIGGER no_writes BEFORE UPDATE ON discovery_state
                 BEGIN SELECT RAISE(ABORT, 'read only'); END;",
            )
            .unwrap();

        block_on(remember(&store, W, Some(RangeReads::Supported)));

        assert_eq!(recorded(&store), None, "unknown, not the stale 'supported'");
    }
}
