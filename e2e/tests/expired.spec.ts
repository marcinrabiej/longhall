// The full form of an expired request above the terminal dialog (0.16.10, "C"): a question's options with their
// descriptions and previews, read from the request Claude made (the screen shows them cut or not at all); one question
// with a single answer is answered from the form (the option's key from the screen), several questions or multiple
// choice show the content and leave the answer to the screen's options; a plan shows its full text. A dialog without
// a matching request keeps the plain screen view. The dialogs and requests are made up in the test browser
// (../fake.ts) and the keys caught there - nothing reaches anyone's "Waiting for you". One idle test session on the
// local machine (Haiku, effort low, never sent a message), ended at the end. Desktop and phone width.
import { test, expect, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { E2E, missing, sessionTarget } from '../env';
import { shot, guardProtectedSessions, sessPath, sessHref } from '../helpers';
import { STATE } from '../global-setup';
import { fakeLive, fakeRequest, fakeDialog, askInput } from '../fake';

guardProtectedSessions();

let machine = '';
let sid = '';

const PREVIEW = 'Subject: Offer\n\nHello,\nthe full draft text that the terminal never shows.';
const expired = (toolName: string, toolInput: any) => ({ ...fakeRequest({ sessionId: sid, toolName, toolInput }), expiredAt: new Date().toISOString(), by: 'timeout' });
const questionDialog = (question: string, labels: string[]) => fakeDialog({ kind: 'question', question, text: `☐ Drafts\n\n${question}`, options: [...labels, 'Type something.', 'Chat about this'], footer: 'Enter to select · ↑/↓ to navigate · Esc to cancel' });

async function openWith(page: Page, patch: Record<string, any>) {
  const live = await fakeLive(page);
  await page.goto(sessHref(machine, sid));
  await page.reload(); // a new live connection (a hash navigation keeps one opened before the fake)
  await expect(page.locator('.sv-title .badge')).toBeVisible({ timeout: 60_000 });
  live.patchSession(machine, sid, patch);
  await expect(page.getByTestId('tui-dialog')).toBeVisible({ timeout: 30_000 });
  return live;
}

test.describe.serial('full form of an expired request', () => {
  test.afterAll(async ({ browser }) => {
    if (!sid) return;
    const ctx = await browser.newContext({ storageState: STATE, baseURL: E2E.baseUrl });
    await ctx.request.post(sessPath(machine, sid, '/kill'), { data: {} }).catch(() => {});
    await ctx.close();
  });

  test('one question, single answer: descriptions and previews, an option answers with its key from the screen', async ({ page }) => {
    const tgt = sessionTarget(); // 0.16.12: the remote test machine when configured, the local one only outside working hours
    test.skip(!!tgt.why, tgt.why!);
    machine = tgt.machine;
    if (!tgt.remote) mkdirSync(tgt.cwd, { recursive: true });
    const TDIR = tgt.cwd;
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    const r = await page.request.post(`/api/machines/${encodeURIComponent(machine)}/sessions`, { data: { recipe: { cwd: TDIR, name: 'e2e-expired', model: 'haiku', effort: 'low', permissionMode: 'default', remoteControl: false, role: null }, trust: true } });
    expect(r.ok(), `create: ${r.status()} ${await r.text()}`).toBeTruthy();
    sid = (await r.json()).sessionId;
    const input = { questions: [{ question: 'Which draft should I send?', header: 'Drafts', multiSelect: false, options: [{ label: 'Offer', description: 'The offer for the hotel', preview: PREVIEW }, { label: 'Follow-up', description: 'A short reminder' }] }] };
    const live = await openWith(page, { dialog: questionDialog('Which draft should I send?', ['Offer', 'Follow-up']), expiredRequest: expired('AskUserQuestion', input) });
    const form = page.getByTestId('expired-form');
    await expect(form).toBeVisible();
    await expect(form).toContainText('The offer for the hotel');
    await expect(form.getByTestId('opt-preview')).toContainText('the full draft text that the terminal never shows.');
    await expect(page.getByTestId('expired-request')).toContainText('expired');
    await expect(form.getByTestId('expired-opt')).toHaveCount(2);
    await shot(page, 'expired-01-question');
    await form.getByTestId('expired-opt').filter({ hasText: 'Follow-up' }).click();
    await expect(page.getByTestId('tui-dialog')).toHaveCount(0, { timeout: 15_000 });
    expect(live.answers.map(a => ({ kind: a.kind, key: a.body.key }))).toEqual([{ kind: 'dialog', key: '2' }]);
  });

  test('multiple choice and several questions: the content, the answer with the screen options; phone width', async ({ browser }) => {
    test.skip(!sid, 'needs the session of the first test');
    const ctx = await browser.newContext({ storageState: STATE, baseURL: E2E.baseUrl, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const page = await ctx.newPage();
    try {
      const input = askInput('Which drafts should I send?', ['A1', 'B1', 'C1'], true, 'Drafts');
      input.questions[0].options[0] = { ...input.questions[0].options[0], preview: PREVIEW } as any;
      const live = await openWith(page, { dialog: questionDialog('Which drafts should I send?', ['A1', 'B1', 'C1']), expiredRequest: expired('AskUserQuestion', input) });
      const form = page.getByTestId('expired-form');
      await expect(form).toContainText('(multiple choice)');
      await expect(form.getByTestId('expired-opt')).toHaveCount(0);
      await expect(form.getByTestId('expired-opt-static')).toHaveCount(3);
      await expect(form.getByTestId('opt-preview')).toContainText('the full draft text');
      await expect(page.getByTestId('expired-note')).toContainText('Multiple choice');
      const b = await form.boundingBox();
      expect(b!.x + b!.width, 'the form inside the screen').toBeLessThanOrEqual(390);
      await shot(page, 'expired-02-multi-phone');
      // the screen's options still answer (one key at a time)
      await page.locator('.tui-options [data-option="2"]').click();
      await expect.poll(() => live.answers.length).toBe(1);
      expect(live.answers[0].body.key).toBe('2');
    } finally { await ctx.close(); }
  });

  test('a plan: the full text above the screen options; a dialog without a request: the plain screen view', async ({ page }) => {
    test.skip(!sid, 'needs the session of the first test');
    await page.setViewportSize({ width: 1280, height: 800 });
    const plan = '## Plan\n\n1. Add `reverse(s)` to text.js\n2. Test with the empty string\n\n' + Array.from({ length: 30 }, (_, i) => `- detail line ${i + 1}`).join('\n') + '\n\nLast line of the plan.';
    const live = await openWith(page, { dialog: fakeDialog({ kind: 'plan', question: 'Would you like to proceed?', text: 'Ready to code?\n\nHere is Claude\'s plan: (cut on the screen)', options: ['Yes, and auto-accept edits', 'Yes, and manually approve edits', 'No, keep planning'] }), expiredRequest: expired('ExitPlanMode', { plan }) });
    const form = page.getByTestId('expired-form');
    await expect(form).toContainText('Last line of the plan.');
    await shot(page, 'expired-03-plan');
    live.patchSession(machine, sid, { dialog: fakeDialog({ kind: 'permission', question: 'Do you want to proceed?', text: 'Bash command\n\n  date\n\nDo you want to proceed?', options: ['Yes', 'No'] }), expiredRequest: null });
    await expect(page.getByTestId('tui-dialog')).toContainText('Bash command', { timeout: 15_000 });
    await expect(page.getByTestId('expired-form')).toHaveCount(0);
  });

  test('a dialog without a request, with an option preview from the terminal frame: the preview apart, clean option labels', async ({ page }) => {
    test.skip(!sid, 'needs the session of the first test');
    await page.setViewportSize({ width: 1280, height: 800 });
    const d = questionDialog('Draft to Ms. Example. Full text in the preview. What should I do?', ['Send', 'Not yet', 'Delete draft']);
    (d.options[0] as any).preview = PREVIEW;
    await openWith(page, { dialog: d, expiredRequest: null });
    const pv = page.getByTestId('tui-preview');
    await expect(pv).toContainText('Preview of option 1');
    await expect(pv).toContainText('the full draft text that the terminal never shows.');
    await expect(page.locator('.tui-options [data-option="1"]')).toHaveText(/^\s*1\s*Send\s*$/);
    await shot(page, 'expired-04-screen-preview');
  });
});
