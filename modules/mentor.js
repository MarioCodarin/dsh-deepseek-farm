/**
 * Mentor module: Italian explanations, structured handoffs and the personal glossary.
 *
 * Explanations are not evidence; the module exists so an operator without RE vocabulary can
 * follow and steer the work.
 */

import { defineTool } from '@deepseek-ai/dsh-tools'

import { objectOutput, runFarm } from '../lib/bridge.js'
import { registerFragment } from '../lib/mesh-prompt.js'

export const name = 'deepseek-farm/mentor'
export const inject = ['tools', 'systemPrompt']

export function apply(ctx, config = {}) {
  registerFragment(ctx, 'mentor', config)
  ctx.tools.register(
    defineTool({
      name: 'farm_mentor',
      description:
        'Produce an accessible Italian RE explanation or structured handoff and maintain the ' +
        'personal glossary. Explanations are not evidence.',
      parameters: {
        action: {
          type: 'string',
          required: true,
          description: 'explain | handoff | glossary_add | glossary_list',
        },
        topic: {
          type: 'string',
          description:
            'apk, jadx, smali, frida, mitmproxy, token, tls, attestation, capture, claim, device, playback, quality, plugin',
        },
        details: { type: 'string', description: 'Current artifact-specific details' },
        attempted: { type: 'string', description: 'Handoff: what was attempted' },
        learned: { type: 'string', description: 'Handoff: what was learned' },
        unknown: { type: 'string', description: 'Handoff: what remains unknown' },
        decision: { type: 'string', description: 'Handoff: user decision required' },
        term: { type: 'string', description: 'Glossary term' },
        explanation: { type: 'string', description: 'Glossary explanation' },
        example: { type: 'string', description: 'Concrete example' },
        ref: { type: 'array', items: { type: 'string' }, description: 'Glossary references' },
        limit: { type: 'number', description: 'Maximum glossary rows' },
      },
      output: objectOutput,
      async execute(args, exec) {
        if (args.action === 'explain') {
          if (!args.topic) throw new Error('explain requires topic')
          return runFarm(
            ['mentor', 'explain', '--topic', args.topic, '--details', args.details || ''],
            exec.signal,
          )
        }
        if (args.action === 'handoff') {
          if (!args.attempted || !args.learned || !args.unknown) {
            throw new Error('handoff requires attempted, learned and unknown')
          }
          return runFarm(
            [
              'mentor',
              'handoff',
              '--attempted',
              args.attempted,
              '--learned',
              args.learned,
              '--unknown',
              args.unknown,
              '--decision',
              args.decision || '',
            ],
            exec.signal,
          )
        }
        if (args.action === 'glossary_add') {
          if (!args.term || !args.explanation) {
            throw new Error('glossary_add requires term and explanation')
          }
          const argv = [
            'mentor',
            'glossary-add',
            '--term',
            args.term,
            '--explanation',
            args.explanation,
            '--example',
            args.example || '',
          ]
          for (const ref of args.ref || []) argv.push('--ref', ref)
          return runFarm(argv, exec.signal)
        }
        if (args.action === 'glossary_list') {
          const argv = ['mentor', 'glossary-list']
          if (args.limit) argv.push('--limit', String(args.limit))
          return { items: await runFarm(argv, exec.signal) }
        }
        throw new Error('unknown farm_mentor action')
      },
    }),
  )
}
