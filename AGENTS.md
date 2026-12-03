# Vistink 開発ガイド

- フレームとOTAの契約は `protocol/README.md` と `protocol/ota.md` を参照する。設計上の判断は `docs/adr/`、環境構築は `docs/setup.md`、実機での合格条件は `docs/hardware-test.md` に記載する。画面の確認には合成データのプレビューを使う。
- `server/` は TypeScript とローカルの描画検証、`firmware/` は E1002、`protocol/` は共有のバイナリ契約。外部データ取得と描画を分ける。
- `npm --prefix server run check` で整形・型・単体テスト・ビルドを確認する。描画の変更は `npm --prefix server run test:browser` と標準・境界値プレビューで確認する。
- フレームAPIは `npm --prefix server run test:worker` でローカルHTTPSを検証する。バイナリ規格を変える場合は `protocol/test-vectors/` をサーバーとFWの両方で検証する。
- 位置、SSID、IP、支払い、端末トークン、署名秘密鍵、純正Flashのバックアップを共有成果物やログに入れない。合成データはサンプル専用とする。設定例の値は空欄または無効なダミーにする。EODHDの実データとAPIキーを成果物に入れない。実API試験は所有者のキーと許可がある場合に限る。
- 実機書き込み、DNS変更、クラウドデプロイ、有料契約、Cycrio側の変更、リモートリポジトリ作成は明示許可後に行う。実機で未試験の項目は未実施と記録する。
- 日本語・JST・800×480・6色を維持する。データが変わった場合だけ描画し、実際に描画できたフレームのハッシュを保存する。OTAの署名、TLS、サイズ、互換性、ロールバックを省略しない。
- `docs/` にはOSS利用者向けの手順と設計判断を置く。設定例にはドキュメント用ドメインと合成データを使う。
