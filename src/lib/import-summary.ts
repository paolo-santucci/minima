// SPDX-License-Identifier: MPL-2.0
import type { ImportFailureCause, ImportReport } from './publication-import';
import type { LibraryStrings } from './strings';

/** `success` is a passing toast; `error` stays until dismissed. Lines are separated by a newline. */
export interface ImportSummary { tone: 'success' | 'error'; text: string }

function reasonOf(cause: ImportFailureCause, strings: LibraryStrings): string {
  switch (cause.kind) {
    case 'refused': return strings.importRefused[cause.reason];
    case 'unavailable': return strings.importUnavailable;
    case 'failed': return cause.error instanceof Error ? cause.error.message : String(cause.error);
  }
}

/** The failure of the only file chosen: the reader knows which one it was. */
function singleFailure(cause: ImportFailureCause, strings: LibraryStrings): string {
  const reason = reasonOf(cause, strings);
  return cause.kind === 'failed' ? reason : reason + ' ' + strings.nothingAdded;
}

/** What to tell the reader after an import; `null` when no file was chosen. */
export function importSummary({ added, duplicates, failures }: ImportReport, strings: LibraryStrings): ImportSummary | null {
  const kept = [
    ...(added ? [strings.booksAdded(added)] : []),
    ...(duplicates ? [strings.booksAlreadyHeld(duplicates)] : []),
  ].join(' ');
  if (failures.length === 0) return kept ? { tone: 'success', text: kept } : null;
  if (failures.length === 1 && !kept) return { tone: 'error', text: singleFailure(failures[0].cause, strings) };
  const lines = failures.map(({ filename, cause }) => filename + ': ' + reasonOf(cause, strings));
  return { tone: 'error', text: [...(kept ? [kept] : []), strings.filesNotImported(failures.length), ...lines].join('\n') };
}
