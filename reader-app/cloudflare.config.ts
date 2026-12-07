import { bindings, defineConfig, triggers } from 'cf/config';

export default defineConfig({
  worker: {
    name: 'sane-reader-pilot',
    entrypoint: './worker.mjs',
    compatibilityDate: '2026-12-06',
    workersDev: false,
    previewUrls: false,
    assets: { runWorkerFirst: true, htmlHandling: 'none', notFoundHandling: 'none' },
    observability: {
      enabled: true, redactQueryString: true,
      logs: { enabled: true }, traces: { enabled: true },
    },
    env: {
      ASSETS: bindings.assets(),
      DB: bindings.d1({ id: process.env.SANE_READER_D1_ID ?? '7e1e8630-8185-4388-8cb7-2b4fafd4a73e' }),
      SUBMISSION_LIMITER: bindings.rateLimit({
        namespace: process.env.SANE_READER_LIMIT_NAMESPACE ?? '1001',
        simple: { limit: 12, period: 60 },
      }),
      READER_ORIGIN: bindings.secret(),
      READER_ACCESS_ISSUER: bindings.secret(),
      READER_ACCESS_AUDIENCE: bindings.secret(),
      READER_AUTHOR_EMAIL: bindings.secret(),
      PILOT_CLOSE_AT: bindings.secret(),
    },
    triggers: [triggers.scheduled({ schedule: '0 0 * * *' })],
  },
});
