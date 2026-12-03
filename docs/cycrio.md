# Cycrioの請求・更新予定

Vistinkは合成データと実データを起動時の設定で切り替えます。実データモードでCycrioトークンを空欄にした場合は「未設定」を表示します。

## 設定

1. [CycrioのAPIトークン設定](https://cycrio.com/settings/api-tokens) でVistink用の読み取りトークンを発行します。ローカルでは `server/.dev.vars` の `VISTINK_CYCRIO_TOKEN` を設定します。Cloudflareでは対象のWorkerの「Settings」→「Variables and Secrets」で、名前 `VISTINK_CYCRIO_TOKEN`、種類 `Secret` として保存します。[CloudflareでのSecret設定](https://developers.cloudflare.com/workers/configuration/secrets/#via-the-dashboard)
2. `VISTINK_DATA_MODE=live` に設定します。APIオリジンの既定値は `https://api.cycrio.com` です。互換APIを自己管理する場合は、そのHTTPSオリジンを `VISTINK_CYCRIO_ORIGIN` に設定し、その接続先専用のトークンを使います。
3. 更新予定は `GET /v1/external/subscriptions/upcoming?days=365` を使います。日本時間の当日を含み、結果の日付、同日のサブスクID順から最大5件を表示します。

Cycrio APIが返す小数文字列を使い、契約通貨のまま表示します。金額または通貨が不明なら `--`、有効な予定が0件なら「更新予定なし」です。取得失敗時は最大24時間のキャッシュに「古い情報」を付けます。認証拒否時は取得した内容を破棄します。

ロゴは `https://cycrio.com/service-logos/` と `https://cycrio.com/brand/services/` から取得します。対応形式はSVG、PNG、JPEG、WebP、ICOです。画像取得に請求API用トークンは渡さず、寸法と形式を検証して56×56 PNGに正規化します。Cloudflareでは同じフレーム要求に含まれるロゴと画面を1つのブラウザーで処理します。ロゴURLがない場合や、取得・変換に失敗した場合はサービス名の頭文字を表示します。運用ログの `cycrio_logo_refresh` には、ロゴURLが付いていた件数、正規化済み画像を使えた件数、処理結果ごとの件数を出します。

連携を止めるときはCycrioで専用トークンを失効させ、VistinkのSecretを外します。
