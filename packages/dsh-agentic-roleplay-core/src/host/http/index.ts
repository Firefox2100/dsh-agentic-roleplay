import type { Context } from '@deepseek-ai/cordis'
// Type-only: declares `ctx.webServer`.
import type {} from '@deepseek-ai/dsh-host-webserver'
import { API_PREFIX } from '../../shared/worlds.ts'
import { apiAuth, createApiHandler, type ApiDeps } from './api.ts'

/** Mount the API once the web server is available; the server admits each request before the handler runs. */
export function registerApi(ctx: Context, deps: ApiDeps): void {
  ctx.inject(['webServer'], (webCtx) => {
    const handler = createApiHandler(deps)
    webCtx.effect(
      () => webCtx.webServer.register({ kind: 'prefix', path: `/${API_PREFIX}`, handler: (req, res) => handler(req, res), auth: request => apiAuth(request) }),
      'roleplay: http api',
    )
  })
}
