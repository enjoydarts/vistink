# ADR 0002　EODHDの市場データと詳細ページ

ホームの市場データと6つの詳細ページにEODHDを使用する。端末の描画とDeep Sleepは [ADR 0001](0001-e1002-gxepd2.md) を参照。

## 取得とコール予算

6銘柄の現在値はEODHDの遅延値を毎時1 HTTPリクエストで取得する。日足の終値は1銘柄1 HTTPリクエストで、08:00 JST（23:00 UTC）に独立したCronで取得する。Frankfurterからの為替取得は終了し、ドル円も同じ現在値のバッチから表示する。各機能を利用する権限はアカウントで確認してから有効にする。[遅延価格](https://eodhd.com/financial-apis/live-ohlcv-stocks-api) · [日次終値](https://eodhd.com/financial-apis/api-for-historical-data-and-volumes)

SQLite Durable Objectの単一の実行記録で、価格の時間枠と日足の日付枠を別々に排他する。23:00 UTCに両方が届いた場合も、それぞれの枠を一度ずつ確保する。通常予算はUTC日付あたり150コール（価格144＋履歴6）、予備は12コール。タイムアウトと5xxの限定再試行、明示設定の日次フォールバックは同じ予備枠を使う。401ではアカウントの取得を停止し、403では拒否された機能または履歴銘柄を停止する。新しいキーを設定した環境では権限を再確認する。402では次のUTC日付まで、429ではRetry-Afterに応じたバックオフ期間を経てから再開する。KVの公開失敗は重複Cronの再配信時に保存済みの結果を使って復旧できる。[EODHDのAPI制限](https://eodhd.com/financial-apis/api-limits) · [Workers Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/)

Usage APIは通常UTC日次1回と、Studioで明示的に確認したときに使う。手動照会の最短間隔は1分。Studioでは日次枠の消費・追加残高と、Vistinkの予約消費を別々に表示する。遅延価格と日次履歴の利用権限、追加枠の費用と条件はEODHDで確認する。[Usage API](https://eodhd.com/financial-apis/user-api) · [料金・プラン](https://eodhd.com/pricing/)

## 価格時点と日足

現在値の価格時点と取得日時を分ける。古い価格時点や部分欠損で正常値を上書きしない。取得に失敗した値は古い情報として表示する。取引日の終値が休場日に再取得できた場合は通常のデータとして扱う。JPXの国内株式、NYSE、Nasdaqの公式カレンダーで2026・2027年の判定を行い、タイムゾーンの変換にはIANAタイムゾーンを使う。VIXとUSD/JPYの取引状態、および公式カレンダー収録年外の平日は不明とする。[JPXの営業日](https://www.jpx.co.jp/english/corporate/about-jpx/calendar/index.html) · [JPXの立会時間](https://www.jpx.co.jp/equities/trading/domestic/01.html) · [NYSE](https://www.nyse.com/trade/hours-calendars) · [Nasdaq 2026](https://www.nasdaq.com/market-activity/stock-market-holiday-schedule) · [Nasdaq 2027](https://www.nasdaq.com/docs/2027-trading-calendar) · [NASDAQ総合](https://indexes.nasdaq.com/docs/methodology_COMP.pdf) · [SOX](https://indexes.nasdaq.com/docs/Methodology_SOX.pdf)

履歴の開始日は現地日付の3暦月前。同日がない場合は月末へ丸める。日足のcloseを日付順で描き、休日を含めて横軸上の日付間隔を保つ。株式指数の当日分は所定の市場時刻を過ぎてから、FXはUTC当日のバーを除いて取り込む。直近の終値が表示されない場合は、最終取引日と取得元の公表時刻を確認する。[EODHD日足API](https://eodhd.com/financial-apis/api-for-historical-data-and-volumes)

## 認証とページ

保持する市場データは現在値と3暦月の最新の履歴スナップショット。価格・履歴のKVには7日のTTLを設定し、Durable Objectには障害からの回復に使う最終正常値を保持する。実データは本人の認証された端末とStudioに限り、プレビュー用の公開サンプルは合成データを使う。APIキーは利用者のWorkers Secretに設定する。[EODHDの個人利用](https://eodhd.com/help/personal-use) · [利用規約](https://eodhd.com/financial-apis/terms-conditions)

端末は既存の認証付きフレームAPIでページを選ぶ。ホームと6詳細の画像は端末IDとページで分離し、表示要求時に必要な画像だけ生成する。Studioの直接指定は端末単位の識別子として保持し、端末は正常に表示した識別子を返す。タイマー起床時は最後の選択を維持し、Studioで設定した場合はホームに戻る。画面生成は市場データをKVから読む。取得時刻だけの変更は画像の再生成判定に含めない。[ページ付きフレーム](../../protocol/README.md#ページ付きフレーム)
