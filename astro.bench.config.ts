import type { AstroUserConfig } from 'astro';

import siteConfig from './astro.config';
import { BENCH_HOST, runningBenchPorts } from './scripts/bench-ports';

const { auth, firestore, functions } = runningBenchPorts();

const benchConfig: AstroUserConfig = {
  ...siteConfig,
  vite: {
    ...siteConfig.vite,
    define: {
      ...siteConfig.vite?.define,
      __BENCH_EMULATORS__: JSON.stringify({ host: BENCH_HOST, auth, firestore, functions }),
    },
  },
  integrations: [
    {
      name: 'bench-pages',
      hooks: {
        'astro:config:setup': ({ injectRoute }) =>
          injectRoute({ pattern: '/simulare-test', entrypoint: './src/bench/simulare-test.astro' }),
      },
    },
  ],
};

export default benchConfig;
