# Visor

A small, fast Markdown reader for Windows, with editing right on the page.

![Visor showing a document, with its outline at the side](assets/screenshot.png)

- **Reads well.** GitHub-flavored Markdown with colored code, tables, alerts, footnotes, and front matter, in a dark or a
  light theme, with an outline at the side and tabs across the top.
- **Shows what changed.** A file that is saved elsewhere is drawn again in place, and everything new, changed, or removed
  since you last read it is marked, even if it changed while Visor was closed.
- **Edits in place.** Ctrl+E makes the page itself editable, with no second pane. A save rewrites only the blocks you
  touched; every other byte of the file stays as it was.
- **Finds its way.** The folder's files, Quick open, Find, and a preview card when you rest on a link to another file.
- **Checks spelling** in US or UK English, and skips code, paths, and names.
- **Copies cleanly.** A section, a selection, or a whole file goes on the clipboard as plain HTML that takes the look of
  wherever you paste it.

Everything stays on your PC. Visor sends nothing anywhere; the only thing it fetches is an image that a document links to
on the web.

## Install

1. Go to [Releases](https://github.com/adambennett/visor/releases/latest) and download `Visor_x.y.z_x64-setup.exe`.
2. Run it. It installs for you alone, with no admin prompt.

The installer is not signed, so Windows may say it protected your PC: choose **More info**, then **Run anyway**. If you would
rather not run a download, [build it yourself](#build-from-source).

Visor is then in Open with for `.md`, `.markdown`, `.mdown`, and `.mkd`. To make it the default, use the banner on the
start screen. To remove it, use Installed apps in Windows Settings.

## Keys

Ctrl+/ shows every key. The ones to know:

| Key | Does |
|---|---|
| Ctrl+O, Ctrl+P | Open a file; Quick open by name, title, or `#` heading |
| Ctrl+Tab, Ctrl+W, Ctrl+Shift+T | Next tab, close it, reopen the last one closed |
| Ctrl+click a link | Open it in a new tab |
| Alt+Left, Alt+Right | Back and forward |
| Ctrl+F | Find in the file |
| F8, Shift+F8 | Next and previous change since you last read the file |
| Ctrl+E | Edit, and stop editing |
| Ctrl+Shift+C | Copy the selection, or the whole file |
| Ctrl+B, F11 | Hide the side panel; show only the text |
| Ctrl+Shift+W, Ctrl+plus, Ctrl+minus | Reading width; text size |
| F7, Ctrl+Alt+S | Next misspelled word; spell check on or off |
| Ctrl+, | Settings |

## Where things are kept

Settings, open tabs, recent files, your dictionary, and the copies that changes are measured against are in
`%LOCALAPPDATA%\Visor`. A file's copy is made when you first open it; **Mark as read** replaces it. Files over 2 MB get no
copy, and the oldest copies go once there are 2,000 or they take 200 MB.

## Build from source

You need [Rust](https://rustup.rs), the Visual Studio Build Tools with the C++ workload, and [Node.js](https://nodejs.org)
22 or later.

```powershell
npm ci
powershell -ExecutionPolicy RemoteSigned -File scripts\build.ps1
```

The installer is then in `target\release\bundle\nsis`. Run it as above.

## Test

```powershell
npm test
npm run test:window
```

`npm test` runs the Rust tests, the page's tests, and spell check in headless Chrome. `npm run test:window` checks the
program you built through its real windows, kept behind your other ones; `-- --loud` shows them in front.

`crates/visor-core/tests/snapshots` holds sample documents beside the HTML they render to. After a change you mean, write
them again and read the diff:

```powershell
$env:VISOR_BLESS = '1'; cargo test -p visor-core --test snapshots; Remove-Item Env:VISOR_BLESS
```

To look at the page without the app, `node scripts/preview.mjs <file.md>` builds it with a stand-in for the Rust side, and
`node scripts/drive.mjs <out.png>` takes its picture. Each script lists its options at the top.

## Layout

| Path | What |
|---|---|
| `crates/visor-core` | The Markdown work, with no window: rendering ([comrak](https://github.com/kivikakk/comrak), [syntect](https://github.com/trishume/syntect), [ammonia](https://github.com/rust-ammonia/ammonia)), what changed between two versions, writing edits back, and spelling |
| `src-tauri` | The app ([Tauri](https://tauri.app)): its window, files, tabs, settings, and everything else the page asks of Windows |
| `ui-src`, `ui` | The page: plain TypeScript modules with no framework, compiled by `tsc`, and its HTML and CSS |
| `tests` | The page's tests, and the window checks in `tests/window` |
| `scripts` | Building, testing, previewing, and measuring |

## License

[MIT](LICENSE). The English dictionaries come from [SCOWL](http://wordlist.aspell.net) under their own terms, kept beside
them in `crates/visor-core/dictionaries`.
