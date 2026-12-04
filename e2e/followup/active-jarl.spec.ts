import { test, expect } from '@playwright/test';
for (const width of [1440, 320]) test(`choose and transfer active Jarl across tabs at ${width}px`, async ({ browser, baseURL }) => {
 const ctx=await browser.newContext({baseURL,viewport:{width,height:900}});
 await ctx.addCookies([{name:'longhall_sid',value:'synthetic-mobile-panel-session',url:baseURL!,httpOnly:true,sameSite:'Strict'}]);
 const page=await ctx.newPage(), peer=await ctx.newPage();
 const writes:string[]=[];page.on('request',r=>{if(r.method()==='POST')writes.push(new URL(r.url()).pathname);});
 const current=await (await page.request.get('/api/settings/coordinator')).json();
 // Start each width with the other session selected, using the real fixture API.
 await page.request.post('/api/settings/coordinator',{data:{machine:'test-node',sessionId:'jarl-next',expectedRevision:current.selection?.revision??0,confirm:true}});
 await page.goto('/#/s/test-node/jarl-first');await expect(page.locator('.composer-wrap')).toBeVisible();await peer.goto('/');
 if(width===320)await peer.getByRole('button',{name:'Menu',exact:true}).click();
 if(!await page.getByTestId('session-panel').isVisible())await page.getByTestId('toggle-panel').click();
 if(!await page.getByTestId('session-role-choice').isVisible())await page.getByTestId('role-settings').getByRole('button',{name:/Role/}).click();
 const make=page.getByTestId('make-active-jarl');await expect(make).toBeEnabled();
 await make.click();await expect(page.getByRole('dialog')).toContainText('Already queued messages keep their original recipient');
 await page.getByRole('button',{name:'Cancel',exact:true}).last().click();
 expect(writes.filter(p=>p==='/api/settings/coordinator')).toHaveLength(0);
 await make.click();await page.getByRole('button',{name:'Make active Jarl',exact:true}).click();
 await expect(make).toHaveText('Active Jarl');
 const top=peer.getByTestId('active-coordinator');await expect(top.locator('[data-session="jarl-first"]')).toBeVisible();
 await expect(peer.getByTestId('pinned').locator('[data-session="jarl-first"]')).toHaveCount(0);
 const boxes=await Promise.all([top.boundingBox(),peer.getByTestId('pinned').boundingBox()]);expect(boxes[0]!.y).toBeLessThan(boxes[1]!.y);
 // The coordinator stays visible even if another provider is selected.
 await peer.locator('[data-tool-filter="claude"]').click();await expect(top.locator('[data-session="jarl-first"]')).toBeVisible();
 await peer.getByTestId('choose-jarl').click();await peer.locator('#active-jarl-choice').selectOption('test-node/jarl-next');
 await peer.screenshot({path:`screenshots/active-jarl-picker-${width}.png`});
 expect(await peer.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
 await peer.getByTestId('confirm-jarl-choice').click();await peer.getByRole('button',{name:'Make active Jarl',exact:true}).click();
 await expect(top.locator('[data-session="jarl-next"]')).toBeVisible();
 await expect(make).toBeEnabled();
 await peer.reload();if(width===320)await peer.getByRole('button',{name:'Menu',exact:true}).click();await expect(peer.getByTestId('active-coordinator').locator('[data-session="jarl-next"]')).toBeVisible();
 expect(writes.filter(p=>/\/(set|restart|kill)$/.test(p))).toHaveLength(0);
 await ctx.close();
});
