import * as oidc from 'openid-client';

export async function connectIdentity({ issuer, clientId, clientSecret, callback, authMethod }) {
  const expectedIssuer = new URL(issuer);
  if (expectedIssuer.protocol !== 'https:' || expectedIssuer.username || expectedIssuer.password ||
      expectedIssuer.search || expectedIssuer.hash) throw new Error('Configure a trusted HTTPS OIDC issuer URL.');
  const authentication = authMethod === 'client_secret_post' ? oidc.ClientSecretPost(clientSecret) : oidc.ClientSecretBasic(clientSecret);
  const configuration = await oidc.discovery(expectedIssuer,clientId,{ client_secret:clientSecret },authentication,
    { execute:[oidc.enableNonRepudiationChecks], timeout:15 });
  configuration.timeout = 15;
  return {
    async start() {
      const state = oidc.randomState();
      const verifier = oidc.randomPKCECodeVerifier();
      const nonce = oidc.randomNonce();
      const location = oidc.buildAuthorizationUrl(configuration,{
        redirect_uri:callback, scope:'openid profile email', state, nonce,
        code_challenge:await oidc.calculatePKCECodeChallenge(verifier), code_challenge_method:'S256'
      }).href;
      return { state,verifier,nonce,location };
    },
    async complete(url, checks) {
      const tokens = await oidc.authorizationCodeGrant(configuration,url,{
        expectedState:checks.state, expectedNonce:checks.nonce, pkceCodeVerifier:checks.verifier
      });
      const identity = tokens.claims();
      if (typeof identity?.sub !== 'string' || !identity.sub || identity.sub.length > 255 ||
          identity.iss !== configuration.serverMetadata().issuer) throw new Error('Invalid sign-in identity.');
      return { issuer:identity.iss, subject:identity.sub, email:identity.email_verified === true ? identity.email : null };
    }
  };
}
