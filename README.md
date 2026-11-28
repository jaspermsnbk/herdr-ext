# Git history for Herdr

A **History** side panel, next to Files and Changes, showing the git log of the
folder the shown tab's terminal is in. Click a commit for its message and files, then a file for its
syntax-highlighted diff (`highlight.js`; long lines scroll sideways).

- `mods/git-history/`: the panel. Drag its dividers up or down to resize sections.
  A− / A+ in its header change the text size (Large by default).
- `mods/history-tabs/`: a clone of Herdr's `tabs` mod with the History button.
- `mods/history-changes/`: a clone of Herdr's `changes` mod with the same highlighting.
  Its `highlight.js` is a copy of the one in `git-history`: keep them the same.
- `layouts/main-history.json`: a clone of the `main` layout with the panel added.

## Install

These are copies, not links: after editing, copy again.

```sh
cp -r mods/git-history mods/history-tabs mods/history-changes ~/.config/herdr-app/mods/
cp layouts/main-history.json ~/.config/herdr-app/layouts/
herdr-app check ~/.config/herdr-app/mods/git-history
herdr-app do layout.switch --name main-history
```

## Debugging

`herdr-app check` does not draw virtual list rows. Errors from them only show in
`journalctl --user -f`.

## Note

Clones don't receive Herdr updates. To go back to the shipped window:
`herdr-app do layout.switch --name main`.
