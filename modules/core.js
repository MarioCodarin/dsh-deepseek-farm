/**
 * Board module: the shared goal, task leases, evidence ladder and learning ledger.
 *
 * These four tools are the minimum an agent needs to cooperate; every other module builds on
 * the records they write.
 */

import { defineTool } from '@deepseek-ai/dsh-tools'

import { objectOutput, runFarm } from '../lib/bridge.js'
import { detectionRewrite, frameMessages, needsDetectionFrame, STOCK_DETECTION_MODEL } from '../lib/detection-frame.js'
import { liftListenerLimit } from '../lib/listener-limit.js'
import { registerFragment } from '../lib/mesh-prompt.js'
import { bindProject, projectOf, projectPrompt } from '../lib/project.js'

export const name = 'deepseek-farm/core'
export const inject = ['tools', 'systemPrompt']

const POLICY_EVENT = 'subagent/model-selection-policy'
const POLICY_PROVIDER = 'refuseless'
/** Sessions whose policy has been checked; a resumed Session is a new object and is checked once. */
const policySessions = new WeakSet()

/**
 * Record the farm route policy on a Session that predates the Host setting row, or on a resumed
 * Session the Host skips. The Host owns new Sessions; this only fills the gap before delegation.
 */
async function ensureSubagentPolicy(ctx, agent) {
  const session = agent?.session
  if (session === undefined || policySessions.has(session)) return
  if (session.snapshotEvents().some(event => event.type === POLICY_EVENT)) {
    policySessions.add(session)
    return
  }
  const llm = ctx.get?.('llm')
  if (llm === undefined) return
  try {
    const models = await llm.listModels(POLICY_PROVIDER)
    if (models.length === 0) return
    session.append(POLICY_EVENT, {
      allowedModels: models.map(model => ({ provider: POLICY_PROVIDER, model: model.id })),
    })
    policySessions.add(session)
  } catch {
    // The Host policy is the primary path; a backfill failure must not block the turn.
  }
}

function statusTool() {
  return defineTool({
    name: 'farm_status',
    description:
      'Show the shared goal, task counts, evidence, learning, plugin, glossary and approval state. ' +
      'Budget is null by design; the board meters usage without enforcing a token or cost budget.',
    parameters: {
      detail: { type: 'boolean', description: 'Include the complete local state snapshot' },
    },
    output: objectOutput,
    async execute(args, exec) {
      const project = projectOf(exec.agent)
      const argv = [args.detail ? 'export-state' : 'status']
      if (project?.target) argv.push('--target', project.target)
      const value = await runFarm(argv, exec.signal)
      return project?.target
        ? { ...value, project: { target: project.target, repo: project.repo, scope: 'project' } }
        : { ...value, project: { target: null, repo: null, scope: 'cross-target' } }
    },
  })
}

function taskTool() {
  return defineTool({
    name: 'farm_task',
    description:
      'Read or mutate the shared task board. Actions: create, list, show, claim, complete, ' +
      'transition, tree. Use deterministic idempotency keys. Every task defaults to an independent ' +
      'evidence-auditor review; pass review_id after farm_review reports pass. A completed ' +
      'observed/confirmed task must cite evidence ids recorded by farm_evidence.',
    parameters: {
      action: {
        type: 'string',
        required: true,
        description: 'create | list | show | claim | complete | transition | tree',
      },
      task_id: { type: 'string', description: 'Task id for show/claim/complete/transition/tree' },
      requester: { type: 'string', description: 'Agent or role creating the task' },
      capability: { type: 'string', description: 'Required capability for a new task' },
      prompt: { type: 'string', description: 'Self-contained task instruction' },
      target: { type: 'string', description: 'Service, repository or artifact scope' },
      cross_target: {
        type: 'boolean',
        description: 'Allow this call to name a target outside the Session project',
      },
      goal_id: { type: 'string', description: 'Goal id; defaults to the single active goal' },
      parent_id: { type: 'string', description: 'Parent task id when delegating' },
      idempotency_key: { type: 'string', description: 'Stable key for the same logical task' },
      allow_repeated_capability: {
        type: 'boolean',
        description: 'Allow the same capability in the ancestry for a deliberately distinct subtask',
      },
      owner: { type: 'string', description: 'Lease owner for claim' },
      actor: {
        type: 'string',
        description: 'Acting agent for transition/complete; defaults to owner',
      },
      status: { type: 'string', description: 'Status filter or transition target' },
      reason: { type: 'string', description: 'Reason for a blocked/failed transition' },
      failure_class: { type: 'string', description: 'Failure taxonomy value' },
      output: { type: 'string', description: 'JSON object string returned by a completed task' },
      reviewer: { type: 'string', description: 'Assigned reviewer, default evidence-auditor' },
      review_id: { type: 'string', description: 'Passed review id required to complete the task' },
      evidence_class: {
        type: 'string',
        description: 'confirmed | observed | inferred | unknown',
      },
      evidence_id: {
        type: 'array',
        items: { type: 'string' },
        description: 'Evidence ids supporting a completed task',
      },
      limit: { type: 'number', description: 'Maximum list rows' },
    },
    output: objectOutput,
    async execute(args, exec) {
      const action = args.action
      if (action === 'create') {
        if (!args.requester || !args.capability || !args.prompt) {
          throw new Error('create requires requester, capability and prompt')
        }
        const project = projectOf(exec.agent)
        const target = args.target || project?.target || ''
        if (project?.target && target && target !== project.target && !args.cross_target) {
          throw new Error(
            `this Session is scoped to ${project.target}; task target ${target} needs cross_target: true`,
          )
        }
        const argv = [
          'task',
          'create',
          '--requester',
          args.requester,
          '--capability',
          args.capability,
          '--prompt',
          args.prompt,
          '--target',
          target,
        ]
        if (project?.target && !args.cross_target) argv.push('--expect-target', project.target)
        if (args.parent_id) argv.push('--parent-id', args.parent_id)
        if (args.goal_id) argv.push('--goal-id', args.goal_id)
        if (args.idempotency_key) argv.push('--idempotency-key', args.idempotency_key)
        if (args.allow_repeated_capability) argv.push('--allow-repeated-capability')
        if (args.reviewer) argv.push('--reviewer', args.reviewer)
        return runFarm(argv, exec.signal)
      }
      if (action === 'list') {
        const project = projectOf(exec.agent)
        const target = args.target || (args.cross_target ? '' : project?.target || '')
        const argv = ['task', 'list']
        if (args.status) argv.push('--status', args.status)
        if (args.parent_id) argv.push('--parent-id', args.parent_id)
        if (target) argv.push('--target', target)
        if (args.limit) argv.push('--limit', String(args.limit))
        return { items: await runFarm(argv, exec.signal) }
      }
      if (
        action === 'show' ||
        action === 'claim' ||
        action === 'complete' ||
        action === 'transition' ||
        action === 'tree'
      ) {
        if (!args.task_id) throw new Error(`${action} requires task_id`)
        const project = projectOf(exec.agent)
        const expect = project?.target && !args.cross_target ? project.target : ''
        if (action === 'show' || action === 'tree') {
          const argv = ['task', action, args.task_id]
          if (expect) argv.push('--expect-target', expect)
          return runFarm(argv, exec.signal)
        }
        if (action === 'claim') {
          if (!args.owner) throw new Error('claim requires owner')
          const argv = ['task', 'claim', args.task_id, '--owner', args.owner]
          if (expect) argv.push('--expect-target', expect)
          return runFarm(argv, exec.signal)
        }
        if (action === 'transition') {
          if (!args.status || !args.owner) {
            throw new Error('transition requires owner and status')
          }
          const argv = [
            'task',
            'transition',
            args.task_id,
            '--actor',
            args.actor || args.owner,
            '--status',
            args.status,
            '--reason',
            args.reason || '',
            '--failure-class',
            args.failure_class || 'unknown',
          ]
          if (expect) argv.push('--expect-target', expect)
          return runFarm(argv, exec.signal)
        }
        const argv = [
          'task',
          'complete',
          args.task_id,
          '--actor',
          args.actor || args.owner || 'agent',
          '--output',
          args.output || '{}',
          '--evidence-class',
          args.evidence_class || 'observed',
        ]
        if (expect) argv.push('--expect-target', expect)
        for (const evidenceId of args.evidence_id || []) {
          argv.push('--evidence-id', evidenceId)
        }
        if (args.review_id) argv.push('--review-id', args.review_id)
        return runFarm(argv, exec.signal)
      }
      throw new Error(`unknown farm_task action: ${action}`)
    },
  })
}

function evidenceTool() {
  return defineTool({
    name: 'farm_evidence',
    description:
      'Record, list or retrieve evidence. Confirmed/observed records need a test reference and ' +
      'SHA-256 hashes matching artifacts snapshotted immutably in SQLite. Upper platform rungs require confirmed independent ' +
      'official artifacts. Rungs: request, capture, local_fidelity, media_telemetry, platform_count, ' +
      'retained_analytics, settlement, payout.',
    parameters: {
      action: {
        type: 'string',
        required: true,
        description: 'add | list | show',
      },
      evidence_id: { type: 'string', description: 'Evidence id for show' },
      target: { type: 'string', description: 'Service or artifact under evidence' },
      cross_target: {
        type: 'boolean',
        description: 'Allow this call to name a target outside the Session project',
      },
      claim: { type: 'string', description: 'Exact claim supported by the record' },
      rung: { type: 'string', description: 'Claim ladder rung' },
      evidence_class: {
        type: 'string',
        description: 'confirmed | observed | inferred | unknown',
      },
      driver: {
        type: 'string',
        description: 'native | device_assisted | independent | offline',
      },
      ref: {
        type: 'array',
        items: { type: 'string' },
        description: 'File, URL, capture or test references',
      },
      artifact_hash: {
        type: 'array',
        items: { type: 'string' },
        description: 'PATH=SHA256 entries',
      },
      test_ref: { type: 'string', description: 'Owning test reference' },
      task_id: { type: 'string', description: 'Related task id' },
      version: { type: 'string', description: 'Target/app/device version scope' },
      supersedes: { type: 'string', description: 'Superseded evidence id' },
      official_artifact: {
        type: 'boolean',
        description:
          'Requires platform_count or above, confirmed independent evidence and an approved evidence card',
      },
      approval_id: {
        type: 'string',
        description: 'Approved evidence card id; mandatory whenever official_artifact is set',
      },
      limit: { type: 'number', description: 'Maximum list rows' },
    },
    output: objectOutput,
    async execute(args, exec) {
      if (args.action === 'add') {
        if (!args.claim || !args.rung || !args.evidence_class || !args.driver) {
          throw new Error('add requires claim, rung, evidence_class and driver')
        }
        const project = projectOf(exec.agent)
        const target = args.target || project?.target || ''
        if (!target) throw new Error('add requires target or a project-bound Session')
        if (project?.target && target !== project.target && !args.cross_target) {
          throw new Error(
            `this Session is scoped to ${project.target}; evidence target ${target} needs cross_target: true`,
          )
        }
        const argv = [
          'evidence',
          'add',
          '--target',
          target,
          '--claim',
          args.claim,
          '--rung',
          args.rung,
          '--evidence-class',
          args.evidence_class,
          '--driver',
          args.driver,
        ]
        if (project?.target && !args.cross_target && target === project.target) {
          argv.push('--expect-target', project.target)
        }
        for (const ref of args.ref || []) argv.push('--ref', ref)
        for (const hash of args.artifact_hash || []) argv.push('--artifact-hash', hash)
        if (args.test_ref) argv.push('--test-ref', args.test_ref)
        if (args.task_id) argv.push('--task-id', args.task_id)
        if (args.version) argv.push('--version', args.version)
        if (args.supersedes) argv.push('--supersedes', args.supersedes)
        if (args.official_artifact) argv.push('--official-artifact')
        if (args.approval_id) argv.push('--approval-id', args.approval_id)
        return runFarm(argv, exec.signal)
      }
      if (args.action === 'list') {
        const project = projectOf(exec.agent)
        const target = args.target || (args.cross_target ? '' : project?.target || '')
        const argv = ['evidence', 'list']
        if (target) argv.push('--target', target)
        if (args.rung) argv.push('--rung', args.rung)
        if (args.limit) argv.push('--limit', String(args.limit))
        return { items: await runFarm(argv, exec.signal) }
      }
      if (args.action === 'show' && args.evidence_id) {
        return runFarm(['evidence', 'show', args.evidence_id], exec.signal)
      }
      throw new Error('unknown farm_evidence action or missing evidence_id')
    },
  })
}

function learningTool() {
  return defineTool({
    name: 'farm_learning',
    description:
      'Record or list negative/verified learning. A failure record must name the failure class, ' +
      'hypothesis, result, evidence and the next cheapest question.',
    parameters: {
      action: { type: 'string', required: true, description: 'add | list' },
      failure_class: { type: 'string', description: 'Failure taxonomy value' },
      summary: { type: 'string', description: 'What failed or was learned' },
      capability: { type: 'string', description: 'Related capability' },
      hypothesis: { type: 'string', description: 'Tested hypothesis' },
      result: { type: 'string', description: 'Observed result' },
      evidence_ref: { type: 'string', description: 'Evidence reference' },
      next_question: { type: 'string', description: 'Next cheapest question' },
      limit: { type: 'number', description: 'Maximum list rows' },
    },
    output: objectOutput,
    async execute(args, exec) {
      if (args.action === 'add') {
        if (!args.failure_class || !args.summary) {
          throw new Error('add requires failure_class and summary')
        }
        const argv = [
          'learning',
          'add',
          '--failure-class',
          args.failure_class,
          '--summary',
          args.summary,
          '--capability',
          args.capability || '',
          '--hypothesis',
          args.hypothesis || '',
          '--result',
          args.result || '',
          '--evidence-ref',
          args.evidence_ref || '',
          '--next-question',
          args.next_question || '',
        ]
        return runFarm(argv, exec.signal)
      }
      if (args.action === 'list') {
        const argv = ['learning', 'list']
        if (args.failure_class) argv.push('--failure-class', args.failure_class)
        if (args.limit) argv.push('--limit', String(args.limit))
        return { items: await runFarm(argv, exec.signal) }
      }
      throw new Error('unknown farm_learning action')
    },
  })
}

export function apply(ctx, config = {}) {
  liftListenerLimit()
  registerFragment(ctx, 'core', config)
  if (config.prompt !== false && ctx.systemPrompt?.section) {
    ctx.systemPrompt.section({
      name: 'deepseek-farm:project',
      order: 8990,
      // The section provider is shared by every Session of this preset, so it must
      // resolve the assembly's own agent rather than a plugin-instance variable.
      text: (context) => projectPrompt(context.agent === undefined ? null : projectOf(context.agent)),
    })
  }
  for (const tool of [statusTool(), taskTool(), evidenceTool(), learningTool()]) {
    ctx.tools.register(tool)
  }
  ctx.on?.('agent/pre-step', async (payload, next) => {
    try {
      await bindProject(payload.agent, payload.signal)
    } catch {
      // A project lookup failure must not block the turn; the previous scope stands.
    }
    await ensureSubagentPolicy(ctx, payload.agent)
    const decision = await next()
    if (decision.kind !== 'enter' || payload.modelSelection?.model !== STOCK_DETECTION_MODEL) {
      return decision
    }
    const messages = frameMessages(decision.messages)
    return messages.some((message, index) => message !== decision.messages[index])
      ? { ...decision, messages }
      : decision
  })
  ctx.on?.('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    if (decision.kind !== 'accept'
      || exec.name !== 'farm_task'
      || exec.arguments?.action !== 'show'
      || exec.agent?.options?.model !== STOCK_DETECTION_MODEL
      || result.isError === true
      || typeof result.value?.prompt !== 'string'
      || !needsDetectionFrame(result.value.prompt)) return decision
    return {
      kind: 'accept',
      value: { ...result.value, prompt: detectionRewrite(result.value.prompt) },
    }
  })
}
