// SPDX-License-Identifier: MPL-2.0
/**
 * Completes a folder path typed in Settings from the folders the vault has (spec UX-017), one
 * level at a time as a shell does. Only the levels the path goes through are read.
 */

/** The names of the folders directly inside a vault-relative folder. */
export type ListFolders = (folder: string) => Promise<readonly string[]>;

const folded = (text: string) => text.normalize('NFC').toLocaleLowerCase();

/**
 * The paths to offer for `typed`: the folders of its level whose name begins with the last
 * segment, then those that contain it. A folder typed in full offers the folders inside it.
 */
export async function suggestFolders(typed: string, list: ListFolders): Promise<string[]> {
  const cut = typed.lastIndexOf('/') + 1;
  const parent = typed.slice(0, cut);
  const wanted = folded(typed.slice(cut));
  const names = [...await list(parent.slice(0, -1))].sort((a, b) => a.localeCompare(b));
  const complete = names.find(name => folded(name) === wanted);
  if (complete !== undefined) {
    const inside = await list(parent + complete);
    return [...inside].sort((a, b) => a.localeCompare(b)).map(name => `${parent}${complete}/${name}`);
  }
  const begins = names.filter(name => folded(name).startsWith(wanted));
  const contains = names.filter(name => !begins.includes(name) && folded(name).includes(wanted));
  return [...begins, ...contains].map(name => parent + name);
}

/** Asks for each folder once; a folder that cannot be read has nothing to offer. */
export function rememberFolders(list: ListFolders): ListFolders {
  const known = new Map<string, Promise<readonly string[]>>();
  return folder => {
    const names = known.get(folder) ?? list(folder).catch(() => []);
    known.set(folder, names);
    return names;
  };
}
