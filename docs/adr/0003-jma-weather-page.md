# ADR 0003　気象庁の概況と実況天気図

天気ページでは気象庁の概況の原文と日本周辺の白黒実況地上天気図を並べる。長文は文や段落の境界を優先して複数画面に分ける。概況に発表時刻、天気図に観測時刻をそれぞれ日本時間で表示する。天気図はアスペクト比を保って縮小し、既存の6色変換を使う。画面に出典と天気図の表示用加工を記載する。[気象庁の天気図](https://www.jma.go.jp/bosai/weather_map/) · [気象庁の利用規約](https://www.jma.go.jp/jma/kishou/info/coment.html)

## 取得とキャッシュ

気象庁の天気予報サイトが使う `overview_forecast/{areaCode}.json` から概況を取得する。予報区域は、既存の逆ジオコーディングが特定した市区町村と、気象庁の小区域から予報区域までの親子関係で解決する。対応表は生成して同梱する。地点名の手入力は照合に使わない。位置が移動すると区域判定のキャッシュを破棄する。地域が絞れない場合は概況欄で状態を知らせる。[千葉県の概況JSON](https://www.jma.go.jp/bosai/forecast/data/overview_forecast/120000.json) · [気象庁の区域データ](https://www.jma.go.jp/bosai/common/const/area.json)

実況天気図は公式一覧の `near_monochrome.now` から観測時刻が最新のPNGを選ぶ。公式表示と同じ識別子のUTCを観測時刻に使う。気象庁のHTTPSホストに取得先を固定し、応答の形式・サイズを検証する。画像は観測時刻を含む識別子で保存する。この配信形式は気象庁のサイト内部仕様に依存する。[気象庁の天気図一覧](https://www.jma.go.jp/bosai/weather_map/data/list.json)

概況は予報区域ごと、天気図は環境内の端末間で共有し、既存のSQLite Durable Objectを使う。要求時に60分間隔で再検証し、同時要求では取得枠を一度だけ予約する。失敗時は次回照会を遅らせ、最後に成功したデータと取得失敗を表示する。発表・観測から12時間以上経過したデータには「古い情報」を表示する。専用のストレージ契約を追加する必要はない。[Durable Objectsのストレージ上限](https://developers.cloudflare.com/durable-objects/platform/limits/) · [Workers KVの上限](https://developers.cloudflare.com/kv/platform/limits/)

## 端末との互換性

天気に対応する端末はホームの直後に天気を含む一覧を取得する。旧端末には従来の7ページを返し、対応端末も旧サーバーの7ページを受け付ける。続きの番号と総数はHTTPヘッダーで伝える。既存のフレーム形式と検証を使い、発表・観測時刻や表示内容に変化がなければフレームを再生成しない。[フレーム仕様](../../protocol/README.md#天気ページ)
