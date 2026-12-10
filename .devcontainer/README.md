# Minima development container

The Linux/amd64 base image is built and smoke-tested in GitHub Actions and published to GHCR on main. It contains Node 22, stable Rust, Android Rust targets, JDK 17, native Tauri libraries and setup scripts. Android SDK packages are deliberately not redistributed: see Google's SDK terms. The SDK and AVD live in persistent Docker volumes and are installed interactively by the developer.

## Start

After the first successful publication, open the repository in VS Code with Dev Containers and select **Reopen in Container**. GHCR may require authentication or a package visibility change by the owner. The post-create script installs the project dependencies and Playwright browsers.

Alternatively, on a Linux x86_64 Docker host:

```bash
docker pull ghcr.io/paolo-santucci/minima-dev:latest
docker run --rm -it \
  --mount "type=bind,source=$PWD,target=/workspaces/minima" \
  --mount type=volume,source=minima-android-sdk,target=/opt/android-sdk \
  --mount type=volume,source=minima-android-avd,target=/home/node/.android \
  -p 127.0.0.1:5173:5173 -p 127.0.0.1:1420:1420 \
  ghcr.io/paolo-santucci/minima-dev:latest bash
minima-setup-project
npm run check
npm test
npm run dev -- --host 0.0.0.0
```

The bind mount must be writable by the container's node user (UID 1000 by default). For local image builds before publication use `docker build -t minima-dev:local .devcontainer` and replace the image name in the run command.

## Android

Run `minima-setup-android` inside the container and review/accept Google's licenses yourself. This installs the SDK API 36, build-tools 36.0.0, NDK 27.2.12479018, platform-tools/ADB, emulator and Google APIs x86_64 system image. The script creates the minima-api-36 AVD. These versions are initial choices; align them with the generated Tauri Android project when mobile initialization is performed.

For hardware accelerated emulation, on a Linux x86_64 host with working KVM, add these options to the Docker run command **before** the image name:
```bash
--device=/dev/kvm --group-add "$(stat -c %g /dev/kvm)"
```
For VS Code, add equivalent runArgs locally (do not require KVM for browser-only developers). Never use a privileged container. Codespaces and Docker Desktop may not expose usable KVM.

Run `minima-emulator` in one terminal, and `adb wait-for-device` and `adb shell getprop sys.boot_completed` in another; wait for 1. The emulator is headless; use adb for tests, screenshots and logs. A graphical desktop/emulator requires separate display forwarding. The application does not yet have a validated Android project; initialize it with `npm run tauri -- android init` when ready, then `npm run tauri -- android dev`. Do not treat toolchain availability as a successful mobile build.

Native Linux headless checks: `npm run build && cargo test --manifest-path src-tauri/Cargo.toml --lib`. Browser E2E: `npm run test:e2e`. Native iOS builds require macOS/Xcode and are not supported by this image. Minima will use GitHub Actions macOS runners for iOS compilation and simulator tests; that workflow is not yet implemented.

Image tags include the source commit and latest; base Node and stable Rust are floating, so this is not yet a bit-for-bit reproducible toolchain. The Android download is versioned, but SDK package updates and npm resolution without a lockfile can vary.
