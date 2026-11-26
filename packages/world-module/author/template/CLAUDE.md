# The world {{world}}

This folder is a fictional world kept with musai. Use the `musai-world` skill for any work on it:
it holds the loop, the language and the procedure for turning a draft into canon.

- musai here is `{{musai}}`; every command in the skill written `musai` means that.
- The world is `{{world}}`: pass `--world {{world}}` to every `musai.world` verb.
- `canon/` is the world, declared. `proposed/` holds what is not yet agreed. `draft/` holds the
  sources, never edited. `notes/questions.md` holds what the sources say two ways.
- A chat export (PDF, HTML or text) is split into turns and an index skeleton by
  `{{turns}} draft/<export> --out draft`.
- After any edit under `canon/` or `proposed/`, a hook builds the world and its findings arrive
  with the edit; read them before going on.
- The author decides what is true. Propose, build, show, and declare only what they agreed to.
- A hook keeps this folder on the musai build it runs and says, at a session's start and after an
  edit, when that build lags musai's checkout. When it says STALE, or a `musai.world` verb answers
  with musai's top-level help, tell the author and run `{{setup}}`: it pulls, builds and installs.
- Before proposing anything musai itself should do, run `{{musai}} map`: it shows the kernel, every
  contribution point and which module fills it, and asks where a new thing belongs. Most of what a
  world needs is already a point or a kernel part; propose beside it only what the map lacks.
