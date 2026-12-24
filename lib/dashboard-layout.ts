import { hasCustomLayout } from "./schemas/dashboard-layout";

// Pure normalisers for the customizable dashboard's saved layout (R3-07,
// R3-24). The client widget registry owns the canonical set of widgets.

export type LayoutWidget = { id: string; defaultHidden?: boolean };

export type SavedLayout =
  | { order?: unknown; hidden?: unknown }
  | null
  | undefined;

export type Layout = { order: string[]; hidden: string[] };

const ids = (widgets: readonly LayoutWidget[]) => widgets.map((w) => w.id);

export function defaultLayout(widgets: readonly LayoutWidget[]): Layout {
  return {
    order: ids(widgets),
    hidden: widgets.filter((w) => w.defaultHidden).map((w) => w.id),
  };
}

const knownStrings = (value: unknown, known: Set<string>): string[] =>
  Array.isArray(value)
    ? value.filter((v): v is string => typeof v === "string" && known.has(v))
    : [];

// The layout to show for a saved row. Until the user has customised, that is
// the registry default. Once they have, the saved order and visibility win;
// unknown ids are dropped, and widgets added to the registry since the save
// (absent from the saved order, which always lists every widget known then)
// are appended and follow their own default visibility.
export function seedLayout(
  saved: SavedLayout,
  widgets: readonly LayoutWidget[],
): Layout {
  if (!hasCustomLayout(saved)) {
    return defaultLayout(widgets);
  }
  const known = new Set(ids(widgets));
  const storedOrder = [...new Set(knownStrings(saved?.order, known))];
  const seen = new Set(storedOrder);
  const added = widgets.filter((w) => !seen.has(w.id));
  const storedHidden = new Set(knownStrings(saved?.hidden, known));
  return {
    order: [...storedOrder, ...added.map((w) => w.id)],
    hidden: [
      ...storedOrder.filter((id) => storedHidden.has(id)),
      ...added.filter((w) => w.defaultHidden).map((w) => w.id),
    ],
  };
}
