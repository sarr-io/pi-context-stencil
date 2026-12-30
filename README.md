# Context Stencil

Inspect and mask what [Pi](https://pi.dev/) sends to the model without editing your session history.

## Install

```sh
pi install git:github.com/sarr-io/pi-context-stencil
```

Open Pi and run `/context`. For a local checkout, run `pi install .` from the repository root instead.

## Usage

The overlay shows a color-coded overview of the active conversation, including system prompts, tool calls and results, thinking, images, and summaries.

![Context overview](docs/screenshots/overview.png)

| Key | Action |
| --- | --- |
| Lowercase legend key | Toggle the filter for that kind |
| `Shift` + legend key | Mask matching entries in Context, or restore them in Recovery |
| `/` | Find a literal substring in titles or text (case-insensitive). Press Enter to keep the query and use the legend keys. The kind filter stays active. |
| `Tab` | Switch between Context and Recovery, with the same filters and legend |
| `!` | Toggle auto-reset globally (off by default). When on, Pi clears the active branch’s masks before each new run. |
| `Esc` | Clear filters, go back, or close |

Masks target only existing entries on the current branch. Edits made mid-run take effect at the next run, never halfway through tool calls, retries, or queued follow-ups. The stencil filters the copy sent to the model; it does not erase history or retract content already sent.

### Filtering by kind

![Context filtered to tool results](docs/screenshots/filter.png)

### Finding text within a filter

![Literal search for timezone within tool results](docs/screenshots/search.png)

### Recovery

![Recovery filtered to masked tool calls, with auto-reset on](docs/screenshots/recovery.png)

## Development

```sh
npm ci
npm run check
npm pack --dry-run
```
