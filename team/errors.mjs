export class TeamError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function requireRow(row, message = 'Resource not found.') {
  if (!row) throw new TeamError(404, message);
  return row;
}
