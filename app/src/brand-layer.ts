// Brand layers: the one interface shared code uses to reach brand-specific code.
//
// Each deployment is one brand. A brand layer lives in its own folder (app/src/brands/<id>/ for server code and its
// public/ UI files, worker/src/brands/<id>/ for Worker-only sources such as the user manual) and registers itself
// here. Shared modules never import a brand folder; they ask this registry for the active layer and call the hooks
// below. Everything a hook does not cover runs the shared (core) behavior.
//
// Which layers exist at runtime:
// - Worker: worker/src/generated/brand-layers.ts, written by scripts/build-assets.mjs, imports the iqsig layer.
// - Node app and tests: app/src/brands/index.ts registers the iqsig layer.
//
// Shared code must only depend on this file's types and functions, never on a brand folder.
import type { Config } from "./config.js";
import type { BrandAssets } from "./brand.js";

export type BrandId = "iqsig";

/** Page templates a layer may rewrite. */
export type BrandPage = "index.html" | "login.html" | "logout.html";

/** The config fields a page hook may read. */
export type BrandPageConfig = Pick<Config, "appName" | "demoMode" | "publicUrl"> & Partial<Pick<Config, "chatHomeEnabled" | "roadmapFlowEnabled">>;

/** A company proposal outline that a brand seeds once into proposal_templates. */
export interface BrandProposalTemplate {
  /** Fixed row id, so the seed runs once and a deleted template never comes back. */
  id: string;
  name: string;
  /** Template body; empty means "nothing to seed". */
  body(): string;
  /** Boot-time gate for the seed. */
  shouldSeed(config: Pick<Config, "clientsEnabled" | "sampleNotices">): boolean;
}

/** Everything the shared welcome-email sender needs from a brand. */
export interface BrandWelcomeKit {
  /** Name used by renderWelcome({ brand }) and in tests. */
  brand: string;
  /** True when this brand's welcome email is the one to send for an instance with this PUBLIC_URL. */
  matchesPublicUrl(publicUrl: string): boolean;
  /** Used when no layer claims the PUBLIC_URL (an unset PUBLIC_URL, a dev host). At most one kit sets it. */
  isFallback?: boolean;
  /** Sign-in URL when PUBLIC_URL is empty. */
  fallbackSignInUrl: string;
  senderName: string;
  subject: string;
  render(opts: { firstName: string; email: string; tempPassword: string; signInUrl: string; replyToConfigured: boolean }): { html: string; text: string };
  /** True when the loaded assets hold everything this brand's message attaches. */
  hasAssets(assets: { guide?: Uint8Array; mark?: Uint8Array }): boolean;
  attachments(assets: { guide: Uint8Array; mark: Uint8Array }): { content: Uint8Array; filename: string; type: string; disposition: "attachment" | "inline"; contentId?: string }[];
}

export interface BrandLayer {
  id: BrandId;
  /** Customer-facing product name for this layer (shown nowhere by shared code; for docs and tests). */
  productName: string;
  /** Adds the layer's own stylesheets and scripts to a page. Runs after the shared page steps and before the shared
   *  cache-busting (?v=<hash>) and placeholder pass, so links to root-level files it adds are versioned like any other.
   *  Must return the html unchanged when it has nothing to add. */
  renderPage?(page: BrandPage, html: string, config: BrandPageConfig): string;
  /** Extra /api/bootstrap keys for the browser. Only added when the object has keys. */
  bootstrap?(config: Config): Record<string, unknown>;
  proposalTemplate?: BrandProposalTemplate;
  welcomeEmail?: BrandWelcomeKit;
  /** Logo, favicon and social-card paths, when the layer has its own (else the shared Phasewick files are used). */
  assets?: BrandAssets;
  /** Node app only: absolute path of the layer's public/ folder, served at the site root after app/public. The Worker
   *  does not set it; build-assets.mjs embeds the same files into its static assets instead. */
  publicDir?: string;
}

const layers = new Map<BrandId, BrandLayer>();

/** Adds (or replaces) a brand layer. Called by app/src/brands/index.ts (Node) or the generated Worker module. */
export function registerBrandLayer(layer: BrandLayer): void {
  layers.set(layer.id, layer);
}

/** Every registered layer, in registration order. */
export function registeredBrandLayers(): BrandLayer[] {
  return [...layers.values()];
}

/** The brand an instance runs as. This codebase has one brand, the iqsig layer. */
export function brandIdFor(_config?: unknown): BrandId {
  return "iqsig";
}

/** The active layer for an instance, or undefined when it is not registered (shared behavior only). */
export function brandLayerFor(_config?: unknown): BrandLayer | undefined {
  return layers.get("iqsig");
}

/** A registered layer by id, or undefined when that brand is not registered. */
export function brandLayerById(id: string | undefined): BrandLayer | undefined {
  return id === "iqsig" ? layers.get(id) : undefined;
}

/** Welcome-email kit by brand name, among registered layers. */
export function welcomeKitByBrand(brand: string): BrandWelcomeKit | undefined {
  for (const l of layers.values()) if (l.welcomeEmail && l.welcomeEmail.brand === brand) return l.welcomeEmail;
  return undefined;
}

/** The fallback welcome kit (the one used when no layer claims the PUBLIC_URL). */
export function fallbackWelcomeKit(): BrandWelcomeKit | undefined {
  for (const l of layers.values()) if (l.welcomeEmail && l.welcomeEmail.isFallback) return l.welcomeEmail;
  return undefined;
}

/** Picks the welcome kit for an instance: the layer that claims this PUBLIC_URL, else the fallback kit. */
export function welcomeKitFor(publicUrl: string): BrandWelcomeKit | undefined {
  for (const l of layers.values()) if (l.welcomeEmail && l.welcomeEmail.matchesPublicUrl(publicUrl)) return l.welcomeEmail;
  return fallbackWelcomeKit();
}

/** Ids of every registered layer's proposal template, so backup restore can tell a seeded outline from a user's. */
export function brandProposalTemplateIds(): string[] {
  return registeredBrandLayers().flatMap(l => (l.proposalTemplate ? [l.proposalTemplate.id] : []));
}
