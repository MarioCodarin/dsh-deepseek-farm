/**
 * Improvement module: the guarded self-improvement ledger.
 *
 * Verification and promotion are gated in the store by an operator-sealed promotion card,
 * so mounting this module never lets an agent promote on its own.
 */

import { defineTool } from '@deepseek-ai/dsh-tools'

import { objectOutput, runFarm } from '../lib/bridge.js'
import { registerFragment } from '../lib/mesh-prompt.js'

export const name = 'deepseek-farm/improve'
export const inject = ['tools', 'systemPrompt']

export function apply(ctx, config = {}) {
  registerFragment(ctx, 'improve', config)
  ctx.tools.register(
    defineTool({
      name: 'farm_improve',
      description:
        'Manage the guarded self-improvement ledger. Propose a candidate against a measured baseline, ' +
        'then record testing, verification, promotion, rejection or rollback. Verified/promoted entries ' +
        'require evaluation evidence.',
      parameters: {
        action: { type: 'string', required: true, description: 'create | update | list' },
        improvement_id: { type: 'string', description: 'Improvement id for update' },
        target_type: {
          type: 'string',
          description: 'plugin | prompt | tool | test | workflow | farm',
        },
        target_ref: { type: 'string', description: 'Owning file/plugin/prompt reference' },
        trigger: { type: 'string', description: 'Observed failure or opportunity' },
        hypothesis: { type: 'string', description: 'Expected improvement' },
        baseline_ref: { type: 'string', description: 'Pinned baseline revision/hash' },
        candidate_ref: { type: 'string', description: 'Pinned candidate revision/hash' },
        status: {
          type: 'string',
          description: 'proposed | testing | verified | rejected | promoted | rolled_back',
        },
        evaluation: { type: 'string', description: 'Evaluation JSON string' },
        decision: { type: 'string', description: 'Decision and rollback reference' },
        approval_id: {
          type: 'string',
          description: 'Approved promotion card id; mandatory to verify or promote',
        },
      },
      output: objectOutput,
      async execute(args, exec) {
        if (args.action === 'create') {
          if (
            !args.target_type ||
            !args.target_ref ||
            !args.trigger ||
            !args.hypothesis ||
            !args.baseline_ref
          ) {
            throw new Error(
              'create requires target_type, target_ref, trigger, hypothesis and baseline_ref',
            )
          }
          const argv = [
            'improve',
            'create',
            '--target-type',
            args.target_type,
            '--target-ref',
            args.target_ref,
            '--trigger',
            args.trigger,
            '--hypothesis',
            args.hypothesis,
            '--baseline-ref',
            args.baseline_ref,
            '--candidate-ref',
            args.candidate_ref || '',
          ]
          if (args.status) argv.push('--status', args.status)
          return runFarm(argv, exec.signal)
        }
        if (args.action === 'update') {
          if (!args.improvement_id) throw new Error('update requires improvement_id')
          const argv = ['improve', 'update', args.improvement_id]
          if (args.status) argv.push('--status', args.status)
          if (args.candidate_ref !== undefined) argv.push('--candidate-ref', args.candidate_ref)
          if (args.evaluation) argv.push('--evaluation', args.evaluation)
          if (args.decision !== undefined) argv.push('--decision', args.decision)
          if (args.approval_id) argv.push('--approval-id', args.approval_id)
          return runFarm(argv, exec.signal)
        }
        if (args.action === 'list') {
          const argv = ['improve', 'list']
          if (args.status) argv.push('--status', args.status)
          return { items: await runFarm(argv, exec.signal) }
        }
        throw new Error('unknown farm_improve action')
      },
    }),
  )
}
