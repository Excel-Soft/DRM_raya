import { pool } from "../db";

// Editable Attributes-page trees: Alibaba Packages (drm.ab_packages) and Portfolio
// Categories (drm.portfolio_categories). Both were copied from the legacy archive
// (legacy_pk keeps the link); the archive itself is never written.

export type AttributeTreeKind = "alibaba-packages" | "portfolio-categories";

const TABLES: Record<AttributeTreeKind, string> = {
    "alibaba-packages": "drm.ab_packages",
    "portfolio-categories": "drm.portfolio_categories",
};

export function parseTreeKind(raw: string): AttributeTreeKind | null {
    return raw === "alibaba-packages" || raw === "portfolio-categories" ? raw : null;
}

export type AttributeTreeNode = {
    id: string;
    name: string;
    parentId: string | null;
    price?: number | null;
    kind?: string | null;
    legacyPk: string | null;
    children: AttributeTreeNode[];
};

export async function fetchAttributeTree(kind: AttributeTreeKind): Promise<AttributeTreeNode[]> {
    const isPkg = kind === "alibaba-packages";
    const { rows } = await pool.query(
        `SELECT id::text, name, parent_id::text AS parent_id, legacy_pk
                ${isPkg ? ", price::float8 AS price, kind" : ""}
           FROM ${TABLES[kind]}
          WHERE is_deleted = false
          ORDER BY lower(name)`,
    );
    const byParent = new Map<string, any[]>();
    for (const r of rows) {
        const key = r.parent_id ?? "";
        if (!byParent.has(key)) byParent.set(key, []);
        byParent.get(key)!.push(r);
    }
    const build = (r: any): AttributeTreeNode => ({
        id: r.id,
        name: r.name,
        parentId: r.parent_id,
        ...(isPkg ? { price: r.price, kind: r.kind } : {}),
        legacyPk: r.legacy_pk,
        children: (byParent.get(r.id) ?? []).map(build),
    });
    return (byParent.get("") ?? []).map(build);
}

export type TreeItemInput = { name?: string; parentId?: string | null; price?: number | null; kind?: string | null };

async function assertParent(kind: AttributeTreeKind, parentId: string | null | undefined, selfId?: string) {
    if (!parentId) return;
    if (selfId && parentId === selfId) throw new Error("An item cannot be its own parent");
    const { rows } = await pool.query(
        `SELECT parent_id::text FROM ${TABLES[kind]} WHERE id = $1 AND is_deleted = false`,
        [parentId],
    );
    if (!rows.length) throw new Error("Parent not found");
    // Only two levels (main -> sub), like the old DRM.
    if (rows[0].parent_id) throw new Error("A sub item cannot have its own sub items");
}

export async function createTreeItem(kind: AttributeTreeKind, input: TreeItemInput, userId: string | null) {
    const name = String(input.name ?? "").trim();
    if (!name) throw new Error("Name is required");
    await assertParent(kind, input.parentId ?? null);
    const isPkg = kind === "alibaba-packages";
    const { rows } = await pool.query(
        isPkg
            ? `INSERT INTO drm.ab_packages (name, parent_id, price, kind, created_by, updated_by)
               VALUES ($1, $2, $3, coalesce($4, 'package'), $5, $5) RETURNING id::text, name`
            : `INSERT INTO drm.portfolio_categories (name, parent_id, created_by, updated_by)
               VALUES ($1, $2, $3, $3) RETURNING id::text, name`,
        isPkg
            ? [name, input.parentId ?? null, input.price ?? null, input.kind ?? null, userId]
            : [name, input.parentId ?? null, userId],
    );
    return rows[0];
}

export async function updateTreeItem(kind: AttributeTreeKind, id: string, input: TreeItemInput, userId: string | null) {
    const sets: string[] = [];
    const params: any[] = [];
    if (input.name !== undefined) {
        const name = String(input.name).trim();
        if (!name) throw new Error("Name is required");
        params.push(name);
        sets.push(`name = $${params.length}`);
    }
    if (input.parentId !== undefined) {
        await assertParent(kind, input.parentId, id);
        if (input.parentId) {
            const kids = await pool.query(
                `SELECT 1 FROM ${TABLES[kind]} WHERE parent_id = $1 AND is_deleted = false LIMIT 1`,
                [id],
            );
            if (kids.rows.length) throw new Error("This item has sub items, so it cannot be moved under another item");
        }
        params.push(input.parentId || null);
        sets.push(`parent_id = $${params.length}`);
    }
    if (kind === "alibaba-packages") {
        if (input.price !== undefined) {
            params.push(input.price);
            sets.push(`price = $${params.length}`);
        }
        if (input.kind !== undefined && input.kind) {
            params.push(input.kind);
            sets.push(`kind = $${params.length}`);
        }
    }
    params.push(userId);
    sets.push(`updated_by = $${params.length}`, "updated_at = now()");
    params.push(id);
    const { rows } = await pool.query(
        `UPDATE ${TABLES[kind]} SET ${sets.join(", ")}
          WHERE id = $${params.length} AND is_deleted = false
          RETURNING id::text, name`,
        params,
    );
    return rows[0] ?? null;
}

/** Soft delete (the item and its sub items). Returns the names removed, or null if not found. */
export async function deleteTreeItem(kind: AttributeTreeKind, id: string, userId: string | null) {
    const { rows } = await pool.query(
        `UPDATE ${TABLES[kind]}
            SET is_deleted = true, deleted_at = now(), deleted_by = $2, updated_at = now()
          WHERE (id = $1 OR parent_id = $1) AND is_deleted = false
          RETURNING name`,
        [id, userId],
    );
    return rows.length ? rows.map((r: any) => r.name as string) : null;
}
