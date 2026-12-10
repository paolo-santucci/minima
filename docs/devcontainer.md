# Minima development container

The development image targets Linux x86_64 (amd64). GitHub Actions builds and smoke-tests it, then publishes it to GitHub Container Registry (GHCR) on main. It includes Node.js 22, Rust/Cargo and Android Rust targets, JDK 17, native Tauri libraries, Playwright system libraries, and setup scripts. It also includes Vim, GitHub CLI (gh), Git, git-filter-repo, and ripgrep (rg). Docker and Podman use the same image.

## Prerequisites

- A Linux x86_64 host with Git and Docker or Podman (rootless Podman with crun is recommended on Fedora).
- Internet access for the image, project dependencies, and optional Android downloads.
- Enough disk space for the toolchain, browsers and optional Android SDK/system image.
- For accelerated Android emulation only: host virtualization support and access to /dev/kvm.

Clone the repository and run the host commands below from its root:

```bash
git clone https://github.com/paolo-santucci/minima.git
cd minima
```

The registry image is available only after the first successful publication on main. Before that, check out the branch containing the container configuration and build locally as shown below. If GHCR requires authentication, use the engine's login command with a credential authorized to read the package; never commit credentials.

## Podman (rootless)

On Fedora, if not already installed:

```bash
sudo dnf install podman crun
```

Run Podman as your normal user. Download the image:

```bash
image=ghcr.io/paolo-santucci/minima-dev:latest
podman pull "$image"
```

Alternatively, build the image from the repository:

```bash
image=localhost/minima-dev:local
podman build --platform linux/amd64 -t "$image" .devcontainer
```

Create and start the container:

```bash
podman volume create minima-android-sdk
podman volume create minima-android-avd

podman run --rm -it --name minima-dev \
  --userns=keep-id:uid=1000,gid=1000 --user node \
  -v "$PWD:/workspaces/minima:Z" \
  -v minima-android-sdk:/opt/android-sdk:Z,U \
  -v minima-android-avd:/home/node/.android:Z,U \
  -p 127.0.0.1:5173:5173 -p 127.0.0.1:1420:1420 \
  "$image" bash
```

The user namespace maps your host user to the image's node account (UID/GID 1000), so repository files remain editable on the host. On SELinux systems, :Z gives the dedicated checkout a private container label; use :z only if the checkout must be shared between containers. Do not relabel an entire home or system directory. :U adjusts ownership of the named SDK and AVD volumes only; never apply it to the checkout. Docker and Podman have separate local volume stores.

Inside the container, initialize the project as described under **First run**. From a separate host terminal, open another shell with:

```bash
podman exec -it minima-dev bash
```

Exit the first shell to stop and remove the container. Named volumes and the checkout persist. Rerun the same command to start a new container. Pull the registry image again to update it.

## Docker

Download the same image or build locally:

```bash
image=ghcr.io/paolo-santucci/minima-dev:latest
docker pull "$image"
# Local alternative:
# image=minima-dev:local
# docker build --platform linux/amd64 -t "$image" .devcontainer
```

```bash
docker run --rm -it --name minima-dev \
  --mount "type=bind,source=$PWD,target=/workspaces/minima" \
  --mount type=volume,source=minima-android-sdk,target=/opt/android-sdk \
  --mount type=volume,source=minima-android-avd,target=/home/node/.android \
  -p 127.0.0.1:5173:5173 -p 127.0.0.1:1420:1420 \
  "$image" bash
```

The checkout must be writable by the image's node user (UID 1000 by default). For SELinux hosts, use a suitably labeled checkout or the Podman recipe above. From another host terminal, use `docker exec -it minima-dev bash`. The named volumes survive container removal.

## VS Code

Install the Dev Containers extension. With Docker, open the repository and choose **Dev Containers: Reopen in Container** after the registry image has been published. The configuration runs the project setup automatically.

For Podman, set the VS Code user setting:

```json
{
  "dev.containers.dockerPath": "podman"
}
```

For predictable rootless permissions on Fedora, first start the container using the Podman command above, then choose **Dev Containers: Attach to Running Container**, select minima-dev and open /workspaces/minima. Run the project setup manually for an attached container. Reopen in Container is an alternative if local Dev Containers configuration handles rootless UID mapping and SELinux labeling correctly.

## First run and everyday development

Run inside the container (automatically performed by postCreateCommand in the regular VS Code Dev Container):

```bash
minima-setup-project
npm run check
npm test
npm run build
npm run dev -- --host 0.0.0.0
```

Open http://localhost:5173 on the host. The setup script installs project dependencies and Playwright Chromium/WebKit. Browser E2E tests:

```bash
npm run test:e2e
```

Native Linux headless checks:

```bash
npm run build
cargo test --manifest-path src-tauri/Cargo.toml --lib
```

Native graphical desktop development requires separate display forwarding. The base image does not provide a graphical desktop session.

## Android SDK and emulator

Android SDK packages are not redistributed in the image. From inside the container, run:

```bash
minima-setup-android
```

Review and accept Google's [SDK terms](https://developer.android.com/studio/terms) yourself. The script installs SDK API 36, build-tools 36.0.0, NDK 27.2.12479018, platform-tools/ADB, emulator and the Google APIs x86_64 system image, then creates the minima-api-36 AVD. These initial versions must be aligned with the generated Tauri Android project. The named volumes retain the SDK and AVD across container restarts.

### Host KVM access

On the Linux host:

```bash
ls -l /dev/kvm
id
test -r /dev/kvm && test -w /dev/kvm
```

If the device is absent, check CPU virtualization and the host KVM modules. If group permissions are missing, have the host administrator grant the appropriate device-group access (typically kvm), then log out and back in.

For Podman, add these options to the Podman run command **before** the image name, when creating the container:

```bash
--runtime=crun --device=/dev/kvm --group-add keep-groups
```

This preserves host supplementary group access in a rootless container. On SELinux hosts, if policy denies access to KVM despite correct Unix permissions, consult the administrator and SELinux audit logs. Podman documents `sudo setsebool -P container_use_devices true` as a system-wide device-access policy change; consider its broader impact before using it. Do not disable SELinux or use a privileged container.

For Docker on a native Linux host, add these options before the image name:

```bash
--device=/dev/kvm --group-add "$(stat -c %g /dev/kvm)"
```

For VS Code, pass equivalent engine-specific run arguments locally or attach to a container created with the commands above. KVM is optional for browser and Linux development; Codespaces and desktop container VMs may not provide usable KVM.

### Start and use the emulator

In one container terminal:

```bash
minima-emulator
```

In a second terminal in the same container:

```bash
adb wait-for-device
adb shell getprop sys.boot_completed
adb devices
```

Repeat the boot-property check until it prints 1. The emulator runs headless; use ADB for logs, tests and screenshots. A graphical emulator requires separate display forwarding.

Android application initialization and runtime validation are still separate milestones. When ready, initialize the Android project once with `npm run tauri -- android init`, then use `npm run tauri -- android dev`. Toolchain availability does not imply a verified mobile build.

## iOS

Native iOS builds require macOS and Xcode. Minima will use macOS GitHub Actions runners for iOS compilation and simulator tests instead of this Linux container. That workflow is not yet implemented.

## Persistence and troubleshooting

- The source checkout is mounted from the host. Keep it under version control.
- The named Android SDK/AVD volumes persist independently of the container. Do not delete them unless you intend to reinstall the SDK and recreate the virtual device.
- Browser downloads and other container-local caches may need to be restored after container removal; rerun minima-setup-project if needed.
- If Podman reports a permission error, verify the user namespace, volume ownership and SELinux labels rather than running everything as root.
- Tags include latest and the source commit SHA. Node and stable Rust are floating, so the image is not yet bit-for-bit reproducible. SDK updates and npm resolution without lockfiles can also vary.
- Podman instructions are documented but still require a real rootless/SELinux/KVM smoke test.

References: [Podman run](https://docs.podman.io/en/stable/markdown/podman-run.1.html), [Podman build](https://docs.podman.io/en/stable/markdown/podman-build.1.html), [VS Code container engines](https://code.visualstudio.com/remote/advancedcontainers/docker-options).
