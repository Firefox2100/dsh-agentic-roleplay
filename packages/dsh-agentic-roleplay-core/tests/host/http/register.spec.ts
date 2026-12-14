import { describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { registerApi } from '../../../src/host/http/index.ts'

describe('the roleplay API route', () => {
  it('registers the prefix route once the web server is there, with the frame routes readable without a token', () => {
    const register = vi.fn((_route: unknown) => () => undefined)
    const webCtx = {
      webServer: { register },
      effect: (run: () => unknown) => run(),
    }
    const inject = vi.fn((_names: string[], run: (scope: unknown) => unknown) => run(webCtx))
    registerApi({ inject } as unknown as Context, {} as never)
    expect(inject).toHaveBeenCalledWith(['webServer'], expect.any(Function))
    expect(register).toHaveBeenCalledTimes(1)
    const route = register.mock.calls[0]![0] as { kind: string; path: string; handler: (req: unknown, res: unknown) => unknown; auth: (request: { method?: string; url: URL }) => string }
    expect(route.kind).toBe('prefix')
    expect(route.path).toBe('/roleplay-api')
    expect(route.auth({ method: 'GET', url: new URL('http://localhost/roleplay-api/sessions/interface/frame/key/player') })).toBe('anonymous')
    expect(route.auth({ method: 'GET', url: new URL('http://localhost/roleplay-api/worlds') })).toBe('required')
  })
})
