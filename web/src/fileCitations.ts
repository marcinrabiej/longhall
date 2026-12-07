/** Render Codex source directives as readable paths; leave quoted code untouched. */
export function fileCitations(text: string): string {
  let fence = '';
  return text.split('\n').map(line => {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (marker[1][0] === fence[0] && marker[1].length >= fence.length) fence = '';
      return line;
    }
    if (fence) return line;
    return line.split(/(`+[^`]*`+)/g).map((part, i) => i % 2 ? part : part.replace(/:{1,2}codex-file-citation\{([^{}\n]+)\}/g, (original, attrs: string) => {
      const path = /(?:^|\s)path="([^"\n]+)"/.exec(attrs)?.[1];
      if (!path || !path.startsWith('/') || path.includes('`')) return original;
      return '`' + path + '`';
    })).join('');
  }).join('\n');
}
