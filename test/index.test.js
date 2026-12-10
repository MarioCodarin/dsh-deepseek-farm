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
  assert.equal(lead.model, 'orcarouter/deepseek/deepseek-v4.1-flash-1017')
})

test('farm_models exposes complete metadata without claiming fresh route validation', { skip: !hasControlPlane }, async () => {
  const { tools } = composition()
  const signal = new AbortController().signal
  const result = await tools.get('farm_models').execute({}, { signal })
  assert.equal(result.items.length, 12)
  const primary = result.items.find((model) => model.provider === 'orcarouter')
  assert.equal(primary.id, 'deepseek/deepseek-v4.1-flash-1017')
  assert.equal(primary.pricing.input, 0.075)
  assert.equal(primary.list_pricing.input, 0.15)
  assert.equal(primary.role, 'primary')
  const neural = result.items.find((model) => model.id === 'deepseek-v4.1-flash')
  assert.equal(neural.role, 'fallback')
  assert.equal(neural.fallback_rank, 1)
  const fallback = result.items.find((model) => model.id === 'deepseek-v4.1-flash-fast')
  assert.equal(fallback.role, 'fallback')
  assert.equal(fallback.fallback_rank, 2)
  const ergo = result.items.find((model) => model.id === 'ergo-1.0')
  assert.equal(ergo.pricing.input, 0.8)
  assert.equal(ergo.average_output_tokens_per_second, null)
  assert.equal(ergo.harness_smoke_tested, false)
  assert.deepEqual(ergo.input, ['text'])
  const discounted = result.items.find((model) => model.id === 'kimi-k3.1-pro-abliterated')
  assert.equal(discounted.pricing.input, 1.25)
  assert.equal(discounted.list_pricing.input, 1.5)
  assert.equal(discounted.discount, '17% off')
  assert.equal(result.items.filter((model) => model.harness_smoke_tested).length, 4)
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
