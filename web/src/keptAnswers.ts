// 0.29.8: answers kept for api({revalidate}) calls, by path: the hub's ETag and the parsed body, in memory only. The
// tag goes back as If-None-Match; an unchanged answer comes as 304 without a body and the kept value is used again.

const kept = new Map<string, { etag: string; value: unknown }>();

/** The tag to send with the next request of this path (none: nothing kept). */
export const keptTag = (path: string): string | undefined => kept.get(path)?.etag;

/** The kept value for a 304 answer to a request that carried `tag`; undefined when there is nothing to reuse. */
export function keptValue(path: string, status: number, tag: string | undefined): { value: unknown } | undefined {
  const k = kept.get(path);
  return status === 304 && tag !== undefined && k?.etag === tag ? { value: k.value } : undefined;
}

/** After a good answer: keeps it under the answer's tag; an answer without a tag is not kept. */
export function keep(path: string, etag: string | null | undefined, value: unknown) {
  if (etag) kept.set(path, { etag, value }); else kept.delete(path);
}
