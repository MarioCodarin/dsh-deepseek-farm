/**
 * Quality module: deterministic local gates, plugin intake and the guardian scan.
 *
 * The guardian only fingerprints and opens improvement candidates; it never edits or
 * promotes, so it is safe to mount in every profile.
 */

import { defineTool } from '@deepseek-ai/dsh-tools'

import { objectOutput, projectRoot, runFarm } from '../lib/bridge.js'
import { registerFragment } from '../lib/mesh-prompt.js'

export const name = 'deepseek-farm/quality'
export const inject = ['tools', 'systemPrompt']

function qualityTool() {
  return defineTool({
    name: 'farm_quality',
    description:
      'Run deterministic local quality gates (Ruff/pytest, npm scripts, Maven, secret scan). ' +
      'Skipped checks are not passes. The report names every command and log file.',
    parameters: {
      path: { type: 'string', description: 'Repository path; defaults to the farm project' },
      preset: {
        type: 'string',
        description: 'auto | all | python | node | java',
      },
      timeout: { type: 'number', description: 'Per-command technical timeout in seconds' },
    },
    output: objectOutput,
    async execute(args, exec) {
      const argv = ['quality', 'run', args.path || projectRoot]
      if (args.preset) argv.push('--preset', args.preset)
      if (args.timeout) argv.push('--timeout', String(args.timeout))
      return runFarm(argv, exec.signal)
    },
  })
}

function pluginAuditTool() {
  return defineTool({
    name: 'farm_plugin_audit',
    description:
      'Static pre-install audit of a Harness plugin: manifest, bundle patch, lifecycle scripts, ' +
      'license, tests, file hashes and risky source patterns. Static success is not runtime approval.',
    parameters: {
      path: { type: 'string', required: true, description: 'Absolute plugin checkout path' },
      source: { type: 'string', description: 'Pinned source URI' },
      commit: { type: 'string', description: 'Full commit SHA' },
      register: { type: 'boolean', description: 'Register the audit in the plugin ledger' },
    },
    output: objectOutput,
    async execute(args, exec) {
      const argv = ['plugin', 'audit', args.path, '--source', args.source || 'local']
      if (args.commit) argv.push('--commit', args.commit)
      if (args.register) argv.push('--register')
      return runFarm(argv, exec.signal)
    },
  })
}

function guardianTool() {
  return defineTool({
    name: 'farm_guardian_scan',
    description:
      'Re-audit every local and vendored plugin, fingerprint its source, update the plugin ledger ' +
      'and create missing improvement candidates. It does not install, edit or promote anything.',
    parameters: {},
    output: objectOutput,
    async execute(_args, exec) {
      return runFarm(['guardian', 'scan'], exec.signal)
    },
  })
}

export function apply(ctx, config = {}) {
  registerFragment(ctx, 'quality', config)
  for (const tool of [qualityTool(), pluginAuditTool(), guardianTool()]) {
    ctx.tools.register(tool)
  }
}
