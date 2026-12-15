/* SPDX-License-Identifier: MPL-2.0 */
import type { CatalogAvailabilityEntry } from './catalog-availability';
import type { CatalogVersion } from './remote-catalog';

export interface CatalogPresentation {
  status: string;
  availability: string;
  versions: readonly CatalogVersion[];
  canOpen: boolean;
  transfer: { kind: 'download' | 'redownload'; label: string } | null;
  reason: string | null;
  removed: boolean;
}

/** Keep causal status independent of content availability, and retain every
 * head. A deletion or conflict is informational here, never a mutation command.
 * Versions are copied with only their metadata fields so tombstone/catalog
 * summaries never carry notes, anchors, quotes or bytes. */
export function presentCatalogEntry(entry: CatalogAvailabilityEntry): CatalogPresentation {
  let status: string;
  if (entry.removed) status = 'Removed globally; retained locally';
  else if (entry.status === 'conflict') status = 'Conflict; review required';
  else if (entry.status === 'tombstone') status = 'Remote deletion recorded';
  else status = 'Live remote record';
  let availability: string;
  if (entry.content.kind === 'present') availability = 'On this device';
  else if (entry.content.kind === 'absent') availability = 'Not downloaded';
  else if (entry.content.kind === 'legacy-candidate') availability = 'Possible legacy copy';
  else availability = 'Availability unknown';
  const transfer = entry.transfer.kind === 'none'
    ? null
    : {kind:entry.transfer.kind,label:entry.transfer.kind === 'download' ? 'Download' : 'Redownload'};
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
    transfer,
    reason,
    removed:entry.removed,
  };
}
