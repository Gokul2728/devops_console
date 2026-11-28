import { InventoryError } from '../server/digitalocean.mjs';

const ec2Encoder = new TextEncoder();
const ec2Bytes = value => typeof value === 'string' ? ec2Encoder.encode(value) : value;
const ec2Hex = value => Array.from(new Uint8Array(value), byte => byte.toString(16).padStart(2, '0')).join('');
const ec2Digest = async value => ec2Hex(await crypto.subtle.digest('SHA-256', ec2Bytes(value)));

async function ec2Hmac(key, value) {
  const hmacKey = await crypto.subtle.importKey('raw', ec2Bytes(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return crypto.subtle.sign('HMAC', hmacKey, ec2Bytes(value));
}

export function isEc2Region(region) {
  return typeof region === 'string' && /^(?:af|ap|ca|eu|il|me|mx|sa|us)-[a-z]{3,15}-[1-9]\d?$/.test(region);
}

export async function signedEc2Request(credentials, body, now = new Date()) {
  const { region, accessKeyId, secretAccessKey, sessionToken } = credentials;
  if (!isEc2Region(region)) throw new InventoryError('Enter a supported AWS commercial region.', 400, 'input');
  const host = 'ec2.' + region + '.amazonaws.com';
  const time = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const day = time.slice(0, 8);
  const scope = [day, region, 'ec2', 'aws4_request'].join('/');
  const contentType = 'application/x-www-form-urlencoded; charset=utf-8';
  const names = 'content-type;host;x-amz-date;x-amz-security-token';
  const canonical = [
    'POST', '/', '', 'content-type:' + contentType, 'host:' + host, 'x-amz-date:' + time,
    'x-amz-security-token:' + sessionToken, '', names, await ec2Digest(body)
  ].join('\n');
  const stringToSign = ['AWS4-HMAC-SHA256', time, scope, await ec2Digest(canonical)].join('\n');
  const dayKey = await ec2Hmac('AWS4' + secretAccessKey, day);
  const regionKey = await ec2Hmac(dayKey, region);
  const serviceKey = await ec2Hmac(regionKey, 'ec2');
  const signingKey = await ec2Hmac(serviceKey, 'aws4_request');
  const signature = ec2Hex(await ec2Hmac(signingKey, stringToSign));
  return new Request('https://' + host + '/', {
    method: 'POST', body, redirect: 'error',
    headers: {
      'content-type': contentType, 'x-amz-date': time, 'x-amz-security-token': sessionToken,
      authorization: 'AWS4-HMAC-SHA256 Credential=' + accessKeyId + '/' + scope + ', SignedHeaders=' + names + ', Signature=' + signature
    }
  });
}

// EC2 Query responses are shallow element trees. Reject DTDs, annotations and malformed nesting.
function ec2Xml(xml) {
  const token = /\s*<\?xml [^?]*\?>|<\/?[A-Za-z_][\w.-]*(?:\s+[-\w:]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*\s*\/?>|[^<]+/gy;
  let cursor = 0;
  let root;
  const stack = [];
  while (cursor < xml.length) {
    token.lastIndex = cursor;
    const match = token.exec(xml);
    if (!match) throw new Error('Invalid EC2 XML');
    cursor = token.lastIndex;
    const value = match[0];
    if (value.trimStart().startsWith('<?xml ')) {
      if (root || stack.length) throw new Error('Misplaced EC2 XML declaration');
      continue;
    }
    const current = stack.at(-1);
    if (value.startsWith('</')) {
      if (!current || current.name !== value.slice(2, -1).trim()) throw new Error('Invalid EC2 XML nesting');
      stack.pop();
    } else if (value.startsWith('<')) {
      const name = value.match(/^<([\w.-]+)/)?.[1];
      const node = { name, children: [], text: '' };
      if (current) current.children.push(node);
      else if (!root) root = node;
      else throw new Error('Multiple EC2 XML roots');
      if (!value.endsWith('/>')) stack.push(node);
      if (stack.length > 30) throw new Error('EC2 XML is too deeply nested');
    } else if (current) current.text += value;
    else if (value.trim()) throw new Error('Unexpected EC2 XML text');
  }
  if (!root || stack.length) throw new Error('Incomplete EC2 XML');
  return root;
}

const ec2Child = (node, name) => node?.children.find(child => child.name === name);
const ec2Children = (node, name) => node?.children.filter(child => child.name === name) ?? [];
function ec2Text(node, name) {
  return (ec2Child(node, name)?.text ?? '').trim().replace(/&(amp|lt|gt|apos|quot|#\d{1,7}|#x[0-9a-fA-F]{1,6});/g, (full, code) => {
    const named = { amp: '&', lt: '<', gt: '>', apos: "'", quot: '"' };
    if (Object.hasOwn(named, code)) return named[code];
    const hex = code.startsWith('#x');
    const value = parseInt(code.slice(hex ? 2 : 1), hex ? 16 : 10);
    return value > 0 && value <= 0x10ffff && (value < 0xd800 || value > 0xdfff) ? String.fromCodePoint(value) : full;
  });
}

export function parseEc2Inventory(xml, region) {
  const root = ec2Xml(xml);
  if (root.name !== 'DescribeInstancesResponse') throw new Error('Unexpected EC2 response');
  const items = [];
  for (const reservation of ec2Children(ec2Child(root, 'reservationSet'), 'item')) {
    for (const instance of ec2Children(ec2Child(reservation, 'instancesSet'), 'item')) {
      const id = ec2Text(instance, 'instanceId');
      if (!id) continue;
      const nameTag = ec2Children(ec2Child(instance, 'tagSet'), 'item').find(tag => ec2Text(tag, 'key') === 'Name');
      items.push({
        id, region, name: ec2Text(nameTag, 'value') || id,
        state: ec2Text(ec2Child(instance, 'instanceState'), 'name') || 'Unknown',
        size: ec2Text(instance, 'instanceType') || 'Unknown'
      });
    }
  }
  return { items, nextToken: ec2Text(root, 'nextToken') };
}

async function boundedEc2Text(response) {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder();
  let total = 0;
  let output = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return output + decoder.decode();
      total += value.byteLength;
      if (total > 4 * 1024 * 1024) throw new Error('EC2 response exceeds the limit');
      output += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export async function listHostedEc2(credentials, fetcher = fetch) {
  const instances = new Map();
  const timeout = AbortSignal.timeout(12_000);
  let nextToken = '';
  for (let page = 0; page < 10; page++) {
    const params = new URLSearchParams({ Action: 'DescribeInstances', Version: '2016-11-15', MaxResults: '100' });
    if (nextToken) params.set('NextToken', nextToken);
    let response, xml;
    try {
      const signed = await signedEc2Request(credentials, params.toString());
      response = await fetcher(signed, { signal: timeout });
      xml = await boundedEc2Text(response);
    } catch {
      throw new InventoryError('AWS EC2 could not be reached or returned an unreadable response.');
    }
    if (!response.ok) {
      if (/ExpiredToken|InvalidClientTokenId|AuthFailure|UnauthorizedOperation|AccessDenied|UnrecognizedClient/i.test(xml) ||
          response.status === 401 || response.status === 403) {
        throw new InventoryError('AWS rejected access. Check that your temporary session is valid and permits EC2 discovery.', 424, 'credentials');
      }
      if (response.status === 429 || /RequestLimitExceeded|Throttl/i.test(xml)) {
        throw new InventoryError('AWS rate limited discovery. Try again later.', 503);
      }
      throw new InventoryError('AWS returned an inventory error.');
    }
    let parsed;
    try { parsed = parseEc2Inventory(xml, credentials.region); }
    catch { throw new InventoryError('AWS returned an unexpected inventory format.'); }
    for (const instance of parsed.items) instances.set(instance.id, instance);
    nextToken = parsed.nextToken;
    if (!nextToken) return { items: [...instances.values()], limited: false };
  }
  return { items: [...instances.values()], limited: true };
}
