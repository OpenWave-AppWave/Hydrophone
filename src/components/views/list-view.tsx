import { ViewBar, type ViewItem } from "@/components/views/view-bar";
import type { ViewEntity } from "@/lib/views/config";
import type { ResolvedView } from "@/lib/views/resolve";
import type { ViewRow } from "@/lib/views/store";

const item = (v: ViewRow, userId: string): ViewItem => ({
  id: v.id,
  name: v.name,
  shared: v.shared,
  mine: v.ownerId === userId,
  isDefault: v.isDefault,
  updatedAt: v.updatedAt.toISOString(),
  updatedByName: v.updatedByName,
});

/** The view bar of a list page, from its resolved view; stored configurations never reach the browser, only names. */
export function ListView({ entity, path, view, userId, columns }: { entity: ViewEntity; path: string; view: ResolvedView; userId: string; columns?: boolean }) {
  return (
    <ViewBar
      entity={entity}
      path={path}
      query={view.query}
      views={view.views.map((v) => item(v, userId))}
      active={view.base && item(view.base, userId)}
      modified={view.modified}
      notices={view.notices}
      effective={view.effective}
      base={view.baseConfig}
      fields={view.fields}
      labels={view.labels}
      choices={view.choices}
      columns={columns}
    />
  );
}
