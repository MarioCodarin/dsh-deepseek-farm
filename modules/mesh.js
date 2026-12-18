/**
 * Mesh module: the specialist roster, capability routing and the shared mesh prompt.
 *
 * Removing this module leaves a plain board; mounting it turns the profile into the
 * peer-delegating mesh described in `agents/agents.yaml`.
 */

import { defineTool } from '@deepseek-ai/dsh-tools'

import { objectOutput, runFarm } from '../lib/bridge.js'
import { registerFragment } from '../lib/mesh-prompt.js'
import { childProject, consumeCrossTargetCall, markCrossTargetCall, projectOf } from '../lib/project.js'
import { needsDescriptionRepair, withDescription } from '../lib/subagent-repair.js'

export const name = 'deepseek-farm/mesh'
export const inject = ['tools', 'systemPrompt']

const ALLOWED_MODELS_BY_PROVIDER = {
  'opencode-go': new Set(['deepseek-v4.1-flash', 'deepseek-v4.1-flash-fast', 'deepseek-v4-pro']),
  orcarouter: new Set([
    'orca/orcacyber-hy4-flash',
    'orca/orcacyber-qwen4-35b-a3b',
    'deepseek/deepseek-v4.1-flash-1214',
  ]),
}
const ALLOWED_SUBAGENT_MODEL_IDS = new Set([
  ...ALLOWED_MODELS_BY_PROVIDER['opencode-go'],
  ...ALLOWED_MODELS_BY_PROVIDER.orcarouter,
])

function isAllowedSubagentRoute(provider, model) {
  if (!model) return true
  if (model.includes('/') && !provider && ALLOWED_MODELS_BY_PROVIDER['opencode-go'].has(model)) {
    return true
  }
  if (provider && ALLOWED_MODELS_BY_PROVIDER[provider]) {
    return ALLOWED_MODELS_BY_PROVIDER[provider].has(model)
  }
  return ALLOWED_SUBAGENT_MODEL_IDS.has(model)
}

function agentsTool() {
  return defineTool({
    name: 'farm_agents',
    description:
      'List the autonomous specialist roster with each role capability, preferred OrcaRouter model ' +
      'and delegation description. Use it before choosing agent_preset/provider/model for a subagent.',
    parameters: {
      detail: {
        type: 'boolean',
        description: 'Include the full role prompt for every agent (large; off by default)',
      },
    },
    output: objectOutput,
    async execute(args, exec) {
      const argv = ['agents', 'list']
      if (args.detail) argv.push('--detail')
      return { items: await runFarm(argv, exec.signal) }
    },
  })
}

function routeTool() {
  return defineTool({
    name: 'farm_route',
    description:
      'Select the first unsatisfied capability for a goal from the imported target knowledge packs. ' +
      'Returns the owning agent, review agent, driver, claim ceiling and exact next action.',
    parameters: {
      target: { type: 'string', description: 'spotify | ytm | dailymotion; inferred when omitted' },
      goal: { type: 'string', required: true, description: 'Operator goal in their own words' },
      check: {
        type: 'boolean',
        description: 'Run the pack readiness command, when one exists',
      },
    },
    output: objectOutput,
    async execute(args, exec) {
      if (!args.goal) throw new Error('route requires goal')
      const project = projectOf(exec.agent)
      const cwd = exec.agent?.session?.header?.cwd
      const argv = ['route', '--goal', args.goal, '--live']
      if (cwd) argv.push('--cwd', cwd)
      if (args.target || project?.target) argv.push('--target', args.target || project.target)
      if (args.check) argv.push('--check')
      return runFarm(argv, exec.signal)
    },
  })
}

function splitModel(route) {
  const slash = route.indexOf('/')
  if (slash <= 0 || slash === route.length - 1) {
    throw new Error(`agent model is not provider/model: ${route}`)
  }
  return [route.slice(0, slash), route.slice(slash + 1)]
}

function delegateTool(ctx) {
  return defineTool({
    name: 'farm_delegate',
    description:
      'Create a farm task and spawn the specialist preset the router names for its capability. ' +
      'The child inherits the Session project and repository. Use this instead of calling subagent ' +
      'by hand so the preset, model, task and cwd stay on the active target.',
    parameters: {
      prompt: { type: 'string', required: true, description: 'Self-contained task instruction' },
      description: { type: 'string', description: 'Short 3-5 word task label; derived when omitted' },
      goal: { type: 'string', description: 'Operator goal, when the capability is not named' },
      capability: { type: 'string', description: 'Target capability id, when already known' },
      target: { type: 'string', description: 'Target override; defaults to the Session project' },
      cross_target: {
        type: 'boolean',
        description: 'Allow delegation outside the Session project',
      },
      idempotency_key: { type: 'string', description: 'Stable key for the same logical task' },
      parent_id: { type: 'string', description: 'Parent task id for a subtask' },
      reviewer: { type: 'string', description: 'Reviewer agent; defaults to evidence-auditor' },
      model: {
        type: 'string',
        description:
          'Optional route override (e.g. orcarouter/orca/orcacyber-hy4-flash or opencode-go/deepseek-v4.1-flash)',
      },
    },
    output: objectOutput,
    async execute(args, exec) {
      if (!args.prompt) {
        throw new Error('farm_delegate requires prompt')
      }
      const project = projectOf(exec.agent)
      const target = args.target || project?.target || ''
      if (!target) throw new Error('farm_delegate requires a target or a project-bound Session')
      if (project?.target && target !== project.target && !args.cross_target) {
        throw new Error(
          `this Session is scoped to ${project.target}; delegation to ${target} needs cross_target: true`,
        )
      }
      let routed
      if (args.capability) {
        routed = await runFarm(
          ['agents', 'recommend', '--target', target, '--capability', args.capability],
          exec.signal,
        )
      } else {
        if (!args.goal) throw new Error('farm_delegate requires goal or capability')
        routed = await runFarm(
          ['route', '--goal', args.goal, '--target', target, '--live'],
          exec.signal,
        )
      }
      const capability = routed.capability?.id || args.capability
      if (!capability) throw new Error('the router returned no capability')
      const agent = routed.agent
      const description = args.description || `${target} ${capability}`
      const roster = await runFarm(['agents', 'list'], exec.signal)
      const role = roster.find(item => item.id === agent)
      if (role === undefined) throw new Error(`the router named an unknown agent: ${agent}`)
      const chosenRoute = args.model || routed.recommended_model || role.model
      const [provider, model] = chosenRoute.includes('/')
        ? splitModel(chosenRoute)
        : splitModel(role.model)
      if (!isAllowedSubagentRoute(provider, model)) {
        throw new Error(`requested delegation model is not in the farm allowlist: ${provider}/${model}`)
      }
      const argv = [
        'task',
        'create',
        '--requester',
        'lead',
        '--capability',
        capability,
        '--prompt',
        args.prompt,
        '--target',
        target,
      ]
      if (project?.target && !args.cross_target) argv.push('--expect-target', project.target)
      if (args.idempotency_key) argv.push('--idempotency-key', args.idempotency_key)
      if (args.parent_id) argv.push('--parent-id', args.parent_id)
      if (args.reviewer) argv.push('--reviewer', args.reviewer)
      const task = await runFarm(argv, exec.signal)
      const repo = routed.repo || project?.repo || ''
      const prompt = [
        `Project scope: ${target}${repo ? ` — ${repo}` : ''}.`,
        `Task ${task.id} is assigned to you. Claim it with farm_task action=claim owner=${agent} before acting.`,
        '',
        args.prompt,
      ].join('\n')
      const delegateCallId = `${exec.callId}:delegate`
      if (args.cross_target) markCrossTargetCall(delegateCallId)
      try {
        const delegated = await ctx.tools.execute({
          calls: [{
            type: 'tool-call',
            id: delegateCallId,
            name: 'subagent',
            arguments: JSON.stringify({
              description,
              prompt,
              agent_preset: agent,
              provider,
              model,
              ...(repo ? { cwd: repo } : {}),
            }),
          }],
          signal: exec.signal,
          ...(exec.agent === undefined ? {} : { agent: exec.agent }),
          ...(exec.toolSet === undefined ? {} : { toolSet: exec.toolSet }),
        })
        return {
          target,
          repo,
          task_id: task.id,
          agent,
          provider,
          model,
          delegate: delegated.results?.[0]?.result ?? null,
        }
      } catch (error) {
        try {
          await runFarm(
            [
              'task',
              'transition',
              task.id,
              '--actor',
              agent,
              '--status',
              'blocked',
              '--reason',
              String(error.message || error),
            ],
            exec.signal,
          )
        } catch {
          // The original spawn failure is the actionable error.
        }
        throw error
      } finally {
        consumeCrossTargetCall(delegateCallId)
      }
    },
  })
}

export function apply(ctx, config = {}) {
  registerFragment(ctx, 'mesh', config)
  for (const tool of [agentsTool(), routeTool(), delegateTool(ctx)]) {
    ctx.tools.register(tool)
  }
  ctx.on?.('tools/pre-execute', async (exec, next) => {
    if (exec.name !== 'subagent') return next()
    const requestedModel = exec.arguments?.model
    const requestedProvider = exec.arguments?.provider
    if (requestedModel && !isAllowedSubagentRoute(requestedProvider, requestedModel)) {
      return {
        kind: 'deny',
        reason:
          `Farm subagents must use an authorized OpenCode Go (deepseek-v4.1-flash) or OrcaRouter ` +
          `abliterated RE route (orca/orcacyber-hy4-flash); ${requestedModel} is not allowed.`,
      }
    }
    if (consumeCrossTargetCall(exec.callId)) return next()
    const project = projectOf(exec.agent)
    if (!project?.target) return next()
    const child = await childProject(exec.agent, exec.arguments?.cwd, exec.signal)
    if (child?.target && child.target !== project.target) {
      return {
        kind: 'deny',
        reason:
          `This Session is scoped to ${project.target}; the child cwd belongs to ${child.target}. ` +
          `Use farm_delegate, or work in a ${project.target} checkout.`,
      }
    }
    return next()
  })
  ctx.on?.('tools/execute', async (exec, next) => {
    const result = await next()
    if (exec.signal.aborted || !needsDescriptionRepair(exec, result)) return result
    // The Host validates before the body, so the first attempt has not started a child. The retry
    // re-enters pre-execute/guards once; PTC root calls cannot be dispatched without a parent, so
    // an UNKNOWN_TOOL retry falls back to the original schema error instead of masking it.
    try {
      const repaired = await ctx.tools.execute({
        calls: [{
          type: 'tool-call',
          id: `${exec.callId}:repair`,
          name: 'subagent',
          arguments: JSON.stringify(withDescription(exec.arguments)),
        }],
        signal: exec.signal,
        ...(exec.agent === undefined ? {} : { agent: exec.agent }),
        ...(exec.toolSet === undefined ? {} : { toolSet: exec.toolSet }),
      })
      const outcome = repaired.results[0]?.result
      if (outcome === undefined) return result
      if (exec.parent !== undefined && outcome.isError && outcome.error?.info?.code === 'UNKNOWN_TOOL') {
        return result
      }
      const additionalContexts = [
        ...(result.additionalContexts ?? []),
        ...(outcome.additionalContexts ?? []),
        ...repaired.additionalContexts,
      ]
      return additionalContexts.length > 0 ? { ...outcome, additionalContexts } : outcome
    } catch {
      // The original schema error is more actionable than a retry failure; keep it and its contexts.
      return result
    }
  })
}
