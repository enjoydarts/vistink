import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { openChromium } from "../src/render/local-chromium.ts";

test("the firmware setup page selects scanned SSIDs, posts same-origin JSON, and clears credentials", async () => {
  const source = await readFile(
    new URL("../../firmware/include/setup_page.h", import.meta.url),
    "utf8",
  );
  const html = /R"HTML\(([\s\S]*)\)HTML"/.exec(source)?.[1];
  assert.ok(html);
  const logo = await readFile(
    new URL("../assets/brand/logo-240.png", import.meta.url),
  );

  const address = "http://192.168.4.1";
  const scannedSsid = '合成 <fixture>"';
  let scanResponse: { status: number; json?: string[] } = {
    status: 200,
    json: [scannedSsid, "backup-network"],
  };
  const browser = await openChromium();
  try {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
    });
    await page.route("**/*", (route) => {
      const url = route.request().url();
      if (url === address + "/")
        return route.fulfill({
          contentType: "text/html; charset=utf-8",
          headers: {
            "Content-Security-Policy":
              "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
          },
          body: html,
        });
      if (url === address + "/networks") return route.fulfill(scanResponse);
      if (url === address + "/brand-logo.png")
        return route.fulfill({ contentType: "image/png", body: logo });
      if (url === address + "/settings")
        return route.fulfill({ status: 200, body: "Saved\n" });
      return route.abort();
    });
    await page.goto(address);
    const wordmark = page.getByRole("img", { name: "Vistink", exact: true });
    await wordmark.waitFor();
    assert.equal(
      await wordmark.evaluate((img) =>
        img instanceof HTMLImageElement ? img.naturalWidth : 0,
      ),
      240,
    );
    const add = page.getByRole("button", { name: "Wi-Fiを追加" });
    for (let i = 0; i < 4; i++) await add.click();
    const ssids = page.getByLabel("SSID（手入力可）", { exact: true });
    const detected = page.getByLabel(/^検出したWi-Fi/);
    assert.equal(await ssids.count(), 5);
    assert.equal(await add.isDisabled(), true);
    for (let i = 0; i < 3; i++)
      await page.getByRole("button", { name: "削除" }).last().click();

    for (const name of [
      "APIオリジン",
      "端末ID",
      "端末トークン",
      "TLSのCA証明書（PEM）",
    ]) {
      assert.equal(await page.getByLabel(name, { exact: true }).count(), 0);
    }
    await detected.first().selectOption({ label: scannedSsid });
    assert.equal(await ssids.first().inputValue(), scannedSsid);
    await detected.last().selectOption("backup-network");
    await ssids.last().fill("hidden-backup");
    assert.equal(await detected.last().inputValue(), "");
    await page.getByLabel("WPA2パスワード").first().fill("fixture-password");
    await page.getByLabel("WPA2パスワード").last().fill("backup-password");
    const pending = page.waitForRequest(address + "/settings");
    await page.getByRole("button", { name: "保存する" }).click();
    const request = await pending;
    assert.equal(request.method(), "POST");
    assert.equal(await request.headerValue("origin"), address);
    assert.equal(await request.headerValue("content-type"), "application/json");
    assert.ok(request.postDataBuffer()!.byteLength < 8192);
    assert.deepEqual(request.postDataJSON(), {
      wifi: [
        { ssid: scannedSsid, password: "fixture-password" },
        { ssid: "hidden-backup", password: "backup-password" },
      ],
    });
    await page.getByText("保存しました。元のWi-Fiに戻れます。").waitFor();
    assert.equal(await page.getByLabel("WPA2パスワード").inputValue(), "");
    for (const fixture of [
      {
        response: { status: 200, json: [] },
        message: "Wi-Fiが見つかりませんでした。",
      },
      { response: { status: 503 }, message: "Wi-Fiを検出できませんでした。" },
    ]) {
      scanResponse = fixture.response;
      const scan = page.waitForResponse(address + "/networks");
      await page.reload();
      await scan;
      await page
        .getByText(fixture.message, { exact: true })
        .waitFor({ timeout: 3000 });
      assert.equal(await detected.isVisible(), false);
      await ssids.fill("hidden-fallback");
      assert.equal(await ssids.inputValue(), "hidden-fallback");
    }
  } finally {
    await browser.close();
  }
});
