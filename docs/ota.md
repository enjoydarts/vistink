# 署名付きOTA

初回はreTerminal E1002にファームウェアをUSBで書き込み、端末を登録して設定APからWi-Fiを保存する。以後はメンテナンスモードで署名付きOTAを手動実行できる。更新前にUSBからの復旧方法を確認する。[USB登録](setup.md#e1002をusbで登録する) · [端末のWi-Fi設定](../firmware/README.md#端末からwi-fiを設定する) · [純正FWの復旧手順](recovery.md)

端末は新しい版の署名付きマニフェストを検証し、「ファームウェア更新中」「電源を切らないでください」と表示してからダウンロードを始める。ePaperの全画面更新には時間がかかる。前回の描画完了から60秒未満の場合は、60秒経ってから更新を再実行する。完了または中断後は、描画間隔を確保してからダッシュボードに戻る。通信失敗後は手動で更新を再確認できる。[Seeedのパネル更新仕様](https://wiki.seeedstudio.com/reterminal_e10xx_with_arduino/)

表示文言のビットマップは同梱の [Noto Sans JP](../server/assets/fonts/README.md) を使用する。変更時はローカルのPlaywright環境で `node server/scripts/generate-ota-prompt.ts` を実行する。

## ビルドと署名

1. 試験用の `lan` と配布用の `production` に別々のP-256鍵を使う。署名秘密鍵を保護した場所で管理する。次の例は、リポジトリ外の作業ディレクトリでLAN試験用に実行する。

   ```sh
   umask 077
   openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:prime256v1 -out lan-private.pem
   openssl pkey -in lan-private.pem -pubout -out lan-public.pem
   ```

2. [OTA設定例](../firmware/include/ota.local.h.example) を `firmware/include/ota.local.h` にコピーし、版と配布区分を設定する。`VISTINK_OTA_PUBLIC_KEY` に公開鍵PEMをC++文字列として設定する。末尾を含む各改行を `\n` で表す。初回USB版と更新版は同じ区分・公開鍵を使い、更新版の版を上げる。接続先とWi-Fi設定はUSB登録と設定APから端末に保存し、署名用ビルドは `wifi.local.h` と `frame.local.h` を外した状態で行う。
3. 初回USB版と更新版をそれぞれ `pio run -d firmware -e vistink_e1002` でビルドする。初回版の成果物を復旧用に保管する。更新版はリポジトリのルートで次のコマンドを実行し、配布用の `ota/manifest.txt` と `ota/vistink-e1002-v<version>.bin` を生成する。署名ツールは署名鍵に対応する公開鍵PEMが更新版に含まれることを確認する。`assets` は配布用ファイルの専用ディレクトリとする。

   ```sh
   npm --prefix server run ota:sign -- firmware/.pio/build/vistink_e1002/firmware.bin \
     /path/to/lan-private.pem /path/to/assets
   ```

## Workerに配布する

配布先のWrangler環境に次の `assets` を追加する。認証を必ずWorkerに通すため `run_worker_first` を有効にする。指定した配布区分のマニフェストとイメージだけをアップロードする。[Cloudflareのアセット設定](https://developers.cloudflare.com/workers/static-assets/binding/#run_worker_first)

```json
{
  "assets": {
    "directory": "/path/to/assets",
    "binding": "VISTINK_FIRMWARE",
    "run_worker_first": true
  }
}
```

デプロイ後、端末用Bearer付きでマニフェストと指定版のイメージをHTTPSで検証する。Bearerなしでは401、別端末用Bearerでは403、`/ota/` のファイルに直接アクセスすると404になることを確認する。配布を止める場合はアセットを外したWorkerの版をデプロイする。[配布プロトコル](../protocol/ota.md)

ローカルでは `npm --prefix server run test:worker` で、合成のLAN用マニフェストと配布経路を検証できる。

## E1002での受入試験（T14）

USBから復旧できる試験機、試験用LAN鍵、認証付きHTTPSの試験先を用意する。正常更新の試験では安定したUSB給電を使う。Wi-Fi設定を保存した端末で、中央ボタンだけを約1.5秒長押ししてメンテナンスに入り、中央を離す。続いて右の緑ボタンを約1.5秒長押しするか、USBシリアルから `u` を送る。OTAは、端末が測定した電池電圧が3.70〜4.50 Vの範囲内のときに実行できる。

1. 正しく署名した新しい版を配布する。「ファームウェア更新中」の表示後に書き込みが始まり、USBログで確認できる新しい版の自己診断後にダッシュボードが戻ることを確認する。その後に再起動しても同じ版で起動することと端末設定が引き継がれることを確認する。
2. 隔離した試験先で、署名の改変、別鍵、区分・製品・機種の不一致、同版・旧版を試す。マニフェストの拒否ではイメージの取得と更新画面への切替が発生しないことを確認する。署名が正しいマニフェストに対し、イメージ本体だけの改変、長さ不一致、途中切断を個別に試す。既存の版が選択されたままダッシュボードへ戻ることを確認する。低電圧時の拒否も確認する。
3. 起動自己診断の失敗を再現するには、試験用の更新版に限り `VISTINK_OTA_TEST_FAIL_SELFTEST` を定義してビルドし、試験専用鍵で署名する。更新版の自己診断失敗後に直前のスロットが自動で起動し、保存済みの設定で描画を再開することを確認する。[ESP-IDFのロールバック状態](https://docs.espressif.com/projects/esp-idf/en/v4.4.8/esp32s3/api-reference/system/ota.html)
4. ダウンロード中と、更新版の初回起動で自己診断を確定する前に、それぞれ電源断を試す。再給電後に更新前の版で起動し、Wi-Fi設定と表示が回復することを確認する。
5. 試験記録には更新前後の版とスロット、異常を入れた段階、シリアルの判定、復旧結果を添える。試していない条件は未実施と記す。[実機試験の記録項目](hardware-test.md#署名付きotaとロールバック)
