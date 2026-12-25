/* SPDX-License-Identifier: MPL-2.0 */
import type { CatalogAvailabilityEntry } from './catalog-availability';
import type { CatalogVersion } from './remote-catalog';
import { syncStrings } from './sync-strings';

export interface CatalogPresentation {
  status: string;
  availability: string;
  versions: readonly CatalogVersion[];
  canOpen: boolean;
  reason: string | null;
  removed: boolean;
}

/** Keep causal status independent of content availability, and retain every
 * head. A deletion or conflict is informational here, never a mutation command.
 * Versions are copied with only their metadata fields so tombstone/catalog
 * summaries never carry notes, anchors, quotes or bytes. */
export function presentCatalogEntry(entry: CatalogAvailabilityEntry): CatalogPresentation {
  let status: string;
  if (entry.removed) status = syncStrings.bookRemoved;
  else if (entry.status === 'conflict') status = syncStrings.bookInConflict;
  else if (entry.pendingCapture) status = syncStrings.bookPending;
  else if (entry.status === 'tombstone') status = syncStrings.bookRemovedElsewhere;
  else status = syncStrings.bookSynchronized;
  let availability: string;
  if (entry.content.kind === 'present') availability = syncStrings.onDevice;
  else if (entry.content.kind === 'absent') availability = syncStrings.notDownloaded;
  else availability = syncStrings.availabilityUnknown;
  const reason = entry.transfer.kind === 'none' ? entry.transfer.message : null;
  const versions = entry.versions.map(version => ({
    operationId:version.operationId,
    metadata:version.metadata === null ? null : {
      id:version.metadata.id,
      title:version.metadata.title,
      author:version.metadata.author,
      filename:version.metadata.filename,
    },
  }));
  return {
    status,
    availability,
    versions,
    canOpen:entry.canOpen,
    reason,
    removed:entry.removed,
  };
}
