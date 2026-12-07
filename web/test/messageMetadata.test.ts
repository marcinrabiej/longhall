import { test } from 'node:test';
import assert from 'node:assert/strict';
import { messageMetadata } from '../src/messageMetadata.ts';

const metadata = '<oai-mem-citation>\n<citation_entries>\nMEMORY.md:1-2|note=[test context]\n</citation_entries>\n<rollout_ids>\nsynthetic-rollout\n</rollout_ids>\n</oai-mem-citation>';
test('Codex references become readable metadata without raw wrapper or rollout IDs', () => {
  assert.deepEqual(messageMetadata(`The result.\n\n${metadata}`), { text: 'The result.', references: ['MEMORY.md:1-2 — test context'] });
});
test('code examples, incomplete metadata, ordinary XML and prose after a citation remain intact', () => {
  for (const text of [`Example:\n\`\`\`xml\n${metadata}`, `Example:\n~~~xml\n${metadata}`, `\`\`\`xml\n${metadata}\n\`\`\``, '<oai-mem-citation>unfinished', '<approval>yes</approval>', `${metadata}\nQuoted above, do not hide it.`]) assert.deepEqual(messageMetadata(text), { text, references: [] });
});
