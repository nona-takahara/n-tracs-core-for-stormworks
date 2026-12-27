# N-TRACS Soya Express Wayside Signals

N-TRACS は、[Nona Takahara](https://github.com/nona-takahara) によるホビー向けの汎用鉄道用連動装置ソフトウェアです。

宗弥急行（Soya Express）は、[Nanaha Asme](https://twitter.com/AsmeNanaha) による [Stormworks](https://store.steampowered.com/app/573090/Stormworks_Build_and_Rescue/) 向け鉄道路線プロジェクトです。

N-TRACS Soya Express Wayside Signals は、Stormworks Lua with LifeBoatAPI 用に移植された N-TRACS と、宗弥急行専用機能を実現するための周辺ソフトウェアで構成されるソフトウェアです。

本ソフトウェアは MIT ライセンスで提供されます。

生命や財産の安全が関わる場面で利用される場合も、ライセンス文書の通り、無保証で提供されます。この点に留意してご利用いただくようお願い申し上げます。

## Download

[Steam ワークショップ](https://steamcommunity.com/sharedfiles/filedetails/?id=3125923553)よりサブスクライブしてください。

## Release Note

- v1.0.0
  - 正式リリース
- v1.0.1
  - 一部の信号機の設定ミスを修正
- v1.0.2
  - 駅アドオンの進行信号現示反応標識との連携を改善
  - ATS の移行準備機能を追加
- v1.1.0
  - オブジェクトの持ち方を変更（今後全体を新しいオブジェクトの持ち方に移行予定）
  - マップ用マーカーを追加
- v1.1.1, v1.1.2
  - v1.1.0で発生させてしまったバグの修正

## How to Build a Coding Environment

本ソフトウェアの開発・ビルド環境は以下の通りです。過不足があれば修正されます。

- Node.js
- Lua 5.3 実行環境。`lua`で呼び出せる必要がある。

## ドキュメント

- [構成と分離方針](docs/implementation/architecture.md)：Core、Soya Bridge、宗弥急行の設定データの責務
- [ドキュメント一覧](docs/README.md)：設定・ARC・Area の送信ルール・Lua 実行環境
- [Core の要求](docs/implementation/CoreRequirements.tla)：Core が守るべきことの正本
- [Core の検証指針](docs/implementation/verification-policy.md)：要求の検査方法とモデルの境界
- [テストの実行と書き方](tests/README.md)

## How to Contribute

コミットメッセージは日本語で OK です。
