import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const keyId = /^[a-zA-Z0-9_.-]{1,40}$/;
const aad = (connection, version) => Buffer.from(JSON.stringify([
  'opsdeck-team-provider-v1', connection.workspace_id, connection.id, connection.provider, version
]));

export function createVault(config) {
  if (!config || typeof config.active !== 'string' || !keyId.test(config.active) || !config.keys || !Object.hasOwn(config.keys, config.active)) {
    throw new Error('Configure an active connection encryption key.');
  }
  const keys = new Map(Object.entries(config.keys).map(([id, value]) => {
    if (!keyId.test(id) || typeof value !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(value)) {
      throw new Error('Each connection encryption key must be 32 base64-encoded bytes.');
    }
    return [id, Buffer.from(value, 'base64')];
  }));
  return {
    active: config.active,
    seal(connection, token) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', keys.get(config.active), iv);
      cipher.setAAD(aad(connection, config.active));
      const encrypted = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
      return {
        key_version: config.active,
        ciphertext: [iv, cipher.getAuthTag(), encrypted].map(bytes => bytes.toString('base64url')).join('.')
      };
    },
    open(connection) {
      const key = keys.get(connection.key_version);
      if (!key) throw new Error('Connection key is unavailable.');
      const parts = connection.ciphertext.split('.');
      if (parts.length !== 3) throw new Error('Connection ciphertext is invalid.');
      const [iv, tag, encrypted] = parts.map(part => Buffer.from(part, 'base64url'));
      const cipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
      cipher.setAAD(aad(connection, connection.key_version));
      cipher.setAuthTag(tag);
      return Buffer.concat([cipher.update(encrypted), cipher.final()]).toString('utf8');
    }
  };
}
