import { onRequest } from './functions/api/[[path]].ts';
import type { CloudflareEnv } from './functions/_lib/types.ts';

interface AssetsBinding {
  fetch(request: Request): Promise<Response>;
}

interface WorkerEnv extends CloudflareEnv {
  ASSETS?: AssetsBinding;
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      return onRequest({ request, env });
    }
    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }
    return new Response('Deriv static assets binding (ASSETS) is not configured.', {
      status: 500,
    });
  },
};
