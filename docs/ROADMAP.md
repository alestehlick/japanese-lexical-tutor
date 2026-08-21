# Roadmap

The next major stage is:

**diagnosis → targeted intervention → contextual transfer → automaticity**

## 1. Diagnosis

Derive explicit, inspectable `DiagnosticSignal` records from immutable history: repeated first-kana assistance, slow successful retrieval, meaning/pronunciation asymmetry, print/listening asymmetry, orthographic weakness from sound, and stable confusion patterns.

## 2. Targeted intervention

Select a bounded intervention through an `EvidenceRule`. Candidate mechanisms include selective listening tasks and contrast exercises. FSRS remains responsible only for timing the trained ability.

## 3. Contextual transfer

Add reading passages, contextual interpretation questions, constrained production, and transfer probes only after the isolated lexical representation is measurable.

## 4. Automaticity

Add carefully timed probes that distinguish accurate but effortful retrieval from fluent retrieval without turning raw speed into an unqualified learning target.

## Later generated material

Constrained AI-generated material may eventually support contextual exercises after validation, provenance, evidence labeling, and failure handling exist. It must remain optional and outside the scheduler/review core. Version 3 uses Supabase only for the private canonical collection; it contains no LLM, generative-AI call, or local model.
