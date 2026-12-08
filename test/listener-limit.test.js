import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'

import { MIN_LISTENERS, liftListenerLimit } from '../lib/listener-limit.js'
import { apply as coreApply } from '../modules/core.js'

test('the listener default is lifted above the full roster and never lowered', () => {
  const original = EventEmitter.defaultMaxListeners
  try {
    EventEmitter.defaultMaxListeners = 10
    assert.equal(liftListenerLimit(), MIN_LISTENERS)
    EventEmitter.defaultMaxListeners = MIN_LISTENERS + 50
    assert.equal(liftListenerLimit(), MIN_LISTENERS + 50)
    EventEmitter.defaultMaxListeners = 0
    assert.equal(liftListenerLimit(), 0)
    EventEmitter.defaultMaxListeners = Infinity
    assert.equal(liftListenerLimit(), Infinity)
  } finally {
    EventEmitter.defaultMaxListeners = original
  }
})

test('core.apply lifts the limit', () => {
  const original = EventEmitter.defaultMaxListeners
  try {
    EventEmitter.defaultMaxListeners = 10
    coreApply({
      systemPrompt: { section() { return () => {} } },
      tools: { register() {} },
    })
    assert.ok(EventEmitter.defaultMaxListeners >= MIN_LISTENERS)
  } finally {
    EventEmitter.defaultMaxListeners = original
  }
})
