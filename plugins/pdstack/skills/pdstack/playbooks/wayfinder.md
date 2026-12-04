### Wayfinder

**You own the map, not the build. The map is the deliverable, unless its Notes carry execution into the map. It is done when no decision stands between the operator and the destination.**

Use this playbook when the open questions of an effort need more than one session to settle. For each tracker write (map, ticket, blocking edge, frontier query, claim, resolve), use the "Wayfinding operations" section of `docs/agents/issue-tracker.md`. If the repo has no such doc, use the operations in `../../setup-pdstack/templates/issue-tracker-local.md`. Other sessions can edit the same map, so read the map body again just before each edit to it.

**The map** is one tracker item with these sections:

- **Destination**: the spec, decision, or change the map finds its way to, in one or two lines. It fixes the scope.
- **Notes**: the domain, the skills each session calls, and standing preferences.
- **Decisions so far**: one line per closed ticket, its linked title and a one-line gist. The decision lives only in its ticket.
- **Not yet specified**: the fog of war. A question you can tell is coming but cannot yet state sharply goes here. A question you can state sharply is a ticket, even when it is blocked.
- **Out of scope**: work past the destination, one line each with the reason. It never becomes a ticket.

**A ticket** is one question whose answer is a decision, sized to one session. Its body is a `## Question` section. In text for the operator, name each ticket by its title with its link inside, never by a bare number. Resolve each ticket by its type:

- **research** (AFK): as soon as you create one, claim it and start a background `pdstack:pdstack-agent` on the `judgment and prose` model. The agent uses the **how** or **why** skill for this repo and primary sources outside it. It posts the answer, closes the ticket, returns a one-line gist, and leaves the map to you. When it reports, review the answer and run Work steps 4 and 5 for it, one agent at a time.
- **prototype**: run steps 1-5 of `playbooks/prototype.md`. The chosen direction is the ticket's answer, not a hand-off to Feature. When the observed output settles the question, resolve it yourself. When it is a taste call, present the variants and let the operator pick.
- **grilling** (HITL): a product or preference call that no run can settle. Grill the operator. Number each question, give your recommended answer, and wait. Run **domain-modeling** for each new term. Only the operator's own answer resolves it.
- **task**: work that must happen before a decision can. Do it yourself when you can. Otherwise give the operator an exact checklist. The answer records what was done and each fact later tickets need.

#### Chart the map

The operator gives a loose idea.

1. Name the destination with the operator. Done when the operator accepts the one or two lines.
2. Map the frontier breadth-first: every open decision across the whole space, none followed deep. If this session can settle all of them, there is no fog. Say so, route to **Multi-phase plan** or the matching build playbook, and stop.
3. Create the map with Destination and Notes filled, Decisions so far empty, and the fog in Not yet specified.
4. Create each ticket you can state sharply now. Then wire the blocking edges in a second pass. Done when each ticket has its type and each edge is in place.
5. Stop when every research agent has reported and its answer is on the map. Charting resolves no other ticket.

#### Work the map

The operator gives a map, and can name a ticket.

1. Load the map body. Fetch another ticket's body only when the current ticket needs it.
2. Take the named ticket, or the first frontier ticket. When the operator is away, under an autonomy grant or inside a worker, take the first frontier ticket that needs no operator. Claim it before any other write. If no frontier ticket exists but open tickets remain, list each claimed ticket and each blocked ticket with its blockers, and stop. A claimed ticket that the operator names resumes under its claim.
3. Resolve it by its type. Call each skill that Notes names.
4. Post the answer as the resolution, close the ticket, and append its line to Decisions so far.
5. Update the map. Create and wire each new ticket the answer surfaced. Move each fog patch that is now sharp into a ticket and delete it from Not yet specified. Close each ticket that the answer puts past the destination, with its line in Out of scope. Update or close each ticket that the answer makes wrong.
6. If no open ticket remains and Not yet specified is empty, the way is clear. When the destination is a change, run **Multi-phase plan** with the map as its input. Otherwise the cleared map is the deliverable. If tickets remain, stop. One session resolves one ticket, research tickets excepted.

**Reply:** for a chart, the map link, the destination, the frontier tickets by name, the research answers, and the fog. For a work session, the ticket and its decision, the tickets and fog the answer changed, and the next frontier ticket. When no frontier ticket exists, give the claimed and blocked list instead. When the way is clear, give the plan path or the cleared map.
