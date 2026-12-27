import type { AstroUserConfig } from 'astro';

import siteConfig from './astro.config';

const benchConfig: AstroUserConfig = {
  ...siteConfig,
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
