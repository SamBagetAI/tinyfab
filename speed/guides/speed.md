# The speed line

One task here is one idea for making tinyfab's UI lighter to load. Nothing else.

- **The goal is a number.** What a browser downloads on a first visit: JavaScript, CSS, HTML and
  fonts, as sent. tinyfab measures it on your branch and on main (the `weight` check) and prints
  both. Quote those numbers in your summary and on the card; do not measure them your own way.
- **The look does not change.** tinyfab takes a picture of every page (board, metrics, factory, a
  task) on a desktop and on a phone, from your branch and from main, and they must match pixel for
  pixel, apart from rendering noise under 0.05% of a picture (the `looks` check). A change that needs a different look belongs on the dogfood line.
- **One idea per task.** A smaller font file, a lazy-loaded page, an unused dependency: each is its
  own task, so each has its own number. Found a second idea? File it with `task_create` and
  `found_in`.
- **What still behaves the same.** The pictures do not prove the UI still works. The tester clicks
  through it; the builder keeps the tests green.

Where to look: `web/` is the UI, built by `npm run build:ui` into `dist/ui`. Fonts are imported in
the UI's entry files.
