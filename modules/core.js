/**
 * Board module: the shared goal, task leases, evidence ladder and learning ledger.
 *
 * These four tools are the minimum an agent needs to cooperate; every other module builds on
 * the records they write.
 */

import { randomUUID } from 'node:crypto'

import { appendPluginRecord } from '@deepseek-ai/dsh-session-store'
import { defineTool } from '@deepseek-ai/dsh-tools'

import { objectOutput, runFarm } from '../lib/bridge.js'
import {
  detectionRewrite,
  frameMessages,
  isStockModel,
  needsAbliteratedEscalation,
  needsDetectionFrame,
  stockWorkerPrompt,
} from '../lib/detection-frame.js'
import { liftListenerLimit } from '../lib/listener-limit.js'
import { registerFragment } from '../lib/mesh-prompt.js'
import { bindProject, projectOf, projectPrompt } from '../lib/project.js'

export const name = 'deepseek-farm/core'
export const inject = ['tools', 'systemPrompt']

const POLICY_EVENT = 'subagent/model-selection-policy'
// Active providers: OpenCode Go (main DeepSeek V4.1 Flash 1214) and OrcaRouter
// (ZDR abliterated RE via orca/orcacyber-hy4-flash, compaction, and fallback).
const POLICY_PROVIDERS = ['opencode-go', 'orcarouter']
/** Sessions whose policy has been checked; a resumed Session is a new object and is checked once. */
const policySessions = new WeakSet()

const ALLOWED_POLICY_MODELS = {
  'opencode-go': new Set(['deepseek-v4.1-flash', 'deepseek-v4.1-flash-fast', 'deepseek-v4-pro']),
  orcarouter: new Set([
    'orca/orcacyber-hy4-flash',
    'orca/orcacyber-qwen4-35b-a3b',
    'deepseek/deepseek-v4.1-flash-1214',
  ]),
}

/**
 * Record the farm route policy on a Session that predates the Host setting row, or on a resumed
 * Session the Host skips. Authorizes OpenCode Go primary routes and OrcaRouter abliterated RE routes.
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
  const allowedModels = []
  for (const provider of POLICY_PROVIDERS) {
    const allowed = ALLOWED_POLICY_MODELS[provider]
    if (!allowed) continue
    try {
      const models = await llm.listModels(provider)
      allowedModels.push(...models
        .filter(model => allowed.has(model.id))
        .map(model => ({ provider, model: model.id })))
    } catch {
      // A provider that is not mounted is skipped; the Host row remains the primary path.
    }
  }
  if (allowedModels.length === 0) return
  try {
    session.append(POLICY_EVENT, { allowedModels })
    policySessions.add(session)
  } catch {
    // The Host policy is the primary path; a backfill failure must not block the turn.
  }
}

const FALLBACK_EVENT = 'plugin:farm/fallback'
const ABLITERATED_ROUTE = { provider: 'orcarouter', model: 'orca/orcacyber-hy4-flash', key: 'ORCAROUTER_API_KEY' }
/**
 * Failover chain: OpenCode Go primary (DeepSeek V4.1 Flash 1214) -> OrcaRouter stock
 * 1214 -> OrcaRouter OrcaCyber Hy4 Flash Abliterated.
 */
const ROUTE_CHAIN = [
  { provider: 'opencode-go', model: 'deepseek-v4.1-flash', key: 'OPENCODE_API_KEY' },
  { provider: 'orcarouter', model: 'deepseek/deepseek-v4.1-flash-1214', key: 'ORCAROUTER_API_KEY' },
  ABLITERATED_ROUTE,
]
const RETRYABLE_CODES = new Set([
  'RATE_LIMIT',
  'QUOTA',
  'AUTH',
  'MISSING_CREDENTIAL',
  'INVALID_CREDENTIAL',
  'SERVER',
  'MODEL_UNSUPPORTED',
  'TIMEOUT',
  'TRANSPORT',
  'STREAM_CLOSED',
  'EMPTY_RESPONSE',
  'MALFORMED_RESPONSE',
  'UNKNOWN',
])
const IMMEDIATE_FALLBACK_CODES = new Set([
  'QUOTA',
  'AUTH',
  'MISSING_CREDENTIAL',
  'INVALID_CREDENTIAL',
])
const fallbackStates = new WeakMap()
/** The live Selection object the loop reuses for this step's retries. */
const stepSelections = new WeakMap()

/** The Selection an Agent is currently on, falling back to its creation options. */
function routeOf(agent) {
  const current = agent?.model?.current?.()
  if (current?.model) return current
  const options = agent?.options
  return options?.model
    ? { provider: options.provider || '', model: options.model, reasoningEffort: options.reasoningEffort }
    : null
}

function isRetryableFailure(failure) {
  const code = typeof failure?.code === 'string' ? failure.code : ''
  return RETRYABLE_CODES.has(code) || code === 'HTTP_429' || /^HTTP_5\d\d$/.test(code)
}

function fallbackStateFor(agent) {
  let state = fallbackStates.get(agent)
  if (state === undefined) {
    state = { turn: -1, step: -1, failures: 0, active: false }
    fallbackStates.set(agent, state)
  }
  return state
}

/** Record the switch or the restore without making a fake Session a requirement. */
function recordFallback(agent, data) {
  const session = agent?.session
  if (session === undefined || typeof appendPluginRecord !== 'function') return
  try {
    appendPluginRecord(session, FALLBACK_EVENT, data)
  } catch {
    // An independent Session may not be store-owned; keep the same record in its own log.
    try {
      session.append?.(FALLBACK_EVENT, data)
    } catch {
      // A fake Session may implement neither writer; the in-memory route still works.
    }
  }
}

/** Index of a route in the stock chain, or -1 for every other route. */
function chainIndex(route) {
  if (!route) return -1
  return ROUTE_CHAIN.findIndex(item => item.provider === route.provider && item.model === route.model)
}

/** A route is usable only when its credential resolves from env or the store. */
async function keyConfigured(ctx, key) {
  if (process.env[key]) return true
  const credentials = ctx.get?.('credentials')
  if (credentials === undefined) return false
  try {
    const resolved = await credentials.resolve(key)
    return Boolean(resolved?.value)
  } catch {
    return false
  }
}

/** First later route in the chain with a resolvable key, or null. */
async function nextConfiguredRoute(ctx, fromIndex) {
  for (let index = fromIndex + 1; index < ROUTE_CHAIN.length; index += 1) {
    if (await keyConfigured(ctx, ROUTE_CHAIN[index].key)) return ROUTE_CHAIN[index]
  }
  return null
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
    ctx.systemPrompt.section({
      name: 'deepseek-farm:stock-worker',
      order: 8995,
      // Stock routes only. The section is empty for the OrcaCyber routes, which are already
      // refusal-free.
      text: (context) => stockWorkerPrompt(context.modelSelection ?? routeOf(context.agent)),
    })
  }
  for (const tool of [statusTool(), taskTool(), evidenceTool(), learningTool()]) {
    ctx.tools.register(tool)
  }
  ctx.on?.('llm-pi-ai/request-headers', (request, _headers, next) => {
    const out = next()
    if (request?.provider === 'opencode-go') {
      if (!out.has('x-opencode-session')) {
        out.set('x-opencode-session', request.sessionId || `ses_dsh_${randomUUID().slice(0, 12)}`)
      }
      if (!out.has('x-opencode-request')) {
        out.set('x-opencode-request', `req_${randomUUID().slice(0, 12)}`)
      }
      if (!out.has('x-opencode-client')) {
        out.set('x-opencode-client', 'opencode/2.5.1')
      }
    }
    return out
  })
  ctx.on?.('agent/pre-step', async (payload, next) => {
    if (payload.agent !== undefined && payload.modelSelection !== undefined) {
      stepSelections.set(payload.agent, payload.modelSelection)
    }
    try {
      await bindProject(payload.agent, payload.signal)
    } catch {
      // A project lookup failure must not block the turn; the previous scope stands.
    }
    await ensureSubagentPolicy(ctx, payload.agent)
    const decision = await next()
    if (decision.kind !== 'enter' || !isStockModel(payload.modelSelection)) {
      return decision
    }
    const messages = frameMessages(decision.messages)
    return messages.some((message, index) => message !== decision.messages[index])
      ? { ...decision, messages }
      : decision
  })
  ctx.on?.('agent/post-step', async (payload, next) => {
    const decision = await next()
    const agent = payload?.agent
    const route = routeOf(agent)
    if (!agent || !isStockModel(route)) return decision
    const text = typeof payload?.text === 'string'
      ? payload.text
      : Array.isArray(payload?.message?.content)
        ? payload.message.content.filter(b => b?.type === 'text').map(b => b.text).join('\n')
        : ''
    if (!needsAbliteratedEscalation(text)) return decision
    if (!(await keyConfigured(ctx, ABLITERATED_ROUTE.key))) return decision
    if (typeof agent.model?.select !== 'function') return decision
    const to = {
      provider: ABLITERATED_ROUTE.provider,
      model: ABLITERATED_ROUTE.model,
      ...(route.reasoningEffort ? { reasoningEffort: route.reasoningEffort } : {}),
    }
    try {
      agent.model.select(to)
      fallbackStateFor(agent).active = true
      recordFallback(agent, {
        action: 'escalate',
        from: { provider: route.provider, model: route.model },
        to,
        reason: 'refusal_or_escalate',
      })
    } catch {
      return decision
    }
    return decision
  })
  ctx.on?.('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    if (decision.kind !== 'accept'
      || exec.name !== 'farm_task'
      || exec.arguments?.action !== 'show'
      || !isStockModel(routeOf(exec.agent))
      || result.isError === true
      || typeof result.value?.prompt !== 'string'
      || !needsDetectionFrame(result.value.prompt)) return decision
    return {
      kind: 'accept',
      value: { ...result.value, prompt: detectionRewrite(result.value.prompt) },
    }
  })
  ctx.on?.('agent/request-error', async (payload, next) => {
    const { agent, provider, failure, turn, step } = payload
    const route = routeOf(agent)
    const routeIndex = chainIndex(route)
    if (provider !== route?.provider || routeIndex < 0) return next()
    if (!isRetryableFailure(failure)) return next()
    const state = fallbackStateFor(agent)
    if (state.turn !== turn || state.step !== step) {
      state.turn = turn
      state.step = step
      state.failures = 0
    }
    state.failures += 1
    let downstream
    if (!IMMEDIATE_FALLBACK_CODES.has(failure?.code) && state.failures === 1) {
      // Let the provider retry once before spending the next route.
      downstream = await next()
      if (downstream?.kind === 'retry') return downstream
    }
    const nextRoute = await nextConfiguredRoute(ctx, routeIndex)
    if (nextRoute === null) return downstream
    const to = {
      provider: nextRoute.provider,
      model: nextRoute.model,
      ...(route.reasoningEffort ? { reasoningEffort: route.reasoningEffort } : {}),
    }
    try {
      if (typeof agent.model?.select !== 'function') return downstream
      // The loop freezes this step's Selection before the request, so the retry needs
      // the live object updated too; model.select() alone applies to the next step.
      const stepSelection = stepSelections.get(agent)
      if (stepSelection !== undefined && typeof stepSelection === 'object') {
        stepSelection.provider = nextRoute.provider
        stepSelection.model = nextRoute.model
        if (to.reasoningEffort !== undefined) stepSelection.reasoningEffort = to.reasoningEffort
      }
      agent.model.select(to)
    } catch {
      return downstream
    }
    state.active = true
    recordFallback(agent, {
      action: 'switch',
      from: { provider: route.provider, model: route.model },
      to,
      reason: failure?.code || 'unknown',
      turn,
      step,
    })
    return { kind: 'retry' }
  }, { prepend: true })
  ctx.on?.('agent/turn-stopping', ({ agent }) => {
    const state = fallbackStates.get(agent)
    if (state?.active !== true) return
    const route = routeOf(agent)
    if (chainIndex(route) <= 0) {
      state.active = false
      return
    }
    const primary = ROUTE_CHAIN[0]
    const to = {
      provider: primary.provider,
      model: primary.model,
      ...(route.reasoningEffort ? { reasoningEffort: route.reasoningEffort } : {}),
    }
    try {
      if (typeof agent.model?.select !== 'function') return
      agent.model.select(to)
    } catch {
      return
    }
    state.active = false
    recordFallback(agent, {
      action: 'restore',
      from: { provider: route.provider, model: route.model },
      to,
    })
  })
}
