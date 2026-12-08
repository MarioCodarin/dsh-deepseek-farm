/**
 * Mesh module: the specialist roster, capability routing and the shared mesh prompt.
 *
 * Removing this module leaves a plain board; mounting it turns the profile into the
 * peer-delegating mesh described in `agents/agents.yaml`.
 */

import { defineTool } from '@deepseek-ai/dsh-tools'

import { objectOutput, runFarm } from '../lib/bridge.js'
import { registerFragment } from '../lib/mesh-prompt.js'
import { needsDescriptionRepair, withDescription } from '../lib/subagent-repair.js'

export const name = 'deepseek-farm/mesh'
export const inject = ['tools', 'systemPrompt']

function agentsTool() {
  return defineTool({
    name: 'farm_agents',
    description:
      'List the autonomous specialist roster with each role capability, preferred Refuseless model ' +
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
      const argv = ['route', '--goal', args.goal]
      if (args.target) argv.push('--target', args.target)
      if (args.check) argv.push('--check')
      return runFarm(argv, exec.signal)
    },
  })
}

export function apply(ctx, config = {}) {
  registerFragment(ctx, 'mesh', config)
  for (const tool of [agentsTool(), routeTool()]) {
    ctx.tools.register(tool)
  }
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
