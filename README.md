# Context Stencil

Inspect and mask what [Pi](https://pi.dev/) sends to the model without editing your session history.

## Install

```sh
pi install git:github.com/sarr-io/pi-context-stencil
```

Open Pi and run `/context`. For a local checkout, run `pi install .` from the repository root instead.

## Usage

The overlay shows a color-coded overview of the active conversation. Tiles scale with the amount of content they represent, up to half the terminal width.

![Context overview](docs/screenshots/overview.png)

| Key | Action |
| --- | --- |
| Lowercase legend key | Toggle the filter for that kind |
| `Shift` + legend key | Mask matching entries in Context, or restore them in Recovery |
| `/` | Find a literal substring in titles or text (case-insensitive). Press Enter to keep the query and use the legend keys. The kind filter stays active. |
| `Tab` | Switch between Context and Recovery, with the same filters and legend |
| `!` then a legend letter | Toggle a saved global mask for that kind. An asterisk marks selected kinds. |
| `=` | Apply global masks each run (off by default). Turning it off keeps the selections saved. |
| `Esc` | Clear filters, go back, or close |

At the start of each run, the stencil takes a snapshot of branch masks and, if enabled, applies global masks to history already on the branch. New prompts and tool results pass through. Changes wait until the next run, including changes made during tool calls, retries, or queued follow-ups. Context hides everything the stencil masks; Recovery shows those entries and marks each as branch, global, or both. Shift in Recovery removes the branch mask only. Use `!` and the legend letter to change a global mask. Nothing is erased from session history.

### Filtering by kind

![Context filtered to tool results](docs/screenshots/filter.png)

### Finding text within a filter

![Literal search for timezone within tool results](docs/screenshots/search.png)

### Recovery

![Recovery filtered to masked tool calls, with two global kinds selected and application enabled](docs/screenshots/recovery.png)

## Development

```sh
npm ci
npm run check
npm pack --dry-run
```
