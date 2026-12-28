import { readFile, writeFile } from 'node:fs/promises';
import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';
import { transform } from 'esbuild'; // (comes with Astro)

// The script and the styles of the app are written to be read, and they stay at
// their address. The page loads the same without comments and spaces from the
// files .min.js and .min.css next to them: 155 KB in place of 257.
const lightFiles = {
  name: 'light-files',
  hooks: {
    'astro:build:done': async ({ dir }) => {
      for (const loader of ['js', 'css']) {
        const name = `dashboard-assets/stake-dashboard.${loader}`;
        const { code } = await transform(await readFile(new URL(name, dir), 'utf8'), { loader, minify: true, legalComments: 'none', charset: 'utf8' });
        await writeFile(new URL(name.replace(/(\w+)$/, 'min.$1'), dir), `/* StakeMap, the same to read: /${name} */\n${code}`);
      }
    },
  },
};

export default defineConfig({
  site: 'https://stakemap.info',
  trailingSlash: 'ignore',
  build: {
    format: 'directory',
  },
  // The dev toolbar audits the whole page after every DOM change; the app
  // changes the DOM all the time, so a local run stays close to the
  // published site without it.
  devToolbar: {
    enabled: false,
  },
  integrations: [
    sitemap({
      // Every build restamps the pages: data pages change with the epoch.
      lastmod: new Date(),
      // The frame of the pages made at the edge is not a page, and the switch
      // for those who work on the site is for nobody else.
      filter: (page) => !/\/(shell|not-me)\//.test(page),
      // These two are made at the edge, from the data of the epoch.
      customSitemaps: ['https://stakemap.info/sitemap-validators.xml', 'https://stakemap.info/sitemap-stakers.xml'],
    }),
    lightFiles,
  ],
});
