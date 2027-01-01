---
title: Visor sample
description: "Every element Visor draws, for previews and checks"
sample:
  kind: everything
  version: 1
---

# Visor sample: rich elements

A paragraph with **bold**, *italic*, ~~struck~~, `inline code`, a [web link](https://example.com), a
[link to the README](../../README.md), and a [section link](#tables). Keys: <kbd>Ctrl</kbd>+<kbd>B</kbd>.

> [!NOTE]
> Front matter shows as the small card above.

> [!TIP]
> Ctrl+B hides the side panel.

> [!IMPORTANT]
> Mark as read starts the review marks again from here.

> [!WARNING]
> A file over 2 MB gets no review marks.

> [!CAUTION]
> A script in a document never runs.

## Code

```rust
/// Renders a document.
pub fn render(source: &str, base_dir: Option<&Path>) -> Rendered {
    let wait = Duration::from_millis(150);
    let count = 42;
    println!("{count} words in {:?}", wait);
}
```

```json
{ "name": "visor", "version": "1.0.0", "private": true, "rail": false }
```

```powershell
powershell -ExecutionPolicy RemoteSigned -File scripts\build.ps1
```

## Tables

| Step | What | Done when |
|---|:---:|---|
| 1 | Open | a double-clicked `.md` opens in Visor |
| 2 | Read | a long document is easy on the eyes |
| 3 | Follow | an edit made elsewhere shows in place |

## Lists

- [x] Render with comrak
- [x] The navy look
- [ ] Something still to do

1. First
2. Second
   - nested
   - items

### A third-level heading

A quote:

> Plain quotes stay quiet, with a gray bar.

<details>
<summary>More detail</summary>

Hidden until opened.

</details>

A footnote.[^1]

---

[^1]: Footnotes gather at the end.
