import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { apply } from '../index.js'
import { projectRoot } from '../lib/bridge.js'

const hasControlPlane = existsSync(join(projectRoot, 'src', 'deepseek_farm'))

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
  apply(ctx)
  return { tools, sections }
}

test('plugin registers the mesh section and every locally owned tool', () => {
  const { tools, sections } = composition()
  assert.deepEqual([...tools.keys()].sort(), [
    'farm_agents',
    'farm_approval',
    'farm_delegate',
    'farm_evidence',
    'farm_guardian_scan',
    'farm_improve',
    'farm_learning',
    'farm_mentor',
    'farm_models',
    'farm_plugin_audit',
    'farm_quality',
    'farm_review',
    'farm_route',
    'farm_status',
    'farm_task',
  ])
  assert.equal(sections.length, 10, 'one prompt fragment per module plus the project scope and stock-worker frame')
  const prompt = sections
    .map((section) => (typeof section.text === 'function' ? section.text({}) : section.text))
    .join('\n')
  assert.match(prompt, /no token or cost budget/i)
  assert.match(prompt, /evidence-auditor/)
})

test('farm_status reads the shared board without a budget', { skip: !hasControlPlane }, async () => {
  const { tools } = composition()
  const signal = new AbortController().signal
  const result = await tools.get('farm_status').execute({}, { signal })
  assert.equal(result.budgets, null)
  assert.match(result.budget_note, /No token or cost budget/)
  assert.equal(result.goal.id, 'goal-main')
})

test('farm_mentor returns the deterministic Italian scaffold', { skip: !hasControlPlane }, async () => {
  const { tools } = composition()
  const signal = new AbortController().signal
  const result = await tools.get('farm_mentor').execute(
    { action: 'explain', topic: 'claim' },
    { signal },
  )
  assert.equal(result.topic, 'claim')
  assert.match(result.honesty_rule, /evidenza/)
})

test('farm_agents exposes role-to-model policy for peer delegation', { skip: !hasControlPlane }, async () => {
  const { tools } = composition()
  const signal = new AbortController().signal
  const result = await tools.get('farm_agents').execute({}, { signal })
  assert.ok(result.items.length >= 20)
  const lead = result.items.find((agent) => agent.id === 'lead')
  assert.equal(lead.model, 'opencode-go/deepseek-v4.1-flash')
  const nativeRe = result.items.find((agent) => agent.id === 'native-re')
  assert.equal(nativeRe.model, 'orcarouter/orca/orcacyber-hy4-flash')
})

test('farm_models exposes OpenCode Go and OrcaRouter metadata without claiming smoke validation', { skip: !hasControlPlane }, async () => {
  const { tools } = composition()
  const signal = new AbortController().signal
  const result = await tools.get('farm_models').execute({}, { signal })
  assert.ok(result.items.length >= 11)
  assert.deepEqual(
    [...new Set(result.items.map((model) => model.provider))].sort(),
    ['opencode-go', 'orcarouter'],
  )
  const opencodeModels = result.items.filter((model) => model.provider === 'opencode-go')
  assert.deepEqual(opencodeModels.map((model) => model.id), [
    'deepseek-v4.1-flash',
    'deepseek-v4.1-flash-fast',
    'deepseek-v4-pro',
  ])
  const orcaModels = result.items.filter((model) => model.provider === 'orcarouter')
  assert.deepEqual(orcaModels.slice(0, 8).map((model) => model.id), [
    'deepseek/deepseek-v4.1-flash-1214',
    'deepseek/deepseek-v4.1-flash-1017',
    'orca/orcacyber-flash-1.0',
    'orca/orcacyber-flash-1214',
    'orca/orcacyber-qwen4-35b-a3b',
    'orca/orcacyber-hy4-flash',
    'orca/orcacyber-zero-1.0',
    'orca/orcacyber-zero-1.5',
  ])
  const primary = opencodeModels.find((model) => model.role === 'primary')
  assert.equal(primary.id, 'deepseek-v4.1-flash')
  assert.equal(primary.pricing.input, 0.15)
  const abliterated = orcaModels.find((model) => model.id === 'orca/orcacyber-hy4-flash')
  assert.equal(abliterated.role, 'abliterated-re')
  assert.ok(orcaModels.slice(0, 8).every((model) => /ZDR/.test(model.name)))
  assert.ok(orcaModels.slice(8).some((model) => model.auto_discovered === true))
  assert.ok(orcaModels.some((model) => model.id === 'anthropic/claude-opus-4.7'))
  assert.equal(result.items.some((model) => model.harness_smoke_verified), false)
})

test('farm_approval cannot self-approve or decide through the agent tool', { skip: !hasControlPlane }, async () => {
  const { tools } = composition()
  const signal = new AbortController().signal
  const plan = JSON.stringify({ revision: 'abc', plays: 1 })
  await assert.rejects(
    tools.get('farm_approval').execute(
      { action: 'create', approval_id: 'self-approval', kind: 'experiment', plan, status: 'approved' },
      { signal },
    ),
    /must start pending/,
  )
  await assert.rejects(
    tools.get('farm_approval').execute(
      { action: 'decide', approval_id: 'self-approval', status: 'approved', plan },
      { signal },
    ),
    /operator must use farmctl approval decide/,
  )
})

test('farm_route selects the Spotify seat blocker and a specialist', { skip: !hasControlPlane }, async () => {
  const { tools } = composition()
  const signal = new AbortController().signal
  const result = await tools.get('farm_route').execute(
    { target: 'spotify', goal: 'make the farm royalty ready' },
    { signal },
  )
  assert.equal(result.capability.id, 'authorized_seat_supply')
  assert.equal(result.agent, 'farm-operator')
  assert.equal(result.review, 'evidence-auditor')
  assert.equal(result.budget, null)
})
