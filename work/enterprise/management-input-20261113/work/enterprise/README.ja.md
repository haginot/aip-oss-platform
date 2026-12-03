> **2026-10-30 改訂7:** Palantir公開情報を参考に、OSS統合による業務評価・改善基盤を親1件・子11件で追加。台帳は231件・133業務。初期受入はENT-2801〜2807、探索・追加学習・配信拡張は条件付きのENT-2808〜2811。[親Issue仕様](issues/ENT-2800.md)。[GitHub親Issue #11](https://github.com/haginot/aip-oss-platform/issues/11)と子11件（#12〜#22）に登録し、本文・OPEN状態・実際の親子関係を読み戻して確認済み。3エージェントによる仕様レビューと指摘修正・再確認を完了。[レビュー記録](reviews/ENT-2800-20261030.md)・[登録対応表](github-publication.json)。全件OPENで、TAKT計画統合・独立設計レビュー・実装・受入は未完了。以下の過去の件数より本改訂が優先します。

> **2026-10-27 改訂6:** 各PFに原本を残すナレッジ同期とAI-A認可付き利用を親1件・子9件で追加。台帳は219件・133業務。[親Issue・調査結果](issues/ENT-2700.md)。新規10件は[GitHub親Issue #1](https://github.com/haginot/aip-oss-platform/issues/1)と子9件（#2〜#10）に登録済み。全件OPENで、TAKT統合・実装・受入は未完了。[レビュー記録](reviews/ENT-2700-20261027.md)・[登録対応表](github-publication.json)。以下の過去の件数より本改訂が優先します。

> **2026-10-21 改訂5:** 経営企画の代理実行を親1件・子18件で追加し、台帳は209件・133業務。[追加範囲](CORPORATE_PLANNING_DELEGATION.ja.md)・[親Issue](issues/ENT-2600.md)。新規は全件OPENで、TAKT統合・実装・受入は未完了。以下の過去の件数より本改訂が優先します。

> **2026-10-20 追加:** ローカルIssue仕様は183件・123業務に拡張。[事業企画・管理とシミュレーション](BUSINESS_PLANNING_EXPANSION.md)の親1件・子11件はOPENで、稼働中TAKT計画への統合・実装・検証は未完了。

> **2026-10-20 範囲拡張:** 現在は171件のIssue仕様・117業務です。[全社業務への追加範囲](SCOPE_EXPANSION.md)が以前の52件/22業務の記述に優先します。拡張分は未実装・未レビューです。

# エンタープライズ業務への拡張

231件の親子Issue仕様（うち業務ユースケース133件）を [backlog.json](backlog.json) と [issues/](issues/) に保存しています。GitHub登録先は `haginot/aip-oss-platform`。改訂6のENT-2700〜2709に加え、改訂7のENT-2800〜2811も登録済みです。今回の12件は全件OPENであり、文書の作成を実装完了とは扱いません。

以下は初期改訂の構成表です。現在の全構成は台帳と各改訂の親Issueを参照してください。

| 親 | 対象 | 子 |
|---|---|---|
| ENT-000 | 全体 | 7部門/基盤Epic |
| ENT-100 | 共通統制基盤 | ENT-101〜112 |
| ENT-200 | バックオフィス | ENT-201〜206 |
| ENT-300 | 経営企画・IR | ENT-301〜305 |
| ENT-400 | 採用・労務・人事 | ENT-401〜407 |
| ENT-500 | 経営者秘書 | ENT-501〜504 |
| ENT-600 | 画面・連携・AI | ENT-601〜605 |
| ENT-700 | 横断検証・運用・最終監査 | ENT-701〜705 |

各Issueに不足実装、依存関係、受入条件、負のテスト、モデル担当を記載しました。実装済み基盤は別のTAKT作業フォルダにある `c66f5d5` です。以前の店舗・BCP実演の完成は、新しい企業業務の完成とは区別します。

実行契約は [DELIVERY.md](DELIVERY.md)。実データや実送金・実送信・IR公表を使わず、ローカルの独立したHTTP連携先と合成データで実装・検証します。本番接続、会社固有の承認規程・保存期間・導入条件は別に明示します。

2026-10-20 00:42 JST に `enterprise-lifecycle` を起動しました。タスクIDは `acffa2a7-06d7-4742-864f-a009381456c4`、run IDは `20261019154241-6bc5b71c` です。[TAKT管理画面](http://127.0.0.1:20525) で状態を確認できます。実行先は [launch.json](launch.json) に記録しています。起動は完了の証明ではありません。

設計・実装は `gpt-6.1-sol/medium`、設計レビュー・実装レビュー・最終監査は別セッションの `gpt-6-astra/high` です。実装ステップは3回目から Astra に昇格します。Luna は内部の補助処理に使用します。最初の実行は最大60ステップで、上限到達時も未解決項目を残したまま完了とはしません。

GitHub登録スクリプト `scripts/enterprise/publish-issues.mjs` は台帳全件を対象にします。`node scripts/enterprise/publish-issues.mjs OWNER/REPOSITORY` は件数確認、`--apply` は全件登録です。選択範囲だけの起票には使わず、実際の登録では対象IDを限定して管理マーカーを照合し、既存の対応表を保持してください。改訂6・7は選択登録です。結果は [github-publication.json](github-publication.json) に保存し、本文・OPEN状態とGitHubの実際の親子関係を読み戻して確認します。登録は実装完了やIssueのcloseを意味しません。
