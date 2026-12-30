// Clicks through the one-file demo in a real browser. The demo is only published when this passes.
//   npm run test:demo -- ../data/linewalk.html
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

const address = pathToFileURL(resolve(process.argv[2] ?? "../data/linewalk.html")).href;
const browser = await chromium.launch({
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
});

async function open(width, height) {
  // Reduced motion: the camera jumps instead of flying, so the test does not have to wait for it.
  const context = await browser.newContext({ viewport: { width, height }, reducedMotion: "reduce" });
  const page = await context.newPage();
  const errors = [];
  page.setDefaultTimeout(60_000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(address);
  await page.waitForSelector(".costs");
  await page.waitForSelector(".label.machine >> visible=true");
  return { page, errors };
}

const steps = {
  async "rewind to a cause, then replay without it"() {
    const { page, errors } = await open(960, 640);
    const cost = Number(await page.locator(".costs li b").first().innerText());
    await page.click("text=Rewind to the cause");
    while ((await page.locator(".floor.rewind").count()) > 0) await page.click(".caption .go");
    const [happened, without] = (await page.locator(".caption dd").allInnerTexts()).map(Number);
    assert.equal(happened - without, cost, "the two counters must differ by the cost in the list");
    await page.click("text=Back to the factory");
    await page.click(".label.machine >> visible=true >> nth=0");
    await page.waitForSelector(".machine-panel svg");
    assert.deepEqual(errors, []);
  },
  async "read the records of a late order and jump to the floor"() {
    const { page, errors } = await open(960, 640);
    await page.click("nav >> text=Late orders");
    const order = (await page.locator(".story h1").innerText()).split(" ")[0];
    await page.click(".tag button >> nth=0");
    assert.ok((await page.locator(".evidence section").count()) > 0, "a cause must have records");
    await page.keyboard.press("Escape");
    await page.click("text=Rewind on the factory floor");
    await page.waitForSelector(".floor.rewind");
    assert.match(await page.locator(".caption h1").innerText(), new RegExp(`^${order} is `));
    assert.deepEqual(errors, []);
  },
  async "suggest and approve an action"() {
    const { page, errors } = await open(960, 640);
    await page.click("nav >> text=Late orders");
    await page.click(".advice button");
    await page.click("text=Open actions");
    await page.click("text=Approve");
    await page.waitForSelector(".actions .approved");
    assert.deepEqual(errors, []);
  },
  async "both factories fit on a phone"() {
    const { page, errors } = await open(390, 844);
    for (const factory of [0, 1]) {
      await page.selectOption(".top select", { index: factory });
      for (const tab of ["Factory floor", "Late orders", "Records to check", "Actions"]) {
        await page.click(`nav >> text=${tab}`);
        await page.waitForSelector(".costs, main");
        const extra = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        assert.ok(extra <= 0, `${tab} is ${extra} pixels too wide`);
      }
    }
    assert.deepEqual(errors, []);
  },
};

// One after another: without a graphics card, several 3D pages at once slow each other down until clicks time out.
let failed = 0;
for (const [name, run] of Object.entries(steps)) {
  const begin = Date.now();
  try {
    await run();
    console.log(`ok      ${name} (${Math.round((Date.now() - begin) / 1000)} s)`);
  } catch (e) {
    failed++;
    console.error(`FAILED  ${name}\n${e.stack}`);
  }
  await Promise.all(browser.contexts().map((c) => c.close()));
}
await browser.close();
process.exit(failed ? 1 : 0);
