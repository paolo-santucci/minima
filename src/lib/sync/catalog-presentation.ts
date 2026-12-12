/* SPDX-License-Identifier: MPL-2.0 */
import type { CatalogAvailabilityEntry } from './catalog-availability';
import type { CatalogVersion } from './remote-catalog';

interface CatalogPresentation {
  status: string;
  availability: string;
  versions: readonly CatalogVersion[];
}

/** Keep causal status independent of local availability, and retain every head.
 * A deletion or conflict is informational here, never a mutation command. */
export function presentCatalogEntry(entry: CatalogAvailabilityEntry): CatalogPresentation {
  const availability = entry.local === 'native' ? 'On this device'
    : entry.local === 'legacy-candidate' ? 'Possible legacy copy' : 'Not downloaded';
  let status: string;
  if (entry.status === 'conflict') status = 'Conflict; review required';
  else if (entry.status === 'tombstone') status = 'Remote deletion recorded';
  else if (entry.canRequestDownload) status = 'Available remotely';
  else if (entry.local === 'absent' && entry.observedOperation !== null) {
    status = 'Previously observed; download requires review';
  } else status = 'Live remote record';
  return {status,availability,versions:entry.versions};
}
