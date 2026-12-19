export interface AnyApiConfig {
  apiKey?: string;
  keyId?: string;
  capUsd?: number;
  expiresAt?: string;
  verificationStatus?: string;
  clientId?: string;
  cliClientId?: string;
  refreshToken?: string;
  accessTokenExpiresAt?: string;
  oauthClientId?: string;
  scope?: string;
  pendingUpgrade?: PendingUpgrade;
}

// PendingUpgrade is the trial-linked device authorization a trial_cap_reached
// 402 carried, saved so `anyapi connect` can collect the credential it mints.
export interface PendingUpgrade {
  clientId: string;
  deviceCode: string;
  tokenEndpoint: string;
  verificationUri: string;
  verificationUriComplete: string;
  userCode: string;
  interval?: number;
  expiresAt: string;
}

export interface SignupUpgrade {
  authorizationServer: string;
  scope: string;
  clientId?: string;
}

export interface SignupResponse {
  secret: string;
  keyId: string;
  capUsd: number;
  verificationStatus?: string;
  expiresAt: string;
  clientId?: string;
  upgrade?: SignupUpgrade;
  notice?: string;
}

// FeedbackKind picks the route a report is filed on. The CLI never sends it in
// the body: the gateway stamps the kind from the endpoint it served.
export type FeedbackKind = 'bug' | 'feedback';

export interface FeedbackReportInput {
  summary: string;
  details?: string;
  sku?: string;
  requestId?: string;
  contact?: string;
}

export interface FeedbackReportResponse {
  id: string;
  kind: FeedbackKind;
  summary: string;
  sku?: string;
  requestId?: string;
  createdAt: string;
}

export interface OAuthMetadata {
  authorization_endpoint?: string;
  device_authorization_endpoint?: string;
  token_endpoint?: string;
  registration_endpoint?: string;
  code_challenge_methods_supported?: string[];
  token_endpoint_auth_methods_supported?: string[];
  scopes_supported?: string[];
}

export interface DeviceAuthorizationResponse {
  device_code: string;
  user_code: string;
  verification_uri: string;
  verification_uri_complete?: string;
  expires_in: number;
  interval?: number;
}

// ClientRegistrationRequest is the OAuth 2.1 Dynamic Client Registration body.
// token_endpoint_auth_method MUST be 'none' (public client) or the server 400s.
export interface ClientRegistrationRequest {
  client_name: string;
  redirect_uris: string[];
  token_endpoint_auth_method: 'none';
}

export interface ClientRegistrationResponse {
  client_id: string;
  client_name?: string;
  redirect_uris?: string[];
  token_endpoint_auth_method?: string;
}

export interface TokenResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
  refresh_token: string;
  scope: string;
}

/** An alternative charge by downloaded file size; the call costs the lower of this and the offer's maximum. */
export interface FilePrice {
  baseUsd: number;
  perGbUsd: number;
}

/** Per-value unit prices for one input field, e.g. a download quality. */
export interface PricingRates {
  field: string;
  perUnitUsd: Record<string, number>;
  billedUnit: string;
  billedPerUnit: number;
  addedBilledUnits: number;
}

export interface FlatPricingOffer {
  model: 'flat';
  unit: 'request';
  /** USD billed for one request */
  maxUsd: number;
  /** the same maximum per 1,000 requests, published by the gateway */
  maxPer1kUsd: number;
  filePrice?: FilePrice;
}

export interface LinearPricingOffer {
  model: 'linear';
  unit: string;
  baseUsd: number;
  perUnitUsd: number;
  /** USD ceiling for one request */
  maxUsd: number;
  /** the same ceiling per 1,000 requests, published by the gateway */
  maxPer1kUsd: number;
  rates?: PricingRates;
  filePrice?: FilePrice;
}

export type PricingOffer = FlatPricingOffer | LinearPricingOffer;

export interface DiscoveryPricing {
  from: PricingOffer;
  failoverMaxUsd: number;
  failoverMaxPer1kUsd: number;
}

/** A source's public identity: the id a run's `source` input names. */
export interface LaneSource {
  id: string;
  name: string;
}

/**
 * What one source returned to customers over a trailing window, per field:
 * `records` served while the field was in the schema and how many `filled` it.
 */
export interface SourceFills {
  window: string;
  since: string;
  unit: string;
  records: number;
  fields: { field: string; records: number; filled: number }[];
}

/** One measured capability count: `attempts` answers observed, `matched` how many showed it. */
export interface ObservedCapability {
  capability: 'redirect_links' | 'page_depth';
  condition?: string;
  bucket?: string;
  attempts: number;
  matched: number;
}

/** A source's measured capabilities over a trailing window. */
export interface SourceObserved {
  window: string;
  since: string;
  capabilities: ObservedCapability[];
}

export interface DiscoveryLane {
  source?: LaneSource;
  pricing: PricingOffer;
  /** detail only: measured per-field fill counts */
  fills?: SourceFills;
  /** detail only: measured capabilities */
  observed?: SourceObserved;
  health?: {
    window: string;
    uptimePct: number;
    latencyP50Ms: number;
    requests: number;
  };
}

export interface CatalogApi {
  id?: string;
  slug: string;
  platformId?: string;
  category: string;
  name: string;
  description: string;
  provider: 'AnyAPI';
  pricing: DiscoveryPricing;
  lanes?: DiscoveryLane[];
  inputSchema?: unknown;
  outputSchema?: unknown;
  heavy?: boolean;
  tryEligible?: boolean;
  failover?: boolean;
  excludesCallerDelay?: boolean;
  relevance?: number;
  highlightFields?: unknown[];
}

export interface CatalogResponse {
  apis: CatalogApi[];
}

export interface SearchResponse {
  results: CatalogApi[];
  total: number;
  ranking: 'semantic' | 'keyword';
}

export interface RunResult {
  output?: unknown;
  provider?: string;
  costUsd?: number;
  items?: number;
  [key: string]: unknown;
}

export type RequestStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'expired';
export interface RequestSnapshot {
  requestId: string;
  sku: string;
  status: RequestStatus;
  createdAt: string;
  retryAfterSeconds?: number;
  result?: RunResult;
  error?: { code: string };
  resultExpired?: boolean;
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
