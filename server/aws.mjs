import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { InventoryError } from './digitalocean.mjs';

const run = promisify(execFile);

export function parseRegions(value = '') {
  const regions = [...new Set(value.split(',').map(region => region.trim()).filter(Boolean))];
  if (regions.length > 10 || regions.some(region => !/^[a-z]{2}(?:-[a-z0-9]+)+-[0-9]+$/.test(region))) {
    throw new InventoryError('Set up to 10 valid AWS region names in OPSDECK_AWS_REGIONS.', 503);
  }
  return regions;
}

export async function describeInstances(region, runner = run) {
  let stdout;
  const env = { ...process.env };
  delete env.DIGITALOCEAN_TOKEN;
  delete env.OPSDECK_GITHUB_TOKEN;
  try {
    ({ stdout } = await runner('aws', [
      'ec2', 'describe-instances', '--region', region, '--output', 'json', '--no-cli-pager',
      '--no-cli-auto-prompt', '--page-size', '100', '--max-items', '1000',
      '--cli-connect-timeout', '6', '--cli-read-timeout', '8'
    ], { timeout: 25_000, maxBuffer: 16 * 1024 * 1024, env }));
  } catch (error) {
    if (error?.code === 'ENOENT') throw new InventoryError('Install AWS CLI v2 on the local server.', 503);
    if (/ExpiredToken|UnauthorizedOperation|AccessDenied|Unable to locate credentials|Error loading SSO/i.test(error?.stderr ?? '')) {
      throw new InventoryError('AWS credentials expired or lack EC2 inventory access.');
    }
    throw new InventoryError('AWS EC2 inventory could not be loaded for this region.');
  }
  let payload;
  try { payload = JSON.parse(stdout); } catch { throw new InventoryError('AWS returned unreadable EC2 inventory.'); }
  if (!Array.isArray(payload?.Reservations)) throw new InventoryError('AWS returned an unexpected EC2 inventory format.');
  const instances = new Map();
  for (const group of payload.Reservations) {
    if (!Array.isArray(group?.Instances)) continue;
    for (const instance of group.Instances) {
      if (typeof instance?.InstanceId !== 'string') continue;
      const tags = Array.isArray(instance.Tags) ? instance.Tags : [];
      instances.set(instance.InstanceId, {
        id: instance.InstanceId,
        name: tags.find(tag => tag?.Key === 'Name')?.Value || instance.InstanceId,
        region,
        state: instance.State?.Name || 'unknown',
        size: instance.InstanceType || 'Unknown'
      });
    }
  }
  return { instances: [...instances.values()], limited: Boolean(payload.NextToken) };
}

export async function listEc2(rawRegions, runner = run) {
  const regions = parseRegions(rawRegions);
  if (!regions.length) throw new InventoryError('Set OPSDECK_AWS_REGIONS to enable AWS discovery.', 503);
  const results = [];
  for (let index = 0; index < regions.length; index += 3) {
    const batch = await Promise.allSettled(regions.slice(index, index + 3).map(region => describeInstances(region, runner)));
    batch.forEach((result, offset) => {
      const region = regions[index + offset];
      results.push(result.status === 'fulfilled'
        ? { region, ...result.value }
        : { region, error: result.reason instanceof InventoryError ? result.reason.message : 'EC2 discovery failed.' });
    });
  }
  return { regions: results };
}
