---
name: SAGA
description: A graphite workspace for reviewing agent messages and acting on their sources.
colors:
  ink: "#a3e6ca"
  on-ink: "#102a21"
  selected: "#2a3935"
  nav-selected: "#32433f"
  coral: "#ff9d8b"
  gold: "#f3c284"
  lavender: "#c9b9ff"
  blue: "#a2cafa"
  base: "#181a1d"
  panel: "#202327"
  raised: "#292d32"
  hover: "#30353a"
  text: "#f2f1e9"
  muted: "#a9afb6"
  line: "#393e44"
  control: "#4a5056"
  badge-text: "#d4d8dc"
typography:
  headline:
    fontFamily: '"Segoe UI", system-ui, sans-serif'
    fontSize: "28px"
    fontWeight: 620
    lineHeight: 1.2
    letterSpacing: "-0.03em"
  reader-title:
    fontFamily: '"Segoe UI", system-ui, sans-serif'
    fontSize: "22px"
    fontWeight: 620
    lineHeight: 1.28
    letterSpacing: "-0.02em"
  title:
    fontFamily: '"Segoe UI", system-ui, sans-serif'
    fontSize: "18px"
    fontWeight: 620
    lineHeight: 1.5
    letterSpacing: "-0.015em"
  reading:
    fontFamily: '"Segoe UI", system-ui, sans-serif'
    fontSize: "15px"
    fontWeight: 400
    lineHeight: 1.65
  body:
    fontFamily: '"Segoe UI", system-ui, sans-serif'
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.5
  label:
    fontFamily: '"Segoe UI", system-ui, sans-serif'
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.5
  time:
    fontFamily: '"Segoe UI", system-ui, sans-serif'
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.5
  code:
    fontFamily: 'ui-monospace, monospace'
    fontSize: "12px"
    fontWeight: 400
    lineHeight: normal
rounded:
  badge: "4px"
  control: "7px"
  panel: "12px"
  dialog: "14px"
spacing:
  icon: "8px"
  toolbar: "10px"
  row: "12px"
  inset: "16px"
  panel: "20px"
  reader: "24px"
  section: "32px"
components:
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.on-ink}"
    rounded: "{rounded.control}"
    padding: "8px 12px"
  button-standard:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.text}"
    rounded: "{rounded.control}"
    padding: "8px 12px"
  button-danger:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.coral}"
    rounded: "{rounded.control}"
    padding: "8px 12px"
  button-link:
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "6px"
  button-summary:
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "8px 12px"
  search:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.text}"
    typography: "{typography.label}"
    rounded: "{rounded.control}"
    padding: "8px 12px"
  nav-current:
    backgroundColor: "{colors.nav-selected}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "10px 12px"
  badge:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.badge-text}"
    rounded: "{rounded.badge}"
    padding: "1px 5px"
  card:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.text}"
    rounded: "{rounded.panel}"
  topic:
    textColor: "{colors.text}"
    padding: "16px 9px"
  topic-selected:
    backgroundColor: "{colors.selected}"
---

# Design System: SAGA

## Overview

**Creative North Star: "Relève + Spectre"**

Relève puts a compact list beside a quieter reading pane. The list lets an operator compare work across sessions. The reader keeps the author, original message and available actions together.

Spectre gives the workspace its graphite surfaces and fine marks of activity. A selected row can still carry a coral warning. The operator can see both where they are and what needs attention.

**Key Characteristics:**

- Bone text on graphite, with muted dates and counts.
- Flat rows, a bordered reader and short source links.
- A shared time scale for comparing topics.

## Colors

Small areas of color carry meaning across a dark neutral background.

### Primary

Mint identifies actions, keyboard focus, reviews and completion. Deep pine gives filled mint controls dark text. Use pine wash on selected rows and pine slate on current navigation.

### Secondary

Coral identifies blockers, errors and destructive actions. Warm gold marks decisions, waiting and high priority.

### Tertiary

Lavender marks requests and message activity. Sky blue marks work in progress and links to source records.

### Neutral

Graphite sits behind lists and form fields. Charcoal holds the reader, cards and search tools. Slate highlights rows on hover and light slate highlights standard buttons. Bone carries the main text. Cool gray recedes for metadata. Control borders are brighter than row dividers.

**The Selection Rule.** Tint the selected row and keep its status label in its own color.

## Typography

Use tabular numerals for times and counts. Keep labels short enough to leave room for the subject. Reserve monospace for code, paths and commands.

- Page, record and section headings step down in size, each with slightly tighter tracking than body text.
- Worklist titles use the interface size with a heavier weight (620) above smaller details (12.5px).
- Source text gains extra line spacing and wraps at a maximum of 84ch.

## Layout

A sticky navigation rail (224px) sits beside a centered workspace (1660px maximum, 3vw side insets). The list and sticky reader split the available width in a 1.15 to 1 ratio. The reader starts at 370px wide. Leave 24–46px between panes. Use smaller gaps within rows and larger gaps between sections.

- At 1200px and below, narrow the rail to 202px and use equal columns with a 345px reader minimum.
- At 1000px and below, move navigation into a drawer and open records in a single view with Back. Docking the composer also switches the list and reader to one view at a time.
- At 720px and below, use 15px side insets and reduce page and section headings to 22px and 17px. At 460px, New message keeps its accessible name and shows only the plus icon.
- At a list width of 510px or less, move the subject below its queue status and the timeline below its topic. Measure the list container independently of the viewport.

## Elevation & Depth

**The Overlay Rule.** Separate fixed panes with tone and thin borders. Reserve diffuse shadows for layers that cover content.

The detached composer, navigation drawer, popovers and dialogs cast shadows. Dialogs also dim the workspace. When motion is allowed, dialogs and reader content rise 5px while fading in over 180ms.

## Shapes

Use square edges and a single bottom rule for list rows. Round controls slightly, give panels and dialogs larger corners and keep initials circular (30px). Use fine, round-ended SVG strokes for navigation and status icons.

## Components

### Buttons and fields

Use a filled mint button for the main action, outlined charcoal for routine actions and coral text for removal. Summarize has a mint outline treatment. Show all uses a text button. Buttons transition between colors in 160ms. Keyboard focus adds a mint outline (2px with a 3px offset). Focused fields also change border color.

### Navigation and badges

Pair the current destination with a tinted background and a mint icon. Keep participant initials beside their names. Use compact badges for message metadata and separate pressable filters for changing the queue.

### Cards and reader

Group messages in bordered disclosure cards. Rotate the chevron when a message opens. Separate nested replies with a rule. The reader keeps its tools visible while the message scrolls and places source links beside the relevant context.

### Topic activity

Place events on a shared horizontal line (1px) at 13 possible positions. Single marks measure 2 × 10px and clusters 4 × 14px. A blocker takes precedence over a report, which takes precedence over a message. Show the total count and latest date alongside the marks.

## Do's and Don'ts

### Do:

- **Do** pair a status color with a readable label.
- **Do** keep the author and date visible when linking to a source.
- **Do** align timelines to the same date range across visible topics.

### Don't:

- **Don't** use a timeline mark alone to signal a blocker.
- **Don't** give every queue row its own rounded panel or raised shadow.
- **Don't** replace the reader's Back control with a gesture on narrow screens.
