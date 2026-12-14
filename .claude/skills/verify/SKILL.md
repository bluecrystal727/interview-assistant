---
name: verify
description: Run Interview Assistant from source and drive screen captions end to end (OCR of a real window) over CDP.
---

# Verify Interview Assistant at runtime

## Launch from source (no build)
- Isolate user data with a launcher that runs `app.setPath('userData', <tmp>)` before
  `require('C:/.../main.cjs')`, then start it with
  `node_modules/electron/dist/electron.exe launcher.cjs --remote-debugging-port=9333`.
- Spawn the Electron processes from one Node script that also drives them and kills them at
  the end. Processes started with `&` in the Bash tool get reaped.

## Drive screen captions
- Open a second Electron window that is always on top and shows caption text, such as a Teams
  layout with a name line above each caption. Keep the text well inside the region you drag.
- Click `#selectScreen` over CDP. Then connect to the `screen-picker.html` target, wait until
  `document.body.onpointerdown` exists, and send `Input.dispatchMouseEvent`
  press/move/release fully inside that window.
- OCR runs about once a second. Text from the line under the real cursor down is skipped
  ("Text under the pointer is skipped…"), so keep the cursor off the caption text, or move it
  with `SetCursorPos` to test that path (save and restore its position).
- Wait for the debug port to list `index.html` before driving; startup can take over 6 s.
- Without an API key `#answer` is disabled, so `.click()` does nothing. Call `answer()` over CDP,
  which is what the Ask AI shortcut runs.
- Read results from `#transcript .caption` and `#screenState`. The renderer's top-level
  `screenSpeaker.groups` shows the speaker split of the last OCR frame.
