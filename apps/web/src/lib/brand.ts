/**
 * The version of the brand images (app icons, the logo, the manifest). Browsers, home-screen installs and the
 * service worker key their copies on the URL, so a changed logo with an unchanged URL can stay on a device for a
 * long time. Raising this changes every URL at once. public/manifest.webmanifest and public/sw.js are static
 * files and carry the same value by hand; the end-to-end tests check that all three agree.
 */
export const BRAND_ASSET_VERSION = 'sx2';

export const brandAsset = (path: string): string => `${path}?v=${BRAND_ASSET_VERSION}`;
