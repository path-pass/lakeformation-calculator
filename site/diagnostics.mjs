export function msg(code, params = {}) {
  return { code, params };
}

export function isDiagnostic(value) {
  return value !== null && typeof value === 'object' && typeof value.code === 'string' && value.params !== undefined;
}

export class DiagnosticError extends Error {
  constructor(diagnostic) {
    const issues = Array.isArray(diagnostic) ? diagnostic : [diagnostic];
    const { code, params } = issues[0];
    super(code);
    this.name = 'DiagnosticError';
    this.code = code;
    this.params = params;
    this.issues = issues;
  }
}
