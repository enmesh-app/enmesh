export interface PageSelectors {
  // These sites also show other models, authors and licenses on the same page.
  model?: { title: string; creator: string; licenses: string; licensePanel?: string };
  title?: string;
  creator?: string;
  attachmentLinks?: string;
  downloadControl?: string;
  primaryAction?: string;
  licenses?: string;
  merchant?: { title: string; labels: string };
}

const sites: Array<{ hosts: string[]; path?: RegExp; merchantPath?: RegExp; selectors: PageSelectors }> = [
  {
    hosts: ["printables.com"],
    selectors: {
      model: {
        title: '[data-testid="model-detail-header"] h1, [data-testid="print-detail-title"]',
        creator: '.detail-content .user-info a.user-card .name-and-handle .name, [data-testid="print-detail-title"] + a[href^="/@"]',
        licenses: '.tab-content > .match-editor-width > h2 + p > a[rel~="license"], main > [data-testid="license"], main > [data-testid="license"] a[href]',
      },
      downloadControl: '.detail-content .checkout-buttons button[data-testid="show-download-files"], [data-testid="model-files"] .download-item button[data-testid="download-file"]',
    },
  },
  {
    hosts: ["makerworld.com"],
    selectors: {
      model: {
        title: '.design-detail-header .title-for-share, [data-testid="model-title"]',
        creator: '.design-detail-header .person-wrap a.user_link, [data-testid="model-title"] + a[href*="/@"]',
        licenses: 'main > [data-testid="model-license"], main > [data-testid="model-license"] a[href]',
        licensePanel: '.module-box-group > .MuiBox-root > h3:first-child',
      },
      // The menu stays available when the default action opens the slicer.
      downloadControl: '.profile-module-box .primaryButton + .icon-box',
      primaryAction: '.profile-module-box .primaryButton',
    },
  },
  {
    hosts: ["thingiverse.com"],
    selectors: {
      title: '[data-testid="thing-name"], main h1',
      creator: 'main [itemprop="author"], main a[href$="/designs"]',
      attachmentLinks: 'main a[href*="/thing:"][href$="/zip"], main a[href^="/download:"]',
      licenses: 'main [itemprop="license"], main a[href*="creativecommons.org/"]',
    },
  },
  {
    hosts: ["patreon.com"],
    merchantPath: /^\/posts\/[^/]+/,
    selectors: {
      title: '[data-tag="post-title"], main h1',
      creator: '[data-tag="creator-name"], main [itemprop="author"]',
      attachmentLinks: 'a[data-tag="attachment"]',
      licenses: 'main [data-tag="post-license"]',
      merchant: {
        title: 'main [data-tag="post-title"]',
        labels: '[data-tag="membership-tier"], [data-tag="post-tier"]',
      },
    },
  },
  {
    hosts: ["cults3d.com"],
    selectors: {
      title: 'main [itemprop="name"], main h1',
      creator: 'main [itemprop="author"], main a[href*="/users/"]',
      licenses: 'main a[href*="/licenses"], main [itemprop="license"]',
    },
  },
  {
    hosts: ["myminifactory.com"],
    merchantPath: /^\/(?:object\/[^/]+|tribes\/[^/]+\/posts\/[^/]+)/,
    selectors: {
      title: '#main h1.obj-title, main h1, [data-testid="object-title"], [data-testid="tribe-post-title"]',
      creator: '#main .rowUserInfo .txt-obj-medium a[href^="/users/"], main [itemprop="author"], main a[href*="/users/"]',
      downloadControl: "#main .user-download-container button.downloadButton",
      licenses: '#main a[href*="/object-licensing"], main [itemprop="license"], main [data-testid="object-license"]',
      merchant: {
        title: '#main h1.obj-title, main [data-testid="object-title"], main [data-testid="tribe-post-title"]',
        labels: '[data-testid="tribe-tier"], [data-testid="membership-tier"]',
      },
    },
  },
  {
    hosts: ["thangs.com"],
    merchantPath: /^\/designer\/[^/]+\/3d-model\/[^/]+/,
    selectors: {
      title: '[data-testid="model-title"], main h1',
      creator: 'main [itemprop="author"], main a[href^="/designer/"]',
      licenses: 'main [itemprop="license"], main [data-testid="model-license"]',
      merchant: { title: 'main [data-testid="model-title"]', labels: '[data-testid="membership-tier"]' },
    },
  },
  {
    hosts: ["github.com"],
    path: /^\/[^/]+\/[^/]+\/releases(?:\/|$)/,
    selectors: {
      title: 'main [data-test-selector="release-card-header"] h2, main h1',
      creator: 'main .release-header a[data-hovercard-type="user"], main a.author',
      attachmentLinks: 'main a[href*="/releases/download/"][download]',
    },
  },
];

export function selectorsForPage(url: URL): PageSelectors {
  const hostname = url.hostname.toLowerCase();
  const site = sites.find(({ hosts, path }) =>
    hosts.some((host) => hostname === host || hostname.endsWith(`.${host}`)) &&
    (!path || path.test(url.pathname)));
  if (!site) return {};
  return site.merchantPath?.test(url.pathname) ? site.selectors : { ...site.selectors, merchant: undefined };
}
