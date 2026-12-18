import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { DEFAULT_MODULES, MODULES, apply, resolveModules } from '../index.js'
import { renderPrompt } from '../lib/mesh-prompt.js'
import * as approval from '../modules/approval.js'
import * as core from '../modules/core.js'
import * as improve from '../modules/improve.js'
import * as mentor from '../modules/mentor.js'
import * as mesh from '../modules/mesh.js'
import * as models from '../modules/models.js'
import * as quality from '../modules/quality.js'
import * as review from '../modules/review.js'

const packageDir = dirname(fileURLToPath(import.meta.url))
const moduleNames = { approval, core, improve, mentor, mesh, models, quality, review }

function composition() {
  const tools = new Map()
  const sections = []
  const ctx = {
    systemPrompt: {
      section(entry) {
        sections.push(entry)
        return () => {}
      },
    },
    tools: {
      register(tool) {
        assert.equal(tools.has(tool.name), false, `duplicate tool ${tool.name}`)
        tools.set(tool.name, tool)
      },
    },
  }
  return { ctx, tools, sections }
}

test('every module declares a name, injects tools and registers its own surface', () => {
  const expected = {
    approval: ['farm_approval'],
    core: ['farm_status', 'farm_task', 'farm_evidence', 'farm_learning'],
    improve: ['farm_improve'],
    mentor: ['farm_mentor'],
    mesh: ['farm_agents', 'farm_delegate', 'farm_route'],
    models: ['farm_models'],
    quality: ['farm_quality', 'farm_plugin_audit', 'farm_guardian_scan'],
    review: ['farm_review'],
  }
  for (const [key, tools] of Object.entries(expected)) {
    const mod = moduleNames[key]
    assert.ok(mod.name, `${key} has no name`)
    assert.ok(mod.inject.includes('tools'), `${key} does not inject tools`)
    const { ctx, tools: registered } = composition()
    mod.apply(ctx, {})
    assert.deepEqual([...registered.keys()].sort(), [...tools].sort(), key)
  }
})

test('each mounted module contributes its prompt sections', () => {
  // Core owns three: the mesh policy, the dynamic project scope and the stock-worker frame.
  const expected = { core: 3 }
  for (const [key, mod] of Object.entries(moduleNames)) {
    const { ctx, sections } = composition()
    mod.apply(ctx, {})
    assert.equal(sections.length, expected[key] ?? 1, `${key} should add ${expected[key] ?? 1} section(s)`)
    assert.ok(
      sections.every((section) => {
        const context = section.name === 'deepseek-farm:stock-worker'
          ? { modelSelection: { provider: 'orcarouter', model: 'deepseek/deepseek-v4.1-flash-1017' } }
          : {}
        return (typeof section.text === 'function' ? section.text(context) : section.text).trim().length > 0
      }),
      `${key} section is empty`,
    )
  }
})

test('prompt:false suppresses every fragment', () => {
  for (const [key, mod] of Object.entries(moduleNames)) {
    const { ctx, sections } = composition()
    mod.apply(ctx, { prompt: false })
    assert.equal(sections.length, 0, key)
  }
})

test('the prompt never advertises a tool the mounted subset lacks', () => {
  const subsets = [
    ['core'],
    ['core', 'mesh'],
    ['core', 'mesh', 'models'],
    Object.keys(moduleNames),
  ]
  for (const subset of subsets) {
    const { ctx, tools, sections } = composition()
    apply(ctx, { modules: subset })
    const text = sections
      .map((section) => (typeof section.text === 'function' ? section.text({}) : section.text))
      .join('\n')
    const mentioned = new Set(text.match(/farm_[a-z_]+/g) || [])
    for (const name of mentioned) {
      assert.ok(
        tools.has(name),
        `subset ${subset.join(',')} mentions ${name} but does not mount it`,
      )
    }
  }
})

test('the aggregator mounts every module by default', () => {
  const { ctx, tools, sections } = composition()
  apply(ctx)
  assert.equal(tools.size, 15)
  // The project scope and the stock-worker section are core contributions, not modules.
  assert.equal(sections.length, Object.keys(MODULES).length + 2)
  assert.equal(DEFAULT_MODULES.length, Object.keys(MODULES).length)
})

test('a profile can mount a subset with one config line', () => {
  const { ctx, tools, sections } = composition()
  apply(ctx, { modules: ['models', 'mentor'] })
  assert.deepEqual([...tools.keys()].sort(), ['farm_mentor', 'farm_models'])
  assert.equal(sections.length, 2)

  const comma = composition()
  apply(comma.ctx, { modules: 'core,mesh' })
  assert.deepEqual([...comma.tools.keys()].sort(), [
    'farm_agents',
    'farm_delegate',
    'farm_evidence',
    'farm_learning',
    'farm_route',
    'farm_status',
    'farm_task',
  ])
  assert.equal(comma.sections.length, 4)
})

test('an unknown or empty module selection fails loudly', () => {
  assert.throws(() => resolveModules(['nope']), /unknown farm module/)
  assert.throws(() => resolveModules([]), /at least one module/)
  assert.deepEqual(resolveModules(undefined), DEFAULT_MODULES)
})

test('prototype keys are not mistaken for modules', () => {
  for (const key of ['toString', 'constructor', '__proto__', 'hasOwnProperty']) {
    assert.throws(() => resolveModules([key]), /unknown farm module/, key)
  }
})

test('every profile subset keeps the policy invariants', () => {
  // Clauses that must survive in ANY profile, because they are not tied to an optional tool.
  const required = [
    /no token or cost budget/i,
    /opencode-go\/deepseek-v4\.1-flash/i,
    /orcarouter\/orca\/orcacyber-hy4-flash/i,
    /direct-technical worker mode/i,
    /return UNKNOWN/i,
    /request, capture, local_fidelity, media_telemetry, platform_count/i,
  ]
  const subsets = [
    ['core'],
    ['core', 'mesh'],
    ['core', 'mesh', 'models'], // headless-smoke
    Object.keys(moduleNames),
  ]
  for (const subset of subsets) {
    const text = renderPrompt(subset)
    for (const clause of required) {
      assert.match(text, clause, `subset ${subset.join(',')} lost ${clause}`)
    }
  }
})

test('a repeated module name is deduped, not registered twice', () => {
  assert.deepEqual(resolveModules(['core', 'core']), ['core'])
  const { ctx, tools } = composition()
  apply(ctx, { modules: ['models', 'models'] })
  assert.deepEqual([...tools.keys()], ['farm_models'])
})

test('the roster module table restricts only the named profile', () => {
  const table = { 'headless-smoke': ['core', 'mesh', 'models'] }
  assert.deepEqual(resolveModules(undefined, 'headless-smoke', table), ['core', 'mesh', 'models'])
  assert.deepEqual(resolveModules(undefined, 'android-re-lab', table), DEFAULT_MODULES)
  assert.deepEqual(resolveModules(undefined, undefined, table), DEFAULT_MODULES)
  // An explicit modules config still wins over the table.
  assert.deepEqual(resolveModules(['core'], 'headless-smoke', table), ['core'])
  // Prototype keys in the table are not profiles.
  assert.deepEqual(resolveModules(undefined, 'toString', table), DEFAULT_MODULES)
})

test('apply reads the profile name from profileContext, and falls back safely', () => {
  const table = { 'headless-smoke': ['models'] }
  const restricted = composition()
  restricted.ctx.get = (name) => (name === 'profileContext' ? { name: 'headless-smoke' } : undefined)
  apply(restricted.ctx, { profileModules: table })
  assert.deepEqual([...restricted.tools.keys()], ['farm_models'])

  // No profileContext service (older host, or a test): mount every module, never throw.
  const bare = composition()
  apply(bare.ctx, { profileModules: table })
  assert.equal(bare.tools.size, 15)
})

test('the standalone bundle mounts every exported module, including review', () => {
  const patch = readFileSync(join(packageDir, '..', 'cordis.patch.yml'), 'utf8')
  for (const key of Object.keys(moduleNames)) {
    assert.match(patch, new RegExp(`dsh-deepseek-farm/${key}\\b`), key)
  }
})

test('package exports expose each module to the DSH loader', () => {
  const manifest = JSON.parse(readFileSync(join(packageDir, '..', 'package.json'), 'utf8'))
  assert.equal(manifest.exports['.'], './index.js')
  assert.equal(manifest.exports['./package.json'], './package.json')
  for (const key of Object.keys(moduleNames)) {
    const subpath = `./${key}`
    assert.equal(manifest.exports[subpath], `./modules/${key}.js`, subpath)
    assert.ok(manifest.files.includes('modules'))
  }
  assert.ok(manifest.files.includes('lib'))
})
