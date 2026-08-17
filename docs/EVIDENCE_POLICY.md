# Evidence policy

**Established scheduling/memory mechanisms should be separated from experimental pedagogical heuristics.**

FSRS is the Phase 1 scheduling kernel. It decides when an ability reappears. Explicit source decisions and the future pedagogical layer decide which ability or intervention is appropriate. Custom diagnostics must neither be hidden inside the FSRS adapter nor silently transform a learner's Again/Hard/Good/Easy rating.

Every nontrivial future intervention should have an `EvidenceRule` record containing:

- intervention;
- learning problem addressed;
- evidence status;
- supporting research and references;
- implementation choice;
- the part directly supported by evidence;
- the part that is an engineering or pedagogical inference;
- date last reviewed.

Allowed evidence statuses are `established`, `promising`, `experimental`, and `unknown`. “Research-based” is not an acceptable substitute for a bounded claim and references.

Phase 1 collects latency, typed-response outcomes, hints, assistance, modality, scheduler transitions, and activation origin so that later hypotheses can be tested without rewriting history. It does not diagnose learners, transform ratings, generate exercises, or call an AI model.
