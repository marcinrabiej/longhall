// Claude Code tool input schemas (pattern from claude-code-viewer, MIT: one Zod schema per tool, raw view on mismatch).
// Unknown fields pass through - new Claude Code versions don't break the view.
import { z } from 'zod';

export const BashInput = z.object({ command: z.string(), description: z.string().optional(), timeout: z.number().optional(), run_in_background: z.boolean().optional() }).passthrough();
export const EditInput = z.object({ file_path: z.string(), old_string: z.string(), new_string: z.string(), replace_all: z.boolean().optional() }).passthrough();
export const MultiEditInput = z.object({ file_path: z.string(), edits: z.array(z.object({ old_string: z.string(), new_string: z.string(), replace_all: z.boolean().optional() })) }).passthrough();
export const WriteInput = z.object({ file_path: z.string(), content: z.string() }).passthrough();
export const ReadInput = z.object({ file_path: z.string(), offset: z.number().optional(), limit: z.number().optional(), pages: z.string().optional() }).passthrough();
export const GrepInput = z.object({ pattern: z.string(), path: z.string().optional(), glob: z.string().optional(), type: z.string().optional(), output_mode: z.string().optional() }).passthrough();
export const GlobInput = z.object({ pattern: z.string(), path: z.string().optional() }).passthrough();
export const TodoWriteInput = z.object({ todos: z.array(z.object({ content: z.string(), status: z.string(), activeForm: z.string().optional() }).passthrough()) }).passthrough();
export const TaskInput = z.object({ description: z.string().optional(), prompt: z.string().optional(), subagent_type: z.string().optional(), model: z.string().optional() }).passthrough();
export const WebFetchInput = z.object({ url: z.string(), prompt: z.string().optional() }).passthrough();
export const WebSearchInput = z.object({ query: z.string() }).passthrough();
export const AskUserQuestionInput = z.object({
  questions: z.array(z.object({ question: z.string(), header: z.string().optional(), multiSelect: z.boolean().optional(), options: z.array(z.object({ label: z.string(), description: z.string().optional(), preview: z.string().optional() }).passthrough()).default([]) }).passthrough()),
  answers: z.record(z.string(), z.string()).optional(),
}).passthrough();
export const ExitPlanModeInput = z.object({ plan: z.string() }).passthrough();
export const NotebookEditInput = z.object({ notebook_path: z.string(), new_source: z.string().optional(), cell_id: z.string().optional(), edit_mode: z.string().optional() }).passthrough();

export function parse<T extends z.ZodTypeAny>(schema: T, input: unknown): z.infer<T> | null {
  const r = schema.safeParse(input);
  return r.success ? r.data : null;
}
