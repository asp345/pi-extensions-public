---
name: deslop
description: Remove AI-typical phrasing, comments, and compatibility layers from prose or code in a file or directory. A subagent reviews the target and the main agent makes the edits. Use only when the user asks to deslop.
disable-model-invocation: true
---

# Deslop

Rewrite the file or directory the user named so it no longer reads as model output. If no path is clear, ask which path. A subagent reviews the target and reports the spans to fix. You make every edit yourself.

If the target is a directory, walk source and prose files. Skip generated output, lockfiles, and vendored trees.

## References

| File | Use for |
|---|---|
| [references/prose.md](references/prose.md) | Prose files, and the comments, docstrings, and user-visible strings of code files: sentence rules, English and Korean habits, examples |
| [references/code.md](references/code.md) | Code files: comments, compatibility layers, leftover constructs, excessive tests |

## Editing rules

Keep technical content, math, labels, defined terms, identifiers that still name the live path, and the strength of every claim. Do not invent facts, numbers, sources, opinions, or first-person color the text did not already have. Do not swap AI filler for punchy filler. If a span is fluent but empty, cut the empty frame or leave it; do not fabricate a sharper claim.

Phrase swaps alone are not enough. Structure and rhythm are the stronger tells: binary contrasts, forced threes, metronomic sentence length, punchline fragments, restated headings, and paragraphs that land on a slogan. Edit clusters of habits, not isolated words. When several habits sit in one sentence, rewrite that sentence once.

Remove all figurative language: metaphor, simile, and personification, in any language. Every replacement states the literal operation. Never introduce figurative language or an em dash in a replacement.

Write every replacement by the sentence rules in `references/prose.md`. Do not compress what remains: a replacement must not chain nouns, drop "that" from a long clause, or use a noun as a verb to save words. A shorter sentence that is harder to parse is an error.

Prose files: do not reflow paragraphs, reword math, or touch LaTeX commands, labels, \ref/\cite, code fences, YAML, or document structure. Do not add contractions to academic prose. Do not add "you" or personality to technical or formal text.

Code files: do not reformat unrelated lines. Do not rewrite algorithms for style. Do not add tests, compatibility shims, or feature flags.

When in doubt whether a phrase is an AI habit, or whether a code path is dead, leave it.

## Workflow

### 1. Review by a subagent

Launch one subagent with `subagent` and `action: "launch"`. In `context`, give the absolute paths of the target and of the reference files that apply to it. Use this prompt:

```text
Review the target files for AI-typical writing and code residue. Read the reference files in full, then read every target file in full. Report each span that breaks a sentence rule or matches a listed habit. For each finding give the file path, the line number, the span quoted verbatim, and the name of the rule or habit as the reference file names it. Report several habits in one sentence as one finding. In prose files, skip quotations, code fences, math, LaTeX commands, YAML, and terms the document defines. For a file with no findings, say so in one line. Do not edit any file and do not write replacements.
```

While the subagent works, read the same reference files and the target.

### 2. Edit

The report is a list of candidates. Check each finding against the reference file and the editing rules, and add any listed habit the report missed. Make every edit yourself. The subagent edits nothing.

Work in passes. Code pass first, following `references/code.md`. Pass 1, structure: sentence rules, contrast frames, tricolons, fragments, repeated openings, synonym cycling, heading restatements, header forms, section-end recaps, mechanical transitions, copula dodges, -ing analyses, false ranges, vague sources, hollow closings, wh-clauses, compressed syntax. Pass 2, diction: filler, inflation, certainty without evidence, marketing adjectives, AI vocabulary, Korean translationese, punctuation tics. On code, pass 1 and 2 touch only comments, docstrings, and user-visible strings.

### 3. Re-read

Re-read the changed regions. Ask: what still sounds generated? Did any claim, name, number, citation, LaTeX token, or live-path behavior change? Treat either as an error and fix it. Confirm that no markup broke. After a deletion, confirm the remaining path still compiles at the call sites you touched.

Report to the user the sentences and slides left unchanged because the text states no evidence for the claim, and the code paths left in place because they might still be live.
