# Vistink E1002 OTA v1

端末はメンテナンス中に、設定済みのHTTPSオリジンへ専用Bearerを付けて接続する。

- `GET /v1/devices/{id}/firmware/manifest` は署名済みマニフェストを返す。
- `GET /v1/devices/{id}/firmware/image/{version}` はその版のイメージを返す。イメージ名は `vistink-e1002-v{version}.bin`。

マニフェストはASCIIの8行で、各行は改行 LF で終わる。最初の7行を、最後の LF を含めて署名する。署名はP-256とSHA-256を使い、ECDSAのDER形式をパディングなしのBase64URLで表す。

| 行 | 内容 |
| --- | --- |
| 1 | `VISTINK-OTA-1` |
| 2 | `production` または `lan` |
| 3 | `vistink` |
| 4 | `e1002` |
| 5 | `MAJOR.MINOR.PATCH`。各成分は0〜65535。余分な先頭ゼロなし |
| 6 | イメージ全体の長さ（バイト） |
| 7 | イメージ全体のSHA-256（小文字16進64文字） |
| 8 | 署名 |

マニフェストは最大512バイト、イメージは最大8 MiB。HTTP `Content-Type` はマニフェストが `text/plain; charset=utf-8`、イメージが `application/octet-stream`。どちらも固定の `Content-Length`、圧縮なしで返す。配布物がない場合や別の版を要求された場合は404、配布物が壊れている場合は503を返す。配布が有効な場合の認証とレート制限はフレームAPIと共通。

イメージはバイト288にVistinkの識別子を持つ。次の各フィールドはASCII文字列とゼロ埋めで構成する。ESP32-S3アプリのヘッダーとこの識別子を、署名ツールと端末が検査する。[ESP-IDFのカスタムイメージ記述](https://docs.espressif.com/projects/esp-idf/en/v4.4.8/esp32s3/api-reference/system/app_image_format.html#adding-a-custom-structure-to-an-application)

| フィールド | バイト数 |
| --- | --- |
| `VSTKOTA` | 8 |
| 製品 `vistink` | 8 |
| 機種 `e1002` | 8 |
| 版 | 18 |
| 配布区分 | 12 |
| 設定方式 | 8 |

ビルドにローカルのWi-Fiまたはフレーム設定を含む場合、設定方式は `seeded` になる。署名ツールと端末がOTAとして扱うのは、端末設定をNVSから読み込む `nvs` 方式のイメージ。

配布区分ごとに公開鍵を端末に固定する。端末は署名、有効な区分と製品・機種、現在より新しい版、署名が保証する長さとSHA-256を確認する。失敗した配布は非稼働スロットにとどまり、起動先を変えない。
