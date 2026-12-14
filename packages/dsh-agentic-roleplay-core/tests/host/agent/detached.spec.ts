import { describe, expect, it } from 'vitest'
import { detachedSession } from '../../../src/host/agent/detached.ts'

describe('a detached session', () => {
  it('refuses to ask a session data service for what it does not store', () => {
    const session = detachedSession('session-00000000-0000-4000-8000-000000000000')
    expect(() => session.readonlyView().getState('chapter'))
      .toThrow('a detached session has no session data service to answer getState')
  })
})
