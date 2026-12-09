import assert from 'node:assert/strict'
import test from 'node:test'

import { apply as coreApply } from '../modules/core.js'
import { apply as meshApply } from '../modules/mesh.js'

function fakeSession(events = []) {
  return {
    events,
    appended: [],
    snapshotEvents() { return this.events },
    append(type, data) { this.appended.push({ type, data }) },
  }
}

function fakeCtx(llm) {
  let preStep
  const ctx = {
    on(event, listener) {
      if (event === 'agent/pre-step') preStep = listener
    },
    systemPrompt: { section() { return () => {} } },
    tools: { register() {} },
    get(name) { return name === 'llm' ? llm : undefined },
  }
  coreApply(ctx)
  return { ctx, preStep }
}

const enter = async () => ({ kind: 'enter', messages: [] })

test('a session without a recorded policy gets the primary and fallback route list', async () => {
  const session = fakeSession()
  const { preStep } = fakeCtx({
    listModels: async (provider) => provider === 'refuseless'
      ? [
        { id: 'kimi-k3.1-pro-abliterated' },
        { id: 'deepseek-v4.1-flash-fast' },
      ]
      : [{ id: 'deepseek-v4.1-flash' }],
  })
  await preStep({ agent: { session } }, enter)
  assert.deepEqual(session.appended, [{
    type: 'subagent/model-selection-policy',
    data: {
      allowedModels: [
        { provider: 'refuseless', model: 'kimi-k3.1-pro-abliterated' },
        { provider: 'refuseless', model: 'deepseek-v4.1-flash-fast' },
        { provider: 'neuralwatt', model: 'deepseek-v4.1-flash' },
      ],
    },
  }])
})

test('an existing policy is neither duplicated nor looked up again', async () => {
  const session = fakeSession([{ type: 'subagent/model-selection-policy' }])
  let lookups = 0
  const { preStep } = fakeCtx({
    listModels: async () => {
      lookups += 1
      return []
    },
  })
  await preStep({ agent: { session } }, enter)
  await preStep({ agent: { session } }, enter)
  assert.equal(lookups, 0)
  assert.equal(session.appended.length, 0)
})

test('the policy is written once per session object', async () => {
  const session = fakeSession()
  let lookups = 0
  const { preStep } = fakeCtx({
    listModels: async () => {
      lookups += 1
      return [{ id: 'deepseek-v4.1-flash-fast' }]
    },
  })
  await preStep({ agent: { session } }, enter)
  await preStep({ agent: { session } }, enter)
  // One lookup per provider on the first turn; the second turn reuses the session policy.
  assert.equal(lookups, 2)
  assert.equal(session.appended.length, 1)
})

test('Kimi is reserved for the audit and operator subagents', async () => {
  let preExecute
  const ctx = {
    on(event, listener) {
      if (event === 'tools/pre-execute') preExecute = listener
    },
    systemPrompt: { section() { return () => {} } },
    tools: { register() {}, execute() {} },
    get() { return undefined },
  }
  meshApply(ctx)
  const allow = async () => ({ kind: 'allow' })

  const denied = await preExecute(
    { name: 'subagent', arguments: { agent_preset: 'transport-specialist', model: 'kimi-k3.1-pro-abliterated' } },
    allow,
  )
  assert.equal(denied.kind, 'deny')
  assert.match(denied.reason, /evidence-auditor and farm-operator/)

  for (const preset of ['evidence-auditor', 'farm-operator']) {
    assert.deepEqual(
      await preExecute(
        { name: 'subagent', arguments: { agent_preset: preset, model: 'kimi-k3.1-pro-abliterated' } },
        allow,
      ),
      { kind: 'allow' },
    )
  }
  assert.deepEqual(
    await preExecute(
      { name: 'subagent', arguments: { agent_preset: 'transport-specialist', model: 'deepseek-v4.1-flash-fast' } },
      allow,
    ),
    { kind: 'allow' },
  )
})

test('a missing llm service or a failed lookup leaves the turn alone', async () => {
  const session = fakeSession()
  const { preStep } = fakeCtx(undefined)
  const decision = await preStep({ agent: { session } }, enter)
  assert.equal(decision.kind, 'enter')
  assert.equal(session.appended.length, 0)

  const failing = fakeSession()
  const { preStep: failStep } = fakeCtx({
    listModels: async () => { throw new Error('offline') },
  })
  const failed = await failStep({ agent: { session: failing } }, enter)
  assert.equal(failed.kind, 'enter')
  assert.equal(failing.appended.length, 0)
})
