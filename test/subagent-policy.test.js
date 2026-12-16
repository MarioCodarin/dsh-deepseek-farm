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

test('a session policy is restricted to the 1214 subagent route', async () => {
  const session = fakeSession()
  const { preStep } = fakeCtx({
    listModels: async (provider) => provider === 'orcarouter'
      ? [
        { id: 'deepseek/deepseek-v4.1-flash-1214' },
        { id: 'deepseek/deepseek-v4.1-flash-1017' },
        { id: 'orca/orcacyber-flash-1.0' },
        { id: 'anthropic/claude-opus-5.5' },
      ]
      : [],
  })
  await preStep({ agent: { session } }, enter)
  assert.deepEqual(session.appended, [{
    type: 'subagent/model-selection-policy',
    data: {
      allowedModels: [
        { provider: 'orcarouter', model: 'deepseek/deepseek-v4.1-flash-1214' },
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
      return [{ id: 'deepseek/deepseek-v4.1-flash-1214' }]
    },
  })
  await preStep({ agent: { session } }, enter)
  await preStep({ agent: { session } }, enter)
  // OrcaRouter is the sole provider, so one lookup on the first turn; the second turn reuses
  // the session policy.
  assert.equal(lookups, 1)
  assert.equal(session.appended.length, 1)
})

test('every delegated model override is pinned to 1214', async () => {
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

  for (const model of ['orca/orcacyber-zero-1.0', 'orca/orcacyber-flash-1.0', 'deepseek/deepseek-v4.1-flash-1017']) {
    const denied = await preExecute(
      { name: 'subagent', arguments: { agent_preset: 'transport-specialist', model } },
      allow,
    )
    assert.equal(denied.kind, 'deny', model)
    assert.match(denied.reason, /1214/)
  }

  assert.deepEqual(
    await preExecute(
      { name: 'subagent', arguments: { agent_preset: 'transport-specialist', model: 'deepseek/deepseek-v4.1-flash-1214' } },
      allow,
    ),
    { kind: 'allow' },
  )
  assert.deepEqual(
    await preExecute(
      { name: 'subagent', arguments: { agent_preset: 'evidence-auditor' } },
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
