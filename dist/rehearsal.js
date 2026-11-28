export const restoreSource = 'orders-pg';
export const restoreTarget = 'orders-pg-drill-isolated';
export const recoveryPoints = {
  '10:35': '24 Nov 2026 · 10:35 UTC',
  '10:40': '24 Nov 2026 · 10:40 UTC'
};

export function createRehearsals() {
  return {
    restore: { stage: 'Ready', recovery: '10:40' },
    maintenance: {
      started: false,
      hosts: [
        { id: 'sandbox-01', status: 'Ready', attempts: 0, detail: 'API sandbox' },
        { id: 'sandbox-02', status: 'Ready', attempts: 0, detail: 'Worker sandbox' },
        { id: 'sandbox-03', status: 'Ready', attempts: 0, detail: 'Scheduler sandbox' }
      ]
    }
  };
}

export function restoreStep(drill, step, value) {
  if (step === 'start' && drill.stage === 'Ready' && Object.hasOwn(recoveryPoints, value)) {
    Object.assign(drill, { stage: 'Restored', recovery: value });
    return 'Isolated sample target created';
  }
  if (step === 'validate' && drill.stage === 'Restored') {
    drill.stage = 'Validated';
    return 'Integrity, app checks, and masking passed';
  }
  if (step === 'request' && drill.stage === 'Validated') {
    Object.assign(drill, { stage: 'Awaiting approval', requestedBy: 'operator' });
    return 'Cutover requested for ' + restoreTarget;
  }
  if (step === 'approve' && drill.stage === 'Awaiting approval') {
    if (value !== 'reviewer' || value === drill.requestedBy) throw new Error('The requesting operator cannot approve cutover.');
    Object.assign(drill, { stage: 'Approved', approvedBy: value });
    return 'Independent reviewer approved cutover';
  }
  if (step === 'cutover' && drill.stage === 'Approved' && drill.approvedBy === 'reviewer') {
    drill.stage = 'Succeeded';
    return 'Sample cutover completed';
  }
  throw new Error('Complete the prior restore step before continuing.');
}

export function maintenanceStep(drill, step, id) {
  const hosts = drill.hosts;
  if (step === 'run' && !drill.started) {
    const outcomes = [
      ['Succeeded', 'Restart and health check passed'],
      ['Failed', 'Restart was rejected before execution'],
      ['Unknown', 'No confirmation received after restart request']
    ];
    drill.started = true;
    hosts.forEach((host, index) => {
      const [status, detail] = outcomes[index];
      Object.assign(host, { status, detail, attempts: 1 });
    });
    return 'Restart rehearsal returned three outcomes';
  }
  const host = hosts.find(item => item.id === id);
  if (step === 'retry' && host?.status === 'Failed') {
    Object.assign(host, { status: 'Succeeded', detail: 'Retry health check passed', attempts: host.attempts + 1 });
    return 'Retried failed restart on ' + host.id;
  }
  if (step === 'reconcile' && host?.status === 'Unknown') {
    Object.assign(host, { status: 'Succeeded', detail: 'Host check confirmed the original restart had completed' });
    return 'Reconciled original attempt on ' + host.id;
  }
  throw new Error('Retry is available only for a confirmed failure. Reconcile an unknown outcome first.');
}
