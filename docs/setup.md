# 開発環境のセットアップ

## サーバーのローカルプレビュー

1. ルートの `.node-version` で指定した Node.js と npm を用意します。
2. `cd server` で移動し、`npm ci` を実行します。依存は `package-lock.json` に固定されています。
3. `npx playwright install chromium` でローカル描画に使うChromiumを取得します。LinuxのCIでは `npx playwright install --with-deps chromium` を使用します。
4. `npm run check` と `npm run test:browser` で検証します。Cloudflareへの配置前には `npm run test:worker` でHTTP・認証・フレーム出力も確認します。
5. `npm run preview` を実行し、`preview/demo.html` または `preview/demo-6color.png` を開きます。

macOSでデバッグ用にインストール済みのGoogle Chromeを選ぶ場合は `VISTINK_BROWSER_CHANNEL=chrome npm run preview` を使います。出力先は `npm run preview -- /path/to/preview` で変更できます。通常のプレビューにはAPIトークンやブラウザへのネットワーク接続は不要です。初回の依存取得にはネットワーク接続が必要です。

## ファームウェア

macOSでは `brew install platformio` でも導入できます。CIと同じ PlatformIO Core 6.2.0 を使うには、Pythonの仮想環境を作成して `python -m pip install platformio==6.2.0` を実行します。初回ビルドはボード用のコンパイラ、Arduino環境、GxEPD2などの依存ライブラリの取得にネットワークを使用します。

ルートから `pio run -d firmware -e vistink_e1002` を実行します。作成されたファームウェアがA/Bスロットに収まるかは `python3 firmware/test/check_partitions.py firmware/.pio/build/vistink_e1002/firmware.bin` で確認できます。このビルドは実機を必要としません。USB接続・実機診断へ進む場合は [E1002の診断試験](hardware-test.md) を参照してください。

## フレームAPIのローカル試験

`cd server` で依存とChromiumを用意し、`npm run test:worker` を実行します。ローカルのworkerdとChromiumを起動し、一時証明書を信頼したHTTPS接続で401・403・200・204、フレーム全長とSHA-256を検査します。Python 3、OpenSSL、空きポート8791〜8794を使用します。位置更新の認証、同時更新、古いイベントの拒否もローカルのSQLite Durable Objectで検証します。OTAは試験用に署名したLAN用データで、認証と固定長の配信を確認します。EODHDの通信を模擬した別のローカルWorkerで、価格と履歴の重複Cron、KVへの出力、ページ別の応答も確認します。

手動で起動する場合は、`.dev.vars.example` を `.dev.vars` にコピーします。端末用とローカルレンダラー用に32バイトの乱数をそれぞれBase64URL（パディングなし）で生成します。`VISTINK_DEVICE_TOKEN_SHA256S` には端末IDをキー、端末トークンのSHA-256（小文字16進）を値とするJSONを指定します。レンダラー用は `VISTINK_RENDERER_TOKEN` に指定します。端末トークン原文、`.dev.vars`、TLS秘密鍵はローカルに保管してください。

1. `npm run dev:renderer` でループバックにレンダラーを起動します。必要に応じて `VISTINK_RENDERER_PORT` を `.dev.vars` で両プロセスに指定できます。
2. 別のターミナルで `npm run dev:worker -- --ip 127.0.0.1 --https-key-path /path/to/key.pem --https-cert-path /path/to/cert.pem` を実行します。
3. 証明書のSANとアクセス先を一致させ、クライアントには発行元CAを指定します。ローカルのKVには端末・ページごとの最新フレームが最大24時間保存されます。個人データを含む試験を終えたらWorkerを停止し、ローカルの `server/.wrangler/state` を削除してください。専用の保存先は `--persist-to` で指定できます。

[フレーム仕様](../protocol/README.md) と [実機での再現手順](hardware-test.md#フレーム通信) を参照してください。

## Cloudflareでの追加試験

日常の検証はローカルとCIで行います。`VISTINK_SMOKE_BROWSER_RUN=1 npm run test:worker` で、Cloudflare Browser Runを使う構成もWranglerでローカル検証できます。初回はWranglerが試験用のChromiumを取得します。

リモートから実機のHTTPS通信やOTAを検証する場合は、合成データ専用の `staging` を使えます。試験専用のKVと端末トークンを使い、`wrangler deploy --env staging --dry-run --minify` で構成を検証します。実際の配置では専用トークンのSHA-256を `VISTINK_DEVICE_TOKEN_SHA256S` として設定します。試験リクエストには合成のSSIDとIPを使います。フレームには認証を要求し、定期取得と位置更新は無効です。[Cloudflare Browser Run](https://developers.cloudflare.com/browser-run/playwright/)

OTAは初期状態で配布を停止しています。開発用LAN配布を有効にする手順は [署名付きOTA](ota.md) を参照してください。

## 実データモード

`server/.dev.vars` に `VISTINK_DATA_MODE=live` を設定します。公開Open-Meteo APIを非商用の条件で使う場合は `VISTINK_OPEN_METEO=noncommercial` を設定します。位置が登録済みの場合に限り、3桁までに丸めた座標を天気APIへ送ります。商用利用は公開無料APIの対象外です。[Open-Meteo利用条件とプラン](https://open-meteo.com/en/pricing)

天気ページは対応ファームウェアでホームの直後に表示されます。日本周辺の実況地上天気図は `live` モードで取得します。天気概況を表示するには、現在地を登録して `VISTINK_REVERSE_GEOCODER=heartrails` を設定します。サーバーは逆ジオコーディングの市区町村を気象庁の予報区域に照合し、区域コードで概況を取得します。区域を確定できない場合も天気図は表示します。どちらもAPIキーは不要です。[気象庁の予報区域一覧](https://www.jma.go.jp/bosai/common/const/area.json) · [実況地上天気図](https://www.jma.go.jp/bosai/weather_map/)

概況は予報区域別、天気図は全端末で共有し、既存のSQLite Durable Objectに保存します。ページを取得したときに60分間隔で更新し、失敗時は間隔を延ばします。前回成功したデータを表示しながら取得失敗を知らせ、発表や観測から12時間経過したデータには古い情報と表示します。気象庁サイトが使う配信形式は予告なく変更されることがあります。

予報区域の対応表を更新する場合は、気象庁の区域一覧を取得し、リポジトリルートから `node server/scripts/generate-jma-areas.ts <取得したarea.jsonのパス>` を実行します。生成された `server/src/providers/jma-areas.ts` の差分とテスト結果を確認してください。

取得方法やページ切替の設計は [ADR 0003](adr/0003-jma-weather-page.md) を参照してください。

位置更新を有効にするには、端末・レンダラー用と別の32バイトBase64URLトークンを発行し、そのSHA-256を `VISTINK_LOCATION_TOKEN_SHA256` に入れます。元のトークンはiPhoneに保存します。[設定手順](shortcuts.md)

地点名を自動表示するには `VISTINK_REVERSE_GEOCODER=heartrails` を設定します。Vistinkは新しい位置情報に地点名の指定がないとき、保存済みの小数第3位までの座標を HeartRails Geo API に送信します。候補のうち近いものから都道府県名と市区町村名を取得し、結果を最新の座標にひも付けて24時間キャッシュします。指定された地点名を優先し、候補がない場合は「滞在先」を表示します。[HeartRails Geo APIの仕様](https://geoapi.heartrails.com/api.html)

Cycrioの接続は任意です。[Cycrio設定](cycrio.md) を参照してください。

位置はローカルSQLite Durable Objectに最新1件だけを保持します。ローカル試験の保存先を削除すると位置、プロバイダーキャッシュ、フレームが消えます。保存先の初期値、HTTPSの証明書とレンダラーの起動方法は前節を参照してください。

## 市場データ

初期状態では価格・履歴とも停止しています。プレビューおよび `staging` は合成データを使います。個人用の認証付き端末とStudioで使用する場合は、ご自身のアカウントで6銘柄の利用権限を確認してください。[EODHDの個人利用](https://eodhd.com/help/personal-use)

| 設定 | 有効にする値と用途 |
| --- | --- |
| `EODHD_API_TOKEN` | 利用者自身のAPIキー。CloudflareではWorkers Secret、ローカルではGit管理外の秘密設定に保存 |
| `VISTINK_EODHD` | `enabled` で、実データモードの毎時価格取得とStudioの使用量確認を有効化 |
| `VISTINK_EODHD_HISTORY` | 日次履歴の権限を確認してから `enabled`。08:00 JSTに履歴6件を取得 |
| `VISTINK_EODHD_DAILY` | 日次終値を表示できる権限を確認してから `enabled`。遅延価格が銘柄単位で欠けた場合のみ予備のコール枠で補完 |
| `VISTINK_EODHD_LOW_BALANCE` | 残高警告の閾値。既定10,000コール |

従来版から更新する場合は、既存の `HomeObject` と移行タグ `v1` を維持し、設定に `VISTINK_MARKET` と `v2-market` を追加します。実データ用の設定に `0 * * * *` と `0 23 * * *` のUTC Cronを入れます。旧日次為替キャッシュは読み込み時に除外され、次回の書き込みで消えます。環境変数の追加だけではキーの読み取りや購入は行われません。

キーを使用する許可がある場合は、キーを環境変数に設定した状態でリポジトリのルートから `node server/scripts/verify-eodhd.ts --verify-live` を実行できます。`--history` を追加すると、日次履歴6件も試験します。このコマンドはローカルからEODHDへ接続し、実際のコール枠を消費する場合があります。出力は銘柄の可用性、時刻とエラー、アカウント全体の使用量差分です。差分には他アプリ分も含まれます。別途、Workerから公表時刻・権限・追加残高の消費を確認してください。[価格API](https://eodhd.com/financial-apis/live-ohlcv-stocks-api) · [日足API](https://eodhd.com/financial-apis/api-for-historical-data-and-volumes) · [コール上限](https://eodhd.com/financial-apis/api-limits)

## 実データをCloudflareで提供する

本番専用のKV名前空間、端末用トークン、位置更新用トークンを用意します。Cloudflare上の追加試験を行う場合は、試験側のバインディングと資格情報を個別に設定します。

1. `server/wrangler.jsonc` のトップレベル設定をもとに、配置用の設定を作ります。`VISTINK_DATA_MODE` を `live` にし、`VISTINK_KV` に本番用のKV名前空間を指定します。`VISTINK_HOME` のSQLite Durable Objectとそのマイグレーション、端末・位置のレート制限を含めます。`browser.binding` に `VISTINK_BROWSER` を指定します。地点名を自動表示する構成では `vars` に `VISTINK_REVERSE_GEOCODER` も設定します。市場データを使う構成では `VISTINK_MARKET` のSQLite Durable Objectとそのマイグレーション、取得するデータに応じたCronを含めます。
2. 端末と位置更新のトークンを個別に生成します。`VISTINK_DEVICE_TOKEN_SHA256S` と `VISTINK_LOCATION_TOKEN_SHA256` の値を秘密設定ファイルに保存します。Cycrioを接続する場合は `VISTINK_CYCRIO_TOKEN` も設定します。配置用設定の `secrets.required` は使用する秘密設定に合わせます。Browser Runを使用する構成ではローカルレンダラー用の秘密設定は不要です。
3. 運用者が管理する端末API用のホスト名を `routes` の `pattern` に設定し、`custom_domain` を `true` にします。`workers_dev` と `preview_urls` は `false` にします。有効なCloudflareゾーンを使い、ホスト名の既存レコードと競合しないことを確認します。[Workers Custom Domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)
4. `wrangler deploy --config <配置用設定> --minify --strict --dry-run` でバインディングを確認し、配置時は `--dry-run` を外します。未登録のSecretはCloudflareの管理画面か `--secrets-file <秘密設定ファイル>` で設定します。配置後は、対象のWorkerに設定したカスタムドメインとCronが登録されていることを確認します。[Wrangler deploy](https://developers.cloudflare.com/workers/wrangler/commands/workers/#deploy) · [Workers Secrets](https://developers.cloudflare.com/workers/configuration/secrets/)
5. HTTPSの `/healthz`、端末Bearerの401・403、変更フレームの200とSHA-256、同じページと画像での204を確認します。Studioを使う構成ではAccessで未認証アクセスを拒否することを確認します。OTAを配信する構成ではマニフェストの署名と配信イメージのSHA-256を照合します。市場データを有効にした構成では最初の毎時価格取得と08:00 JSTの日次履歴を確認します。

フレームキャッシュは端末・ページごとに最新1枚を最大24時間保持します。天気の続きは画面ごとにキャッシュします。ロゴのキャッシュキーは48時間で失効します。SQLiteは最新の位置と取得元ごとの最新値を保持します。

フレームキャッシュはヘッダー、色ID、SHA-256を検証してから使います。破損したキャッシュは再生成します。同じ表示内容で元の描画時刻を取得できる場合はその時刻を使い、再生成した画像が端末の成功済み画像と一致すれば204を返します。

### 表示値の丸め幅を調整する

`VISTINK_TELEMETRY_STEPS` は任意のWorker変数です。配置用Wrangler設定の `vars` にJSONオブジェクトまたはJSON文字列を指定できます。ローカルの `.dev.vars` ではJSON文字列を使います。設定がない項目や範囲外の値は項目ごとに既定値を使います。

| キー | 既定値 | 設定できる丸め幅 |
| --- | --- | --- |
| `temperatureC` | 0.5 ℃ | 0.1〜175 ℃、0.1 ℃単位 |
| `humidityPercent` | 2 %ポイント | 1〜100 %ポイント、整数 |
| `rssiDbm` | 5 dBm | 1〜127 dBm、整数 |
| `batteryPercent` | 5 %ポイント | 1〜100 %ポイント、整数 |

室温を1℃刻みにする `.dev.vars` の例です。

```dotenv
VISTINK_TELEMETRY_STEPS='{"temperatureC":1}'
```

表示と再描画判定は、同じ丸め後の値を使います。丸め幅を変えると、表示上の値が変わる境界も変わります。端末のスリープや低電圧の判定には端末本体の測定値を使います。

## 保存データを削除する

ローカルでは Worker とレンダラーを停止し、対象の `server/.wrangler/state` または `--persist-to` で指定したディレクトリを削除します。この操作でそのローカル環境のKVとDurable Objectを初期化します。

Cloudflareで位置とそれを含むフレームを削除する場合は、以下の手順を使います。削除先のアカウント、Worker、名前空間を確認してください。

1. 対象のE1002、iPhoneの位置自動化とStudioからの更新を停止し、処理中のリクエストを終わらせます。運用を終了する端末や位置自動化のトークンは、Workerの秘密設定から無効にします。
2. Cloudflareダッシュボードの Durable Objects で、対象Workerの `HomeObject` にある Data Studio を開きます。オブジェクト名は `home` です。旧位置と天気・更新予定のキャッシュをまとめて消すには、次のSQLを実行して残り件数が0であることを確認します。[Cloudflare Data Studio](https://developers.cloudflare.com/durable-objects/observability/data-studio/)

   ```sql
   DELETE FROM snapshot WHERE id = 1;
   SELECT count(*) AS rows_remaining FROM snapshot;
   ```

3. `server/` で、配置用設定から対象の `VISTINK_KV` を選び、古い画像を保持している各 `frame:` キーを削除します。位置は同じ環境の全端末で共有するため、位置の削除では環境内の全フレームが対象です。ホームのキーは `frame:<端末ID>`、詳細ページのキーは `frame:<端末ID>:<ページID>` です。一覧で確認した削除対象のキー名を `VISTINK_FRAME_KEY` に指定します。Cycrioのロゴも消す場合は `logo:` を一覧し、該当するキーに同じ削除コマンドを使います。削除後は再度一覧を確認します。[Cloudflare Workers KV](https://developers.cloudflare.com/kv/api/delete-key-value-pairs/)

   ```sh
   npx wrangler kv key list --namespace-id "$VISTINK_KV_ID" --remote --prefix frame:
   npx wrangler kv key delete "$VISTINK_FRAME_KEY" --namespace-id "$VISTINK_KV_ID" --remote
   ```

SQLiteを削除する手順は現在の行に適用されます。CloudflareのPoint-in-Time Recoveryでは最大30日分を復元でき、KVの削除の反映には拠点によって時間差があります。E1002のパネルは最後の画像を保持するため、消したい情報が画面に残っている場合は別の画面を表示してください。端末を譲渡する場合は、NVSを消去する [純正FWへのFull Flash復旧](recovery.md) を参照してください。[SQLiteの復元期間](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/#pitr-point-in-time-recovery-api) · [Workers KVの整合性](https://developers.cloudflare.com/kv/concepts/how-kv-works/)

## E1002をUSBで登録する

E1002用の署名済みファームウェアは各端末で共通です。配布・インストール時に管理者が端末単位の32バイトの乱数をBase64URLで発行し、サーバーの `VISTINK_DEVICE_TOKEN_SHA256S` に端末IDとトークンのSHA-256を登録します。接続先、トークン原文、HTTPSを検証するCAをUSBで端末のNVSへ保存します。端末利用者の初回設定はSSIDの選択とWi-Fiパスワードの入力です。[端末のWi-Fi設定](../firmware/README.md#端末からwi-fiを設定する)

初期状態のE1002は、デバイス登録を待つ間に端末内蔵の起動画面を表示できます。セットアップを開くと、端末とブラウザーの両方にVistinkのロゴとWi-Fiの設定案内が表示されます。[電子ペーパー向けブランド素材](branding.md#電子ペーパー)

`--ca-file` には設定した端末APIの証明書チェーンを検証できるルートCAのPEMを渡します。複数のルートCAを連結でき、合計上限は4,096バイトです。APIのホスト名が証明書のSANに含まれていることと、端末が使用するTLS 1.2で提示されるチェーンを確認します。発行元が変わった場合は、新しいチェーンのルートCAを発行元の公式配布元で確認してから、USBで端末のCA設定を更新します。[Cloudflareの認証局](https://developers.cloudflare.com/ssl/reference/certificate-authorities/)

ファームウェアの書き込み後、USBモニターを閉じてから、pyserial 3.5を使えるPython環境で実行します。稼働済みの端末の認証を変更する場合は、中央ボタンだけを約1.5秒長押ししてメンテナンスに入り、`--reset` を外して実行します。登録時に既存のWi-Fi設定は引き継がれます。

```sh
python3 firmware/scripts/provision.py \
  --reset \
  --port /dev/cu.usbserial-XXXX \
  --origin https://api.example.invalid \
  --device-id e1002-example \
  --token-file /path/to/device-token \
  --ca-file /path/to/ca.pem
```

確認間隔や夜間停止を変更する場合は `--update-minutes 60` または `--quiet-start 23:00 --quiet-end 06:00` を指定します。夜間停止を解除するには開始と終了を両方 `00:00` にします。秘密を含むトークンファイルは端末管理者が保護し、ファームウェアの配布物に含めません。
