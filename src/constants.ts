export const SITE_URL = 'https://getanyapi.com';
export const DASHBOARD_URL = `${SITE_URL}/dashboard`;
export const DASHBOARD_KEYS_URL = `${SITE_URL}/dashboard/keys`;
export const API_BASE_URL = 'https://api.getanyapi.com';
export const REST_BASE_URL = `${API_BASE_URL}/v1`;
export const CATALOG_URL = `${API_BASE_URL}/catalog`;
export const SIGNUP_URL = `${API_BASE_URL}/agent/signup`;
export const MCP_URL = `${API_BASE_URL}/mcp`;
export const OAUTH_METADATA_URL = `${API_BASE_URL}/.well-known/oauth-authorization-server`;
export const OAUTH_DEVICE_AUTHORIZATION_URL = `${API_BASE_URL}/oauth/device_authorization`;
export const OAUTH_TOKEN_URL = `${API_BASE_URL}/oauth/token`;
export const OAUTH_REGISTER_URL = `${API_BASE_URL}/oauth/register`;
export const OAUTH_SCOPE = 'run balance:read';
/**
 * The response header every /v1/run answer carries, success or failure. It is
 * the only handle that reaches the stored request and its retained upstream
 * body, so a failed run must surface it rather than print the message alone.
 */
export const REQUEST_ID_HEADER = 'X-Anyapi-Request-Id';
export const API_KEY_ENV = 'ANYAPI_API_KEY';
export const CONFIG_DIR_NAME = '.anyapi';
export const CONFIG_FILE_NAME = 'config.json';
/** Asks for a free run without a key. */
export const KEYLESS_HEADER = 'X-Anyapi-Keyless';
export const KEYLESS_SIGNUP_URL = 'https://getanyapi.com/sign-up?utm_source=cli&utm_medium=keyless';
