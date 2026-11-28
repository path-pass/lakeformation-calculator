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

export function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    const location = /\bline (\d+) column (\d+)\)?(?: of the JSON data)?$/i.exec(error.message);
    if (location) throw new DiagnosticError(msg('input.jsonSyntaxAt', { line: Number(location[1]), column: Number(location[2]) }));
    const position = /\bat position (\d+)$/.exec(error.message)?.[1];
    if (position !== undefined || error.message === 'Unexpected end of JSON input') {
      const lines = text.slice(0, position === undefined ? text.length : Number(position)).split(/\r\n|\r|\n/);
      throw new DiagnosticError(msg('input.jsonSyntaxAt', { line: lines.length, column: lines.at(-1).length + 1 }));
    }
    throw new DiagnosticError(msg('input.jsonSyntax'));
  }
}
