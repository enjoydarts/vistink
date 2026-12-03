# E1002の純正ファームウェア復旧

初回のカスタムFW書き込み前に、reTerminal E1002本体とデータ通信用USB-Cケーブルを用意し、公式Firmware Flasherで対象機種・利用できる純正版を確認します。既存設定を記録し、元のFlash読出しが必要なら、手元の機器・利用するesptoolの版と手順を確認してバックアップしてください。Flashには資格情報が含まれる場合があるため、個人の暗号化ストレージに置いてください。

純正への復旧は [Seeed E1002公式ガイドのFirmware Update](https://wiki.seeedstudio.com/getting_started_with_reterminal_e1002/#firmware-update) の手順に従ってください。電源をオンにし、スリープ中なら本体を起こし、対象ポートとE1002向け純正ファームウェアを照合します。Full Flashを選ぶとWi-Fi設定、データ、画面デザインが消去されます。復旧後に純正の起動画面、Wi-Fi再設定、描画動作を確認します。

復旧試験の結果は機器ごとに記録します。実行していない確認項目は「未実施」と記録します。[E1002の診断試験](hardware-test.md)
