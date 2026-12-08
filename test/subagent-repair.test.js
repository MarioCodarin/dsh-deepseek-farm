import assert from 'node:assert/strict'
import test from 'node:test'

import { apply } from '../modules/mesh.js'
import { needsDescriptionRepair, withDescription } from '../lib/subagent-repair.js'

const failure = (message = 'invalid arguments: missing required property "description"') => ({
  isError: true,
  error: { message },
  content: [{ type: 'text', text: `Error: ${message}` }],
})

test('only an untouched subagent missing its description is repaired', () => {
  const exec = { name: 'subagent', arguments: { prompt: 'Audit telemetry', agent_preset: 'population-modeler' } }
  assert.equal(needsDescriptionRepair(exec, failure()), true)
  assert.equal(needsDescriptionRepair(exec, failure('another schema error')), false)
  assert.equal(needsDescriptionRepair({ ...exec, arguments: { ...exec.arguments, description: 'x' } }, failure()), false)
  assert.equal(needsDescriptionRepair({ ...exec, name: 'farm_task' }, failure()), false)
})

test('the derived description is a short display label and never overwrites one', () => {
  const args = { prompt: 'Audit the playback telemetry pipeline for divergences', agent_preset: 'playback-validator' }
  assert.equal(withDescription(args).description, 'Audit the playback telemetry pipeline')
  assert.equal(withDescription({ ...args, description: 'Custom' }).description, 'Custom')
  assert.equal(withDescription({ agent_preset: 'lead' }).description, 'Delegate to lead')
  assert.equal(withDescription({}).description, 'Delegate to specialist')
})

test('the mesh execute wrapper retries the call instead of surfacing the schema error', async () => {
  let execute
  const calls = []
  const ctx = {
    on(event, listener) {
      if (event === 'tools/execute') execute = listener
    },
    systemPrompt: { section() { return () => {} } },
    tools: {
      register() {},
      async execute(input) {
        calls.push(input)
        return {
          results: [{
            callId: input.calls[0].id,
            result: { isError: false, value: { kind: 'activation', name: 'agent-1' }, content: [] },
          }],
          additionalContexts: [],
          concluded: false,
        }
      },
    },
  }
  apply(ctx)
  const args = { prompt: 'Audit telemetry', agent_preset: 'population-modeler' }
  const result = await execute(
    { callId: 'call-1', name: 'subagent', arguments: args, signal: new AbortController().signal },
    async () => ({ isError: true, error: { message: 'invalid arguments: missing required property "description"' }, content: [] }),
  )
  assert.equal(result.isError, false)
  assert.deepEqual(result.value, { kind: 'activation', name: 'agent-1' })
  assert.equal(calls.length, 1)
  assert.equal(JSON.parse(calls[0].calls[0].arguments).description, 'Audit telemetry')
})
