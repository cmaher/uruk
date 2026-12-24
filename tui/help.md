# urukui

A keyboard-driven terminal UI for uruk tickets.

## Tickets

* `Enter`/`Space` opens a ticket; `q`/`Esc` goes back
* `C` creates a ticket in `$EDITOR` (in the working directory's project, or one you pick in the same filtering picker); `E` edits the selected ticket
* `P` sets priority, `T` sets type, `X` closes, `O` reopens, `R` marks in review
* `g` opens the goto menu; `r` refreshes
* `v` picks a saved view; `/` edits the query (Enter runs it)
* Started in a uruk project, the list shows only that project's tickets (the header says `<project> ▸ <view>`) unless the query names a project
* `p` picks the project (opened on the current one): type to filter (key or name; `All projects` while you type a start of "all"), `↑`/`↓` or `Ctrl+N`/`Ctrl+P` move, `Enter` picks (`All projects` drops the scope), `Esc` cancels
* The project, view and query are remembered per launch directory (`$URUK_HOME/urukui-state.json`) and restored the next time urukui starts there
* `h`/`l` page through results; further pages load as you reach them

## Ticket detail

* `a` shows activities, `d` shows the full description
* `c` toggles closed children; `C` creates a child ticket
* `B` sets the branch of the selected child
* `J`/`K` move the selected child down/up
* `A` adds an activity; `E` edits this ticket
* `g` goes to a child, the parent, the feature or a linked ticket

## Features

* `Enter` opens a feature (its tickets; `Enter` on one opens it); `d` shows the full description
* IDs name the project (`mcraft-F1`); a general feature has none (`F-93`). IDs from before a move keep working, in `/` queries and the editor's `feature:` too
* `S` sets the status; `J`/`K` move the selected feature down/up among its roadmap's features

## Roadmaps

* `Enter` opens a roadmap: its child roadmaps, then its features (`Enter` opens either)
* IDs are `mcraft-R1`, or `R-14` for a general roadmap
* `S` sets the roadmap's status; `J`/`K` move the selected roadmap or feature among its siblings

## Queue

* Shows a queue in order: position, ID, status, leaf counts (ready/blocked/in progress/in review/stale/to verify) and title; `main` until you pick another
* `Enter` opens the ticket; `J`/`K` move the selected item down/up; `d` removes it
* `a` asks for a ticket ID and adds it at the end
* `[`/`]` show the previous/next queue when several have items
* Updates live when the queue or its tickets change

## Everywhere

* Tabs run Roadmaps, Features, Tickets, Queue, Help; urukui starts on Tickets
* `m` switches to Roadmaps, `f` to Features, `t` to Tickets, `u` to Queue, `~` to this help, `Tab` to the next tab
* `,` opens the theme picker on the current theme ("Follow the OS" above the light and dark columns; `Space` applies), `?` lists commands, `Q` or `Ctrl+C` quits
