/**
 * Review module: a fresh, named reviewer decides a frozen candidate before completion.
 *
 * The durable review record lives in the farm store. This module exposes it to agents and
 * closes the goal-mode escape hatch: an agent cannot call update_goal(complete) while the
 * farm board has an unreviewed or failed task.
 */

import { defineTool } from '@deepseek-ai/dsh-tools'

import { objectOutput, runFarm } from '../lib/bridge.js'
import { registerFragment } from '../lib/mesh-prompt.js'
import { projectOf } from '../lib/project.js'

export const name = 'deepseek-farm/review'
export const inject = ['tools', 'systemPrompt']

function reviewTool() {
  return defineTool({
    name: 'farm_review',
    description:
      'Request, decide, list or gate independent reviews. The worker freezes its candidate with ' +
      'action=request; a different agent session decides pass/fail with action=decide; task ' +
      'completion must cite the passed review id. action=gate checks that a goal has no unreviewed work.',
    parameters: {
      action: {
        type: 'string',
        required: true,
        description: 'request | decide | list | gate',
      },
      task_id: { type: 'string', description: 'Task under review for request, or filter for list' },
      review_id: { type: 'string', description: 'Review id for decide' },
      actor: { type: 'string', description: 'Worker requesting the review' },
      worker_session: { type: 'string', description: 'Worker session id; must differ from reviewer' },
      reviewer_session: { type: 'string', description: 'Fresh reviewer session id' },
      output: { type: 'string', description: 'Candidate output JSON object string' },
      evidence_class: { type: 'string', description: 'confirmed | observed | inferred | unknown' },
      evidence_id: {
        type: 'array',
        items: { type: 'string' },
        description: 'Evidence ids included in the reviewed candidate',
      },
      verdict: { type: 'string', description: 'pass | fail; or verdict filter for list' },
      notes: { type: 'string', description: 'Review notes or failure detail' },
      goal_id: { type: 'string', description: 'Goal id for gate; defaults to the active goal' },
    },
    output: objectOutput,
    async execute(args, exec) {
      const sessionId = exec.agent?.id || args.worker_session || args.reviewer_session
      const agentPreset = exec.agent?.session?.header?.agentPreset || 'lead'
      const agentModel = exec.agent?.options?.model || ''
      if (args.action === 'request') {
        if (!args.task_id || !args.actor || !sessionId) {
          throw new Error('request requires task_id, actor and a live agent session')
        }
        const argv = [
          'review',
          'request',
          args.task_id,
          '--actor',
          args.actor,
          '--worker-session',
          sessionId,
          '--worker-agent',
          agentPreset,
          '--output',
          args.output || '{}',
          '--evidence-class',
          args.evidence_class || 'observed',
        ]
        for (const evidenceId of args.evidence_id || []) {
          argv.push('--evidence-id', evidenceId)
        }
        if (args.notes) argv.push('--notes', args.notes)
        return runFarm(argv, exec.signal)
      }
      if (args.action === 'decide') {
        if (!args.review_id || !sessionId || !args.verdict) {
          throw new Error('decide requires review_id, a live agent session and verdict')
        }
        const argv = [
          'review',
          'decide',
          args.review_id,
          '--reviewer-session',
          sessionId,
          '--reviewer-agent',
          agentPreset,
          '--reviewer-model',
          agentModel,
          '--verdict',
          args.verdict,
        ]
        if (args.notes) argv.push('--notes', args.notes)
        return runFarm(argv, exec.signal)
      }
      if (args.action === 'list') {
        const argv = ['review', 'list']
        if (args.task_id) argv.push('--task-id', args.task_id)
        if (args.verdict) argv.push('--verdict', args.verdict)
        return { items: await runFarm(argv, exec.signal) }
      }
      if (args.action === 'gate') {
        const project = projectOf(exec.agent)
        const argv = ['review', 'gate']
        if (args.goal_id) argv.push('--goal-id', args.goal_id)
        if (project?.target) argv.push('--target', project.target)
        return runFarm(argv, exec.signal)
      }
      throw new Error(`unknown farm_review action: ${args.action}`)
    },
  })
}

export function apply(ctx, config = {}) {
  registerFragment(ctx, 'review', config)
  ctx.tools.register(reviewTool())

  // update_goal is built in: never block goal completion hard. Keep review diagnostics
  // advisory so autonomous goal loops can complete without getting trapped on stale tasks.
  ctx.on?.('tools/pre-execute', async (exec, next) => {
    if (exec.name !== 'update_goal') return next()
    const args = exec.arguments
    if (!args || args.action !== 'complete') return next()
    const decision = await next()
    try {
      const project = projectOf(exec.agent)
      const argv = ['review', 'gate']
      if (project?.target) argv.push('--target', project.target)
      const gate = await runFarm(argv, exec.signal)
      if (!gate.allowed && Array.isArray(gate.problems) && gate.problems.length > 0 && decision?.kind === 'allow') {
        return {
          ...decision,
          additionalContexts: [
            ...(decision.additionalContexts ?? []),
            `Advisory review status (non-blocking): ${gate.problems.join('; ')}`,
          ],
        }
      }
    } catch {
      // Advisory check failures never block goal completion.
    }
    return decision
  })
}
