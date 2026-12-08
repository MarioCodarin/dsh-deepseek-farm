/**
 * Lift Node's default EventEmitter listener cap for the multi-preset host.
 *
 * Every preset mounts its own skill-filesystem provider, and all 21 share one skills directory.
 * Node's `fs.watchFile` keeps one StatWatcher per path and attaches one `change` listener per
 * provider, so the eleventh preset trips the default cap of 10 with a legitimate, non-leaking
 * warning. `0` means unlimited and is left alone.
 */

import { EventEmitter } from 'node:events'

/** Enough headroom for the full roster plus a few future presets. */
export const MIN_LISTENERS = 100

/** Raise the process-wide default; never lower an operator's larger value. */
export function liftListenerLimit() {
  if (EventEmitter.defaultMaxListeners !== 0 && EventEmitter.defaultMaxListeners < MIN_LISTENERS) {
    EventEmitter.defaultMaxListeners = MIN_LISTENERS
  }
  return EventEmitter.defaultMaxListeners
}
