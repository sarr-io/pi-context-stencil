# Context Stencil

Inspect and mask what [Pi](https://pi.dev/) sends to the model without editing your session history.

## Install

```sh
pi install git:github.com/sarr-io/pi-context-stencil
```

Open Pi and run `/context`. For a local checkout, run `pi install .` from the repository root instead.

## Usage

The overlay shows a color-coded overview of the active conversation, including system prompts, tool calls and results, thinking, images, and summaries.

| Key | Action |
| --- | --- |
| Lowercase legend key | Show only that kind of content |
| Uppercase legend key | Mask existing entries of that kind on the current branch |
| `/` | Search block titles and text |
| `Tab` | Open recovery and press Enter to restore a branch mask |
| `!` | Toggle global masks by kind (except user messages) |
| `Esc` | Go back or close |

Masks apply to future model requests. They do not erase saved messages, retract content already sent, or remove copies of that content from other blocks.

## Development

```sh
npm ci
npm run check
npm pack --dry-run
```
