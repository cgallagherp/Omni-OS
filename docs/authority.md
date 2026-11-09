# Agent authority and controls

Authority is enforced in the database (`db/migrations/004_authority.sql`, grants in `005_grants_and_reference.sql`), not in agent code.

| Level | Categories | Ceiling | Infoshare+ default |
|---|---|---|---|
| 2 Investigate | record findings, commission investigation | auto | auto |
| 4 Act internally | internal task, internal follow-up, escalate to management, management report, M&A pipeline update, CRM task | auto | auto (with daily limits); CRM task = approval until HubSpot live write is approved; pipeline update = M&A agent only |
| 5 Management approval | external communication, commercial concession, pricing change, financial commitment, contractual change, material strategy change, modifying operational records | **approval** | approval |
| 5 | personnel decision | approval | **off** |

* **Ceilings cannot be exceeded.** A trigger refuses any policy above the category ceiling, whoever sets it. Level 5 can never be automatic.
* **Delegation cannot widen authority.** Each action records the chain of agents whose work led to it (e.g. `retention → principal`). The effective mode is the most restrictive of the category ceiling and every agent's policy in the chain. A disabled agent anywhere in the chain blocks the action.
* **Re-checked at execution.** `begin_action` re-evaluates authority. An automatic action whose policy has since been tightened goes back for approval. An approval whose approver no longer holds an approving role becomes stale.
* **Exactly what was approved.** Payloads are hashed and immutable. A decision must present the hash it was shown. Only the category's approver roles may decide, and a rejection needs a reason.
* **Effects read the authorised payload themselves.** `effect_create_task`, `effect_internal_message`, `effect_external_message`, `effect_crm_task`, `effect_change_milestone`, `effect_add_ma_target` and `effect_handover` each require an executing action of the right category.
* **Agents never act externally or commercially.** Approved external messages are handed to their owner as a task (they are queued for an integration only if management has explicitly granted that integration live write access). Approved concessions, pricing, contract, financial, strategy and personnel decisions become a hand-over task for the accountable person; agents never apply them.
* **No assessments of individuals.** Payload text that reads as an assessment of a person is rejected before any action is requested. People data is aggregated.
* **Logged.** Every request, decision, effect and outcome is in the append-only `events` ledger, with initiating agent, chain, evidence, rationale, authority mode, approver and result. Configuration changes are in `audit_log` with the acting user.
* **Live write access** to any external system can be granted only by the CEO or an administrator, and is recorded with who approved it and when. Configuration files cannot grant it.
