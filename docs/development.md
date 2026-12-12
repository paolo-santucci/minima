# Development

Reference environment: Fedora with Git, Node.js 22+, npm and stable Rust. Install Tauri 2 platform prerequisites using https://v2.tauri.app/start/prerequisites/ before building the native shell. Alternatively, the development container (Ubuntu 24.04, like CI) has all of it: see [CONTAINER.md](../CONTAINER.md).

Run npm install (fetches the pinned Foliate engine), npm run check, npm test, npm run build. Start browser with npm run dev; desktop with npm run tauri -- dev. Run npx playwright install --with-deps chromium webkit and npx playwright test for browser tests.

Mobile initialization requires Android SDK/NDK or macOS with Xcode respectively. Not initialized or validated yet. Dependency lockfiles must be generated and committed after successful installation. CI includes browser and Linux compile checks.

## Dev container

See [the development container guide](devcontainer.md) for Docker, Podman, the GHCR image, project bootstrap, Android SDK/AVD installation, and host KVM requirements. Android application initialization and real-device validation are still separate milestones.
