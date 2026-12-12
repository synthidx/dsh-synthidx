// OAuthClientProvider for the SynthIDX authorization server. The MCP SDK
// drives discovery, dynamic client registration, PKCE and token refresh; this
// object only stores what the SDK hands it and holds the browser hand-off.
import { randomUUID } from 'node:crypto';

const AUTH_REQUIRED =
  'SynthIDX requires authorization. Ask the user to run the synthidx_sign_in tool, then retry.';

/**
 * @param {{
 *   store: import('./token-store.js').TokenStore,
 *   redirectUrl: string | undefined,
 *   clientName: string,
 * }} options
 */
export function createOAuthProvider({ store, redirectUrl, clientName }) {
  let discovery;
  let verifier;
  let pendingState;
  let authorizationUrl;
  let interactive = false;

  return {
    get redirectUrl() {
      return redirectUrl;
    },

    get clientMetadata() {
      return {
        client_name: clientName,
        redirect_uris: redirectUrl === undefined ? [] : [redirectUrl],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
        application_type: 'native',
      };
    },

    /** Switch to interactive mode so a redirect records its URL instead of failing. */
    beginInteractive() {
      interactive = true;
      authorizationUrl = undefined;
    },

    endInteractive() {
      interactive = false;
    },

    /** Consume the authorization URL the SDK asked the browser to open. */
    takeAuthorizationUrl() {
      const url = authorizationUrl;
      authorizationUrl = undefined;
      return url;
    },

    expectedState() {
      return pendingState;
    },

    /** Drop in-memory flow state after a completed or abandoned attempt. */
    resetSession() {
      verifier = undefined;
      pendingState = undefined;
      authorizationUrl = undefined;
    },

    state() {
      pendingState = randomUUID();
      return pendingState;
    },

    clientInformation(ctx) {
      return store.clientInformationFor(ctx?.issuer);
    },

    saveClientInformation(info, ctx) {
      store.setClientInformation(info, ctx?.issuer);
    },

    tokens() {
      return store.tokens();
    },

    saveTokens(tokens, ctx) {
      const issuer = tokens.issuer ?? ctx?.issuer;
      store.setTokens(issuer === undefined ? tokens : { ...tokens, issuer });
    },

    saveDiscoveryState(state) {
      discovery = state;
      store.setDiscovery(state);
    },

    discoveryState() {
      return discovery ?? store.discovery();
    },

    saveCodeVerifier(value) {
      verifier = value;
    },

    codeVerifier() {
      if (verifier === undefined) {
        throw new Error(
          'No PKCE code verifier is available for this sign-in attempt. Run synthidx_sign_in again.',
        );
      }
      return verifier;
    },

    redirectToAuthorization(url) {
      if (!interactive) throw new Error(AUTH_REQUIRED);
      authorizationUrl = url;
    },
  };
}

export { AUTH_REQUIRED };
