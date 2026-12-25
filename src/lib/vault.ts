// SPDX-License-Identifier: MPL-2.0
/**
 * The Obsidian vault as the native side exposes it (spec OBS-009, OBS-011, OBS-015).
 * The WebView never sees a path outside the vault: it knows the folder's name and
 * names a file by a stem. Rejections keep the native `{ code }` shape;
 * `obsidian-export.ts` reduces them to outcomes.
 */
import { invoke, isTauri } from '@tauri-apps/api/core';
import { toBase64 } from './base64';
import type { NoteSelection } from './obsidian-export';

export interface VaultState {
  /** This platform can grant a vault folder. */
  readonly supported: boolean;
  /** Name of the granted folder; null before a choice. */
  readonly name: string | null;
  /** The granted folder can be opened now. */
  readonly reachable: boolean;
  /** A folder inside the vault can be chosen with the system picker. */
  readonly folderPicker: boolean;
}

export const NO_VAULT: VaultState = Object.freeze({ supported: false, name: null, reachable: false, folderPicker: false });

export type NoteLookup = { status: 'missing' } | { status: 'ambiguous' } | ({ status: 'found' } & NoteSelection);

/** Bound on an exported cover; the native side enforces it too. */
export const MAX_COVER_BYTES = 5 * 1024 * 1024;

/** The grant, or {@link NO_VAULT} in the browser preview. */
export async function readVault(): Promise<VaultState> {
  return isTauri() ? invoke<VaultState>('read_vault') : NO_VAULT;
}

/** Opens the system picker. Null when the reader cancels, which keeps the previous vault. */
export function chooseVaultFolder(): Promise<VaultState | null> {
  return invoke<VaultState | null>('choose_vault_folder');
}

/** Opens the picker at the vault: the folder relative to it, or null when cancelled. Rejects for a folder elsewhere. */
export function chooseVaultSubfolder(): Promise<string | null> {
  return invoke<string | null>('choose_vault_subfolder');
}

export function findVaultNote(bookId: string): Promise<NoteLookup> {
  return invoke<NoteLookup>('find_vault_note', { bookId });
}

/** Creates a note without ever replacing a file; resolves with the file name used. */
export function createVaultNote(bookId: string, stem: string, content: string): Promise<string> {
  return invoke<string>('create_vault_note', { note: { bookId, stem, content } });
}

/** Creates the note of one quote without ever replacing a file; resolves with the file name used. */
export function createVaultQuote(stem: string, content: string): Promise<string> {
  return invoke<string>('create_vault_quote', { quote: { stem, content } });
}

/** Writes a cover, or keeps the file that has its name; resolves with the vault-relative path. */
export async function writeVaultCover(stem: string, cover: Blob): Promise<string> {
  const encoded = toBase64(new Uint8Array(await cover.arrayBuffer()));
  return invoke<string>('write_vault_cover', { cover: { stem, encoded } });
}
