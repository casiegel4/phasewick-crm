import { brandLayerById } from "./brand-layer.js";

export interface BrandAssets {
  mark: string;
  favicon32: string;
  faviconSvg: string;
  faviconIco: string;
  appleTouchIcon: string;
  ogCard: string;
}

const PHASEWICK_ASSETS: BrandAssets = {
  mark: "/brand/phasewick-mark.svg",
  favicon32: "/brand/favicon-32.png",
  faviconSvg: "/brand/favicon.svg",
  faviconIco: "/brand/favicon.ico",
  appleTouchIcon: "/brand/apple-touch-icon.png",
  ogCard: "/brand/og-card.png",
};

/** Logo and icon paths: the active brand layer's own files when it has them, else the shared Phasewick files. */
export function brandAssetsFor(): BrandAssets {
  return brandLayerById("iqsig")?.assets || PHASEWICK_ASSETS;
}

/** What's new items name the product ("Welcome to Phasewick", "Meet Phasewick"). An install with another APP_NAME shows
 *  its own name there; with APP_NAME "Phasewick" (the default) the items are returned unchanged. */
export function brandWhatsNew<T extends { text: string }>(items: T[], appName: string): T[] {
  if (appName === "Phasewick") return items;
  return items.map(x => ({ ...x, text: x.text.replace(/\bPhasewick\b/g, () => appName) }));
}
