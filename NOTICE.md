# NOTICE

pdstack copies files from upstream MIT-licensed work. The pdstack changes and additions are (c) 2026 Paul DeVito, under the [MIT license](LICENSE). All upstream copyright notices and license terms stay in place.

`provenance.json` records the upstream, the path, and the commit of each copied file, and states whether pdstack changed it.

## Upstream sources

| Upstream | Copyright | License file | What pdstack copies |
|---|---|---|---|
| [cursor/plugins `pstack/`](https://github.com/cursor/plugins/tree/main/pstack) | (c) 2026 Lauren Tan | [LICENSE-pstack](LICENSE-pstack) | The original pstack skills, principles, playbooks, and agents, through pstack-claude. |
| [michael-denyer/pstack-claude](https://github.com/michael-denyer/pstack-claude) | (c) 2026 Lauren Tan, (c) 2026 Michael Denyer | [LICENSE-pstack-claude](LICENSE-pstack-claude) | The Claude Code port of pstack. pdstack copies its files directly. |
| [cursor/plugins `cursor-team-kit/`](https://github.com/cursor/plugins/tree/main/cursor-team-kit) | (c) 2026 Cursor | [LICENSE-cursor-team-kit](LICENSE-cursor-team-kit) | `deslop`, `make-pr-easy-to-review`, `fix-ci`, `fix-merge-conflicts`, `get-pr-comments`, and `what-did-i-get-done`, through pstack-claude. |
| [cursor/plugins `thermos/`](https://github.com/cursor/plugins/tree/main/thermos) | (c) 2026 Cursor | [LICENSE-thermos](LICENSE-thermos) | The thermo skills and agents, through pstack-claude. |
| [mattpocock/skills](https://github.com/mattpocock/skills) | (c) 2026 Matt Pocock | [LICENSE-mattpocock-skills](LICENSE-mattpocock-skills) | `domain-modeling`, `wait-what`, and `writing-for-agents`. |
| [humanlayer/skills](https://github.com/humanlayer/skills) | (c) 2026 HumanLayer | [LICENSE-humanlayer-skills](LICENSE-humanlayer-skills) | `show-me`. |
| [kunchenguid/gh-axi](https://github.com/kunchenguid/gh-axi) at `5188b2d` | (c) 2026 Kun Chen | [LICENSE-gh-axi](LICENSE-gh-axi) | Adapted, not copied whole: the AXI error and `help[n]:` output shape in `plugins/pdstack/scripts/forge/output.mjs`, and the gh stderr patterns, check buckets, and latest-check rule in `plugins/pdstack/scripts/forge/adapters/github.mjs`. |
| [toon-format/toon](https://github.com/toon-format/toon) `@toon-format/toon` 4.4.0 | (c) 2025-PRESENT Johann Schopplich | [LICENSE-toon-format](LICENSE-toon-format) | Adapted: the TOON string quoting and escaping rules in `plugins/pdstack/scripts/forge/output.mjs`. |
| [escidmore/forgejo-axi](https://github.com/escidmore/forgejo-axi) at `bb2d38c` | (c) 2026 Evelyn Scidmore | [LICENSE-forgejo-axi](LICENSE-forgejo-axi) | Adapted, not copied whole: the draft-title prefixes, the head-out-of-date match for a 409, the retry of a merge answered 405 "try again later" with the same head, and the read-back after a merge error, in `plugins/pdstack/scripts/forge/adapters/forgejo.mjs`. |
