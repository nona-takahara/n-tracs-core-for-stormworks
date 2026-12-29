# ゲーム内CTCのアドオン側

[文書一覧](../README.md) · [Soya Bridge](soya-bridge.md)

ゲーム内CTC卓との通信の実装です。仕様の正本は「ゲーム内CTC 通信仕様」(Claude Doc)で、ここには実装の対応と、仕様に書かれていない細部の扱いだけを書きます。ゲーム内では未検証です。

| ファイル | 内容 |
|---|---|
| `res/ctc_layout.json` | ビット割り当てと窓の正本([書式](../usage/ctc-layout.md)) |
| `res/ctc_layout.lua` | 上のファイルからの自動生成(`build/generate_ctc_layout.js`) |
| `src/n_tracs_soyabridge/game_ctc.lua` | 卓の発見、版の照合、操作権、要求の処理、状態の送信 |
| `Arc:window_request()` | 窓に出す列車の選択 |
| `tests/repro_game_ctc.lua` | `server` を差し替えた確認 |

`script.lua` は、Phase 1 で要求を読み、Phase 5 で状態を送ります。

## 仕様に書かれていない細部

- 読み取れなくなった卓は一覧に残し、読めるようになったら新しく発見した卓として扱います。ほかに読める卓がなければ、自動で操作権を取ります。
- ARC要求の窓の「待ち」には、先出しの候補になっていて、まだ要求していない次の進路も含めます。

## ゲーム内で確かめること

- `server.getVehicleDial` が、アンロードされた卓に対して失敗を返すこと(操作権の解放の条件)。
- Keypad と Dial を通して、30bit の値が変わらないこと。
