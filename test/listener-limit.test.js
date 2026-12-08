import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'

import { MIN_LISTENERS, liftListenerLimit } from '../lib/listener-limit.js'

test('the listener default is lifted above the full roster', () => {
  const original = EventEmitter.defaultMaxListeners
  try {
    EventEmitter.defaultMaxListeners = 10
    assert.equal(liftListenerLimit(), MIN_LISTENERS)
    EventEmitter.defaultMaxListeners = MIN_LISTENERS + 50
    assert.equal(liftListenerLimit(), MIN_LISTENERS + 50)
    EventEmitter.defaultMaxListeners = 0
    assert.equal(liftListenerLimit(), 0)
  } finally {
    EventEmitter.defaultMaxListeners = original
  }
})

test('importing core lifts the limit as a module side effect', async () => {
  const original = EventEmitter.defaultMaxListeners
  try {
    EventEmitter.defaultMaxListeners = 10
    await import('../modules/core.js?listener-limit-test')
    assert.ok(EventEmitter.defaultMaxListeners >= MIN_LISTENERS)
  } finally {
    EventEmitter.defaultMaxListeners = original
  }
})
