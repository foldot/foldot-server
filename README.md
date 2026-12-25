# <img src="docs/foldot.svg" width="40" height="40" alt=""> Foldot Server

**Unfold your ideas.** The open-source canvas you can build on.

For an earlier clone, update the remote. `git remote set-url origin https://github.com/foldot/foldot-server.git`

[简体中文](README.zh-CN.md) · [Canvas](https://github.com/foldot/foldot) · [Roadmap and licensing](https://github.com/foldot/foldot/blob/main/docs/roadmap.md) · MIT · Alpha

A small, single-process collaboration service for the [Foldot canvas](https://github.com/foldot/foldot) and [React SDK](https://github.com/foldot/foldot-sdk). WebSocket clients exchange Loro updates. SQLite holds the latest durable snapshot of each room.

[Run](#run) · [Deployment](#deployment-boundary) · [Sync](#protocol-v1) · [Persistence](#structured-persistence) · [Room versions](#room-version-history)

Use [Foldot Server alpha.80](https://github.com/foldot/foldot-server/releases/tag/v0.1.0-alpha.80) with the matching editor and SDK, or build all three from main. Back up the data directory before upgrading. Earlier release archives keep their original names.

## Layout grids

On this development branch, the optional `layoutGrids` property of a frame stores up to eight editor overlays. The server validates shape ownership, track counts, dimensions, colors and opacity. Square spacing and fixed track sizes are stored in board units. Stretch widths are derived from the frame. Each frame's stack is a single collaboration value, independent of the geometry register.

SQLite stores this property on the frame entity alongside the snapshot. View-only projections omit it. No database migration is required. Upgrade the editor, SDK and server together. Earlier validators may reject this property.

## Rulers and guides

On this development branch, the page entity in `foldot.board/1` can carry a `guides` array. A guide has a page-local ID, an axis (`x` or `y`), a finite position in board units and an optional lock. Each page accepts up to 512 guides. A snapshot stores each guide separately so concurrent work on different lines survives a merge. SQLite persists the projected page properties in the same transaction as the snapshot. No database migration is required.

The review projection omits guides. Editor clients receive them, including in editable files and room history. Upgrade Canvas, SDK and Server together before using this in shared rooms. An older client can omit the guides on save.

## Turn a sticky note into a decision

On this development branch a note and a diagram shape share a stable entity ID when converted. SQLite commits the snapshot, type, properties and relations together. Wires, pinned comments and generated screens retain their endpoints.

When a collaborator edits star geometry or text fitting during a switch to a note, the shared projection hides incompatible settings while preserving the underlying edits for undo. Imported documents still require properties valid for the declared type. Upgrade the server with the editor and SDK before using this in a room. The contract remains `foldot.board/1` and the database needs no migration.

## Trace a prototype button

This development branch accepts the optional `sourceWire` relation in `foldot.board/1`. A generated action button can refer to a diagram wire on the same page. SQLite stores the edge in `relations` alongside the existing navigation edge. The snapshot and structured graph retain the same association. The view-only projection strips it. No table migration is needed.

Use the matching Canvas and SDK builds. Back up the database before upgrading. Existing boards without this edge remain readable. Earlier validators may reject boards using it. **Save without choice links** exports an editable copy for the preceding reader.

## Long prototypes

Generated screen numbers keep their two-digit form through 99. Larger indices use plain decimal text. The shared validator checks the `storySlot` index against the board object limit. SQLite keeps this authoring baseline on the entity. Review data omits it. The schema stays unchanged. Use matching Canvas, SDK and Server builds before saving step 100 or later. [Try a long flow](https://github.com/foldot/foldot/blob/main/docs/guide.md#navigate-a-long-prototype)

## Fit text to shape

The optional boolean `fitText` on a diagram shape travels with the entity and its room snapshot. SQLite stores the full label and authored typography. Clients measure the available space when displaying or exporting a shape. No SQL migration is required. Older validators reject the new field. Update Canvas, SDK and Server together before enabling it. [Try the example](https://github.com/foldot/foldot/blob/main/docs/guide.md#fit-text-to-shape)

## Change diagram shapes

A diagram shape can change its type while keeping the same entity ID. The snapshot, entity type and relations are committed together. All eight diagram kinds accept shared text styles. If a simultaneous edit changes a star's point count or inner radius while it becomes an ellipse, the projection omits those parameters on the ellipse. History can restore them on undo. Graph imports still validate parameters against the declared kind.

Upgrade the canvas, SDK and server together before sharing these text style links. Older builds can reject them. No SQL migration or new document version is needed. [Change shape workflow](https://github.com/foldot/foldot/blob/main/docs/guide.md#change-a-shape-in-place)

## Review design layers

On main, a linked copy can carry an optional `designChange` property. A value of `moved` preserves its current geometry until its new parent is accepted. A value of `removed` records a source deletion after the instance reference has been cleared. The server validates these markers, stores them with the entity and omits them from the review projection. Applying an edit batch uses the existing snapshot and graph transaction.

Upgrade SDK, Canvas and Server together before sharing boards with pending changes. The contract remains `foldot.board/1`. Earlier builds cannot read the new optional property. [Editor workflow](https://github.com/foldot/foldot/blob/main/docs/guide.md#review-design-layers) · [SDK integration](https://github.com/foldot/foldot-sdk#review-design-layers)

## Follow screen layout

On main, linked screens use the existing `instanceOf` relation and an optional `layoutLink` object on the instance. Its numeric keys are local overrides for `x`, `y`, `width`, `height` and `angle`. An empty object follows all applicable fields. Branch buttons may also store `above` from 1 to 11. The server validates these values before committing a room.

A geometry edit on one page can move layers on another. Rooms containing layout links therefore use the shared SDK projection for every geometry commit. SQLite stores the effective coordinates and local overrides alongside the exact collaborative snapshot. A partial index lets other rooms keep their incremental geometry path. Review documents omit the layout and instance metadata. The contract stays `foldot.board/1`. Upgrade the server and editors together before enabling layout links. Older builds reject the optional field.

[Editor workflow](https://github.com/foldot/foldot/blob/main/docs/guide.md#follow-screen-layout) · [SDK integration](https://github.com/foldot/foldot-sdk#follow-screen-layout)

## Update from notes

Generated frames store a `sourceNote` relation to a sticky note or diagram shape on the same page. The relation keeps the same target when a shape changes its outline. Upgrade all three projects before sharing a flow with diagram sources. Other frames in the same set point to its entry frame through `storyRoot`. The two links use the existing SQLite relations table. Text, button and accent layers can carry a `storySlot` property with the role and last generated value. This lets the editor preserve a hand-written label when notes change. The server validates links, roles, value types and bounds as part of the shared `foldot.board/1` contract.

Deleting a source clears the relation and leaves the screen intact. Full snapshots and editable boards contain the authoring links and baseline values. The view projection omits these fields, but visible notes are still reviewable. Older readers including alpha.80 predate the optional fields. Use matching builds. [SDK example](https://github.com/foldot/foldot-sdk#update-from-notes)

## Diagram bends

On main, an optional numeric `bend` property on a wire records a user-adjusted curve. The accepted range is −10000 to 10000 board units. A missing value enables automatic routing. The existing `from` and `to` relations determine the endpoints. SQLite persists the property and snapshot together. Clients derive the ports, curve and label position. Update clients and server together before saving a bend. Older readers can reject this property.

The same wire can persist a hex stroke color, weight, dash pattern and one of three arrowhead modes. The validator rejects unknown patterns and arrowhead values before committing a checkpoint. [SDK fields](https://github.com/foldot/foldot-sdk#wire-styling-and-keyboard-access)

## Style each end of a connector

On main, wire entities can store `startTip` and `endTip` as separate optional properties. Each takes `none`, `open`, `arrow`, `triangle`, `diamond`, `circle` or `bar`. Missing values inherit the corresponding end of the existing `arrowheads` preset. SQLite stores only the authored properties. A tip change preserves the `from` and `to` relationships. Unknown values and tip properties on other entity types fail validation before storage.

Keep editor, SDK and server on matching builds. The schema remains `foldot.board/1`. Existing boards need no rewrite. Older readers including alpha.80 cannot read the new fields. [SDK example](https://github.com/foldot/foldot-sdk#style-each-end-of-a-connector)

## Connect anywhere on a shape

On main, either wire endpoint can store a local position as `{u, v}` in its existing `fromPort` or `toPort` property. The validator accepts only two finite numbers from 0 to 1. Named side strings and omitted properties retain their meaning. Each end merges independently, with both coordinates stored together. SQLite and binary checkpoints keep the same from and to relationships. Upgrade the SDK, server and editor together before exchanging custom positions.

## Connect from a side

On main, the optional wire properties `fromPort` and `toPort` store local side names. The side names are top, right, bottom and left. The existing from and to relations still identify the objects. The editor computes the visible attachments from the projected scene. SQLite stores only the side choice, so moving a card requires no wire update. Invalid side names and side properties on non-wire objects fail validation. Upgrade all components together before sharing pinned wires.

## Automatic connector routing

On main, an optional Boolean `autoRoute` on a wire is stored with its other properties. The SDK recomputes detours from visible objects. Moving a card changes its own geometry without writing generated corners or extra relations to the wire. The server validates the property for snapshots, updates and SQLite reads. Use matching main builds, including for live reviews. Alpha.80 predates this property.

## Waypoints and labels

Matching main builds accept two optional wire properties. `waypoints` holds 1–32 ordered pairs of finite board offsets from the attachment midpoint. `labelPercent` is an integer from 5 to 95. Deleting these properties restores the default layout. They use the existing entity row, checkpoint and review projection. Endpoint relations do not change. Concurrent edits to the list resolve as a single property. Older builds including alpha.80 reject these fields. Back up the data directory before updating all three components.

## Run

Use the [web repository’s Compose setup](https://github.com/foldot/foldot#self-host-with-collaboration) for the complete product. For a standalone server, download the [.tar.gz release asset](https://github.com/foldot/foldot-server/releases) containing dist, package.json and the lockfile. Extract it in a new directory and run `npm ci --omit=dev` followed by `npm start`. GitHub’s automatic source archive requires a build.

### Build from source

Use Node.js 22.18+ or 24. The built-in SQLite module may emit an experimental warning.

~~~sh
npm ci
npm test
npm start
~~~

Or use Docker with a persistent volume.

~~~sh
docker build -t foldot-server .
docker run --rm -p 127.0.0.1:8787:8787 -v foldot-data:/app/data foldot-server
~~~

GET /health returns `ok`. The default bind address outside Docker is 127.0.0.1. HOST, PORT, DATA_DIR and ORIGIN override the defaults. The default data directory is ./data. Use the same origin for the web app and API. If a reverse proxy rewrites Host, set ORIGIN to the exact public web origin including scheme and port. Forward WebSocket upgrades for /sync.

## Deployment boundary

Use this alpha with a small trusted group. The room key grants write access. Request origin checks are browser safeguards. The service has no user accounts, per-user roles, quotas, edit key rotation, automatic expiry or end-to-end encryption. Rooms and their edit history persist until the operator removes the data. Treat the database and backups as sensitive.

Keep the default loopback binding for local use. Protect a shared installation with TLS, authentication, rate limiting and storage limits at the reverse proxy. Avoid exposing an anonymous instance on the public internet. Back up the database with SQLite backup tools or stop the service before copying the whole data directory. Run one writer per data directory.

## Protocol v1

| Route | Purpose |
| --- | --- |
| GET /health | Process readiness |
| POST /rooms | Create a new room from a binary checkpoint |
| WebSocket /sync | Synchronize editors and deliver read-only projections |
| POST /views | Enable or revoke a review link |
| POST /versions | Save, list or retrieve room checkpoints |


1. POST a Loro snapshot with Content-Type application/octet-stream to /rooms. The meta map must contain version 1. The 201 response contains a room edit key.
2. Connect to /sync and send the key as the first text message within five seconds. The first server message is a binary snapshot.
3. Merge the snapshot and send any missing local changes. Send subsequent local updates as binary messages. The server persists each change before acknowledging with the text "saved" and relaying it to the other peers.
4. Reconnect using the same handshake. Maximum update and snapshot size is 16 MiB. The SDK implements this protocol in connect().

### Revocable review links

POST JSON to /views with the room edit key in the room field and action set to enable or revoke. Enabling returns a separate view token. It remains stable until revocation. Forward /views through the same trusted proxy as /rooms. Send view: followed by the token as the first text frame on /sync. Viewers receive the current filtered graph, then a new graph after each committed change. Binary edits and other client messages are rejected on this channel. Revocation closes active viewers and invalidates the token. All editors can manage the room's shared view link.

Treat review links as sensitive. Visible objects, their source images, all page names and visible text are sent to viewers. Cropped pixels are still present in the original image. Hidden layers, comments, extension props and operation history are excluded. Recipients can save received data. Revocation prevents future updates and cannot erase copies. Full graph delivery favors small trusted review groups.

### Room version history

Forward POST /versions under the same access controls as /rooms. Send the room edit key and an action in a JSON body. The list action returns name, time, revision and id for each saved version. The save action takes a name up to 100 characters and captures the current committed graph. The read action takes a version id and returns a graph from that room. These immutable records include hidden layers and comments, and exclude collaboration history. All room editors can read them. Review links have no access. Each version stores a complete graph in the same SQLite database. Include it in volume backups and budget disk space accordingly.

## Optional guest cursors

After receiving the first binary snapshot, send the text frame `cursors` to opt in. Send JSON objects with page, x and y in board units at most 20 times per second. An optional name (up to 32 UTF-16 code units) is an unverified session label, never an identity. Send JSON null to hide the pointer. The service forwards an ephemeral connection id and cursor only to subscribed peers in the same room. Clients filter by page. Cursor messages have a 512-byte limit and never cause a snapshot write or a saved acknowledgement. The server coalesces bursts within 25 ms, sends the last pending pointer and clears queued updates on hide or disconnect. Older clients can keep using binary edits alone.

An editor may opt in to attach a view rectangle to cursor updates. The service retains only the latest active broadcast in memory for newly connected editors in the same room. The quiet flag suppresses a pointer when the editor is only sharing a viewport. Leaving the room clears the broadcast. No viewport events are delivered to review links.

### Workshop sessions

Editors may subscribe to the transient workshop timer with the text frame timers. Commands start a countdown of up to two hours, pause, resume, add a minute or stop. All subscribed editors in the room receive the current remaining milliseconds and running state. No timer data is written to disk. A restart or the last subscriber leaving clears it.

Room voting uses a transient round per room. The round snapshots 2–200 visible sticky notes and allows 1–20 choices per session. Editors can change their own choices while the round is active. Totals appear after the round closes. The service keeps picks in memory keyed by client-supplied participant IDs. These IDs do not authenticate people. Any editor can finish or clear a round. Use only for informal workshops. Restarting or disconnecting every participant clears the voting state.

## Structured persistence

The pinned SDK is a build-only dependency. The server compiles its environment-neutral contract and runs without React. Rooms keep the Loro checkpoint for offline sync and personal history. SQLite also stores a board revision, typed entities and outgoing and incoming relationships under the same room ID. The write transaction includes the checkpoint and all affected rows. A rejected transaction broadcasts nothing.

The storage module exposes read(room) for a validated document and revision. Old rooms are projected on first access with their existing checkpoint intact. For a database upgrade, back up the whole data directory first. Use one server process per volume. Do not edit SQL rows directly or mix server versions. The checkpoint and normalized rows must advance together.

Treat all tables as private. Room IDs are edit capabilities. The service deliberately exposes no anonymous board listing or global query endpoint.

### Relationships and deletion

When a new edge races deletion of its target, the shared projection checks the target's deletion history. It omits dangling wires and replies from current rows and retains the CRDT checkpoint for undo. Unknown references still fail validation. Before updating, back up the volume and upgrade editors and server together.

Comment records and replyTo edges require a compatible editor and server starting with alpha.9. Upgrade both before creating comments. Replies must point to a thread root on the same page. Room members can read and edit all discussions. No identity claims are made.

The alpha.13 contract supports independent wire entities. Each has from and to relationship rows targeting distinct visible object types on one page. Multiple wires can share either endpoint. Their routing and labels are entity properties. Existing prototype links remain supported.

Topic entities use same-page branchOf relations. Cycles and excessive nesting are rejected. Collapsed branches stay in editable rooms and are excluded from review payloads.

Library instances can reference a main component on another page. The current projection resolves inherited appearance and text at read time while preserving per-instance overrides. The Loro checkpoint retains independent override flags. Upgrade clients and server together before editing instances.

Nested frames use same-page parent relations. The shared validator checks for cycles and a maximum of 32 ancestors. A hidden subtree is filtered recursively from viewer payloads regardless of record order.

### Properties and geometry

Table cells may arrive as a nested Loro map or as part of an older atomic table. Both project to identical plain cell dictionaries in the board graph and SQLite. Keep collaborators on the same editor version. Legacy checkpoints retain their original synchronization granularity.

Starting with alpha.12 the shared contract reads inline text attributes from Loro and projects them into normalized UTF-16 ranges for SQLite. Upgrade both editor and service before using formatting. Previous boards without formatting remain readable.

Frame alignment and distribution are validated and stored with the frame. Children retain their original geometry. Their rendered positions are computed locally by the SDK.

Parametric shape definitions are stored as typed properties. Polygon and star counts, star radius, stroke color and dash pattern are validated before commit.

An optional layer name is stored independently of object text and must be at most 160 characters.

Path points accept either a pair of coordinates or six numbers including two relative cubic controls. The server validates dimensions, closure and interior color before writing.

Imported vectors persist as native shapes. Filled contours may have an optional boolean noStroke property. No SVG markup is required for persistence.

Widget property maps are projected to plain string dictionaries in SQLite. The service does not execute widget code, and review links omit custom properties and component identifiers.

Two-stop fills store a type, angle in degrees and second color alongside the base fill. The projection rejects unknown types, non-hex colors and out-of-range angles.

A crop may carry the source aspect ratio. Legacy crop records keep their original interpretation. The checkpoint and graph retain original image pixels.

Compound geometry uses normalized closed contours. The projection checks finite pairs, closure, nesting structure and a total per-object limit of 50,000 points.

## License

MIT. This service uses ws and loro-crdt under their respective licenses.

## Measuring a geometry edit

After building, run `node bench/roundtrip.mjs 10000 --disk` to create a temporary database, import a board of 10,000 connected notes and measure 15 local WebSocket edits. The median includes the client send and server acknowledgement. For projection writes alone use `node bench/storage.mjs 10000`, adding --full to force full projection. This benchmark excludes browser rendering, network latency and review subscribers.

The writer keeps at most eight active committed documents with a combined snapshot byte budget of 32 MiB. Runtime memory can exceed the serialized size. Closing the last editor evicts its room. Rejected updates discard the speculative replica. For a small geometry-only update, the writer validates changed rows and commits them with the checkpoint and revision. Structural changes use full projection. Keep one process per database.

Child constraints are stored alongside geometry. Clients commit the frame resize and affected child positions together. SQLite updates all compatible geometry rows and the room revision in one transaction.

Named color definitions live in style entities. A linked shape stores its style relation and the currently projected paint. The server omits palette definitions and style identifiers from review payloads.

Prototype overlays store the action on the source entity and keep the destination in the same page's existing `to` relation. A view link omits both when the target is hidden. Playback state stays local. Update the server and room clients together before using these actions.

Object comments use an `anchor` relation and a normalized `pin` property on the root comment. A move writes the object's geometry once. The editor resolves pin positions from that geometry and the layout of ancestor frames. Replies keep their `replyTo` relation. Review links omit discussions, including anchor relations. Update room clients and server together.

Layout policies use the same entity properties as the client. Frame padding, row gaps and per-axis sizing are stored separately from the geometry register. The database keeps intrinsic dimensions so the editor can reflow a nested frame without overwriting its fixed dimensions.

Named typography is stored as textStyle entities and outgoing textStyle relations. The room checkpoint preserves field-level style edits. Review links carry the displayed text settings without names or references to the style library.

Review links include the prototype viewport dimensions and fixed-layer flags. Presentation scroll positions belong to each viewer and are never written to a room.

Component variant definitions are stored as variantSet entities. Each participating original has a variantSet relationship and an ordered variantValues property. Instances use their existing instanceOf relationships, including across pages. Read-only clients receive resolved shapes without set definitions, variant names or membership edges. Use matching editor and server builds when introducing these fields.

**Variant sync in alpha.79.** Property picks merge independently in the binary checkpoint. SQLite and the read-only payload expose only the resolved result. One editable instance points to one source via instanceOf, even when separate clients changed different properties. Upgrade editors and server together. Existing alpha.78 files can be opened without migration. Keep a database backup before upgrading a shared server.

### Color modes on main

A colorMode entity stores per-color values keyed by style ID. A frame's colorMode relation selects the nearest palette for its descendants. Mode values occupy separate entries in the checkpoint, so independent changes can merge. SQLite stores the effective object colors alongside the mode entities. View links omit palette definitions and use the resolved colors. Back up the database before upgrading. Keep editing clients and the server on compatible builds.

### Offline handoff on main

Generated prototypes sync as ordinary frames, text, buttons and destination relations. The server and offline player export share the SDK's `reviewDocument` filter. Live views include visible content on all pages. The offline presentation exporter restricts that further to visible frames on the active page. It runs in the client and never sends an export to the server. Revoking a review link cannot recall a downloaded file.

### Prototype flow starts on main

A frame's optional `flowName` is a single-line property stored on the frame entity. Both `to` and `otherwise` relations determine reachability. Hidden starts are excluded from live review. A flow shortcut changes the viewer's opening frame while the same view token still grants access to all visible pages. Revoking that token disables every shortcut. Offline single-flow presentations are filtered by the client. Update the server and editor together before using named flows.

### Prototype transition data

The interaction property can carry the effect, duration and easing of a navigate, overlay or swap action. The existing `to` relation stores the primary destination. Unsupported settings are rejected before updating SQLite. When a target is hidden, the review omits both the destination and its interaction. Animation state is local to each viewer. Use matching main builds of the server and editor before saving transitions.

### Smart animate

The smart transition is valid for navigation between screens. Its effect, duration and easing travel with the existing interaction property. The server validates these values before committing, stores names on shape entities and sends visible layers to live reviewers. Playback performs the matching. Offline presentations use local matching numbers generated by the editor. No per-frame animation data is written to SQLite.

### Prototype variables

Use matching main builds of all three projects for [Pulp juice bar](https://github.com/foldot/foldot/blob/main/examples/pulp.foldot). The existing `foldot.board/1` graph stores each definition as a `variable` entity with a name and a text, numeric or Boolean initial value. The same tables also support the additional steps below.

| Relationship | Target | Meaning |
| --- | --- | --- |
| `assignVariable` | Variable | Write the value described by the shape's assignment |
| `displayVariable` | Variable | Show its current value in a label |
| `testVariable` | Variable | Compare after the write using the shape's condition |
| `to` and `otherwise` | Frames | Open the matching or alternative destination |

A room stores the author's rules and defaults. Individual playback choices stay in the viewer. Live review includes only definitions used by visible content, replaces variable names with neutral labels and retains IDs for continuity. Defaults and action values remain readable. A hidden branch target removes the conditional link from review. Keep confidential data out of prototypes.

Run `npm test` to check the SQL rows, both paths, checkpoint recovery and rollback on invalid references or types.

### Ordered action storage

Use matching main builds of [Foldot Canvas](https://github.com/foldot/foldot) and [Foldot SDK](https://github.com/foldot/foldot-sdk). The first references retain their original slots. Each additional action or test uses an indexed relation such as `assignVariable:1` or `testVariable:1`. Operators, comparison values, the order of the remaining steps and the all/any choice stay on the shape. Variable entities can hold custom Boolean labels. Each list has a maximum of 16 entries. The service validates every operand and reference before committing the graph and snapshot together. The two lists merge independently. Concurrent changes to the same list resolve as a whole.

### Upgrading an existing room

Back up the data directory and retain the existing volume and Compose project name. The current contract is `foldot.board/1`. The server validates earlier v1 rows on read and updates their contract tag on the next successful write. Existing saved versions keep their immutable source bytes. Reads return a normalized graph. Editor-only test values and viewer choices never enter the database.
