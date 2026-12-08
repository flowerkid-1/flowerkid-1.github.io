export function withBase(path = ''): string {
  const base = import.meta.env.BASE_URL.replace(/\/$/, '');
  return `${base}/${path.replace(/^\//, '')}`;
}

export function postUrl(id: string): string {
  const slug = id.split('/').map(encodeURIComponent).join('/');
  return withBase(`blog/${slug}/`);
}
