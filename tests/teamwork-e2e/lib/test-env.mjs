import { DEFAULT_LOCAL_MOCK_TOKEN, getTestConfig } from './config.mjs';
import { startMockServer } from './mock-server.mjs';

export async function acquireTestEnv() {
  const cfg = getTestConfig();
  if (cfg.isMock && !cfg.targetUrl) {
    const server = await startMockServer();
    process.env.TARGET_URL = server.baseUrl;
    if (!process.env.PROXY_URL) process.env.PROXY_URL = server.mockProxyUrl;
    if (!process.env.PROXY_TOKEN) process.env.PROXY_TOKEN = DEFAULT_LOCAL_MOCK_TOKEN;
    return {
      config: getTestConfig(),
      baseUrl: server.baseUrl,
      proxyUrl: server.mockProxyUrl,
      proxyToken: server.proxyToken,
      async release() {
        await server.close();
      },
    };
  }

  return {
    config: cfg,
    baseUrl: cfg.targetUrl,
    proxyUrl: cfg.proxyUrl,
    proxyToken: cfg.proxyToken,
    async release() {},
  };
}
