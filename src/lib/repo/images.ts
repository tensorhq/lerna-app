/**
 * Images a README may show from the repo itself. SVG can carry script: it is shown only through <img> (no script
 * runs there) and served with a sandboxing CSP, so opening its URL directly runs nothing either.
 */
export const REPO_IMAGE_TYPES: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
};
export const repoImageType = (path: string): string | null =>
  REPO_IMAGE_TYPES[path.slice(path.lastIndexOf('.') + 1).toLowerCase()] ?? null;

