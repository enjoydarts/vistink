#pragma once

namespace vistink {

constexpr char kSetupPage[] = R"HTML(<!doctype html>
<html lang="ja">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Vistink 設定</title>
<style>
:root { color-scheme: light; font-family: system-ui, sans-serif; color: #151914; background: #f5f5ef; }
* { box-sizing: border-box; }
body { margin: 0 auto; max-width: 38rem; padding: 1.25rem; }
h1 { margin: 0 0 .25rem; }
p { margin: .4rem 0 1rem; }
fieldset { border: 1px solid #c8ccc4; border-radius: .5rem; padding: 1rem; margin: 0 0 1rem; background: #fff; }
legend { font-weight: 650; }
label:not([hidden]) { display: block; margin: .65rem 0; font-weight: 570; }
input, textarea, select, button { font: inherit; padding: .55rem; border: 1px solid #7d877a; border-radius: .25rem; }
input, textarea, select { display: block; width: 100%; margin-top: .25rem; }
button { cursor: pointer; background: white; color: inherit; }
.row { padding-bottom: .65rem; margin-bottom: .65rem; border-bottom: 1px solid #dadfd6; }
#save { background: #235235; color: white; border-color: #235235; }
#status { min-height: 1.5rem; margin: .75rem 0; }
</style>
<main>
<h1>Vistink 設定</h1>
<p>接続先とWi-Fiを登録してください。保存すると設定用Wi-Fiが終了します。</p>
<form id="settings" method="post" autocomplete="off">
  <fieldset>
    <legend>Wi-Fi</legend>
    <p>接続先には2.4 GHzのWPA2-PSK（AES）が必要です。</p>
    <p id="scan-status" role="status">周囲のWi-Fiを確認中…</p>
    <div id="networks"></div>
    <button id="add" type="button">Wi-Fiを追加</button>
  </fieldset>
  <fieldset>
    <legend>接続先</legend>
    <label>APIオリジン<input type="url" name="origin" placeholder="https://api.example.invalid" maxlength="267" required></label>
    <label>端末ID<input name="deviceId" maxlength="64" pattern="[A-Za-z0-9_\-]{1,64}" required></label>
    <label>端末トークン<input type="password" name="token" minlength="43" maxlength="43" required></label>
    <label>TLSのCA証明書（PEM）<textarea name="ca" rows="4" maxlength="4096" required></textarea></label>
  </fieldset>
  <fieldset>
    <legend>更新</legend>
    <label>確認間隔（分）<input type="number" name="updateMinutes" min="15" max="180" value="60" required></label>
    <label>夜間停止の開始（JST）<input type="time" name="quietStart"></label>
    <label>夜間停止の終了（JST）<input type="time" name="quietEnd"></label>
    <p>夜間停止を使う場合は両方入力してください。</p>
  </fieldset>
  <button id="save">保存する</button>
  <p id="status" role="status"></p>
</form>
<template id="profile">
  <div class="row">
    <label class="detected" hidden>検出したWi-Fi<select><option value="" disabled>SSIDを選択</option></select></label>
    <label>SSID（手入力可）<input class="ssid" maxlength="32" required></label>
    <label>WPA2パスワード<input type="password" class="password" minlength="8" maxlength="64" required></label>
    <button type="button" class="remove">削除</button>
  </div>
</template>
<script>
const form = document.querySelector("#settings");
const networks = document.querySelector("#networks");
const add = document.querySelector("#add");
const save = document.querySelector("#save");
const status = document.querySelector("#status");
const scanStatus = document.querySelector("#scan-status");
let detectedNetworks = [];
function buttons() {
  add.disabled = networks.children.length >= 5;
  for (const button of networks.querySelectorAll(".remove")) button.disabled = networks.children.length === 1;
}
function fillNetworkOptions(row) {
  const label = row.querySelector(".detected");
  const select = label.querySelector("select");
  const input = row.querySelector(".ssid");
  select.replaceChildren(select.options[0], ...detectedNetworks.map((ssid) => new Option(ssid, ssid)));
  select.value = detectedNetworks.includes(input.value) ? input.value : "";
  label.hidden = detectedNetworks.length === 0;
  select.onchange = () => { input.value = select.value; };
  input.oninput = () => { select.value = detectedNetworks.includes(input.value) ? input.value : ""; };
}
function appendProfile() {
  if (networks.children.length >= 5) return;
  const row = document.querySelector("#profile").content.firstElementChild.cloneNode(true);
  fillNetworkOptions(row);
  row.querySelector(".remove").onclick = () => { row.remove(); buttons(); };
  networks.append(row);
  buttons();
}
const minutes = (time) => {
  if (!time) return 0;
  const [hours, mins] = time.split(":").map(Number);
  return hours * 60 + mins;
};
add.onclick = appendProfile;
appendProfile();
fetch("/networks")
  .then((response) => {
    if (!response.ok) throw new Error("Wi-Fi scan failed");
    return response.json();
  })
  .then((choices) => {
    if (!Array.isArray(choices) || !choices.every((ssid) => typeof ssid === "string")) {
      throw new Error("Invalid Wi-Fi scan response");
    }
    detectedNetworks = choices;
    scanStatus.hidden = choices.length > 0;
    if (!choices.length) scanStatus.textContent = "Wi-Fiが見つかりませんでした。";
    for (const row of networks.children) fillNetworkOptions(row);
  })
  .catch(() => { scanStatus.textContent = "Wi-Fiを検出できませんでした。"; });
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = new FormData(form);
  const quietStart = data.get("quietStart");
  const quietEnd = data.get("quietEnd");
  if (Boolean(quietStart) !== Boolean(quietEnd)) {
    status.textContent = "夜間停止の開始と終了を入力してください。";
    return;
  }
  const wifi = Array.from(networks.querySelectorAll(".row"), (row) => ({
    ssid: row.querySelector(".ssid").value,
    password: row.querySelector(".password").value,
  }));
  if (wifi.some((entry) => new TextEncoder().encode(entry.ssid).length > 32)) {
    status.textContent = "SSIDはUTF-8で32バイトまでです。";
    return;
  }
  save.disabled = true;
  status.textContent = "保存中…";
  try {
    const response = await fetch("/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        origin: data.get("origin").trim(), deviceId: data.get("deviceId").trim(),
        token: data.get("token").trim(), ca: data.get("ca").trim(),
        updateMinutes: Number(data.get("updateMinutes")),
        quietStart: minutes(quietStart), quietEnd: minutes(quietEnd), wifi,
      }),
    });
    if (response.ok) {
      form.reset();
      networks.replaceChildren();
      appendProfile();
      status.textContent = "保存しました。元のWi-Fiに戻れます。";
      return;
    }
    status.textContent = response.status === 422
      ? "Wi-Fi、接続先、トークン、CA証明書を確認してください。"
      : "保存できませんでした。設定用Wi-Fiを確認してください。";
  } catch {
    status.textContent = "端末に接続できませんでした。設定用Wi-Fiを確認してください。";
  }
  save.disabled = false;
});
</script>
</main>
</html>
)HTML";

}  // namespace vistink
