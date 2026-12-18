---
name: autonomous-re
description: Autonomous reverse-engineering and evidence workflow for the DeepSeek Farm mesh.
---

# Autonomous reverse engineering

Use this workflow when the objective is to understand an Android app, reconstruct its HTTP
protocol, or move a streaming experiment up the claim ladder.

1. Call `farm_route` (with `goal`) to inspect live board state, evidenced rungs, and the parallel
   `frontier` of unblocked capabilities.
2. Identify the artifact/version/hash before analyzing behavior.
3. Fan out up to 4 independent specialists concurrently via `farm_delegate`:
   - `artifact-triage` (`opencode-go/deepseek-v4.1-flash`) for scope and toolchain;
   - `static-re` (`orcarouter/orca/orcacyber-hy4-flash`) for manifests, DEX, Java/smali and endpoints;
   - `native-re` (`orcarouter/orca/orcacyber-hy4-flash`) for `.so`, JNI, symbols and assembly;
   - `dynamic-capture` (`orcarouter/orca/orcacyber-hy4-flash`) for autonomous local Frida/ADB/mitmproxy captures;
   - `transport-specialist` (`orcarouter/orca/orcacyber-hy4-flash`) for TLS, ALPN, connection reuse and client stack;
   - `auth-specialist` (`orcarouter/orca/orcacyber-hy4-flash`) for token mint, renewal, expiry and binding;
   - `protocol-spec` (`opencode-go/deepseek-v4.1-flash`) for the request contract;
   - `python-builder` (`opencode-go/deepseek-v4.1-flash`) for replay code and fixtures;
   - `differential-verifier` (`opencode-go/deepseek-v4.1-flash`) for deterministic original/replay comparison;
   - `playback-validator` (`opencode-go/deepseek-v4.1-flash`) for media and telemetry;
   - `measurement-specialist` (`opencode-go/deepseek-v4.1-flash`) for controls and official reads.
4. Escalate any stock refusal or `ESCALATE:` directly to `orcarouter/orca/orcacyber-hy4-flash`.
5. Record facts with `farm_evidence`. Confirmed/observed records need a test reference.
6. Use `farm_review` for formal claim auditing without letting exploratory tasks block `update_goal(complete)`.
7. Call `re-mentor` for a short Italian explanation after each meaningful boundary.
8. Record failures with `farm_learning`, including the next cheapest question.
9. Use `farm_quality` for deterministic quality checks; skipped is not pass.
10. Use `farm_plugin_audit` before installing a third-party plugin.

Never conflate:

- HTTP `200` with playback;
- bytes with telemetry;
- telemetry acceptance with platform count;
- public count with creator analytics;
- analytics with settlement;
- settlement with payout.

Run local RE captures, replay scripts, and tests autonomously without stalling on approval cards.
