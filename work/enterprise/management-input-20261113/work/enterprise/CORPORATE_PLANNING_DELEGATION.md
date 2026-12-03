# Corporate planning delegated to AI agents (scope revision 5)

[日本語](CORPORATE_PLANNING_DELEGATION.ja.md)

## Outcome and authority

The user requested Issues on 2026-10-21 for AI agents to execute corporate planning work beyond FP&A, including budget and management meeting operation. This adds ENT-2600 and 18 child Issues to the existing backlog: 209 Issues and 133 business use cases. Revisions 3 and 4 remain in scope. All new Issues are OPEN; specification capture is not implementation or acceptance.

A task has one accountable agent, persistent business state and explicit acceptance criteria. The agent may coordinate helpers and hand over execution without losing accountability. A meeting coordinator reconciles competing proposals and shared resources. Agents carry out authorized inquiries, coordination, decisions and actions without requiring a human click at every step. Reserved decisions, missing authority, unresolved disagreement and insufficient evidence are escalated to the appropriate person. Agreement between agents does not create business authority.

This request creates development Issues. It does not authorize contacting the real people in the examples, reading their private systems, changing budgets, operating real meetings or publishing information.

## Issue breakdown

| Issues | Delivery |
| --- | --- |
| ENT-2601–2604 | Business state, meeting intake, accountable ownership, completion verification and delegation |
| ENT-2605–2608 | Stakeholder coordination, meeting operation, cross-task reconciliation and durable execution |
| ENT-2609–2614 | Payment rules, channel targets, recovery plans, profit initiatives and cross-department follow-up |
| ENT-2615 | Investment, continuation, reduction, exit and company-wide resource allocation |
| ENT-2616–2618 | System integration, operator UI, integrated evaluation and staged adoption |

[Parent Issue and child links](issues/ENT-2600.md). [Thirteen example tasks](requested-scenarios/corporate-planning-delegation.json).

## Scope and reuse

The thirteen examples originate from one meeting. They are regression scenarios, not a complete inventory of corporate planning. During design integration, map each company's planning responsibilities to workflows, owners, permissions, evidence and acceptance conditions. Include strategy and business planning, budgets and forecasts, performance and resource allocation, investment/exit reviews, management meeting administration and cross-department execution. Map M&A, IR, disclosures and board administration to existing Issues where applicable; record legal or company-specific reserved decisions and uncovered workflows explicitly.

Reuse ENT-301/302/503 for budgets and meeting records; ENT-2400 for numerical planning and simulations; ENT-1903/1904/1905 for metric definitions, AI evaluation and agent operation; ENT-103–109 and ENT-113–119 for execution controls; ENT-2500 for changing information states and access. These dependencies must not be reimplemented as separate accounting, authorization or audit systems. ENT-2600 supplies the missing continuous execution and coordination layer.

## Implementation sequence

1. Review the changed architecture, responsibility/permission model and company workflow inventory; retain existing acceptance requirements.
2. Implement ENT-2601–2604, then coordinate ENT-2605–2608 and connectors ENT-2616. Establish durable identity, completion evidence and cancellation before enabling business effects.
3. Implement ENT-2609–2615 using existing data and calculation contracts; deliver ENT-2617 progressively against those APIs.
4. Complete ENT-2618: synthetic companies and people, real UI/API/persistence, independent local reference services, normal and adversarial cases, and independent review.
5. Define company-specific production connections, operating mandates and rollout gates separately. Observation, proposal and delegated execution are distinct stages with stop and rollback procedures.

## Acceptance and evaluation

The integrated scenario must preserve all thirteen source tasks and the two already reported complete. A reported completion is not verified execution evidence and must not trigger resending. Distinguish a one-time task, recurring collection, standing policy, event monitor and outcome mission. Separate plan delivery from business outcome achievement.

Demonstrate a complete meeting cycle, including authorized stakeholder exchanges, independent challenge of proposals, delegated decisions, reserved human decisions, external-effect reconciliation and the next meeting's actuals. Test conflicting assumptions, duplicate revenue, resource conflicts, stale approvals, revoked authority, malicious incoming instructions, unanswered questions, disagreement, partial failure, unknown outcomes, retries, agent replacement and restart.

Fix evaluation definitions and thresholds before acceptance: completion and deadline performance, decision lead time, human intervention time, false completion, unauthorized actions, rework, operating cost and plan-to-actual variance. Distinguish process improvements from business outcomes; generated documents and agent counts alone are not success criteria. Missing numeric or company policy definitions remain explicit questions rather than invented assumptions.

## Integration status

Captured in the local backlog and scope revision only. GitHub repository is unset and no GitHub Issues were published. The active TAKT worktree, run, plan, coverage and approvals were not changed. The next controlled design update must import revision 5, update dependencies, batches and verification coverage, and obtain independent review before implementation acceptance. Prior acceptance evidence does not cover this new scope.
