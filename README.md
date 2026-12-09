# dsh-deepseek-farm

Runtime plugin for the DeepSeek Farm specialist mesh. It provides the shared task board, evidence
ladder, learning ledger, peer routing, review gate, quality and plugin intake, approvals,
self-improvement and Italian mentoring.

## Modules

Each module is independently mountable as `dsh-deepseek-farm/<module>`:

| Module | Surface |
|---|---|
| `core` | `farm_status`, `farm_task`, `farm_evidence`, `farm_learning`; per-Session project scope |
| `mesh` | `farm_agents`, `farm_route`, `farm_delegate`; cross-target subagent guard |
| `models` | `farm_models` |
| `quality` | `farm_quality`, `farm_plugin_audit`, `farm_guardian_scan` |
| `improve` | `farm_improve` |
| `approval` | `farm_approval` |
| `mentor` | `farm_mentor` |
| `review` | `farm_review`; also gates `update_goal(complete)` |

Mount the aggregator once per preset:

```yaml
- id: farm-tools
  name: dsh-deepseek-farm
  config:
    modules: [core, mesh, models, review]
```

A profile can restrict the default surface through `profileModules`, resolved from
`profileContext.name`. An explicit `modules` list wins.

## Project scope

Every Session is bound to the adapter that owns its working directory. Core appends one
`plugin:farm/project` record and exposes a dynamic `deepseek-farm:project` system-prompt section
(`Active project: …`) resolved from the assembly's own agent, so the scope survives compaction and
Sessions sharing a preset do not leak into each other. The board tools and the goal gate default to
that target; `farm_delegate` creates the task and spawns the routed preset/model/checkout, and a
direct `subagent` call whose `cwd` belongs to another target is denied. `cross_target: true` is the
explicit escape hatch. See `docs/OPERATIONS.md` for the CLI check.

## Review lifecycle

Every task is created with `reviewer=evidence-auditor` and `review_required=1`. A worker freezes
the candidate with `farm_review action=request`; a different session decides `pass` or `fail`; the
worker completes with that `review_id`. The review binds the exact output, evidence class and
evidence ids. Any change invalidates it. `update_goal(complete)` is denied while a farm task is
active, unreviewed or failed.

## Test

```sh
npm install --ignore-scripts
npm test
```

The Python control plane is expected at `../../src`; the bridge resolves it relative to this
package when linked into a DeepSeek Farm checkout. The standalone JS suite covers registration,
tool surfaces, prompt/tool agreement, review lifecycle and goal-gate denial.
