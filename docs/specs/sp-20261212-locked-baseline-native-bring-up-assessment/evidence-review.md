# M1 assessment: evidence traceability

The approved specification defines component, product-wiring and release-behavior evidence. Its prose traceability tables cannot enforce completeness or prevent mistaking a lower-tier result for installed acceptance. Use a durable machine-checkable register outside the dated plans to preserve continuity through M6.

The verified baseline is `60eca289b480d88ba0f8c3fdc6ca11f464786148`. [CI 48957737097](https://github.com/paolo-santucci/minima/actions/runs/48957737097) ran frontend checks, the production web build, Chromium/WebKit E2E and Linux Rust library tests. Browser catalog conflict tests simulate IPC. Static source reaches catalog inspection and explicit review of local and remote-only book metadata. The provider coordinator, selected-download factory and inactive highlight materializer have no application entry point. Production synchronization remains disabled.

## Spec Inputs

- Use a small versioned register with stable evidence IDs, named artifacts, the exact tested commit, runtime, evidence tier and provider (where applicable). Keep links to the source scenarios and closing obligations. Document historical `DEVELOPMENT.md` status separately from current evidence.
- Include all 18 parent requirement families, Linux §14.3, AC-01–16 and G1–G7. Preserve applicable exclusions explicitly. Distinguish references to supporting observations from proofs that satisfy a gate.
- Require exact inventory and valid evidence references, traceable blockers and distinct proof for each provider where required. Pending or blocked cases can be complete records without pass evidence. Neither native library tests nor simulated IPC passes close installed requirements.
- Use standard JSON and the existing Node toolchain. Exercise negative cases for missing or duplicate IDs, dangling evidence, and lower-tier results masquerading as native success. Keep the existing browser and Rust CI gates.
