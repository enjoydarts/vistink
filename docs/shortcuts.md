# iPhoneで滞在先を更新する

Vistink Server の `live` モードを有効にしたHTTPS環境を用意し、位置更新専用トークンを設定します。端末用トークンとは別の値を使います。iPhoneで以下の手順に沿って設定します。

1. ショートカットで「現在地を取得」を追加し、緯度と経度を取り出します。それぞれ小数第2〜3位に丸めます。
2. 「現在の日付」をタイムゾーン付きISO 8601に整形します。取得した時刻を使用し、再送する場合も同じ時刻を維持します。
3. 「URLの内容を取得」を追加し、運用者が設定した端末APIの `/v1/location`（例 `https://api.example.invalid/v1/location`）に `POST` を設定します。`Content-Type` を `application/json`、`Authorization` を `Bearer <位置更新専用トークン>` に設定します。
4. JSONの数値型で `latitude` と `longitude`、文字列型で `observed_at` を設定します。地点名を指定する場合は `label` も設定します。
5. ロックを解除した状態でショートカットを実行し、位置情報と通信先へのアクセスを許可します。成功時の応答は本文なしの204です。409は古い時刻か、同じ時刻に別の値を送ったことを示します。資格情報を含むショートカットを公開しないでください。
6. パーソナルオートメーションでWi-Fiを選択し、位置を更新したいWi-Fiネットワークへの接続を条件にします。「すぐに実行」を選びます。ショートカットの情報画面にあるプライバシー設定で、ロック中の実行を許可します。設定項目の名称はiOSのバージョンによって異なります。[AppleのWi-Fiトリガーガイド](https://support.apple.com/guide/shortcuts/setting-triggers-apde31e9638b/ios) · [Appleの自動実行ガイド](https://support.apple.com/guide/shortcuts/add-automations-apdfbdbd7123/ios)

指定したWi-Fi接続時だけ更新します。サーバーの逆ジオコーディングを有効にすると、`label` を省略した場合でも座標から都道府県名と市区町村名を表示できます。地点を手動で上書きするには、座標と任意の地点名を固定値にしたショートカットを作り、実行時刻を `observed_at` に使います。地点名が取得できない場合や、最後の位置更新から24時間経過した場合は「滞在先」と表示します。天気の取得には最後に登録した座標を使います。

[Studio](studio.md#端末を管理する)を再読み込みすると、「滞在先の変更」にある「最終位置更新」で保存済みの観測時刻を確認できます。

## T16 ロック中と再接続時の動作確認

試験用のWi-Fiと、iPhoneが証明書を検証できるHTTPSの `live` 環境を使います。位置更新トークンを試験環境にそろえ、サーバー側で受信時刻とHTTPステータスを確認します。Cloudflareで動かす場合は、`server/` から次のコマンドを実行します。`YOUR_TEST_WORKER` は対象のWorker名に置き換えます。[Cloudflareのリアルタイムログ](https://developers.cloudflare.com/workers/observability/logs/real-time-logs/)

```sh
npx --no-install wrangler tail YOUR_TEST_WORKER --method POST --format json |
  jq --unbuffered -r '
    select(.event.request.method? == "POST" and
      (.event.request.url? | strings | endswith("/v1/location"))) |
    [(.eventTimestamp / 1000 | floor | todateiso8601), .event.response.status] | @tsv
  '
```

1. ロック解除中に手動実行して、204が1回記録されることを確認します。
2. iPhoneを対象Wi-Fiから切り離し、ロックします。ロックしたまま再接続させ、再接続した時刻に204が1回記録されることを確認します。たとえば、試験用Wi-Fiの圏外に出てから戻ると再接続を試せます。
3. 対象外のWi-Fiへの接続で投稿が発生しないことを確認します。自動実行で204が得られないときは、iPhoneを解除して元のショートカットを手動実行し、更新できることを確認します。

記録には、iOSの版、ロック状態、対象Wi-Fiへの再接続時刻、HTTPステータスだけを残します。実行していない項目は「未実施」と記録します。確認後はログ表示を終了します。
