/* SPDX-License-Identifier: MPL-2.0 */
/**
 * What minima says about synchronization in plain words, once, for the Synchronization page and the
 * sync details (bible §6.6, §6.8): one sentence, one line of explanation and at most one thing to do.
 * The protocol's own terms stay in the technical details. Pure: the caller passes the state and the time.
 */
import { foregroundReasonMessage, type ForegroundStatusView, type JournalSuccessView, type StatusReason } from './foreground-status';
import type { ProviderKind } from './provider-session';
import type { Unsent } from './sent-journal';
import { whenSynchronized, type SetupState } from './sync-section';
import { settingsStrings } from '../strings';
import { syncStrings } from './sync-strings';

/** The one step that answers the state: its label is `syncStrings.overview.actions`. */
export type OverviewAction = 'connect' | 'sign-in' | 'approve' | 'rejoin';

export interface SyncOverview {
  readonly title: string;
  readonly text: string | null;
  readonly action: OverviewAction | null;
}

export interface OverviewInput {
  /** The setup of the provider; null in the browser preview, or before the settings were read. */
  readonly setup: SetupState | null;
  readonly provider: ProviderKind | null;
  readonly view: ForegroundStatusView;
  /** Why the cloud cannot start a run now, when the state itself does not say it. */
  readonly blocked: StatusReason | null;
  readonly lastSuccess: JournalSuccessView | null;
  readonly unsent: Unsent;
  readonly choices: number;
  /** The settings could not be read. */
  readonly unreadable: boolean;
}

export function syncOverview(input: OverviewInput): SyncOverview {
  const words = syncStrings.overview;
  const provider = input.provider === null ? '' : settingsStrings.providerName(input.provider);
  const say = (title: string, text: string | null = null, action: OverviewAction | null = null): SyncOverview => ({ title, text, action });
  switch (input.setup) {
    case null: return input.unreadable
      ? say(syncStrings.statusUnavailable, words.unreadable)
      : say(words.off, foregroundReasonMessage(input.view.reason));
    case 'secure-storage-unavailable': return say(words.unavailable, settingsStrings.stateSecureStorageUnavailable);
    case 'none':
    case 'inactive': return say(words.off, words.offText, 'connect');
    case 'failed': return say(words.setupFailed(provider), words.setupFailedText, 'connect');
    case 'needs-authorization': return say(words.signIn, words.signInMissing(provider), 'sign-in');
    case 'needs-approval': return say(words.approve, words.approveText, 'approve');
    case 'connected': break;
  }
  const { state, reason } = input.view;
  switch (state) {
    case 'synchronizing':
    case 'authorizing':
      return say(words.syncing, input.view.detail === 'cancel-pending' ? syncStrings.cancelPending : words.syncingText);
    case 'needs authorization': return say(words.signIn, words.signInRejected(provider), 'sign-in');
    case 'offline': return say(words.offline(provider), words.offlineText);
    case 'disabled': return say(words.off, foregroundReasonMessage(input.blocked ?? reason));
    case 'conflict': return say(words.changed, words.changedText);
    case 'error': return reason === 'cloud-restarted'
      ? say(words.restarted, words.restartedText, 'rejoin')
      : say(words.failed, foregroundReasonMessage(reason));
  }
  const text = foregroundReasonMessage(input.blocked ?? reason);
  if (input.choices > 0) return say(words.choices(input.choices), text ?? words.choicesText);
  if (state === 'pending' || input.unsent === 'waiting') return say(words.waiting, text ?? words.waitingText);
  if (input.lastSuccess === null) return say(words.ready, text ?? words.readyText);
  // "Everything" is claimed only when nothing is known to be left to send.
  return say(input.unsent === 'none' ? words.allSynced : syncStrings.synced, text);
}

export interface SyncFact {
  readonly fact: 'last' | 'service' | 'done' | 'cloud' | 'missing' | 'unsent';
  readonly label: string;
  readonly value: string;
}

export interface FactsInput {
  readonly provider: ProviderKind | null;
  readonly lastSuccess: JournalSuccessView | null;
  readonly unsent: Unsent;
  readonly running: boolean;
  /** Changes this run has gone through so far. */
  readonly captured: number;
  readonly cloud: { readonly books: number; readonly notOnDevice: number };
}

/** The label and value lines of the sync details. A fact that is not known is left out, never guessed. */
export function syncFacts(input: FactsInput, now: Date, locale: string | undefined): SyncFact[] {
  if (input.provider === null) return [];
  const words = syncStrings.facts;
  const when = lastTime(input.lastSuccess, now, locale) ?? words.never;
  const service: SyncFact = { fact: 'service', label: words.service, value: settingsStrings.providerName(input.provider) };
  if (input.running) {
    return [service, { fact: 'done', label: words.done, value: String(input.captured) }, { fact: 'last', label: words.previous, value: when }];
  }
  const facts: SyncFact[] = [{ fact: 'last', label: words.last, value: when }, service];
  if (input.cloud.books > 0) {
    facts.push({ fact: 'cloud', label: settingsStrings.cloudBooks, value: String(input.cloud.books) },
      { fact: 'missing', label: words.missing, value: String(input.cloud.notOnDevice) });
  }
  if (input.unsent !== 'unknown') {
    facts.push({ fact: 'unsent', label: words.unsent, value: input.unsent === 'none' ? words.unsentNone : words.unsentWaiting });
  }
  return facts;
}

/** The last completion inside a sentence: `today at 14:12`, or a localized date; null without one. */
export function lastTime(success: JournalSuccessView | null, now: Date, locale: string | undefined): string | null {
  if (success === null) return null;
  return whenSynchronized(success.completedAt, now, { ...settingsStrings, syncedToday: settingsStrings.syncedTodayInline }, locale);
}
