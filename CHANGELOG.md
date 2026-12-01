# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased] - The filesystem contract v0.2 (the design frozen here)

### Planned - the cross-plugin synergies (the contract files, no cross-plugin import)

The `dataDir` files are the contract: `promotions.jsonl` (the source), `freeze`
(the marker), `enforced.jsonl` (the treated registry), `inbox/` (v1 RESERVED -
the requests destination). Who is present reacts:

- **With opencode-mesh present:**
  - a promotion event = a `fyi` mesh-mail to the operator (cross-host alert:
    the loop detected on one host is visible from the other - the 43h silent
    class never again);
  - `/guardtrail freeze on` = a fleet broadcast: every host writes its own
    `freeze` marker (a release freeze = the whole fleet in one gesture);
  - the guardtrail state rides `mesh_board_set` (the orchestrator sees the
    guardrails cross-host: who is frozen, who loops).
- **With opencode-memory present:**
  - a promotion event = a lesson-candidate suggestion (fyi to the agent:
    "recurring failure xN - distill a lesson"): the circuit breaker closes
    the learning loop (the model itself learns what loops);
  - an enforced promotion (turned into a lint rule/test/CI check) = a
    `memory_save fact`: the pattern stays documented after the fix;
  - recurring lessons in memory = rule candidates: `guardtrail_check`
    queries the memory for the patterns worth a deny/ask.
- **Fleet-wide occurrence counting:** the signatures are host-agnostic
  hashes - the mesh aggregates occurrences across hosts, so `promoteAt=2`
  counts the fleet (the brainforge class: failures SPLIT across hosts were
  never counted).

The rule stands: guardtrail never imports a sibling. It writes the files;
the present plugins react. Alone, guardtrail already works; with the mesh it
alerts cross-host; with memory it learns; **with both = detect, alert,
learn, freeze as a fleet.**

## [0.1.0] - Unreleased

### Added

- The guardrail scaffold: L1 environment hardening, L2 user-editable rules, recurrence detection.

