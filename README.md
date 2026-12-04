# Vistink

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="server/assets/brand/og-image-1200x630.png">
  <img src="server/assets/brand/logo-480.png" alt="Vistinkのロゴ" width="240">
</picture>

*Your world, at a glance.*

Seeed Studio reTerminal E1002向けのセルフホスト型ダッシュボードです。日本語で天気、室温・湿度、市場データ、サービスの更新予定を表示します。ホームの日付には西暦と和暦を表示します。日経平均、S&P 500、NASDAQ総合、SOX、VIX、USD/JPYの詳細ページには3暦月の日次終値を表示します。

対応ファームウェアでは、ホームの次に気象庁の天気概況と日本周辺の実況地上天気図を表示します。概況が複数画面にわたるときも、左と中央で前後の画面を切り替えます。

## 端末操作とStudio

### E1002のボタン操作

画面に向かって左・中央・右の順にボタンが並び、右が緑です。

| 操作 | 動作 |
| --- | --- |
| 左を短押し | 前のページに戻る |
| 中央を短押し | 次のページへ進む |
| 右（緑）を短押し | 選択中のページの更新を確認する |
| 右（緑）を約1.5秒長押し | 通常時はホームに戻る。メンテナンス中は署名付きOTAの更新を確認する |
| 中央だけを約1.5秒長押し | 10分間のメンテナンスに入る |
| 左と中央を同時に約2秒長押し | Wi-Fi設定を開く。設定中は同じ操作で閉じる |

スリープ中は中央か右（緑）で起床できます。前のページに戻るときは、右（緑）を短押ししてから、すぐ左を短押しします。

新しい描画は前回の完了から60秒以上空けて始まります。OTAを確認する場合は、メンテナンスに入って中央ボタンを離してから、右（緑）を長押しします。[端末操作の詳細](firmware/README.md) · [署名付きOTA](firmware/README.md#署名付きota)

### Studio

EODHD連携を有効にすると、価格を毎時、日次履歴を08:00 JSTに取得します。セルフホストしたStudioでは、画面のプレビュー、表示ページと切替順の設定、EODHDの日次枠の消費・追加残高・照会日時の確認ができます。使用量の手動照会は最短1分間隔です。[Studioのセットアップと操作](docs/studio.md)

## リポジトリの構成

| 項目 | 内容 |
| --- | --- |
| `server/` | 800×480のプレビューと認証付きフレームAPI。合成データ、天気、EODHDの価格・日次履歴、Cycrioに対応 |
| `firmware/` | E1002の温湿度・電圧診断、HTTPSフレーム取得、Deep Sleep、物理ボタンからのWi-Fi設定、署名付きOTA |
| `protocol/` | サーバーと端末のフレーム・OTA契約 |
| `docs/` | 環境構築、実機試験、署名付きOTA、純正FWへの復旧手順 |

ローカルプレビューとCIには合成データを使います。実データモードは環境ごとに設定します。[市場データ設定](docs/setup.md#市場データ) · [Cycrio](docs/cycrio.md)

ロゴ、ファビコン、端末用素材の使い方は [ブランドガイド](docs/branding.md) を参照してください。

## プレビュー

Node.js は [固定バージョン](.node-version) を使用します。コマンドはプロジェクトのルートで実行してください。

```sh
npm --prefix server ci
cd server
npx playwright install chromium
npm run check
npm run test:browser
npm run test:worker
npm run preview
```

`server/preview/demo.html` をブラウザで開いてください。`demo.png` は通常のPNG、`demo-6color.png` は6色表示用です。`stress*` には長いSSID、負の気温、多桁金額、欠測を含みます。市場詳細は同じ出力先の `nikkei.html`、`sp500.html`、`nasdaq.html`、`sox.html`、`vix.html`、`usdjpy.html` から開けます。詳しくは [セットアップ手順](docs/setup.md) を参照してください。

フレーム通信は [ローカル試験手順](docs/setup.md#フレームapiのローカル試験) と [フレーム仕様](protocol/README.md) を参照してください。
更新用イメージの署名、配布と実機試験は [署名付きOTAの手順](docs/ota.md) を参照してください。
管理画面の認証と、プレビュー・ページ切替・滞在先・再生成の操作は [Vistink Studio の手順](docs/studio.md) を参照してください。

## データの保持と削除

| データ | 保持期間 |
| --- | --- |
| 端末の表示フレーム | Workers KV に端末・ページごとに最新1枚を最大24時間。天気の続きは画面ごとに保存します。画面に表示したSSID、IP、支払い予定を含む場合があります |
| 位置 | SQLite Durable Object に最新1件。更新または削除まで保持 |
| 天気・更新予定 | SQLite Durable Object に取得元ごとに最新1件。天気は6時間、更新予定は24時間まで表示 |
| 価格・3暦月の日足 | SQLite Durable Object に最新の正常値。表示用のWorkers KVは7日のTTL |
| 正規化したサービスのロゴ | Workers KV に最大48時間。24時間経過後に次のアクセスで再検証 |
| 端末の Wi-Fi 設定と接続先 | E1002 の NVS に保存。端末での設定変更または初期化まで保持 |

保存した位置と表示フレームを消すには、端末と位置自動化からの送信を止め、対象環境の `HomeObject` の `snapshot` 行と KV の `frame:` キーを削除します。Cloudflare とローカルそれぞれの操作は [データ削除手順](docs/setup.md#保存データを削除する) を参照してください。

## 出典と配布

日本語フォントは [Noto Sans JP](server/assets/fonts/README.md) を同梱しています。実データの天気は [Open-Meteo](https://open-meteo.com/)（[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)）、指数・USD/JPYの遅延値と日足は [EODHD](docs/adr/0002-eodhd-market-pages.md)、更新予定は [Cycrio](docs/cycrio.md) です。Vistinkは天気データを表示用に丸め、時刻区間と天気アイコンに変換します。公開Open-Meteo APIは非商用の条件で使い、Studioのプレビュー画像の下に出典を表示します。

天気ページには気象庁の天気概況の原文を掲載し、白黒実況地上天気図を端末表示用に加工します。[気象庁の天気予報](https://www.jma.go.jp/bosai/forecast/) · [実況地上天気図](https://www.jma.go.jp/bosai/weather_map/) · [気象庁の利用規約](https://www.jma.go.jp/jma/kishou/info/coment.html)

Vistinkのコードは [GNU GPLv3](LICENSE) で配布します。ファームウェアは [GxEPD2 1.6.9](https://github.com/ZinggJM/GxEPD2/releases/tag/1.6.9) を使用します。同梱のNoto Sans JPには [SIL Open Font License](server/assets/fonts/OFL.txt) が適用されます。
