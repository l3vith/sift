# Let the agent propose a plan and the researcher approve it

Start in full-window chat. Sift proposes an editable plan before collecting evidence. The user can inspect that plan in a workflow tab or split view, minimize it, edit and approve it. Manual construction remains an advanced option. Changing research scope or processing rules requires a new approval. Moving a node has no effect on execution.

For each approved revision, preserve stable fact IDs, source locations and a per-step record of inputs, outputs, transformations and reasons for retaining, dropping or merging facts. Dropped facts remain inspectable in the audit history. A user can follow one fact across nodes and see the effect on the brief. Selecting a fact should explain why it moved or stopped. Avoid exposing private model reasoning.

The current UI uses a curated sample. Live planning, durable revisions, tool execution and enforcement of approval on the server remain implementation tasks.
