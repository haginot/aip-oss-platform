# Deployment prerequisites and company-specific settings (ENT-704)

Everything in this repository is verified with synthetic data, loopback reference
systems and a single local node. Nothing here proves that a real company, its identity
provider, its business systems or its legal obligations are covered.

## Readiness check

```bash
mise exec -- node scripts/enterprise/deployment-check.mjs
```

The check fails closed (exit code 1) until:

- every entry in `config/enterprise/deployment-prerequisites.json` has `status: VERIFIED`
  with `verifiedBy`, `verifiedAt` and `evidence`;
- every lifecycle definition has an entry in `config/enterprise/company-policy.json` with
  `status: CONFIRMED`, `confirmedBy`, `confirmedAt` and `basis`.

In this repository all six prerequisites are `NOT_VERIFIED` and all company policies are
`UNCONFIRMED_TEMPLATE`, so the check reports "not ready". That is the expected state.

## Prerequisites

| ID | What must be verified at the deploying company | Owner | Verified here |
|---|---|---|---|
| `sso` | Production OIDC issuer, client registration, key rotation, mapping of people to departments and duties, revocation of leavers | 情報システム責任者 | Reference IdP only (signature, issuer, audience, nonce, expiry) |
| `connections` | Each external system: endpoint, send authority, idempotency key, reconciliation API, handling of unknown results | 各業務システム責任者 | Loopback reference systems only; nothing is sent outside |
| `keys` | Secrets held in a secret manager, only references in configuration; rotation, revocation and access audit | セキュリティ責任者 | Synthetic secret references and the repository secret scan |
| `real-data` | Scope of migrated personal/confidential data, anonymisation, initial classification, retention and legal-hold values | データ管理責任者 | Synthetic data only |
| `rpo-rto` | Backup method, recovery objectives, geographic redundancy, drill frequency and pass criteria, measured in production | 運用責任者 | Local fault injection, restart and restore measurements (ENT-703); not production targets |
| `company-policy` | All company-specific legal and regulatory settings confirmed (next section) | 法務責任者 | Templates only |

## Company-specific legal and regulatory settings

Retention periods, labour rules, disclosure rules, tax, accounting, privacy and contract
rules are **not** implemented as fixed legal guarantees. Each lifecycle definition
carries a template value (for example `retention: P7Y`) and governance text that names
who must validate it. `config/enterprise/company-policy.json` lists, per definition, the
rule kinds that apply and the confirming role:

| Rule kind | Confirming role |
|---|---|
| retention | 文書管理責任者（保存期間・削除保留） |
| labour | 労務責任者（社会保険労務士等の専門家確認） |
| disclosure | 開示責任者（法務・IR、適時開示規則の確認） |
| tax | 税務責任者（税理士確認） |
| accounting | 経理責任者（会計監査人確認） |
| privacy | 個人情報保護責任者（法域別確認） |
| contract | 法務責任者（契約・取引法の確認） |

The register states `legalGuarantee: false`. The lifecycle screen shows each definition's
confirmation status and confirming roles next to its governance.

## Definition upgrades and rollback

Lifecycle definitions are versioned. The files in `config/enterprise/lifecycles/` are the
current versions used for new cases; earlier versions are kept in
`config/enterprise/lifecycles/archive/<ID>@<version>.json`. A case always continues under
the version it was created with, after an upgrade and after a rollback. A definition
changed without a version bump is refused for existing cases (`INCONSISTENT_STATE`).
