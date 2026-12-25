import { CATALOG_URL, KEYLESS_HEADER, REQUEST_ID_HEADER, REST_BASE_URL, SIGNUP_URL } from './constants.js';
import { readCatalogResponse, readDiscoveryApi, readSearchResponse } from './discovery.js';
import { ApiError, CliError, isRateLimited } from './errors.js';
import { VERSION } from './version.js';
import type {
  CatalogApi,
  CatalogResponse,
  ClientRegistrationResponse,
  DeviceAuthorizationResponse,
  FeedbackKind,
  FeedbackReportInput,
  FeedbackReportResponse,
  FetchLike,
  OAuthMetadata,
  RunResult,
  RequestSnapshot,
  SearchResponse,
  SignupResponse,
  TokenResponse,
} from './types.js';

// Every gateway request names the CLI, so gateway telemetry can tell it from direct REST
// callers. The version is the installed package's own.
export const USER_AGENT = `anyapi-cli/${VERSION}`;

// Every caller passes headers as a plain record; this keeps the User-Agent check simple.
type ClientRequestInit = Omit<RequestInit, 'headers'> & { headers?: Record<string, string> };

export interface AnyApiClientOptions {
  apiKey?: string;
  fetchImpl?: FetchLike;
  restBaseUrl?: string;
  catalogUrl?: string;
  signupUrl?: string;
}

export interface SignupOptions {
  label?: string;
}

export interface RunOptions {
  idempotencyKey?: string;
  /** The per-request spending ceiling, sent as the gateway's max_cost_usd. */
  maxCostUsd?: string;
  noWait?: boolean;
  onAccepted?: (snapshot: RequestSnapshot) => void;
}

export class AnyApiClient {
  private readonly apiKey?: string;
  private readonly fetchImpl: FetchLike;
  private readonly restBaseUrl: string;
  private readonly catalogUrl: string;
  private readonly signupUrl: string;

  constructor(options: AnyApiClientOptions = {}) {
    this.apiKey = options.apiKey;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.restBaseUrl = options.restBaseUrl ?? REST_BASE_URL;
    this.catalogUrl = options.catalogUrl ?? CATALOG_URL;
    this.signupUrl = options.signupUrl ?? SIGNUP_URL;
  }

  async signup(options: SignupOptions): Promise<SignupResponse> {
    const body = compactObject({ label: options.label });
    return this.requestJson<SignupResponse>(this.signupUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  // oauthMetadata fetches the RFC 8414 authorization-server document. The caller
  // falls back to hardcoded endpoints when discovery fails.
  async oauthMetadata(url: string): Promise<OAuthMetadata> {
    return this.requestJson<OAuthMetadata>(url);
  }

  // registerClient performs OAuth 2.1 Dynamic Client Registration for a public
  // client (token_endpoint_auth_method 'none'). The gateway returns an
  // aa_client_... id the CLI persists and reuses (the endpoint is IP-rate-limited).
  async registerClient(
    registrationEndpoint: string,
    opts: { clientName: string; redirectUris: string[] },
  ): Promise<ClientRegistrationResponse> {
    return this.requestJson<ClientRegistrationResponse>(
      registrationEndpoint,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_name: opts.clientName,
          redirect_uris: opts.redirectUris,
          token_endpoint_auth_method: 'none',
        }),
      },
    );
  }

  async authorizeDevice(
    deviceAuthorizationEndpoint: string,
    params: { client_id: string; scope?: string; resource?: string },
  ): Promise<DeviceAuthorizationResponse> {
    return this.requestJson<DeviceAuthorizationResponse>(
      deviceAuthorizationEndpoint,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(compactObject(params)).toString(),
      },
    );
  }

  // exchangeToken posts to the OAuth token endpoint as a public client (no secret):
  // application/x-www-form-urlencoded, used for authorization_code and device_code grants.
  async exchangeToken(
    tokenUrl: string,
    params: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<TokenResponse> {
    return this.requestJson<TokenResponse>(
      tokenUrl,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(params).toString(),
        signal,
      },
    );
  }

  async catalog(options: { category?: string } = {}): Promise<CatalogResponse> {
    const url = new URL(this.catalogUrl);
    if (options.category) {
      url.searchParams.set('category', options.category);
    }
    const body = await this.requestJson<unknown>(url);
    return readCatalogResponse(body);
  }

  // search accepts any non-empty combination of query, category and platform,
  // matching what the gateway's ranked search allows. An absent query is omitted
  // rather than sent empty, and a request naming none of the three is rejected
  // here instead of earning a gateway 400.
  async search(options: { query?: string; category?: string; platform?: string; limit?: number }): Promise<SearchResponse> {
    if (!options.query && !options.category && !options.platform) {
      throw new CliError('Search needs a query, --category, or --platform.');
    }
    const url = new URL(this.catalogUrl);
    url.pathname = `${url.pathname.replace(/\/$/, '')}/search`;
    url.search = '';
    if (options.query) {
      url.searchParams.set('q', options.query);
    }
    if (options.category) {
      url.searchParams.set('category', options.category);
    }
    if (options.platform) {
      url.searchParams.set('platform', options.platform);
    }
    if (options.limit !== undefined) {
      url.searchParams.set('limit', String(options.limit));
    }
    const body = await this.requestJson<unknown>(url);
    return readSearchResponse(body);
  }

  // describe reads the keyless public detail route. The gateway serves it with
  // the same handler as the authenticated /v1/apis/{sku}, so a key adds nothing.
  async describe(sku: string): Promise<CatalogApi> {
    const url = new URL(`/public/try/${encodeURIComponent(sku)}/schema`, this.catalogUrl);
    return readDiscoveryApi(await this.requestJson<unknown>(url));
  }

  // run always fetches the FULL result. Response shaping (fields/max_items/summary/
  // jq) is done locally by the CLI over the saved file, so re-slicing a paid run
  // costs nothing; no shape params are sent upstream.
  async run(sku: string, input: unknown, options: RunOptions = {}): Promise<RunResult | RequestSnapshot> {
    const url = new URL(`${this.restBaseUrl}/run/${encodeURIComponent(sku)}`);
    if (options.maxCostUsd !== undefined) url.searchParams.set('max_cost_usd', options.maxCostUsd);
    const { body: response, requestId } = await this.request<RunResult | RequestSnapshot>(url, {
      method: 'POST',
      headers: {
        // Without a key the run is free, from the gateway's small daily allowance.
        ...(this.apiKey ? this.authHeaders() : { [KEYLESS_HEADER]: '1' }),
        'Content-Type': 'application/json',
        ...(options.idempotencyKey ? { 'Idempotency-Key': options.idempotencyKey } : {}),
        ...(options.noWait ? { Prefer: 'respond-async' } : {}),
      },
      body: JSON.stringify(input),
    });
    // The result body carries no request id; the header does. Keeping it in the
    // envelope lets a saved result be quoted to report-bug later.
    if (!isRequestSnapshot(response)) return requestId ? { ...response, requestId } : response;
    options.onAccepted?.(response);
    if (options.noWait) return response;
    return this.waitRequest(response.requestId, response);
  }

  async getRequest(requestId: string): Promise<RequestSnapshot> {
    return this.requestJson<RequestSnapshot>(`${this.restBaseUrl}/requests/${encodeURIComponent(requestId)}`, {
      headers: this.authHeaders(),
    });
  }

  async waitRequest(requestId: string, initial?: RequestSnapshot): Promise<RunResult> {
    const deadline = Date.now() + 300_000;
    let snapshot = initial ?? await this.pollRequest(requestId, deadline);
    while (snapshot.status === 'queued' || snapshot.status === 'running') {
      if (Date.now() >= deadline) throw stillRunning(requestId);
      await delay(Math.max(1, snapshot.retryAfterSeconds ?? 2) * 1000);
      snapshot = await this.pollRequest(requestId, deadline);
    }
    if (snapshot.status === 'succeeded' && snapshot.result) return { ...snapshot.result, requestId };
    if (snapshot.resultExpired) throw new CliError(`Request ${requestId} succeeded, but its result expired.`);
    throw new CliError(`Request ${requestId} ended with ${snapshot.error?.code ?? snapshot.status}.`);
  }

  // pollRequest reads an accepted request. A 429 rate_limited here means it is
  // still running and was read too soon, so wait Retry-After and read the same
  // id again; never start a new run, which could be charged twice.
  private async pollRequest(requestId: string, deadline: number): Promise<RequestSnapshot> {
    for (;;) {
      try {
        return await this.getRequest(requestId);
      } catch (error) {
        if (!isRateLimited(error)) throw error;
        if (Date.now() >= deadline) throw stillRunning(requestId);
        await delay(Math.max(1, error.retryAfterSeconds ?? 2) * 1000);
      }
    }
  }

  // accountRead GETs one of the read-only account routes (/v1/requests,
  // /v1/usage, /v1/transactions) with the given query parameters, unchanged.
  // Their amounts are USD as the gateway sends them.
  async accountRead(path: 'requests' | 'usage' | 'transactions', params: Record<string, string | undefined>): Promise<unknown> {
    const url = new URL(`${this.restBaseUrl}/${path}`);
    for (const [name, value] of Object.entries(compactObject(params))) url.searchParams.set(name, value);
    return this.requestJson<unknown>(url, { headers: this.authHeaders() });
  }

  async balance(): Promise<unknown> {
    return this.requestJson<unknown>(`${this.restBaseUrl}/balance`, {
      headers: this.authHeaders(),
    });
  }

  // submitReport files a bug report or a piece of feedback. The kind selects the
  // route rather than riding in the body, so a caller cannot file one as the
  // other. Free: nothing is charged.
  async submitReport(
    kind: FeedbackKind,
    input: FeedbackReportInput,
  ): Promise<FeedbackReportResponse> {
    const path = kind === 'bug' ? 'bug-reports' : 'feedback';
    return this.requestJson<FeedbackReportResponse>(`${this.restBaseUrl}/${path}`, {
      method: 'POST',
      headers: { ...this.authHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify(compactObject({
        summary: input.summary,
        details: input.details,
        sku: input.sku,
        requestId: input.requestId,
        contact: input.contact,
      })),
    });
  }

  // withSignInHint tells the caller how to recover when an OAuth access token is
  // refused: the session behind it expired or was revoked, and only signing in
  // again mints a new one. The server's own message is kept in front.
  private withSignInHint(message: string, status: number): string {
    if (status !== 401 || !this.apiKey?.startsWith('aa_at_')) return message;
    return `${message.replace(/\.$/, '')}. Your AnyAPI sign-in is no longer valid; run anyapi login to sign in again.`;
  }

  private authHeaders(): Record<string, string> {
    return this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {};
  }

  private async requestJson<T>(
    input: string | URL,
    init?: ClientRequestInit,
  ): Promise<T> {
    return (await this.request<T>(input, init)).body;
  }

  private async request<T>(
    input: string | URL,
    init: ClientRequestInit = {},
  ): Promise<{ body: T; requestId: string }> {
    const response = await this.fetchImpl(input, { ...init, headers: withUserAgent(init.headers ?? {}) });
    const body = await parseBody(response);
    if (!response.ok) {
      throw new ApiError(
        this.withSignInHint(errorMessage(body, response.status), response.status),
        response.status,
        body,
        response.headers.get(REQUEST_ID_HEADER) ?? '',
        retryAfterSeconds(response.headers.get('retry-after')),
      );
    }
    return { body: body as T, requestId: response.headers.get(REQUEST_ID_HEADER) ?? '' };
  }
}

const stillRunning = (requestId: string) =>
  new CliError(`Request ${requestId} is still running. Resume with: anyapi requests wait ${requestId}`);
const delay = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
const isRequestSnapshot = (value: unknown): value is RequestSnapshot =>
  typeof value === 'object' && value !== null && typeof (value as RequestSnapshot).requestId === 'string' &&
  typeof (value as RequestSnapshot).status === 'string';

function compactObject(input: Record<string, string | undefined>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(input).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1] !== ''),
  );
}

async function parseBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text.length === 0) {
    return undefined;
  }
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

// The gateway sends Retry-After as whole seconds; anything else is ignored.
function retryAfterSeconds(header: string | null): number | undefined {
  if (header === null || !/^\d+$/.test(header.trim())) return undefined;
  return Number(header.trim());
}

function errorMessage(body: unknown, status: number): string {
  if (isRecord(body)) {
    const value = body.error ?? body.message ?? body.key ?? body.code;
    if (typeof value === 'string' && value.length > 0) {
      return value;
    }
  }
  return `AnyAPI request failed with HTTP ${status}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// withUserAgent adds the CLI's User-Agent unless the headers already carry one under
// any casing, so an explicit value wins and the request never carries two.
function withUserAgent(headers: Record<string, string>): Record<string, string> {
  const present = Object.keys(headers).some((name) => name.toLowerCase() === 'user-agent');
  return present ? headers : { ...headers, 'User-Agent': USER_AGENT };
}
