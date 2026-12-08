# Development

Proposed reference: Fedora with Node.js 22+, npm and stable Rust. Install Tauri 2 platform prerequisites using https://v2.tauri.app/start/prerequisites/ before building the native shell.

Run npm install, npm run check, npm test, npm run build. Start browser preview with npm run dev; desktop with npm run tauri -- dev.

Mobile initialization requires Android SDK/NDK or macOS with Xcode respectively. Not initialized or validated yet. Dependency lockfiles must be generated and committed after successful installation. CI starts with frontend checks; native build matrix follows the spikes.
