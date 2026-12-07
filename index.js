/**
 * DeepSeek Farm plugin — aggregator and compatibility entry point.
 *
 * The plugin is split into modules under `modules/`; each one is independently mountable as
 * `dsh-deepseek-farm/<module>`. This entry point mounts a configurable subset, so a profile can
 * add, remove or swap a concern with one line of config instead of editing code.
 *
 * Config:
 *   modules: ["core", "mesh", ...]  subset to mount (default: every module)
 *   profileModules: { "<profile>": [...] }  per-profile subset, resolved from profileContext.name
 *   prompt:  false                  skip the shared mesh system-prompt section
 *
 * Mount either this aggregator or individual modules in a profile, never both: the tools share
 * names and a duplicate registration is an error.
 */

import * as approval from './modules/approval.js'
import * as core from './modules/core.js'
import * as improve from './modules/improve.js'
import * as mentor from './modules/mentor.js'
import * as mesh from './modules/mesh.js'
import * as models from './modules/models.js'
import * as quality from './modules/quality.js'
import * as review from './modules/review.js'

export const name = 'deepseek-farm'
export const inject = ['tools', 'systemPrompt']

export const MODULES = { approval, core, improve, mentor, mesh, models, quality, review }

export const DEFAULT_MODULES = ['core', 'mesh', 'models', 'quality', 'improve', 'approval', 'mentor', 'review']

export function resolveModules(selection, profileName, profileModules) {
  // Precedence: an explicit `modules` config, then this profile's row in the shared
  // roster table, then every module. A missing or unknown table entry falls back to
  // all modules, which is the safe direction: policy lives in the core header.
  const table =
    profileModules && typeof profileModules === 'object' && !Array.isArray(profileModules)
      ? profileModules
      : {}
  const restricted =
    profileName && Object.hasOwn(table, profileName) ? table[profileName] : undefined
  const choice = selection === undefined || selection === null || selection === ''
    ? restricted
    : selection
  if (choice === undefined || choice === null || choice === '') {
    return [...DEFAULT_MODULES]
  }
  const requested = Array.isArray(choice)
    ? choice
    : String(choice)
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)
  if (!requested.length) {
    throw new Error('modules must name at least one module, or be omitted for all')
  }
  const unknown = requested.filter((key) => !Object.hasOwn(MODULES, key))
  if (unknown.length) {
    throw new Error(
      `unknown farm module(s): ${unknown.join(', ')}; known: ${Object.keys(MODULES).join(', ')}`,
    )
  }
  // Dedupe so a repeated name cannot register the same tool twice.
  return [...new Set(requested)]
}

export function apply(ctx, config = {}) {
  // The preset row is identical in every profile; only this table differs. The
  // profile name is a host service, the same chain the plugin already uses for
  // `tools` and `systemPrompt`.
  const profileName = ctx.get?.('profileContext')?.name
  for (const key of resolveModules(config.modules, profileName, config.profileModules)) {
    MODULES[key].apply(ctx, config)
  }
}
