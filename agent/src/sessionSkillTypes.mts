export interface SessionSkill {
  id: string | null;
  name: string;
  scope: 'role' | 'global' | 'project';
  directory: string;
  hash: string | null;
  delivery: 'plugin' | 'native' | 'file' | 'inline';
  invocation?: string;
  files: string[];
  skipped: string[];
}

export interface SessionSkillSnapshot {
  at: string;
  phase: 'start' | 'resume';
  tool: 'claude' | 'codex' | 'antigravity';
  skills: SessionSkill[];
  notes: string[];
  instructionsFrom: string[];
}

export interface SkillRead {
  directory: string;
  file: string;
  line: number;
  callId: string;
}
