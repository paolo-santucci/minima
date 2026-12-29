#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
#
# Thin shared contract for the minima native lane adapters.
#
# Public interface (all platform commands stay in the adapter):
#   native_parse_args <target> <action> <outdir> <40-hex-commit>
#   native_init
#   native_require_command <name>        native_require_value <label> <value>
#   native_block <prerequisite> <inventory-id>...
#   native_set_tool <name> <version>     native_set_generation <command>
#   native_add_input <ref> <sha|null>    native_set_runtime <os> <version> <arch> <deviceClass> <webview>
#   native_set_runner <identity>         native_add_command <command>
#   native_set_lock_proof <ref> <sha|null>
#   native_set_evidence <tier> <environment> <reachedPath|->
#   native_enable_native <appId> <fixtureSha256>   native_set_package <ref> <sha|null>
#   native_mark_step <step> <disposition>
#   native_action_complete               native_fail <message>
#   native_finish
#
# Exit contract: 0 = requested action succeeded, 1 = platform execution
# failure, 2 = blocked prerequisite, invalid invocation, malformed state or
# output-destination fault. Exit 0 does not mean result.disposition=pass: `pass`
# requires all eight observed Native.steps plus the installed package/fixture/
# runtime/reached-path facts. A normal adapter run reports `pending`; the helper
# never marks a step itself, so manual smoke observations cannot be synthesized.
#
# Malformed state (bad arguments, missing exact commit, uncompleted action,
# all-pass steps without registered package facts) exits 2 before any
# provenance is written. Node 22 (already required by this project) serializes
# the JSON with JSON.stringify; there is no hand-written escaping.

NATIVE_TARGET=""
NATIVE_ACTION=""
NATIVE_OUTDIR=""
NATIVE_COMMIT=""
NATIVE_LOG=""
NATIVE_PREREQUISITE=""
NATIVE_FAILURE=""
NATIVE_ACTION_COMPLETED=0
NATIVE_ENABLED=0
NATIVE_LOCK_SET=0
NATIVE_GENERATION_COMMAND="unknown: not provided by adapter"
NATIVE_RUNNER_IMAGE="unknown: not provided by adapter"
NATIVE_TIER="landed-component"
NATIVE_ENVIRONMENT="source-review"
NATIVE_REACHED_PATH=""
NATIVE_OS="unknown: not provided by adapter"
NATIVE_OS_VERSION="unknown: not provided by adapter"
NATIVE_ARCH="unknown: not provided by adapter"
NATIVE_DEVICE_CLASS="unknown: not provided by adapter"
NATIVE_WEBVIEW="unknown: not provided by adapter"
NATIVE_LOCK_REF=""
NATIVE_LOCK_SHA="null"
NATIVE_APP_ID=""
NATIVE_FIXTURE_SHA=""
NATIVE_PACKAGE_REF=""
NATIVE_PACKAGE_SHA="null"
NATIVE_DISPOSITION=""
NATIVE_EXIT_CODE=0

declare -a NATIVE_MISSING_TOOLS=()
declare -a NATIVE_AFFECTED_IDS=()
declare -a NATIVE_COMMANDS=()
declare -a NATIVE_INPUT_REFS=()
declare -a NATIVE_INPUT_SHAS=()
declare -a NATIVE_TOOL_NAMES=()
declare -a NATIVE_TOOL_VERSIONS=()
declare -a NATIVE_STEP_NAMES=(build install launch import open navigate reopen sqlite)
declare -a NATIVE_STEP_VALUES=(not-run not-run not-run not-run not-run not-run not-run not-run)

native_invoke_error() {
  printf 'native: %s\n' "$1" >&2
  printf 'usage: native_parse_args <android|ios|flatpak> ' >&2
  printf '<preflight|generate|build|install|launch> <outdir> <40-hex-commit>\n' >&2
  exit 2
}

# Output-path faults are invalid invocation, never a pass claim.
native_output_error() {
  printf 'native: invalid output destination: %s\n' "$1" >&2
  exit 2
}

# Rejects symlinks and non-regular files; an absent path or regular file is kept.
native_require_safe_file_target() {
  local path=$1 label=$2
  if [[ -L $path ]]; then
    native_output_error "$label is a symbolic link"
  fi
  if [[ -e $path && ! -f $path ]]; then
    native_output_error "$label is not a regular file"
  fi
}

native_parse_args() {
  [[ $# -eq 4 ]] || native_invoke_error "native_parse_args expects four arguments"
  local target=$1 action=$2 outdir=$3 commit=$4
  case $target in
    android | ios | flatpak) ;;
    *) native_invoke_error "native_parse_args: unknown target: $target" ;;
  esac
  case $action in
    preflight | generate | build | install | launch) ;;
    *) native_invoke_error "native_parse_args: unknown action: $action" ;;
  esac
  [[ -n $outdir ]] || native_invoke_error "native_parse_args: output directory is required"
  [[ $outdir != -* ]] || native_invoke_error "native_parse_args: output directory must not start with '-'"
  [[ $commit =~ ^[0-9a-f]{40}$ ]] ||
    native_invoke_error "native_parse_args: commit must be the full 40-hex tested SHA"
  NATIVE_TARGET=$target
  NATIVE_ACTION=$action
  NATIVE_OUTDIR=$outdir
  NATIVE_COMMIT=$commit
}

native_init() {
  [[ -n $NATIVE_OUTDIR ]] || native_invoke_error "native_init called before native_parse_args"
  native_require_command node
  if [[ -L $NATIVE_OUTDIR && ! -d $NATIVE_OUTDIR ]] ||
    [[ -e $NATIVE_OUTDIR && ! -d $NATIVE_OUTDIR ]]; then
    native_output_error "output path is not a directory"
  fi
  mkdir -p "$NATIVE_OUTDIR" || {
    printf 'native: cannot create output directory\n' >&2
    exit 1
  }
  # shellcheck disable=SC2034  # public contract read by adapters and tests
  NATIVE_LOG="${NATIVE_OUTDIR}/${NATIVE_TARGET}-${NATIVE_ACTION}.log"
  native_require_safe_file_target "$NATIVE_OUTDIR/provenance.json" "provenance.json"
  native_require_safe_file_target "$NATIVE_LOG" "lane log"
}

# Replaces host prefixes in logs and provenance; values otherwise pass through.
native_sanitize() {
  local value=$1
  [[ -n $NATIVE_OUTDIR ]] && value=${value//"$NATIVE_OUTDIR"/<output>}
  if [[ -n ${HOME:-} && ${HOME:-} != "/" ]]; then
    value=${value//"$HOME"/<home>}
  fi
  printf '%s' "$value"
}

native_require_command() {
  [[ $# -eq 1 && -n $1 ]] || native_invoke_error "native_require_command expects one name"
  if ! command -v "$1" >/dev/null 2>&1; then
    NATIVE_MISSING_TOOLS+=("$1")
  fi
}

native_require_value() {
  [[ $# -eq 2 && -n $1 ]] || native_invoke_error "native_require_value expects a label and value"
  if [[ -z $2 ]]; then
    NATIVE_MISSING_TOOLS+=("$1")
  fi
}

native_is_inventory_id() {
  [[ $1 =~ ^(PRD|UX|PLAT|LIB|READ|TIME|ANN|OBS|SYN|DBX|DAV|DAT|ARC|IOS|AND|SEC|NFR|ERR|LINUX-14\.3|AC-0[1-9]|AC-1[0-6]|G[1-7])$ ]]
}

# Blocked lanes name the prerequisite and the §5.1 inventory IDs left open.
native_block() {
  [[ $# -ge 2 ]] || native_invoke_error "native_block expects a prerequisite and affected IDs"
  local prerequisite=$1 id
  shift
  [[ -n $prerequisite ]] || native_invoke_error "native_block: prerequisite is required"
  for id in "$@"; do
    native_is_inventory_id "$id" ||
      native_invoke_error "native_block: '$id' is not a §5.1 inventory reference"
  done
  if [[ -z $NATIVE_PREREQUISITE ]]; then
    NATIVE_PREREQUISITE=$prerequisite
  else
    NATIVE_PREREQUISITE="${NATIVE_PREREQUISITE}; $prerequisite"
  fi
  for id in "$@"; do
    NATIVE_AFFECTED_IDS+=("$id")
  done
}

native_set_tool() {
  [[ $# -eq 2 && -n $1 ]] || native_invoke_error "native_set_tool expects a name and version"
  local i
  if [[ -n ${NATIVE_TOOL_NAMES[*]+x} ]]; then
    for i in "${!NATIVE_TOOL_NAMES[@]}"; do
      if [[ ${NATIVE_TOOL_NAMES[i]} == "$1" ]]; then
        NATIVE_TOOL_VERSIONS[i]=$2
        return 0
      fi
    done
  fi
  NATIVE_TOOL_NAMES+=("$1")
  NATIVE_TOOL_VERSIONS+=("$2")
}

native_set_generation() {
  [[ -n $1 ]] || native_invoke_error "native_set_generation expects a command"
  NATIVE_GENERATION_COMMAND=$(native_sanitize "$1")
}

native_validate_sha_or_null() {
  [[ $1 == null || $1 =~ ^[0-9a-f]{64}$ ]] ||
    native_invoke_error "$2: digest must be 64-hex or null"
}

native_add_input() {
  [[ $# -eq 2 && -n $1 ]] || native_invoke_error "native_add_input expects a ref and digest or null"
  native_validate_sha_or_null "$2" "native_add_input"
  NATIVE_INPUT_REFS+=("$(native_sanitize "$1")")
  NATIVE_INPUT_SHAS+=("$2")
}

native_set_runtime() {
  [[ $# -eq 5 ]] || native_invoke_error "native_set_runtime expects five fields"
  NATIVE_OS=$(native_sanitize "$1")
  NATIVE_OS_VERSION=$(native_sanitize "$2")
  NATIVE_ARCH=$(native_sanitize "$3")
  NATIVE_DEVICE_CLASS=$(native_sanitize "$4")
  NATIVE_WEBVIEW=$(native_sanitize "$5")
}

native_set_runner() {
  [[ -n $1 ]] || native_invoke_error "native_set_runner expects an identity"
  NATIVE_RUNNER_IMAGE=$(native_sanitize "$1")
}

native_add_command() {
  [[ -n $1 ]] || native_invoke_error "native_add_command expects a command"
  NATIVE_COMMANDS+=("$(native_sanitize "$1")")
}

native_set_lock_proof() {
  [[ $# -eq 2 && -n $1 ]] || native_invoke_error "native_set_lock_proof expects a ref and digest or null"
  native_validate_sha_or_null "$2" "native_set_lock_proof"
  NATIVE_LOCK_SET=1
  NATIVE_LOCK_REF=$(native_sanitize "$1")
  NATIVE_LOCK_SHA=$2
}

native_set_evidence() {
  [[ $# -eq 3 ]] || native_invoke_error "native_set_evidence expects tier, environment, reached path"
  case $1 in
    landed-component | product-wiring) NATIVE_TIER=$1 ;;
    verified-release) native_invoke_error "native_set_evidence: release claims are outside M1 lanes" ;;
    *) native_invoke_error "native_set_evidence: unknown tier: $1" ;;
  esac
  case $2 in
    source-review | browser-simulation | linux-library | local-native-startup | installed-native-smoke | release)
      NATIVE_ENVIRONMENT=$2
      ;;
    *) native_invoke_error "native_set_evidence: unknown environment: $2" ;;
  esac
  [[ -n $3 ]] || native_invoke_error "native_set_evidence: reached path or '-' is required"
  NATIVE_REACHED_PATH=""
  [[ $3 == - ]] || NATIVE_REACHED_PATH=$(native_sanitize "$3")
}

native_enable_native() {
  [[ $# -eq 2 && -n $1 ]] ||
    native_invoke_error "native_enable_native expects an app ID and fixture SHA-256"
  [[ $2 =~ ^[0-9a-f]{64}$ ]] ||
    native_invoke_error "native_enable_native: fixture digest must be 64-hex"
  NATIVE_ENABLED=1
  NATIVE_APP_ID=$1
  NATIVE_FIXTURE_SHA=$2
}

native_set_package() {
  [[ $# -eq 2 && -n $1 ]] || native_invoke_error "native_set_package expects a ref and digest or null"
  native_validate_sha_or_null "$2" "native_set_package"
  NATIVE_PACKAGE_REF=$(native_sanitize "$1")
  NATIVE_PACKAGE_SHA=$2
}

# Records one observed step. Adapters mark build/install/launch; import, open,
# navigate, reopen and sqlite come from the operator smoke procedure.
native_mark_step() {
  (( NATIVE_ENABLED == 1 )) || native_invoke_error "native_mark_step before native_enable_native"
  [[ $# -eq 2 ]] || native_invoke_error "native_mark_step expects a step and disposition"
  case $2 in
    pass | fail | blocked | not-run | pending) ;;
    *) native_invoke_error "native_mark_step: unsupported disposition: $2" ;;
  esac
  local i
  for i in "${!NATIVE_STEP_NAMES[@]}"; do
    if [[ ${NATIVE_STEP_NAMES[i]} == "$1" ]]; then
      NATIVE_STEP_VALUES[i]=$2
      return 0
    fi
  done
  native_invoke_error "native_mark_step: unknown step: $1"
}

native_action_complete() {
  NATIVE_ACTION_COMPLETED=1
}

native_fail() {
  NATIVE_FAILURE=${1:-execution failed}
  printf 'native: %s\n' "$(native_sanitize "$NATIVE_FAILURE")" >&2
}

native_malformed() {
  printf 'native_finish: malformed result: %s\n' "$1" >&2
  exit 2
}

# Linux has the id Flathub asks for; the stores keep the one they were given.
native_app_id_is_known() {
  case $NATIVE_TARGET in
    flatpak) [[ $NATIVE_APP_ID == io.github.paolo_santucci.minima ]] ;;
    *) [[ $NATIVE_APP_ID == io.github.paolosantucci.minima ]] ;;
  esac
}

native_validate_pass_facts() {
  native_app_id_is_known ||
    native_malformed "installed evidence requires the minima app ID"
  [[ $NATIVE_FIXTURE_SHA =~ ^[0-9a-f]{64}$ ]] ||
    native_malformed "installed evidence requires the fixture SHA-256"
  [[ -n $NATIVE_PACKAGE_REF && $NATIVE_PACKAGE_SHA =~ ^[0-9a-f]{64}$ ]] ||
    native_malformed "installed evidence requires a package artifact with SHA-256"
  [[ $NATIVE_TIER == product-wiring ]] ||
    native_malformed "installed evidence requires product-wiring tier"
  [[ $NATIVE_ENVIRONMENT == installed-native-smoke ]] ||
    native_malformed "installed evidence requires installed-native-smoke environment"
  [[ -n $NATIVE_REACHED_PATH ]] ||
    native_malformed "installed evidence requires a reached application path"
  local field
  for field in "$NATIVE_OS" "$NATIVE_OS_VERSION" "$NATIVE_ARCH" \
    "$NATIVE_DEVICE_CLASS" "$NATIVE_WEBVIEW"; do
    [[ $field != unknown:* ]] ||
      native_malformed "installed evidence requires observed runtime fields"
  done
}

native_resolve_disposition() {
  local i value all_pass=1
  if [[ -n ${NATIVE_MISSING_TOOLS[*]+x} || -n $NATIVE_PREREQUISITE ]]; then
    [[ -n $NATIVE_PREREQUISITE ]] ||
      native_malformed "missing tools were recorded without native_block"
    NATIVE_DISPOSITION=blocked
    NATIVE_EXIT_CODE=2
    return 0
  fi
  if [[ -n $NATIVE_FAILURE ]]; then
    NATIVE_DISPOSITION=fail
    NATIVE_EXIT_CODE=1
    return 0
  fi
  (( NATIVE_ACTION_COMPLETED == 1 )) ||
    native_malformed "requested action was not marked complete"
  for i in "${!NATIVE_STEP_VALUES[@]}"; do
    value=${NATIVE_STEP_VALUES[i]}
    case $value in
      fail)
        NATIVE_DISPOSITION=fail
        NATIVE_EXIT_CODE=1
        return 0
        ;;
      blocked) native_malformed "a native step is blocked without native_block" ;;
      pass) ;;
      *) all_pass=0 ;;
    esac
  done
  if (( all_pass == 1 )); then
    native_validate_pass_facts
    NATIVE_DISPOSITION=pass
    NATIVE_EXIT_CODE=0
    return 0
  fi
  NATIVE_DISPOSITION=pending
  NATIVE_EXIT_CODE=0
}

NATIVE_SERIALIZER_JS=$(cat <<'JS'
const chunks=[];
process.stdin.on('data',(c)=>chunks.push(c));
process.stdin.on('end',()=>{
  const parts=Buffer.concat(chunks).toString('utf8').split('\0');
  if(parts.at(-1)==='')parts.pop();
  if(parts.length%2){console.error('native: malformed provenance record stream');process.exit(2);}
  const lists={command:[],toolName:[],toolVersion:[],inputRef:[],inputSha:[],missingTool:[],affectedId:[]};
  const f={};
  for(let i=0;i<parts.length;i+=2){
    if(Object.hasOwn(lists,parts[i]))lists[parts[i]].push(parts[i+1]);
    else f[parts[i]]=parts[i+1];
  }
  const text=(v)=>v&&v.length?v:'unknown: not provided by adapter';
  const sha=(v)=>v&&v!=='null'?v:null;
  const unique=(a)=>[...new Set(a)];
  const tools={};
  lists.toolName.forEach((name,i)=>{tools[name]=lists.toolVersion[i]??'';});
  const inputs=lists.inputRef.map((ref,i)=>({ref,sha256:sha(lists.inputSha[i])}));
  const steps={};
  for(const name of ['build','install','launch','import','open','navigate','reopen','sqlite'])
    steps[name]=f[`step_${name}`]||'not-run';
  const runtime={os:text(f.os),version:text(f.osVersion),arch:text(f.arch),deviceClass:text(f.deviceClass),webview:text(f.webview)};
  const disposition=f.disposition||'pending';
  const provenance={
    schemaVersion:1,
    target:f.target,
    commit:f.commit,
    generation:{command:text(f.genCommand),tools,inputs},
    hostPrerequisites:f.prerequisite?[f.prerequisite]:[],
    runtime,
    tools,
    runnerImage:text(f.runnerImage),
    commands:lists.command,
    lockProof:f.lockSet==='1'?{ref:f.lockRef,sha256:sha(f.lockSha)}:null,
    result:{
      id:`native-${f.target}-${f.action}`,
      artifact:{ref:'provenance.json',sha256:null},
      commit:f.commit,
      tier:f.tier||'landed-component',
      environment:f.environment||'source-review',
      runtime,
      provider:'n/a',
      disposition,
      reachedPath:f.reachedPath||null,
      blocker:disposition==='blocked'
        ?{missingTools:unique(lists.missingTool),prerequisite:f.prerequisite||'',affectedIds:unique(lists.affectedId)}
        :null,
      native:f.enabled==='1'
        ?{target:f.target,appId:f.appId,
          package:f.packageRef?{ref:f.packageRef,sha256:sha(f.packageSha)}:null,
          fixtureSha256:f.fixtureSha,steps}
        :null,
    },
  };
  process.stdout.write(`${JSON.stringify(provenance,null,2)}\n`);
});
JS
)

native_record() {
  printf '%s\0%s\0' "$1" "$2"
}

native_emit_records() {
  local disposition=$1 field i
  local -a fields=(
    "schemaVersion=1"
    "target=$NATIVE_TARGET"
    "action=$NATIVE_ACTION"
    "commit=$NATIVE_COMMIT"
    "genCommand=$NATIVE_GENERATION_COMMAND"
    "runnerImage=$NATIVE_RUNNER_IMAGE"
    "os=$NATIVE_OS"
    "osVersion=$NATIVE_OS_VERSION"
    "arch=$NATIVE_ARCH"
    "deviceClass=$NATIVE_DEVICE_CLASS"
    "webview=$NATIVE_WEBVIEW"
    "tier=$NATIVE_TIER"
    "environment=$NATIVE_ENVIRONMENT"
    "reachedPath=$NATIVE_REACHED_PATH"
    "lockSet=$NATIVE_LOCK_SET"
    "lockRef=$NATIVE_LOCK_REF"
    "lockSha=$NATIVE_LOCK_SHA"
    "enabled=$NATIVE_ENABLED"
    "appId=$NATIVE_APP_ID"
    "fixtureSha=$NATIVE_FIXTURE_SHA"
    "packageRef=$NATIVE_PACKAGE_REF"
    "packageSha=$NATIVE_PACKAGE_SHA"
    "prerequisite=$NATIVE_PREREQUISITE"
    "disposition=$disposition"
  )
  for field in "${fields[@]}"; do
    native_record "${field%%=*}" "${field#*=}"
  done
  if [[ -n ${NATIVE_TOOL_NAMES[*]+x} ]]; then
    for i in "${!NATIVE_TOOL_NAMES[@]}"; do
      native_record toolName "${NATIVE_TOOL_NAMES[i]}"
      native_record toolVersion "${NATIVE_TOOL_VERSIONS[i]}"
    done
  fi
  if [[ -n ${NATIVE_INPUT_REFS[*]+x} ]]; then
    for i in "${!NATIVE_INPUT_REFS[@]}"; do
      native_record inputRef "${NATIVE_INPUT_REFS[i]}"
      native_record inputSha "${NATIVE_INPUT_SHAS[i]}"
    done
  fi
  if [[ -n ${NATIVE_COMMANDS[*]+x} ]]; then
    for i in "${!NATIVE_COMMANDS[@]}"; do
      native_record command "${NATIVE_COMMANDS[i]}"
    done
  fi
  if [[ -n ${NATIVE_MISSING_TOOLS[*]+x} ]]; then
    for i in "${!NATIVE_MISSING_TOOLS[@]}"; do
      native_record missingTool "${NATIVE_MISSING_TOOLS[i]}"
    done
  fi
  if [[ -n ${NATIVE_AFFECTED_IDS[*]+x} ]]; then
    for i in "${!NATIVE_AFFECTED_IDS[@]}"; do
      native_record affectedId "${NATIVE_AFFECTED_IDS[i]}"
    done
  fi
  for i in "${!NATIVE_STEP_NAMES[@]}"; do
    native_record "step_${NATIVE_STEP_NAMES[i]}" "${NATIVE_STEP_VALUES[i]}"
  done
}

native_finish() {
  [[ -n $NATIVE_OUTDIR ]] || native_invoke_error "native_finish called before native_parse_args"
  command -v node >/dev/null 2>&1 || native_malformed "node is required to serialize provenance"
  native_resolve_disposition

  local json temp target="$NATIVE_OUTDIR/provenance.json"
  if ! json=$(native_emit_records "$NATIVE_DISPOSITION" | node -e "$NATIVE_SERIALIZER_JS"); then
    native_malformed "provenance serialization failed"
  fi
  [[ -n $json ]] || native_malformed "provenance serialization produced no output"

  temp=$(mktemp "$NATIVE_OUTDIR/.provenance.json.XXXXXX") || {
    printf 'native_finish: cannot stage provenance.json\n' >&2
    exit 2
  }
  if ! printf '%s\n' "$json" >"$temp"; then
    rm -f "$temp"
    printf 'native_finish: cannot write staged provenance.json\n' >&2
    exit 2
  fi

  # fs.renameSync targets the exact path; it cannot move the file inside an
  # existing directory the way a directory-move command can. lstat runs at
  # publish time.
  local publish_status=0
  node -e '
const fs=require("node:fs");
const [temp,target]=process.argv.slice(1);
let stat;
try{stat=fs.lstatSync(target);}catch(error){if(error.code!=="ENOENT")process.exit(2);}
if(stat&&(stat.isSymbolicLink()||!stat.isFile()))process.exit(3);
try{fs.renameSync(temp,target);}catch{process.exit(4);}
' "$temp" "$target" || publish_status=$?
  if (( publish_status != 0 )); then
    rm -f "$temp"
    if (( publish_status == 3 )); then
      native_output_error "provenance.json is not a regular file"
    fi
    printf 'native_finish: cannot publish provenance.json\n' >&2
    exit 2
  fi
  printf '%s\n' "$target"
  exit "$NATIVE_EXIT_CODE"
}
