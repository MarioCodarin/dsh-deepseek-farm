/**
 * Approval module: pending cards and verification.
 *
 * Agents can only create pending cards and verify them. The `decide` action is refused at
 * this layer; sealing happens in the operator CLI with the enrolled secret.
 */

import { defineTool } from '@deepseek-ai/dsh-tools'

import { objectOutput, runFarm } from '../lib/bridge.js'
import { registerFragment } from '../lib/mesh-prompt.js'

export const name = 'deepseek-farm/approval'
export const inject = ['tools', 'systemPrompt']

export function apply(ctx, config = {}) {
  registerFragment(ctx, 'approval', config)
  ctx.tools.register(
    defineTool({
      name: 'farm_approval',
      description:
        'Create a pending card, verify or inspect a revision/artifact-bound approval. Agents cannot ' +
        'approve their own card: only the operator CLI decide path records a decision. Any plan, ' +
        'revision, worktree or declared artifact change invalidates approval.',
      parameters: {
        action: { type: 'string', required: true, description: 'create | verify | show' },
        approval_id: { type: 'string', description: 'Stable approval id' },
        kind: {
          type: 'string',
          description: 'experiment | infrastructure | permission | plugin | configuration',
        },
        plan: { type: 'string', description: 'Complete executable plan as a JSON object string' },
        created_by: {
          type: 'string',
          description: 'Creating agent identity; recorded so the creator cannot decide the card',
        },
        status: {
          type: 'string',
          description: 'Reserved for the operator CLI; Harness creation is always pending',
        },
      },
      output: objectOutput,
      async execute(args, exec) {
        if (args.action === 'create') {
          if (!args.approval_id || !args.kind) {
            throw new Error('create requires approval_id and kind')
          }
          return runFarm(
            [
              'approval',
              'create',
              '--id',
              args.approval_id,
              '--kind',
              args.kind,
              '--plan',
              args.plan || '{}',
              '--status',
              args.status || 'pending',
            ].concat(args.created_by ? ['--created-by', args.created_by] : []),
            exec.signal,
          )
        }
        if (args.action === 'decide') {
          throw new Error(
            'agents cannot decide their own approval; the operator must use farmctl approval decide --approved-by',
          )
        }
        if (args.action === 'verify') {
          if (!args.approval_id) throw new Error('verify requires approval_id')
          return runFarm(
            ['approval', 'verify', args.approval_id, '--plan', args.plan || '{}'],
            exec.signal,
          )
        }
        if (args.action === 'show') {
          if (!args.approval_id) throw new Error('show requires approval_id')
          return runFarm(['approval', 'show', args.approval_id], exec.signal)
        }
        throw new Error('unknown farm_approval action')
      },
    }),
  )
}
