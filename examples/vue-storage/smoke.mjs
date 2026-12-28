// npm run smoke: use the production Vue build and real Chrome, with no local stand-ins for the player or Core.
import assert from 'node:assert/strict';
import { preview } from 'vite';
import { chromium } from 'playwright-core';

const server = await preview({ preview: { host: '127.0.0.1', port: 0, open: false } });
let browser;
try {
  browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chrome', headless: true,
    args: ['--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 980, height: 760 } });
  const errors = [], failed = [], packs = new Set();
  page.on('pageerror', e => { errors.push(e.message); console.error('page error', e.stack); });
  page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') console.log(m.type(), m.text().slice(0, 420)); });
  page.on('response', r => {
    if (r.status() >= 400) { failed.push([r.status(), r.url()]); console.log('HTTP', r.status(), r.url()); }
    if (r.ok() && r.url().endsWith('.pack')) packs.add(r.url());
  });
  page.on('requestfailed', r => console.log('request failed', r.url(), r.failure()?.errorText));
  const state = () => page.locator('#status').getAttribute('data-state');
  const wait = async (...states) => {
    await page.waitForFunction(states => [...states, 'error'].includes(document.querySelector('#status')?.dataset.state), states,
      { timeout: 120000 });
    if (await state() === 'error') throw Error(await page.locator('.message').innerText());
  };
  // Sample the composited stage instead of reading a discarded WebGL back buffer. Do not persist captures.
  async function pixels(label) {
    await page.locator('#mount canvas').first().waitFor({ state: 'visible', timeout: 15000 });
    const image = await page.locator('#stage').screenshot({ timeout: 18000 });
    const result = await page.evaluate(async base64 => {
      const img = new Image(); img.src = `data:image/png;base64,${base64}`; await img.decode();
      const ctx = document.createElement('canvas').getContext('2d');
      // Sample a square around the model, not the pale margins on either side of the character.
      const crop = document.querySelector('#stage').classList.contains('model') ? img.height * 0.54 : img.width;
      ctx.drawImage(img, (img.width - crop) / 2, 0, crop, img.height, 0, 0, 200, 90);
      const data = ctx.getImageData(0, 0, 200, 90).data, colors = new Set();
      let bright = 0, dark = 0, hash = 0;
      for (let i = 0; i < data.length; i += 4) {
        const [r, g, b] = data.subarray(i, i + 3);
        colors.add(((r >> 4) << 8) + ((g >> 4) << 4) + (b >> 4));
        if (r + g + b > 420) bright++;
        if (r + g + b < 300) dark++;
        hash = (Math.imul(hash, 31) + r + 3 * g + 7 * b) | 0;
      }
      return { colors: colors.size, bright, dark, hash };
    }, image.toString('base64'));
    console.log(label, JSON.stringify(result));
    assert.ok(result.colors > 30 && result.dark > 50 && result.bright > 50, `${label}: blank or incomplete frame`);
    return result.hash;
  }
  const cases = process.argv.slice(2);
  const check = async (name, run) => {
    if (cases.length && !cases.includes(name)) return;
    try {
      await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`, { waitUntil:'domcontentloaded' });
      await wait('idle'); await run(); console.log('PASS', name);
    } catch (e) {
      console.error('FAIL', name, e.message, await page.locator('#status').textContent({timeout:2000}).catch(() => 'no status'));
      process.exitCode = 1;
    }
  };
  await check('indexes', async () => {
    for (const region of ['tw', 'jp']) {
      if (region !== 'tw') await page.selectOption('#region', region);
      await wait('idle'); const count = await page.locator('#episode option').count();
      console.log(region, count); assert.ok(count > 0);
    }
  });
  await check('story', async () => {
    // A voice-only after-live talk. No music or videos in this episode.
    assert.equal(await page.inputValue('#episode'), '10109');
    await page.click('#load'); await wait('ready');
    await page.selectOption('#lang','ja'); await wait('ready');
    await page.selectOption('#lang','zh-Hans'); await wait('ready');
    await page.click('#play');
    await page.waitForFunction(() => document.querySelector('#caption').textContent.trim() || document.querySelector('#status').dataset.state === 'error', null, {timeout:45000});
    await wait('playing','ended');
    console.log('caption characters', (await page.innerText('#caption')).length);
    if (await state() === 'playing') { await page.click('#play'); await wait('ready'); }
    await pixels('TW 10109');
    if (await state() === 'ready') { await page.click('#play'); await page.click('#next'); }
    await wait('ended');
  });
  for (const [region, id] of [['tw', '10609'], ['jp', '10953']]) {
    await check(region, async () => {
      if (region !== 'tw') { await page.selectOption('#region', region); await wait('idle'); }
      await page.selectOption('#episode', id);
      await page.check('#visualOnly');
      await page.click('#load'); await wait('ready'); await page.click('#play');
      const advance = async previous => {
        await page.waitForFunction(prev => {
          const el = document.querySelector('#caption');
          return (el.textContent.trim() && el.textContent !== prev) || document.querySelector('#status').dataset.state === 'error';
        }, previous, { timeout: 90000 });
        await wait('playing');
        return page.locator('#caption').textContent();
      };
      const line = await advance('');
      await page.click('#play'); await wait('ready');
      await pixels(`${region} ${id}`);
      await page.click('#play'); await wait('playing');
      for (let i = 0; i < 4 && await page.locator('#caption').textContent() === line; ++i) {
        await page.click('#next');
        await page.evaluate(() => new Promise(resolve => { let n=0; const step=()=>++n>8?resolve():requestAnimationFrame(step);step(); }));
      }
      console.log('dialogue lengths', line.length, (await advance(line)).length);
    });
  }
  await check('model', async () => {
    await page.click('#model'); await wait('idle');
    console.log('model count',await page.locator('#modelId option').count());
    await page.click('#load'); await wait('ready');
    const first = await pixels('model');
    const available = await page.locator('#motion option').allTextContents();
    console.log('motion count',available.length);
    const current = await page.inputValue('#motion');
    const next = available.find(a => a !== current && a.includes('check')) ?? available.find(a => a !== current);
    assert.ok(next);
    await page.selectOption('#motion',next);
    assert.equal(await page.inputValue('#motion'), next);
    assert.ok((await page.innerText('#caption')).includes(next));
    await page.evaluate(() => new Promise(resolve => {let count=0; const step=()=>++count>10?resolve():requestAnimationFrame(step);step();}));
    assert.notEqual(await pixels('after motion'),first); await wait('ready');
  });
  console.log('Chrome',browser.version(),'distinct packs',packs.size,'HTTP failures',failed.length,'uncaught errors',errors.length);
  if (errors.length || failed.length) process.exitCode = 1;
} finally {
  await browser?.close();
  await new Promise(resolve => server.httpServer.close(resolve));
}