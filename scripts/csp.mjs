// The page Content Security Policy. The build writes it into dist/index.html and the smoke test checks it.
export const contentSecurityPolicy = "default-src 'none'; script-src 'self'; worker-src 'self'; style-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'";
