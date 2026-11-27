# Design System — Business OS

## 1. Visual Direction

**Warm Editorial + Dark Charcoal Navigation + Pastel Colourful Dashboard**

Business OS pairs calm, warm cream paper surfaces with a high-contrast dark charcoal navigation shell and soft pastel semantic accents so daily financial tracking feels clear, distinctive, warm, and easy on the eyes.

### Core Principles
- **Warm editorial hierarchy**: Soft cream backgrounds (`#F7F2E8`) and warm off-white cards (`#FFFCF6`) replace cold sterile whites and blue-grey borders.
- **High-contrast anchor navigation**: A dark charcoal sidebar (`#191A17`) and mobile bottom dock frame the workspace with soft pastel pink (`#F1B6D2`) active highlights.
- **Semantic pastel coding**: Pastel fills are paired with deep accessible text tones (`#25231F` or semantic dark tones) for instant scanning of inflow, outflow, net cash flow, receivables, payables, and module categories.
- **Numeric precision**: All currency metrics, counts, and ledger rows use `tabular-nums` (`font-variant-numeric: tabular-nums`), and Net Cash Flow is never labeled "Profit".

---

## 2. Color Tokens

Defined centrally in `src/app/globals.css` and shared helpers in `src/lib/theme/palette.ts`.

### Base Warm Editorial Surfaces & Text

| Token | Value | Usage |
| --- | --- | --- |
| `--background` | `#F7F2E8` | Warm cream app canvas background |
| `--surface` | `#FFFCF6` | Cards, panels, modals, top bar |
| `--surface-subtle` | `#F0E9DC` | Table headers, secondary panels, subtle pills |
| `--surface-hover` | `#E9E0D0` | Interactive row / control hover state |
| `--border` | `#E8DECE` | 1px structural card and divider borders |
| `--border-strong` | `#D8CBB8` | Form input, select, and active outline borders |
| `--foreground` | `#25231F` | Primary headings, balances, dark ink text |
| `--muted-foreground` | `#777164` | Captions, timestamps, secondary labels |
| `--primary` | `#191A17` | Primary charcoal CTA buttons |
| `--primary-hover` | `#30312B` | Charcoal button hover |
| `--primary-foreground` | `#FFFCF6` | Text/icons on primary charcoal buttons |

### Dark Charcoal Navigation Shell

| Token | Value | Usage |
| --- | --- | --- |
| `--sidebar-bg` | `#191A17` | Desktop sidebar & mobile bottom navigation background |
| `--sidebar-fg` | `#F5F0E6` | Primary navigation text & icons |
| `--sidebar-muted` | `#B8B3A8` | Secondary navigation labels & collapse controls |
| `--sidebar-hover` | `#30312B` | Navigation hover background |
| `--sidebar-active` | `#35372F` | Active route row background |
| `--sidebar-accent` | `#F1B6D2` | Active accent bar, mobile Quick Add highlight, avatar highlight |
| `--sidebar-border` | `#2C2D27` | Subtle charcoal structural dividers |

### Pastel Accents & Module Identities

| Token | Hex | Module / Role Identity |
| --- | --- | --- |
| `--pastel-yellow` | `#F5DE78` | Companies, Receivables highlights |
| `--pastel-pink` | `#F1B6D2` | People, Leads & active navigation accents |
| `--pastel-sage` | `#B7CCA5` | Tasks completion & positive cash flow |
| `--pastel-blue` | `#B8CDE8` | Projects, Personal scope & net cash flow |
| `--pastel-lavender` | `#D4C7E8` | Reports & Payables highlights |
| `--pastel-peach` | `#F4C39B` | Documents, Notes & warm alerts |

### Semantic Financial Tokens

| Meaning | Background | Accent | Accessible Text | Border |
| --- | --- | --- | --- | --- |
| Money In / Positive (`--money-in-*`) | `#E0EEDC` | `#397451` | `#24583B` | `#B7CCA5` |
| Money Out / Negative (`--money-out-*`) | `#F9E1DE` | `#CB655D` | `#923F3A` | `#EBBBB5` |
| Net Cash Flow / Info (`--net-*`) | `#DCE9F4` | `#547FA5` | `#315A78` | `#B8CDE8` |
| Receivables (`--receivable-*`) | `#FAEDC5` | `#AF842B` | `#79591C` | `#F5DE78` |
| Payables (`--payable-*`) | `#E9E0F5` | `#8066A6` | `#5A477E` | `#D4C7E8` |
| Pending / Follow-up (`--pending-*`) | `#F8EBCF` | `#AC8035` | `#79591C` | `#EBD19A` |
| Cancelled / Inactive (`--cancelled-*`) | `#F0E8E4` | `#89756C` | `#5F514B` | `#DDD0C9` |

---

## 3. Typography & Radius

- **Primary UI Font**: `Inter` (`--font-inter`)
- **Monospace / Numeric Alignment**: `Geist_Mono` (`--font-geist-mono`) + `tabular-nums`
- **Radii**:
  - Cards (`--radius-card`): `14px`–`16px` (`rounded-2xl`)
  - Form inputs, selects, buttons (`--radius-control`): `10px` (`rounded-[10px]`)

---

## 4. Layout & Reusable Standards

- **Desktop Shell**: `240px` expanded / `68px` collapsed `#191A17` sidebar, sticky `#FFFCF6` top bar (`60px`) with workspace scope switcher and `Ctrl/Cmd + K` search.
- **Mobile Shell (`< 768px`)**: Compact `#FFFCF6` top bar, fixed `#191A17` bottom bar with `#F1B6D2` Quick Add button, zero horizontal overflow (`overflow-x: clip`).
- **Four UI States**: Every data view cleanly supports Populated, Loading (`Skeleton`), Empty (`EmptyState`), and Schema Pending / Error states (`StatusBanner`, `SchemaPendingNotice`).
