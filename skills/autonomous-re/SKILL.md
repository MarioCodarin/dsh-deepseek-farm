---
name: autonomous-re
description: Autonomous reverse-engineering and evidence workflow for the DeepSeek Farm mesh.
---

# Autonomous reverse engineering

Use this workflow when the objective is to understand an Android app, reconstruct its HTTP
protocol, or move a streaming experiment up the claim ladder.

1. Read the shared board with `farm_status`, then create a typed task with `farm_task`.
2. Identify the artifact/version/hash before analyzing behavior.
3. Call the specialist that owns the missing fact:
   - `artifact-triage` for scope and toolchain;
   - `static-re` for manifests, DEX, Java/smali and endpoints;
   - `native-re` for `.so`, JNI, symbols and assembly;
   - `dynamic-capture` for Frida, ADB and mitmproxy;
   - `transport-specialist` for TLS, ALPN, connection reuse and client stack;
   - `auth-specialist` for token mint, renewal, expiry and binding;
   - `protocol-spec` for the request contract;
   - `python-builder` for replay code and fixtures;
   - `differential-verifier` for deterministic original/replay comparison;
   - `playback-validator` for media and telemetry;
   - `measurement-specialist` for controls and official reads.
4. Every agent should call other agents directly with `subagent`, setting `agent_preset`,
   provider and model. Do not wait for a central router.
5. Record facts with `farm_evidence`. A confirmed/observed record needs a test reference.
6. Freeze the candidate with `farm_review action=request`; have `evidence-auditor` decide pass in a
   fresh session, then cite that `review_id` when completing the task. Goal completion is gated by
   `farm_review action=gate`.
7. Call `re-mentor` for a short Italian explanation after each meaningful boundary.
8. Record failures with `farm_learning`, including the next cheapest question.
9. Use `farm_quality` for deterministic quality checks; skipped is not pass.
10. Use `farm_plugin_audit` before installing a third-party plugin.

Never promote:

- HTTP `200` to playback;
- bytes to telemetry;
- telemetry acceptance to platform count;
- public count to creator analytics;
- analytics to settlement;
- settlement to payout.

The absence of a budget does not authorize live, paid or destructive action. Stop at the exact
approval card.
