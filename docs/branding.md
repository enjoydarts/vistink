# Vistink ブランドガイド

Vistinkは、必要な情報を、いつもそこに届けるためのダッシュボードです。端末の画面をかたどったV字モノグラムに、情報へすぐに目を向けられる使い方を表しています。

| 項目 | 表記 |
| --- | --- |
| プロジェクト名 | Vistink |
| タグライン | Your world, at a glance. |
| 公式ドメイン | `vistink.com` |

## ロゴと配色

ブランドを紹介する箇所やヘッダーでは横長ロゴを使います。ファビコン、ホーム画面のアイコン、幅の限られた状態表示にはモノグラム単体を使います。

以下は元画像 `original.png` の色領域ごとに、最も多かった画素のsRGB値です。ラスター画像には境界のアンチエイリアスや濃淡があります。縮小したロゴにも画像の元の色と濃淡をそのまま使います。

| 色 | HEX | 元画像での用途 |
| --- | --- | --- |
| アクセントグリーン | `#597F6F` | モノグラム右側 |
| インクブラック | `#181818` | ワードマークとモノグラムの輪郭 |
| グレー | `#666666` | モノグラム内の図柄 |
| ペーパーホワイト | `#FEFEFE` | 元画像の背景 |

Studioでは両テーマで画面の背景がロゴの透過部分から見えます。ダークモードでは横長ロゴの黒い文字部分だけを明るく表示し、モノグラムとアクセント色は元画像を使います。共有プレビューには白背景付きの画像を使います。

横長ロゴは幅120 CSS px以上、単体アイコンは24 CSS px以上を目安にします。ブラウザーのファビコンは付属ICOの16px・32pxを使います。ロゴの四辺に表示時のロゴ高の4分の1を目安に余白を取り、文字や罫線を離してください。余白はレイアウト側で取ります。

配置時はアスペクト比を保ちます。ロゴや文字の比率、形、アクセント色を変える編集や、影・輪郭線の追加は行いません。元画像は無加工で保存し、用途に合う提供済みの縮小画像を選びます。

## 素材

画像は [server/assets/brand/](../server/assets/brand/) にあります。

| ファイル | 用途 |
| --- | --- |
| [original.png](../server/assets/brand/original.png) | 未加工の原本。1254×1254 |
| [logo-240.png](../server/assets/brand/logo-240.png) / [logo-480.png](../server/assets/brand/logo-480.png) | 透過横長ロゴ。ヘッダーやREADME |
| [icon-32.png](../server/assets/brand/icon-32.png) | 小さい表示用の透過モノグラム |
| [icon-192.png](../server/assets/brand/icon-192.png) / [icon-512.png](../server/assets/brand/icon-512.png) | Web App Manifest用の透過モノグラム |
| [favicon.ico](../server/assets/brand/favicon.ico) | ブラウザーのタブ用。16、32、48、64、128、256px |
| [apple-touch-icon.png](../server/assets/brand/apple-touch-icon.png) | iOSホーム画面用。180×180、白背景 |
| [og-image-1200x630.png](../server/assets/brand/og-image-1200x630.png) | ソーシャルプレビュー用。1200×630、白背景 |
| [boot-e1002-800x480.png](../server/assets/brand/boot-e1002-800x480.png) | reTerminal E1002の起動画面の基準。800×480、白背景 |

## Studioと外部サービス

Studioは `/favicon.ico` をファビコンとして使います。Apple Touch IconとOpen Graph画像は `/brand/` で配信し、`/manifest.webmanifest` から192pxと512pxのアイコンを参照します。Accessで保護されたStudioでは、未認証のクローラーがHTML内のメタデータを取得できないことがあります。Vistinkを公開リンクで紹介する場合は、GitHubリポジトリURLのSocial Previewを使えます。[Open Graph](https://ogp.me/) · [Web App Manifest](https://www.w3.org/TR/appmanifest/)

GitHubのリポジトリ管理者は、`Settings` → `Social preview` → `Edit` → `Upload an image` で `og-image-1200x630.png` を選べます。[GitHub Social Previewの設定](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/customizing-your-repositorys-social-media-preview)

サインイン画面はCloudflare Accessが提供します。チーム全体のログイン画面を変更する場合、管理者は `Zero Trust` → `Reusable components` → `Custom pages` にある `Access login page` で横長ロゴと明るい背景を設定できます。この設定は同じチームの全Accessアプリに適用されます。アプリ単位で変更する場合は、対応プランでログイン用のカスタムページをStudioアプリに割り当てます。[ログイン画面のカスタマイズ](https://developers.cloudflare.com/cloudflare-one/reusable-components/custom-pages/access-login-page/) · [アプリ単位のカスタムページ](https://developers.cloudflare.com/cloudflare-one/reusable-components/custom-pages/access-custom-pages/)

## 電子ペーパー

E1002向けは白背景の800×480画像を基準にします。素材のRGBの最大値と最小値の差が12以下の画素は、3チャンネルを平均値にそろえます。グレーの細かな色差で緑が混ざるのを防いでから、既存の `epd6-v1` 用パレットで減色します。このロゴで使う論理色は白・黒・緑です。

変換結果の白い外周を除いた639×167のロゴを、行ごとに同色画素の並びとして格納します。初回画面、Wi-Fi設定、OTAの更新案内は、同じ内蔵素材をGxEPD2で描きます。Wi-Fi設定用のローカルWeb画面も、端末内蔵の横長PNGを使用します。

素材の再生成には、[環境構築手順](setup.md#サーバーのローカルプレビュー) に従ってNode.jsとPlaywrightのChromiumを用意し、リポジトリのルートで次を実行します。

```sh
node server/scripts/generate-brand-firmware.ts
```

登録やWi-Fi設定を待つ新規状態では、ネットワーク接続前に起動画面を表示できます。USB登録やWi-Fi設定の操作を優先します。メンテナンスモードでは署名付きOTAを開始すると既存の更新案内と一緒にロゴが出ます。通常のダッシュボードとDeep Sleepの定期起床は、既存のフレーム取得とハッシュによる描画判定を使います。[描画の設計](adr/0001-e1002-gxepd2.md) · [フレームの色ID](../protocol/README.md)
