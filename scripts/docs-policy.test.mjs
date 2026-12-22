/* SPDX-License-Identifier: MPL-2.0 */
//
// L0 documentation policy for TASK-15 and TASK-16: the public setup and
// synchronization docs must describe the implemented locked baseline and the
// reached M3 foreground session, not the pre-lock or pre-session instructions.
// Static checks only: no build, no container and no native lane runs. A green
// test proves the documents agree with each other and with the evidence
// register; it never turns unobserved installed or live behavior into a pass.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const SETUP_DOCS = ['README.md', 'CONTAINER.md', 'docs/development.md'];
const EVIDENCE_README = 'docs/evidence/README.md';
const REGISTER = 'docs/evidence/register.json';
const TARGETS = ['android', 'ios', 'flatpak'];
const FOLIATE_REVISION = '78914aef4466eb960965702401634c2cb348e9b1';
const FOLIATE_SHA256 = '4878cd5f04073af5046ea543da73a963a7f9e1a4b30ddc63ac86cea5adf02f38';
const RELEASE_COMMAND = 'npm run tauri -- build --no-bundle -- --locked';

function read(relativePath) {
  return readFileSync(path.join(ROOT, relativePath), 'utf8');
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function readRegister() {
  return JSON.parse(read(REGISTER));
}

/**
 * Gitlink paths (mode 160000) recorded in the index. Their contents belong to
 * another repository, so a link into one is only resolved when the submodule is
 * checked out. CI's frontend job checks out this repository alone.
 */
function submodulePaths() {
  const output = execFileSync('git', ['ls-files', '--stage', 'container'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  return output
    .split('\n')
    .filter((line) => line.startsWith('160000 '))
    .map((line) => line.slice(line.indexOf('\t') + 1))
    .filter(Boolean);
}

function isUninitialisedSubmoduleTarget(resolved) {
  const relative = path.relative(ROOT, resolved);
  return submodulePaths().some((submodule) => {
    if (relative !== submodule && !relative.startsWith(`${submodule}${path.sep}`)) return false;
    // `git submodule update --init` writes the submodule `.git` link; without it
    // the directory is an empty placeholder and its files are not available.
    return !existsSync(path.join(ROOT, submodule, '.git'));
  });
}

test('every setup document describes the locked install and the Foliate pin', () => {
  for (const document of SETUP_DOCS) {
    const text = read(document);
    assert.match(text, /\bnpm ci\b/, `${document} installs with npm ci`);
    assert.match(text, /MINIMA_FOLIATE_SOURCE/, `${document} names the Foliate archive variable`);
    assert.match(text, /package-lock\.json/, `${document} names the npm lockfile`);
    assert.match(text, /src-tauri\/Cargo\.lock/, `${document} names the Cargo lockfile`);
    assert.ok(text.includes(FOLIATE_REVISION), `${document} pins the Foliate revision`);
    assert.ok(text.includes(FOLIATE_SHA256), `${document} pins the Foliate digest`);
    assert.ok(text.includes(RELEASE_COMMAND), `${document} documents the locked release build`);
  }
});

test('every setup document mentions the lane adapters and the canonical commit', () => {
  for (const document of SETUP_DOCS) {
    const text = read(document);
    for (const target of TARGETS) {
      assert.ok(
        text.includes(`scripts/native/${target}.sh`),
        `${document} names the ${target} lane adapter`,
      );
    }
    assert.match(text, /MINIMA_NATIVE_COMMIT/, `${document} names the canonical tested commit`);
  }
});

test('every setup document states the lane and host blockers', () => {
  for (const document of SETUP_DOCS) {
    const text = read(document);
    assert.match(text, /(?:JDK|Android SDK)/, `${document} names the Android toolchain gap`);
    assert.match(text, /\badb\b/, `${document} names adb`);
    assert.match(text, /\bemulator\b/i, `${document} names the emulator`);
    assert.match(text, /Xcode/, `${document} names Xcode`);
    assert.match(text, /flatpak-builder/i, `${document} names flatpak-builder`);
    assert.match(text, /\bDocker\b/, `${document} mentions Docker`);
    assert.match(text, /\bPodman\b/, `${document} mentions Podman`);
    assert.match(text, /no installed (?:native )?smoke has\s+passed/i, `${document} claims no pass`);
  }
});

test('the obsolete unlocked setup text is gone', () => {
  for (const document of [...SETUP_DOCS, EVIDENCE_README]) {
    const text = read(document);
    assert.doesNotMatch(text, /\bnpm install\b/, `${document} still tells readers to npm install`);
    assert.doesNotMatch(
      text,
      /(?:does not|not)\s+commit(?:ted)?[^\n]{0,60}lock/i,
      `${document} still says the lockfiles are not committed`,
    );
    assert.doesNotMatch(text, /lockfiles must be generated/i, `${document} still defers the locks`);
    assert.doesNotMatch(text, /not committed yet/i, `${document} still defers the locks`);
  }
});

test('docs/sync.md does not reclaim caller-scoped authorization', () => {
  // The transport is native-resolved; these exact sentences encoded the old
  // caller-supplied folder, scope and credential. `sync_http_request` and
  // `sync_binary_request` are intentionally named as removed, so they are not
  // forbidden here.
  const stale = [
    'caller supplies the provider folder',
    'authorization per request',
    'secure credential storage remain open',
    'Provider credentials remain supplied',
    'authorized transport',
  ];
  assert.doesNotMatch(
    read('docs/sync.md'),
    new RegExp(stale.map(escapeRegExp).join('|')),
    'docs/sync.md still claims the caller supplies provider scope or authorization',
  );
});

test('docs/sync.md documents the native provider session and trust boundary', () => {
  // One token per fact, so the prose can be rewritten without pinning a
  // sentence: the provider store, the credential port, the authorization
  // exchange, the verification gate and the closed error contract must each
  // remain documented.
  const text = read('docs/sync.md');
  assert.match(text, /\bsync_provider\b/, 'docs/sync.md names the provider table');
  assert.match(
    text,
    /compare-and-swap|sync_provider_one_active|one active provider/i,
    'docs/sync.md states the compare-and-swap or one-active-provider rule',
  );
  assert.match(text, /\bSecretStore\b/, 'docs/sync.md names the credential port');
  assert.match(text, /\bPKCE\b/, 'docs/sync.md documents PKCE');
  assert.match(text, /127\.0\.0\.1:53682/, 'docs/sync.md documents the desktop loopback redirect');
  assert.match(text, /\bverification gate\b/i, 'docs/sync.md names the verification gate');
  assert.match(text, /\bSyncErrorCode\b/, 'docs/sync.md names the error-code contract');
  assert.match(text, /\b33-code\b/, 'docs/sync.md states the closed 33-code taxonomy');
  assert.doesNotMatch(text, /\b25-code\b/, 'docs/sync.md still states the retired 25-code taxonomy');
});

test('docs/sync.md documents the application-owned foreground session', () => {
  const text = read('docs/sync.md');
  for (const token of [
    'foreground-session.ts',
    'sync_foreground.rs',
    'acquire_sync_session',
    'cancel_sync_run',
    'finish_sync_run',
  ]) {
    assert.ok(text.includes(token), `docs/sync.md names ${token}`);
  }
  for (const state of [
    'disabled',
    'authorizing',
    'idle',
    'pending',
    'synchronizing',
    'offline',
    'needs authorization',
    'conflict',
    'error',
  ]) {
    assert.match(
      text,
      new RegExp(`\\b${escapeRegExp(state)}\\b`, 'i'),
      `docs/sync.md names the ${state} display state`,
    );
  }
  assert.match(text, /\bcooperative cancellation\b/i, 'docs/sync.md names cooperative cancellation');
  assert.match(text, /\bdisclosure\b/i, 'docs/sync.md documents destination disclosure');
  assert.match(text, /\bswitch(?:ing)?\b/i, 'docs/sync.md documents switching a configuration');
  assert.match(
    text,
    /configuration-scoped|scoped to the current (?:approved )?configuration/i,
    'docs/sync.md scopes completion to the current configuration',
  );
  assert.match(text, /\bM4\b/, 'docs/sync.md records the M4 exclusion');
  assert.match(text, /\bM6\b/, 'docs/sync.md records the M6 exclusion');
  assert.match(text, /\bmanual(?:ly)?\b/i, 'docs/sync.md marks the action manual');
  assert.match(text, /\brestart acquisition is inert\b/i, 'docs/sync.md makes restart acquisition inert');
  assert.match(
    text,
    /\bretires the ticket\b[^\n]{0,80}\bstorage-error\b|\bstorage-error\b[^\n]{0,80}\bretain/i,
    'docs/sync.md documents storage-failure retirement',
  );
  assert.match(text, /\bno startup\b|\bstartup\b[^\n]{0,60}\b(?:no|zero)\b/i, 'docs/sync.md denies startup traffic');
  assert.match(text, /\bprompt-free\b/i, 'docs/sync.md names prompt-free presence');
  assert.match(text, /\bLinux\b/, 'docs/sync.md names the supported prompt-free platform');
  assert.match(text, /\bruntime-unavailable\b/, 'docs/sync.md names the disabled-runtime gate');
  assert.match(text, /\bthree (?:separate |distinct )?outcomes\b/i, 'docs/sync.md separates the three outcomes');
  assert.match(text, /\bhistorical\b/i, 'docs/sync.md marks a past completion historical');
  assert.match(text, /\bdeterministic\b/i, 'docs/sync.md states the deterministic validation level');
  assert.match(text, /product[- ]wiring|landed-component/i, 'docs/sync.md states the reached evidence tier');
});

test('the M3 engineering notes no longer claim no foreground session exists', () => {
  const documents = ['docs/sync.md', 'docs/architecture.md', 'docs/development.md'];
  const stale = [
    'No production network or UI is enabled',
    'No UI invokes it',
    'production orchestration and materialization are still absent',
    'A bounded capture call is available for future native sync orchestration',
    'Nothing owns a run',
    'There is no status beyond a setup snapshot',
  ];
  for (const document of documents) {
    const text = read(document);
    for (const claim of stale) {
      assert.ok(!text.includes(claim), `${document} still claims: ${claim}`);
    }
  }
});

test('docs/sync.md documents the M4 materialization contracts', () => {
  const text = read('docs/sync.md');
  for (const token of [
    'publication_content',
    'content_recoverability',
    'apply_sync_publication',
    'MaterializationReport',
    'verify_sync_recoverability',
    'resolve_sync_annotation',
    'install_sync_content',
    'redownload_sync_content',
    'evict_sync_content',
    'remove_sync_publication',
    'adopt_sync_resume',
    'epub_preflight.rs',
  ]) {
    assert.ok(text.includes(token), `docs/sync.md names ${token}`);
  }
  assert.match(text, /\bmigrat(?:es|ion)\b/i, 'docs/sync.md documents the content schema migration');
  assert.match(text, /\bexact(?: reviewed)? heads?\b/i, 'docs/sync.md binds annotation review to exact heads');
  assert.match(text, /\bverification epoch\b/i, 'docs/sync.md scopes evidence to a verification epoch');
  assert.match(text, /\btombstone\b[^\n]{0,160}\bretain/i, 'docs/sync.md states tombstone retention');
  assert.match(text, /\bre-?import/i, 'docs/sync.md documents re-import of evicted bytes');
  assert.match(text, /\bresume adoption\b/i, 'docs/sync.md documents resume adoption');
  assert.match(text, /\bM4\b[^\n]{0,160}\bdeterministic/i, 'docs/sync.md states the M4 validation tier');
  assert.match(
    text,
    /foreground projection stage[^\n]{0,80}projectPublication/i,
    'docs/sync.md names the only caller of the combined projection',
  );
  assert.doesNotMatch(
    text,
    /no (?:UI or )?production caller of `projectPublication`/i,
    'docs/sync.md still claims the combined projection is unreachable',
  );
  assert.doesNotMatch(
    text,
    /remote materialization remains absent|M4 and remain unreachable|are not implemented\. Future remote materialization/i,
    'docs/sync.md still claims M4 is absent',
  );
});

test('docs/sync.md states the native EPUB preflight contract', () => {
  const text = read('docs/sync.md');
  assert.match(text, /epub-validation\.ts/, 'docs/sync.md names the parity reference');
  assert.match(text, /never accept[^\n]{0,80}rejects/i, 'docs/sync.md states the parity rule');
  assert.match(text, /ZIP64/, 'docs/sync.md names an intentional extra refusal');
  assert.match(
    text,
    /sizes? of (?:the )?other entries[^\n]{0,80}\bnot verified\b/i,
    'docs/sync.md states that non-mimetype entry sizes are unverified',
  );
});

test('docs/architecture.md maps the M4 modules and their authority', () => {
  const text = read('docs/architecture.md');
  for (const module of [
    'content_store.rs',
    'materialization_store.rs',
    'materialization_commands.rs',
    'reader_lease.rs',
    'epub_preflight.rs',
    'materialization-contract.ts',
    'materialization-session.ts',
    'annotation-review.ts',
    'resume-review.ts',
    'content-lifecycle.ts',
    'AnnotationReview.svelte',
    'ResumeReview.svelte',
  ]) {
    assert.ok(text.includes(module), `docs/architecture.md omits the ${module} module`);
  }
  assert.match(text, /not cross-process/i, 'docs/architecture.md bounds the lease to one process');
  assert.match(text, /SQLite[^\n]{0,80}authoritative/i, 'docs/architecture.md keeps SQLite authoritative');
  assert.match(text, /foreground ticket/i, 'docs/architecture.md names ticket authority');
  assert.match(text, /native transport/i, 'docs/architecture.md names transport authority');
});

test('docs/reading-core.md documents resume adoption and pace', () => {
  const text = read('docs/reading-core.md');
  assert.match(text, /only the CFI/i, 'docs/reading-core.md states CFI-only adoption');
  assert.match(text, /local pace[^\n]{0,80}\b(?:kept|preserved)\b/i, 'docs/reading-core.md preserves local pace');
  assert.match(text, /later capture[^\n]{0,120}this device/i, 'docs/reading-core.md names later local capture');
  assert.match(text, /225 [^\n]{0,80}\bonly\b[^\n]{0,80}\babsent\b/i, 'docs/reading-core.md bounds the 225 default');
});

test('docs/development.md names the deterministic M4 validation', () => {
  const text = read('docs/development.md');
  for (const token of [
    'materialization-session.test.ts',
    'content-lifecycle.test.ts',
    'materialization-lifecycle.spec.ts',
    'materialization-reviews.spec.ts',
    'epub_preflight.rs',
    'materialization_store.rs',
    'npm run test:tooling',
    'cargo test --manifest-path src-tauri/Cargo.toml --lib --locked',
    'npm run test:e2e',
  ]) {
    assert.ok(text.includes(token), `docs/development.md names ${token}`);
  }
  assert.match(
    text,
    /M4[\s\S]{0,2500}?installed[\s\S]{0,160}?\b(?:pending|not|unverified)\b/i,
    'docs/development.md keeps M4 installed and live lanes unverified',
  );
});

test('docs/sync-probes.md separates the in-app gate from the manual probe', () => {
  const text = read('docs/sync-probes.md');
  assert.match(text, /\bin-app\b/i, 'docs/sync-probes.md names the in-app gate');
  assert.match(text, /\bmanual\b/i, 'docs/sync-probes.md marks the probe script manual');
  assert.match(
    text,
    /no live|not (?:executed|run)/i,
    'docs/sync-probes.md states that no live provider probe was executed',
  );
});

test('docs/architecture.md maps the native trust-boundary modules', () => {
  const text = read('docs/architecture.md');
  for (const module of [
    'sync_provider',
    'sync_secret',
    'sync_auth',
    'sync_verify',
    'provider-session.ts',
  ]) {
    assert.ok(text.includes(module), `docs/architecture.md omits the ${module} module`);
  }
});

test('docs/architecture.md maps the foreground session and its configuration authority', () => {
  const text = read('docs/architecture.md');
  for (const module of ['sync_foreground.rs', 'foreground-session.ts', 'foreground-status.ts']) {
    assert.ok(text.includes(module), `docs/architecture.md omits the ${module} module`);
  }
  assert.match(
    text,
    /provider store[^\n.]{0,120}configuration authority|configuration authority[^\n.]{0,120}provider store/i,
    'docs/architecture.md keeps the provider store as the configuration authority',
  );
  assert.match(
    text,
    /acquire_sync_session[^\n.]{0,120}cancel_sync_run[^\n.]{0,120}finish_sync_run/,
    'docs/architecture.md names the three foreground commands',
  );
});

test('docs/development.md separates runnable validation from pending lanes', () => {
  const text = read('docs/development.md');
  assert.match(text, /\bpending\b/i, 'docs/development.md marks the pending lanes');
  assert.match(text, /Secret Service/, 'docs/development.md names the Secret Service round trip');
  assert.match(text, /session D-Bus/i, 'docs/development.md gives the Secret Service blocker');
  assert.match(text, /\bFlatpak\b/, 'docs/development.md names the Flatpak sandbox lane');
  assert.match(text, /Android SDK/, 'docs/development.md names the mobile toolchain gap');
  assert.match(text, /owner-gated/i, 'docs/development.md marks live providers owner-gated');
  assert.match(text, /npm run test:tooling/, 'docs/development.md lists the runnable tooling check');
});

test('docs/development.md separates deterministic M3 validation from installed and live lanes', () => {
  const text = read('docs/development.md');
  for (const command of ['acquire_sync_session', 'cancel_sync_run', 'finish_sync_run']) {
    assert.ok(text.includes(command), `docs/development.md names the ${command} command`);
  }
  assert.match(text, /\bM3\b/, 'docs/development.md names the M3 milestone');
  assert.match(text, /\bdeterministic\b/i, 'docs/development.md marks deterministic validation');
  assert.match(text, /product[- ]wiring|landed-component/i, 'docs/development.md states the reached tier');
  assert.match(
    text,
    /cargo test --manifest-path src-tauri\/Cargo\.toml --lib --locked/,
    'docs/development.md lists the locked Rust library command',
  );
  assert.match(
    text,
    /foreground-sync\.spec\.ts/,
    'docs/development.md names the foreground browser specification',
  );
  assert.match(
    text,
    /installed[^\n]{0,120}\b(?:pending|blocked|not|never|unverified)\b/i,
    'docs/development.md keeps installed validation separate and unverified',
  );
  assert.match(
    text,
    /live providers?[^\n]{0,160}\b(?:owner-gated|pending|not|never|unverified)\b/i,
    'docs/development.md keeps live-provider validation owner-gated and unverified',
  );
});

test('the M3 engineering notes make no installed or live-provider claim', () => {
  const documents = ['docs/sync.md', 'docs/architecture.md', 'docs/development.md'];
  const forbidden = [
    /installed (?:smoke|run|build|application) (?:passed|succeeded|verified)/i,
    /live provider (?:verified|confirmed|passed)/i,
    /production-ready/i,
    /verified-release/i,
  ];
  for (const document of documents) {
    const text = read(document);
    for (const claim of forbidden) {
      assert.doesNotMatch(text, claim, `${document} claims behavior deterministic tests cannot support`);
    }
    for (const sentence of text.split(/(?<=[.!?])\s+/)) {
      const installed = /\binstalled\b/i.test(sentence);
      const live = /\blive provider/i.test(sentence);
      const claimed = /\b(?:passed|verified|validated|confirmed)\b/i.test(sentence);
      if (!claimed || !(installed || live)) continue;
      assert.match(
        sentence,
        /\b(?:no|not|never|unverified|pending|blocked)\b/i,
        `${document} claims unsupported installed/live behavior: ${sentence.trim()}`,
      );
    }
  }
});

test('the documents pass the Foliate archive safely', () => {
  const container = read('CONTAINER.md');
  assert.match(container, /MISSING_FOLIATE_SOURCE/, 'CONTAINER.md names the fail-closed error');
  assert.match(container, /:ro\b/, 'CONTAINER.md mounts the archive read-only');
  assert.match(container, /-e MINIMA_FOLIATE_SOURCE=/, 'CONTAINER.md passes the variable to the container');
  assert.match(container, /chmod 0444/, 'CONTAINER.md makes the archive readable to uid 1000');
  for (const document of SETUP_DOCS) {
    const text = read(document);
    for (const sentence of text.split(/(?<=[.!?])\s+/)) {
      if (/--privileged|label=disable/.test(sentence)) {
        assert.match(
          sentence,
          /\b(?:do not|never|must not|must never|no)\b/i,
          `${document} suggests a privileged or unlabelled container: ${sentence.trim()}`,
        );
      }
    }
    assert.doesNotMatch(
      text,
      /\bsudo\s+(?:apt|dnf|podman|docker|install|chmod)/i,
      `${document} must not route setup through sudo`,
    );
  }
});

test('native automation is distinct from manual installed smoke', () => {
  const development = read('docs/development.md');
  assert.match(development, /self-hosted/, 'prepared runners are named');
  assert.match(development, /Native smoke/, 'the manual workflow is named');
  assert.match(development, /docs\/native-smoke\.md/, 'the manual protocol is linked');
  assert.match(
    development,
    /(?:not|never)[^\n]{0,40}(?:installed )?smoke/i,
    'action success is distinguished from installed smoke',
  );
  assert.match(development, /check-evidence\.mjs/, 'the register checker is documented');
  assert.match(development, /docs\/evidence\/register\.json/, 'the register is linked');
});

test('the evidence README cites the raw preflight reports and separates probe sources', () => {
  const evidence = read(EVIDENCE_README);
  for (const target of TARGETS) {
    const row = evidence
      .split('\n')
      .find((line) => line.includes('|') && line.includes(`blocked-${target}-installed-smoke`));
    assert.ok(row, `the evidence README lists the blocked ${target} row`);
    assert.ok(
      row.includes(`native/${target}-preflight.json`),
      `the blocked ${target} row cites its preflight JSON`,
    );
    assert.ok(!row.includes('assessment'), `the blocked ${target} row is not an assessment note`);
  }
  assert.match(evidence, /adapterProvenance/, 'adapter output is named');
  assert.match(evidence, /independentObservations/, 'independent probes are named separately');
  assert.match(evidence, /passClaimed/, 'the no-pass promotion flag is described');
  for (const target of TARGETS) {
    assert.ok(
      existsSync(path.join(ROOT, 'docs/evidence/native', `${target}-preflight.json`)),
      `the cited ${target} preflight artifact exists`,
    );
  }
});

test('no document claims an installed lane pass that the register denies', () => {
  const register = readRegister();
  const blocked = register.evidence.filter(
    (row) => row.disposition === 'blocked' && row.environment === 'installed-native-smoke',
  );
  assert.equal(blocked.length, TARGETS.length, 'the register still blocks all three lanes');
  for (const document of [...SETUP_DOCS, EVIDENCE_README]) {
    const text = read(document);
    for (const sentence of text.split(/(?<=[.!?])\s+/)) {
      const mentionsLane = /\b(?:Android|iOS|Flatpak)\b/.test(sentence);
      const mentionsSmoke = /\bsmoke\b/i.test(sentence);
      const mentionsPass = /\bpass(?:ed)?\b/i.test(sentence);
      if (!(mentionsLane && mentionsSmoke && mentionsPass)) continue;
      assert.match(
        sentence,
        /\b(?:no|not|never|unverified|blocked)\b/i,
        `${document} claims a lane pass: ${sentence.trim()}`,
      );
    }
    assert.doesNotMatch(text, /\bMC-03\b[^\n]{0,40}\b(?:closed|satisfied|complete)\b/i);
  }
});

test('every relative documentation link resolves in a clean checkout', () => {
  const documents = [...SETUP_DOCS, EVIDENCE_README];
  const link = /\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  for (const document of documents) {
    const text = read(document);
    const base = path.dirname(path.join(ROOT, document));
    for (const match of text.matchAll(link)) {
      const target = match[1];
      if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('#') || target === '') {
        continue;
      }
      const relative = target.split('#')[0].split('?')[0];
      if (relative === '') continue;
      const resolved = path.resolve(base, relative);
      if (!existsSync(resolved) || !statSync(resolved).isFile()) {
        // A link into an uninitialised submodule is environment-dependent, not a
        // broken repository link; the gitlink check below still pins the revision.
        if (isUninitialisedSubmoduleTarget(resolved)) continue;
      }
      assert.ok(
        existsSync(resolved) && statSync(resolved).isFile(),
        `${document} links to a missing file: ${target}`,
      );
    }
  }
});

test('the common container submodule gitlink is unchanged', () => {
  const run = (args) =>
    execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
  const index = run(['ls-files', '-s', 'container/common']);
  assert.match(index, /^160000 [0-9a-f]{40} 0\tcontainer\/common$/, 'the submodule is a gitlink');
  const indexedCommit = index.split(/\s+/)[1];
  const head = run(['ls-tree', 'HEAD', 'container/common']);
  const headCommit = head.split(/\s+/)[2];
  assert.equal(indexedCommit, headCommit, 'container/common is not modified by this task');
});

test('the documented setup commands are not contradicted by CI', () => {
  const ci = read('.github/workflows/ci.yml');
  const revision = /revision=([0-9a-f]{40})/.exec(ci);
  const sha256 = /sha256=([0-9a-f]{64})/.exec(ci);
  assert.ok(revision, 'ci.yml provisions the pinned revision');
  assert.ok(sha256, 'ci.yml verifies the pinned digest');
  assert.equal(revision[1], FOLIATE_REVISION, 'ci.yml pins the documented revision');
  assert.equal(sha256[1], FOLIATE_SHA256, 'ci.yml pins the documented digest');
  assert.match(ci, /npm ci/, 'ci.yml installs with npm ci');
  assert.match(ci, /cargo test --manifest-path src-tauri\/Cargo\.toml --lib --locked/);
  for (const document of SETUP_DOCS) {
    assert.ok(
      new RegExp(escapeRegExp(FOLIATE_SHA256)).test(read(document)),
      `${document} digest matches CI`,
    );
  }
});

test('docs/architecture.md records the M5 frame isolation limits and new modules', () => {
  const text = read('docs/architecture.md');
  assert.match(text, /same-origin blob documents?/i, 'docs/architecture.md states frames are same-origin blob documents');
  assert.match(
    text,
    /defen[cs]e in depth[^\n]{0,200}native isolation evidence[^\n]{0,80}\b(?:open|remains? open)\b/i,
    'docs/architecture.md keeps native isolation evidence open',
  );
  assert.match(
    text,
    /AppManifest[^\n]{0,200}per-command allowlist/i,
    'docs/architecture.md states the AppManifest per-command allowlist',
  );
  assert.match(
    text,
    /alongside `core:default`[^\n]{0,80}window `main`|window `main`[^\n]{0,80}alongside `core:default`/i,
    'docs/architecture.md grants the allowlist to window "main" alongside core:default',
  );
  assert.doesNotMatch(
    text,
    /declares no AppManifest|grants only `core:default`/i,
    'docs/architecture.md still describes the pre-allowlist capability',
  );
  for (const module of ['local_import.rs', 'reader-resume.ts', 'publication-import.ts', 'ReaderNotices.svelte']) {
    assert.ok(text.includes(module), `docs/architecture.md omits the ${module} module`);
  }
  assert.match(text, /per-entry declared[- ]size/i, 'docs/architecture.md records per-entry declared-size refusal');
});

test('no document says the native app imports or migrates IndexedDB data', () => {
  // Specific phrasings, not a bare "migration": docs/sync.md must keep describing
  // the SQLite content schema migration.
  const claim = /lazily (?:import|migrat)|lazy (?:import|migration)|legacy (?:\w+ )?(?:state|entries|records|migration)\b/i;
  for (const document of ['docs/architecture.md', 'docs/reading-core.md', 'docs/sync.md']) {
    assert.doesNotMatch(read(document), claim, `${document} still claims an IndexedDB migration`);
  }
  for (const document of ['docs/architecture.md', 'docs/reading-core.md']) {
    assert.match(
      read(document),
      /native app never reads, imports or deletes IndexedDB data/i,
      `${document} states what happens to existing IndexedDB data`,
    );
  }
});

test('the specification states the adopted touch target and the current command table', () => {
  const text = read('docs/Minima-Specification.md');
  const requirement = text.split('\n').find((line) => line.startsWith('**UX-014.**')) ?? '';
  assert.match(requirement, /\badopted\b[^.]{0,80}\b48 CSS px\b[^.]{0,80}\bevery platform\b/i);
  assert.doesNotMatch(requirement, /\b44 pt\b|Proposed mobile design target/i);
  const start = text.indexOf('### 13.4 Native IPC contract');
  assert.ok(start >= 0, 'the specification keeps section 13.4');
  const commands = text.slice(start, text.indexOf('**ARC-004.**', start));
  assert.doesNotMatch(commands, /migrate_reading_state|\bimport_publication\b/);
  assert.doesNotMatch(commands, /\bread_reading_state\b|\bwrite_reading_state\b/);
  assert.match(commands, /\b37 commands\b/);
  assert.doesNotMatch(requirement, /not yet covered/);
});

test('the documents record the reading marks and highlight clear increment', () => {
  const architecture = read('docs/architecture.md');
  for (const name of [
    'reading_marks.rs',
    'highlight_clear.rs',
    'reading-marks.ts',
    'book-actions.ts',
    'list_reading_marks',
    'clear_book_highlights',
  ]) {
    assert.ok(architecture.includes(name), `docs/architecture.md omits ${name}`);
  }
  assert.match(architecture, /\b49 registered commands\b/);
  const sync = read('docs/sync.md');
  assert.match(sync, /\bclear_book_highlights\b/, 'docs/sync.md names the guarded clear');
  assert.match(sync, /\bsetFinished\b/, 'docs/sync.md names the direct finished append');
  const development = read('DEVELOPMENT.md');
  assert.match(development, /\blist_reading_marks\b/);
  assert.match(development, /\bclear_book_highlights\b/);
  assert.match(development, /\b51 since\b/);
});

test('docs/obsidian.md and docs/reading-core.md record the M5 outcomes', () => {
  const obsidian = read('docs/obsidian.md');
  assert.match(obsidian, /\bExportOutcome\b/, 'docs/obsidian.md names the typed export outcome');
  assert.match(obsidian, /\bsafe[- ]copy\b/i, 'docs/obsidian.md documents the safe-copy fallback');
  const reading = read('docs/reading-core.md');
  assert.match(reading, /\bImportOutcome\b/, 'docs/reading-core.md names the typed import outcome');
  assert.match(reading, /retained[^\n]{0,80}\bretry\b/i, 'docs/reading-core.md documents the retained failed save');
  assert.match(
    reading,
    /locator fallback[^\n]{0,160}\boriginal\b/i,
    'docs/reading-core.md states the fallback preserves the original locator',
  );
});

test('an installed or live sentence pairing with a pass needs a negation, in every engineering document', () => {
  const documents = [
    'docs/architecture.md',
    'docs/obsidian.md',
    'docs/reading-core.md',
    'docs/development.md',
    'docs/two-device-sync-checklist.md',
  ];
  for (const document of documents) {
    for (const sentence of read(document).split(/(?<=[.!?])\s+/)) {
      const subject = /\b(?:installed|live|device|Flatpak)\b/i.test(sentence);
      const claimed = /\b(?:passed|passes|verified|validated|confirmed)\b/i.test(sentence);
      if (!subject || !claimed) continue;
      assert.match(
        sentence,
        /\b(?:no|not|never|unverified|pending|blocked|open|without)\b/i,
        `${document} claims an unsupported installed/live pass: ${sentence.trim()}`,
      );
    }
  }
});

test('docs/sync.md records the app-owned folder, exception B alone and consent version 4', () => {
  // D18: the sync folder is minima's own storage. The listed-source exception,
  // the source fallback and the version 3 sentence about a disappearing file are
  // withdrawn, so their names must not come back as current behaviour.
  const text = read('docs/sync.md');
  assert.match(text, /minima's own storage/i, "docs/sync.md states that the folder is minima's own storage");
  assert.match(text, /\bexception B\b/i, 'docs/sync.md names the no-reachable-copy exception');
  assert.doesNotMatch(text, /\bexception A\b/i, 'docs/sync.md still names the withdrawn listed-source exception');
  assert.doesNotMatch(text, /\bsource fallback\b/i, 'docs/sync.md still describes the withdrawn source fallback');
  assert.match(text, /\btransfer slot\b/i, 'docs/sync.md names the transfer slot');
  assert.match(text, /\bdisclosure version 4\b/i, 'docs/sync.md states disclosure version 4');
  assert.match(text, /\bbook-covers\b/, 'docs/sync.md names the book-covers category');
  assert.match(text, /version 1, 2 or 3 row reads as no consent/i, 'docs/sync.md refuses a version 3 consent');
  assert.doesNotMatch(text, /connect carries disclosure version [23]\b/i);
  assert.doesNotMatch(text, /If a book file you put in the folder disappears/i, 'docs/sync.md keeps the withdrawn sentence');
  assert.match(text, /\bOD-3\b/, 'docs/sync.md records that removal deletes no remote object');
  assert.match(text, /\bOD-4\b/, 'docs/sync.md records the missing-object rule');
  assert.doesNotMatch(text, /not yet reachable/i);
  // LIB-016: cover objects, named and gated, and the R2 removal in the past tense.
  for (const name of ['minima-cover-v1-', 'upload_cover_object', 'download_cover_object', 'cover_objects']) {
    assert.ok(text.includes(name), `docs/sync.md omits ${name}`);
  }
  assert.match(text, /\binsert(?:ed)?[^\n]{0,80}only if no row exists\b/i, 'docs/sync.md says a downloaded cover never replaces a thumbnail');
  assert.doesNotMatch(text, /\buntil step R2\b|\bstep R2 removes\b/i, 'docs/sync.md still describes R2 as pending');
});

test('docs/architecture.md maps the cloud shelf without the withdrawn discovery modules', () => {
  const text = read('docs/architecture.md');
  for (const name of ['remote_transfer', 'shelf.ts', 'cloud-download', 'download_remote_object']) {
    assert.ok(text.includes(name), `docs/architecture.md omits ${name}`);
  }
  // Frontend modules deleted in R1 must not be mapped as present.
  for (const removed of [
    'discovery-cycle.ts',
    'source-fallback.ts',
    'remote-extraction.ts',
    'discovered-download.ts',
    'listed-sources.ts',
    'catalogue-run.ts',
  ]) {
    assert.ok(!text.includes(removed), `docs/architecture.md still maps the removed ${removed}`);
  }
  assert.doesNotMatch(text, /disclosure version [23]\b|discovery stays unwired/i);
  for (const name of ['object_download.rs', 'upload_cover_object', 'download_cover_object', 'catalog_schema_v10.sql']) {
    assert.ok(text.includes(name), `docs/architecture.md omits ${name}`);
  }
  assert.doesNotMatch(text, /\bremoved by step R2\b|\bstep R2 (?:removes|drops)\b|provider_setup_commands\.rs —/, 'docs/architecture.md still describes R2 as pending');
});

test('the agent invariants name disclosure version 4 and exception B alone', () => {
  const text = read('AGENTS.md');
  assert.match(text, /sync disclosure is version 4\b/i);
  assert.doesNotMatch(text, /sync disclosure is version 3\b/i);
  assert.match(text, /version 3 consent authorizes nothing until/i);
  assert.match(text, /minima's own storage/i);
  assert.match(text, /\bexception B\b/i);
  assert.doesNotMatch(text, /\bexception A\b/i, 'AGENTS.md still names the withdrawn listed-source exception');
});

test('the two-device checklist replaces the discovery checklist and claims no run', () => {
  const checklist = 'docs/two-device-sync-checklist.md';
  assert.ok(existsSync(path.join(ROOT, checklist)), 'the two-device checklist exists');
  assert.ok(
    !existsSync(path.join(ROOT, 'docs/remote-discovery-live-checklist.md')),
    'the withdrawn discovery checklist is gone',
  );
  const text = read(checklist);
  assert.match(text, /^Status: not run$/m, 'the checklist is marked as not run');
  assert.match(text, /\bUT-1\b/, 'the checklist names the pause it serves');
  assert.match(text, /new, empty test folder/i, 'the checklist starts from an empty folder (Q3)');
  for (const sentence of text.split(/(?<=[.!?])\s+/)) {
    if (!/\b(?:passed|passes|verified|validated)\b/i.test(sentence)) continue;
    assert.match(sentence, /\b(?:no|not|never|unverified|pending)\b/i, `the checklist claims a pass: ${sentence.trim()}`);
  }
  for (const document of ['AGENTS.md', 'DEVELOPMENT.md', 'docs/sync.md', 'docs/architecture.md']) {
    assert.ok(
      !read(document).includes('remote-discovery-live-checklist'),
      `${document} still links the withdrawn checklist`,
    );
  }
  assert.ok(read('AGENTS.md').includes(checklist), 'AGENTS.md names the two-device checklist');
  assert.ok(text.includes('minima-cover-v1-'), 'the checklist names the cover object');
});
