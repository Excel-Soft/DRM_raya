import { Router } from "express";
import { db } from "../db";
import { attributes } from "@shared/schema";
import { eq, asc, inArray, and, or, isNull } from "drizzle-orm";
import {
    deleteLegacyAbPackageRow,
    deleteLegacyAttributeRow,
    deleteLegacyBuyerRow,
    deleteLegacyDepartmentRow,
    deleteLegacyPenaltyHeadRow,
    deleteLegacyPortfolioCatRow,
    deleteLegacyQuestionRow,
    deleteLegacyWhatsappRow,
    fetchCompanyBusinessCategoryTree,
    fetchLegacyAttributesForCategory,
    fetchLegacyDepartmentRows,
    filterModernRowsForSidebar,
    mergeAttributeLists,
    parseLegacyAbPackageId,
    parseLegacyAttributeId,
    parseLegacyBuyerId,
    parseLegacyDepartmentId,
    parseLegacyPenaltyId,
    parseLegacyPortfolioCatId,
    parseLegacyQuestionId,
    parseLegacyWhatsappId,
    resolveAttributeStorageCategory,
    resolveAttributeUiSources,
} from "../utils/attribute-legacy";
import { z } from "zod";
import { requireActionPermission } from "./middleware/action-permission.middleware";
import { AuditLogService } from "./services/audit-log.service";
import { requireRole } from "../middleware/auth.middleware";
import { ATTRIBUTE_DELETE_ROLES, ATTRIBUTE_WRITE_ROLES } from "../utils/attribute-roles";
import { createTreeItem, deleteTreeItem, fetchAttributeTree, parseTreeKind, updateTreeItem } from "../utils/attribute-trees";

const router = Router();

const categorySchema = z.string().trim().min(1).max(100);
const createSchema = z.object({
    category: z.string().trim().min(1).max(100),
    // 200 was too tight once this table started holding Q&A answer text
    // (full sentences/paragraphs), not just short option names.
    name: z.string().trim().min(1).max(2000),
    // Set only when this row is a child of another attribute in the same
    // category (e.g. an answer under a Q&A question) — omitted/null for a
    // normal top-level entry. A uuid (row in this table) or an old-DRM row id
    // such as "legacy-buyer-40" (Buyer Detail references under old buyers).
    parentId: z.string().trim().max(100).nullable().optional(),
    // Set only for categories that carry a default numeric value alongside
    // the name (e.g. "Penalty Head" rows each have a standard deduction
    // amount) — omitted/null everywhere else.
    amount: z.coerce.number().nullable().optional(),
    // Free-text date label ("Govt Leave": "DD Mon"; "Account Monthly Task":
    // a bare day-of-month) — omitted/null everywhere else.
    dateLabel: z.string().trim().max(50).nullable().optional(),
    // Office branch a recurring "Account Monthly Task" line belongs to —
    // omitted/null everywhere else.
    branch: z.string().trim().max(100).nullable().optional(),
    // Contact info on a "Buyer Detail" child row (a reference/contact under
    // a top-level buyer) — omitted/null everywhere else.
    email: z.string().trim().max(255).nullable().optional(),
    phone: z.string().trim().max(50).nullable().optional(),
});

function actorId(req: any): string | undefined {
    return req.user?.userId ?? req.user?.id ?? req.user?.user_id;
}

// Company Business Type — legacy hierarchical catalog (webxl_category, uae=type + nested tags).
router.get(
    "/attributes/company-business-type/tree",
    requireActionPermission("attributes.view"),
    async (_req, res) => {
        try {
            const tree = await fetchCompanyBusinessCategoryTree();
            res.json(tree);
        } catch (error) {
            console.error("Error fetching company business category tree:", error);
            res.status(500).json({ error: "Failed to fetch company business types" });
        }
    },
);

router.get(
    "/attributes/legacy-departments",
    requireActionPermission("attributes.view"),
    async (_req, res) => {
        try {
            res.json(await fetchLegacyDepartmentRows());
        } catch (error) {
            console.error("Error fetching legacy departments:", error);
            res.status(500).json({ error: "Failed to fetch departments" });
        }
    },
);

// Alibaba Packages / Portfolio Categories: editable trees in drm.ab_packages /
// drm.portfolio_categories (copied from the legacy archive, which is never written).
// Add / edit: everyone who can open the Attributes page; delete: admin and HOD only.
router.get(
    "/attributes/:kind(alibaba-packages|portfolio-categories)/tree",
    requireActionPermission("attributes.view"),
    async (req, res) => {
        try {
            res.json(await fetchAttributeTree(parseTreeKind(String(req.params.kind))!));
        } catch (error) {
            console.error("Error fetching attribute tree:", error);
            res.status(500).json({ error: "Failed to fetch items" });
        }
    },
);

const treeItemSchema = z.object({
    name: z.string().trim().min(1).max(200).optional(),
    parentId: z.string().uuid().nullable().optional(),
    price: z.coerce.number().min(0).nullable().optional(),
    kind: z.enum(["package", "service"]).nullable().optional(),
});

router.post(
    "/attributes/:kind(alibaba-packages|portfolio-categories)/items",
    requireRole(...ATTRIBUTE_WRITE_ROLES),
    async (req, res) => {
        const kind = parseTreeKind(String(req.params.kind))!;
        const parsed = treeItemSchema.safeParse(req.body);
        if (!parsed.success || !parsed.data.name) return res.status(400).json({ error: "Name is required" });
        try {
            const item = await createTreeItem(kind, parsed.data, actorId(req) ?? null);
            await AuditLogService.record({
                actorUserId: actorId(req), action: "attributes.create", module: "attributes",
                entityType: kind, entityId: item.id, after: parsed.data, req,
            });
            res.status(201).json(item);
        } catch (error: any) {
            res.status(400).json({ error: error?.message || "Failed to add item" });
        }
    },
);

router.patch(
    "/attributes/:kind(alibaba-packages|portfolio-categories)/items/:id",
    requireRole(...ATTRIBUTE_WRITE_ROLES),
    async (req, res) => {
        const kind = parseTreeKind(String(req.params.kind))!;
        const parsed = treeItemSchema.safeParse(req.body);
        if (!parsed.success || !z.string().uuid().safeParse(req.params.id).success) {
            return res.status(400).json({ error: "Invalid data" });
        }
        try {
            const item = await updateTreeItem(kind, String(req.params.id), parsed.data, actorId(req) ?? null);
            if (!item) return res.status(404).json({ error: "Item not found" });
            await AuditLogService.record({
                actorUserId: actorId(req), action: "attributes.update", module: "attributes",
                entityType: kind, entityId: item.id, after: parsed.data, req,
            });
            res.json(item);
        } catch (error: any) {
            res.status(400).json({ error: error?.message || "Failed to update item" });
        }
    },
);

router.delete(
    "/attributes/:kind(alibaba-packages|portfolio-categories)/items/:id",
    requireRole(...ATTRIBUTE_DELETE_ROLES),
    async (req, res) => {
        const kind = parseTreeKind(String(req.params.kind))!;
        if (!z.string().uuid().safeParse(req.params.id).success) return res.status(400).json({ error: "Invalid id" });
        try {
            const removed = await deleteTreeItem(kind, String(req.params.id), actorId(req) ?? null);
            if (!removed) return res.status(404).json({ error: "Item not found" });
            await AuditLogService.record({
                actorUserId: actorId(req), action: "attributes.delete", module: "attributes",
                entityType: kind, entityId: String(req.params.id), before: { names: removed }, req,
            });
            res.json({ success: true, removed });
        } catch (error) {
            console.error("Error deleting attribute tree item:", error);
            res.status(500).json({ error: "Failed to delete item" });
        }
    },
);

// GET /api/attributes/:category — authenticated-only (feeds dropdowns app-wide).
router.get(
    "/attributes/:category",
    requireActionPermission("attributes.view"),
    async (req, res) => {
        try {
            const parsed = categorySchema.safeParse(req.params.category);
            if (!parsed.success) {
                return res.status(400).json({ error: "Invalid category" });
            }
            const category = parsed.data;
            const { modernCategories } = resolveAttributeUiSources(category);

            let entries: (typeof attributes.$inferSelect)[] = [];
            if (modernCategories.length) {
                entries = await db
                    .select()
                    .from(attributes)
                    .where(and(inArray(attributes.category, modernCategories), isNull(attributes.deletedAt)))
                    .orderBy(asc(attributes.createdAt));
                entries = await filterModernRowsForSidebar(category, entries);
                // A child of an old-DRM row: its parent id is the legacy one.
                entries = entries.map((e) => (e.parentId || !e.legacyParentRef ? e : { ...e, parentId: e.legacyParentRef as any }));
            }

            const legacyRows = await fetchLegacyAttributesForCategory(category);
            const merged = mergeAttributeLists(category, entries as any, legacyRows);

            res.json(merged);
        } catch (error) {
            console.error("Error fetching attributes:", error);
            res.status(500).json({ error: "Failed to fetch attributes" });
        }
    },
);

// POST /api/attributes — admin / super_hod only (audited).
router.post(
    "/attributes",
    requireActionPermission("attributes.create"),
    async (req, res) => {
        try {
            const parsed = createSchema.safeParse(req.body);
            if (!parsed.success) {
                const f = parsed.error.flatten().fieldErrors as Record<string, string[] | undefined>;
                const bad = Object.keys(f).filter((k) => f[k]?.length);
                const msg = bad.includes("category") || bad.includes("name")
                    ? "Category and Name are required"
                    : `Invalid ${bad.join(", ") || "input"}${bad.length ? `: ${bad.map((k) => f[k]![0]).join("; ")}` : ""}`;
                return res.status(400).json({ error: msg, message: msg });
            }
            const { category, name, amount, dateLabel, branch, email, phone } = parsed.data;
            // Parent: a row of this table (uuid) or one that is still only in the old DRM.
            const rawParent = parsed.data.parentId || null;
            const isUuid = !!rawParent && z.string().uuid().safeParse(rawParent).success;
            const isLegacyParent = !!rawParent && /^legacy-[a-z0-9-]+-\d+$/i.test(rawParent);
            if (rawParent && !isUuid && !isLegacyParent) {
                return res.status(400).json({ error: "Invalid parent", message: "Invalid parent" });
            }
            const parentId = isUuid ? rawParent : null;
            const legacyParentRef = isLegacyParent ? rawParent : null;
            const storageCategory = resolveAttributeStorageCategory(category);

            const [newEntry] = await db
                .insert(attributes)
                .values({
                    category: storageCategory,
                    name,
                    parentId: parentId ?? null,
                    legacyParentRef,
                    amount: amount != null ? String(amount) : null,
                    dateLabel: dateLabel ?? null,
                    branch: branch ?? null,
                    email: email ?? null,
                    phone: phone ?? null,
                })
                .returning();

            await AuditLogService.record({
                actorUserId: actorId(req),
                action: "attributes.create",
                module: "attributes",
                entityType: "Attribute",
                entityId: String(newEntry?.id ?? ""),
                after: { category, name, parentId: parentId ?? legacyParentRef ?? null, amount: amount ?? null, dateLabel: dateLabel ?? null, branch: branch ?? null, email: email ?? null, phone: phone ?? null },
                req,
            });

            res.status(201).json(newEntry);
        } catch (error) {
            console.error("Error creating attribute:", error);
            res.status(500).json({ error: "Failed to create attribute" });
        }
    },
);

// DELETE /api/attributes/:id — admin / super_hod only (audited).
router.delete(
    "/attributes/:id",
    requireActionPermission("attributes.delete"),
    async (req, res) => {
        try {
            const id = String(req.params.id);
            const legacyAttrPk = parseLegacyAttributeId(id);
            if (legacyAttrPk) {
                const deleted = await deleteLegacyAttributeRow(legacyAttrPk, actorId(req) ?? null);
                if (!deleted) {
                    return res.status(404).json({ error: "Legacy attribute not found" });
                }
                await AuditLogService.record({
                    actorUserId: actorId(req),
                    action: "attributes.delete",
                    module: "attributes",
                    entityType: "LegacyAttribute",
                    entityId: legacyAttrPk,
                    before: { legacySource: "legacy_archive.webxl_attribute" },
                    req,
                });
                return res.json({ success: true });
            }
            const legacyQuestionPk = parseLegacyQuestionId(id);
            if (legacyQuestionPk) {
                const deleted = await deleteLegacyQuestionRow(legacyQuestionPk, actorId(req) ?? null);
                if (!deleted) {
                    return res.status(404).json({ error: "Legacy Q&A row not found" });
                }
                await AuditLogService.record({
                    actorUserId: actorId(req),
                    action: "attributes.delete",
                    module: "attributes",
                    entityType: "LegacyQuestion",
                    entityId: legacyQuestionPk,
                    before: { legacySource: "legacy_archive.webxl_questions" },
                    req,
                });
                return res.json({ success: true });
            }

            const legacyArchiveDeletes: Array<{
                pk: string | null;
                remove: (id: string, userId?: string | null) => Promise<boolean>;
                entityType: string;
                legacySource: string;
            }> = [
                { pk: parseLegacyWhatsappId(id), remove: deleteLegacyWhatsappRow, entityType: "LegacyWhatsapp", legacySource: "legacy_archive.webxl_whatsapp" },
                { pk: parseLegacyPenaltyId(id), remove: deleteLegacyPenaltyHeadRow, entityType: "LegacyPenalty", legacySource: "legacy_archive.webxl_penalty_head" },
                { pk: parseLegacyBuyerId(id), remove: deleteLegacyBuyerRow, entityType: "LegacyBuyer", legacySource: "legacy_archive.webxl_dollar_buyer" },
                { pk: parseLegacyDepartmentId(id), remove: deleteLegacyDepartmentRow, entityType: "LegacyDepartment", legacySource: "legacy_archive.webxl_department" },
                { pk: parseLegacyAbPackageId(id), remove: deleteLegacyAbPackageRow, entityType: "LegacyAbPackage", legacySource: "legacy_archive.webxl_ab_packages" },
                { pk: parseLegacyPortfolioCatId(id), remove: deleteLegacyPortfolioCatRow, entityType: "LegacyPortfolioCategory", legacySource: "legacy_archive.webxl_portfolio_categories" },
            ];
            for (const entry of legacyArchiveDeletes) {
                if (!entry.pk) continue;
                const deleted = await entry.remove(entry.pk, actorId(req) ?? null);
                if (!deleted) {
                    return res.status(404).json({ error: "Legacy row not found" });
                }
                await AuditLogService.record({
                    actorUserId: actorId(req),
                    action: "attributes.delete",
                    module: "attributes",
                    entityType: entry.entityType,
                    entityId: entry.pk,
                    before: { legacySource: entry.legacySource },
                    req,
                });
                return res.json({ success: true });
            }

            const [existing] = await db
                .select()
                .from(attributes)
                .where(eq(attributes.id, id));

            // Soft delete (and its child rows, e.g. a question's answers / a buyer's references).
            await db
                .update(attributes)
                .set({ deletedAt: new Date(), deletedBy: actorId(req) ?? null })
                .where(and(or(eq(attributes.id, id), eq(attributes.parentId, id)), isNull(attributes.deletedAt)));

            await AuditLogService.record({
                actorUserId: actorId(req),
                action: "attributes.delete",
                module: "attributes",
                entityType: "Attribute",
                entityId: id,
                before: existing
                    ? { category: existing.category, name: existing.name }
                    : undefined,
                req,
            });

            res.json({ success: true });
        } catch (error) {
            console.error("Error deleting attribute:", error);
            res.status(500).json({ error: "Failed to delete attribute" });
        }
    },
);

export default router;
