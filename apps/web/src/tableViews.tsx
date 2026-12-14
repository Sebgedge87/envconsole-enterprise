import { Button, Field, Input } from "@fluentui/react-components";
import { getCoreRowModel, useReactTable } from "@tanstack/react-table";
import { useState } from "react";
import { remember, remembered, type Me } from "./api.js";
import { ActionDialog } from "./dialog.js";
import type { Column } from "./kit.js";

interface Layout { name: string; order: string[]; widths: Record<string, number> }
interface Views { active: string; list: Layout[] }
const original: Layout = { name: "", order: [], widths: {} };

function load(key: string): Views {
  try {
    const saved = JSON.parse(remembered(key) ?? "null");
    if (Array.isArray(saved?.list)) return {
      active: saved.active,
      list: saved.list.filter((v: Layout) => typeof v?.name === "string" && Array.isArray(v.order) && v.widths)
    };
  } catch { /* Start with the standard layout. */ }
  return { active: "", list: [] };
}

/** Keep named column layouts in this browser without saving row data or search terms. */
export function useTableViews<T>(owner: Me | undefined, label: string, columns: Column<T>[], rows: T[]) {
  const key = JSON.stringify(["ece.columns", owner?.orgId, owner?.principal.id, label]);
  const [views, setViews] = useState(() => owner ? load(key) : { active: "", list: [] });
  const [draft, edit] = useState<Layout>();
  const active = views.list.find((v) => v.name === views.active) ?? original;
  const table = useReactTable({
    data: rows, columns: columns.map((c) => ({ id: c.key, header: c.label })),
    getCoreRowModel: getCoreRowModel(), autoResetAll: false,
    defaultColumn: { size: 200, minSize: 140, maxSize: 600 },
    state: { columnOrder: active.order, columnSizing: active.widths }
  });
  if (!owner) return { columns };
  const ordered = table.getAllLeafColumns();
  const save = (active: string, list = views.list) => {
    setViews({ active, list });
    remember(key, JSON.stringify({ active, list }));
    edit(undefined);
  };
  const move = (i: number, delta: number) => {
    if (!draft) return;
    const order = [...draft.order];
    order.splice(i + delta, 0, ...order.splice(i, 1));
    edit({ ...draft, order });
  };
  const name = draft?.name.trim() ?? "";
  const others = views.list.filter((v) => v.name !== name);
  return {
    columns: active.name ? ordered.map((c) => ({
      ...columns.find((x) => x.key === c.id)!, width: c.getSize() + "px"
    })) : columns,
    size: active.name ? table.getTotalSize() : undefined,
    controls: <>
      <Button size="small" onClick={() => edit({ ...active, order: ordered.map((c) => c.id) })}>
        Columns{active.name && " · " + active.name}
      </Button>
      {draft && <ActionDialog title="Table views" close={() => edit(undefined)}
        actions={<Button appearance="primary" disabled={!name} onClick={() => save(name, [...others, { ...draft, name }])}>
          {others.length < views.list.length ? "Update view" : "Save view"}
        </Button>}>
        <div className="pills">
          <Button onClick={() => save("")}>Standard layout</Button>
          {views.list.map((v) => <Button key={v.name} onClick={() => save(v.name)}>{v.name}</Button>)}
        </div>
        <Field label="View name"><Input maxLength={32} value={draft.name} onChange={(_, d) => edit({ ...draft, name: d.value })} /></Field>
        <p>Move columns left or right and adjust their widths in pixels. Extra space is shared across columns.</p>
        {draft.order.map((id, i) => {
          const title = table.getColumn(id)!.columnDef.header as string;
          const width = draft.widths[id] ?? 200;
          return <div className="tile-order" key={id}>
            <span>{title}</span>
            <Button aria-label={`Move ${title} left`} disabled={!i} onClick={() => move(i, -1)}>←</Button>
            <Button aria-label={`Move ${title} right`} disabled={i === draft.order.length - 1} onClick={() => move(i, 1)}>→</Button>
            <input type="range" min={140} max={600} step={10} aria-label={`${title} width`} value={width}
              onChange={(e) => edit({ ...draft, widths: { ...draft.widths, [id]: Number(e.target.value) } })} />
            <output>{width}</output>
          </div>;
        })}
        {active.name && <Button onClick={() => save("", views.list.filter((v) => v !== active))}>Delete view · {active.name}</Button>}
      </ActionDialog>}
    </>
  };
}
