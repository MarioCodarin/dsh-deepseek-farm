/**
 * Model module: the OrcaRouter catalog (stock primary + ZDR OrcaCyber routes).
 *
 * OrcaRouter is the sole provider (operator directive 2026-12-10); the NeuralWatt and Refuseless
 * fallbacks are gone. Prices, speeds, quantization and availability are operator-supplied catalog
 * facts. They are exposed for planning only; DSH does not meter custom-model spend.
 */

import { defineTool } from '@deepseek-ai/dsh-tools'

import { objectOutput, runFarm } from '../lib/bridge.js'
import { registerFragment } from '../lib/mesh-prompt.js'

export const name = 'deepseek-farm/models'
export const inject = ['tools', 'systemPrompt']

export function apply(ctx, config = {}) {
  registerFragment(ctx, 'models', config)
  ctx.tools.register(
    defineTool({
      name: 'farm_models',
      description:
        'List the OrcaRouter catalog (stock primary and the ZDR OrcaCyber routes) with USD per-1M-token ' +
        'input/output/cached-input prices, context, input modalities, advertised average output ' +
        'speed, max output, quantization, discounts and availability. These are catalog facts, not ' +
        'measured DSH performance or spend.',
      parameters: {},
      output: objectOutput,
      async execute(_args, exec) {
        return { items: await runFarm(['models'], exec.signal) }
      },
    }),
  )
}
