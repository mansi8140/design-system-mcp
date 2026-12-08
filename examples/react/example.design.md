---
version: alpha
name: "Example Design System"
description: >-
  A small, fictional design guide for trying out design-system-mcp. It defines a
  few colors, two text styles, corner radii and spacing steps in the DESIGN.md
  layout. Replace it with your own guide.
colors:
  primary: "#2b6cb0"
  primary-hover: "#245a93"
  accent: "#c05621"
  ink: "#1f2933"
  ink-muted: "#52606d"
  canvas: "#ffffff"
  border: "#cbd2d9"
typography:
  heading:
    fontFamily: "system-ui, sans-serif"
    fontSize: 32px
    fontWeight: 700
    lineHeight: 40px
  body:
    fontFamily: "system-ui, sans-serif"
    fontSize: 16px
    fontWeight: 400
    lineHeight: 24px
rounded:
  sm: "4px"
  md: "8px"
spacing:
  sm: "8px"
  md: "16px"
  lg: "24px"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.canvas}"
    rounded: "{rounded.sm}"
---

# Example Design System

A fictional guide used by this repo's example app and tests. Every value here was
made up for the example; it describes no real product or brand.

## Colors

- **Primary** (`{colors.primary}` — #2b6cb0): the color of primary buttons, links and focus outlines.
- **Primary Hover** (`{colors.primary-hover}` — #245a93): a darker primary for hover and pressed states.
- **Accent** (`{colors.accent}` — #c05621): highlights such as badges; not used for interactive elements.
- **Ink** (`{colors.ink}` — #1f2933): body text and headings.
- **Ink Muted** (`{colors.ink-muted}` — #52606d): secondary text and captions.
- **Canvas** (`{colors.canvas}` — #ffffff): the page background.
- **Border** (`{colors.border}` — #cbd2d9): input outlines and card borders.

## Typography

- **Heading** (`{typography.heading}` — 32px / 700): page titles.
- **Body** (`{typography.body}` — 16px / 400): running text.

## Shape and spacing

- **Small radius** (`{rounded.sm}` — 4px): buttons and inputs.
- **Medium radius** (`{rounded.md}` — 8px): cards.
- Spacing steps are `{spacing.sm}` 8px, `{spacing.md}` 16px and `{spacing.lg}` 24px.
