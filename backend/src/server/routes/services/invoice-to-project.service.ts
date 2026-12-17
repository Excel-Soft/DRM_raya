import { pool } from "../../db";
import { notifyProjectCreated } from "../../utils/action-notify";

function makeStub(label: string): any {
  return new Proxy(function () {}, {
    get(_target, prop) {
      if (prop === "then") return undefined;
      return makeStub(label + "." + String(prop));
    },
    apply(_target, _thisArg, args) {
      console.warn("[stub] " + label + "(...) called — real implementation is missing from this checkout.");
      return Promise.resolve(undefined);
    },
  });
}

export const createOrLinkProjectForApprovedInvoice = async ({
  invoiceId,
  actorUserId,
  req,
}: any) => {
  try {
    const invRes = await pool.query(`SELECT * FROM drm.product_posting_invoices WHERE id = $1`, [invoiceId]);
    const inv = invRes.rows[0];
    if (!inv) return { ok: false, reason: "Invoice not found" };

    return await createOrLinkProjectForLegacySource({
      sourceId: invoiceId,
      customerId: inv.customer_id,
      ownerUserId: inv.sales_exec_id || actorUserId,
      name: inv.company_name || 'Project from Invoice',
      description: `Project created from Invoice ${inv.invoice_number || inv.id}`,
      actorUserId,
      req,
    });
  } catch (err) {
    console.error("Failed to create project for invoice:", err);
    return { ok: false, reason: "Unexpected error" };
  }
};
export const createOrLinkProjectForGm = async ({
  gmId,
  customerId,
  ownerUserId,
  name,
  description,
  actorUserId,
  req,
}: any) => {
  try {
    const existing = await pool.query(
      `SELECT id FROM drm.projects WHERE gm_id = $1 AND COALESCE(is_deleted, false) = false LIMIT 1`,
      [String(gmId)]
    );
    if (existing.rows[0]) {
      return { ok: true, created: false, linked: true, projectId: existing.rows[0].id, reason: "Already exists" };
    }

    const ins = await pool.query(
      `INSERT INTO drm.projects (
          gm_id, name, customer_id, owner_user_id, status, department_type, description, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, 'Active', NULL, $5, now(), now()) RETURNING id`,
      [String(gmId), name || 'Project from GM', customerId, ownerUserId, description || '']
    );

    // Update GM entry status
    await pool.query(
      `UPDATE drm.gm_entries SET status = 'Approved' WHERE id = $1`,
      [gmId]
    );

    // Central hook: every caller (account routes, company ledger, ...) gets the
    // department-manager notification from here — callers must not repeat it.
    void notifyProjectCreated(ins.rows[0].id, actorUserId);
    return { ok: true, created: true, linked: false, projectId: ins.rows[0].id };
  } catch (err) {
    console.error("Failed to create project for GM:", err);
    return { ok: false, reason: "Unexpected error" };
  }
};

async function resolveLegacySourceKind(
  sourceId: string,
): Promise<"product_posting" | "standard_invoice" | "quotation" | null> {
  const ppi = await pool.query(
    `SELECT id FROM drm.product_posting_invoices WHERE id = $1 LIMIT 1`,
    [sourceId],
  );
  if (ppi.rows[0]) return "product_posting";
  const inv = await pool.query(`SELECT id FROM drm.invoices WHERE id = $1 LIMIT 1`, [sourceId]);
  if (inv.rows[0]) return "standard_invoice";
  const q = await pool.query(`SELECT id FROM drm.quotations WHERE id = $1 LIMIT 1`, [sourceId]);
  if (q.rows[0]) return "quotation";
  return null;
}

export async function createOrLinkProjectForLegacySource({
  sourceId,
  customerId,
  ownerUserId,
  name,
  description,
  actorUserId,
  req,
}: any) {
  try {
    const existing = await pool.query(
      `SELECT id FROM drm.projects
         WHERE COALESCE(is_deleted, false) = false
           AND (legacy_source_id = $1::text OR invoice_id = $1::uuid)
         LIMIT 1`,
      [sourceId],
    );
    if (existing.rows[0]) {
      return { ok: true, created: false, linked: true, projectId: existing.rows[0].id, reason: "Already exists" };
    }
    
    let deptType = 'DESIGN_DEVELOPMENT';
    let serviceType = '';
    
    // Function to check items against service_subservices for proper routing
    const resolveDepartmentFromItems = async (items: any[]) => {
        if (!items || items.length === 0) return false;
        for (let item of items) {
            // productId is a uuid for catalogue items, but some invoices store the service
            // NAME there (e.g. "Alibaba Product Posting"): querying it as a uuid threw and
            // the whole project creation failed after the invoice was already approved.
            const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
            if (item.productId && !UUID_RE.test(String(item.productId))) {
                item = { ...item, name: String(item.productId) };
            }
            if (item.productId && UUID_RE.test(String(item.productId))) {
                const ssById = await pool.query(`
                    SELECT COALESCE(ss.project_department, s_parent.project_department) AS project_department
                    FROM drm.service_subservices ss
                    LEFT JOIN drm.services s_parent ON s_parent.id = ss.service_id
                    WHERE ss.id = $1 LIMIT 1
                `, [item.productId]);
                if (ssById.rows[0] && ssById.rows[0].project_department) {
                    deptType = ssById.rows[0].project_department;
                    serviceType = item.name;
                    return true;
                }
                const sById = await pool.query(`SELECT project_department FROM drm.services WHERE id = $1 LIMIT 1`, [item.productId]);
                if (sById.rows[0] && sById.rows[0].project_department) {
                    deptType = sById.rows[0].project_department;
                    serviceType = item.name;
                    return true;
                }
            }
            // First check subservices
            const ssRes = await pool.query(`
                SELECT COALESCE(ss.project_department, s_parent.project_department) AS project_department
                FROM drm.service_subservices ss
                LEFT JOIN drm.services s_parent ON s_parent.id = ss.service_id
                WHERE ss.name = $1 LIMIT 1
            `, [item.name]);
            if (ssRes.rows[0] && ssRes.rows[0].project_department) {
                deptType = ssRes.rows[0].project_department;
                serviceType = item.name;
                return true;
            }
            // Then check main services
            const sRes = await pool.query(`SELECT project_department FROM drm.services WHERE name = $1 LIMIT 1`, [item.name]);
            if (sRes.rows[0] && sRes.rows[0].project_department) {
                deptType = sRes.rows[0].project_department;
                serviceType = item.name;
                return true;
            }
        }
        // Fallback: If not matched in db exactly, look for keywords
        const hasSeoSmm = items.some((it: any) => 
            String(it.name).toUpperCase().includes('SEO') || 
            String(it.name).toUpperCase().includes('SMM')
        );
        if (hasSeoSmm) {
            deptType = 'SEO/SMM';
            serviceType = items[0]?.name || '';
            return true;
        }
        return false;
    };

    const getItems = (row: any) => {
        if (!row || !row.items) return [];
        let items = row.items;
        if (typeof items === 'string') {
            try { items = JSON.parse(items); } catch (e) { items = []; }
        }
        return Array.isArray(items) ? items : [];
    };

    // Check invoice items
    const invRes = await pool.query(`SELECT items FROM drm.invoices WHERE id = $1`, [sourceId]);
    const invItems = getItems(invRes.rows[0]);
    if (invItems.length > 0) {
        await resolveDepartmentFromItems(invItems);
    } else {
        // Fallback to check quotation items
        const qRes = await pool.query(`SELECT items FROM drm.quotations WHERE id = $1`, [sourceId]);
        const qItems = getItems(qRes.rows[0]);
        if (qItems.length > 0) {
            await resolveDepartmentFromItems(qItems);
        }
    }

    const sourceKind = await resolveLegacySourceKind(sourceId);
    const useProductPostingFk = sourceKind === "product_posting";

  const ins = await pool.query(
      `INSERT INTO drm.projects (
          invoice_id, legacy_source_id, project_type,
          name, customer_id, owner_user_id, status, department_type, service_type, description, created_at, updated_at
       ) VALUES ($1, $2, 'INVOICE_ROOT', $3, $4, $5, 'Active', $6, $7, $8, now(), now()) RETURNING id`,
      [
        useProductPostingFk ? sourceId : null,
        useProductPostingFk ? null : sourceId,
        name || "Standard Project",
        customerId,
        ownerUserId,
        deptType,
        serviceType || null,
        description || "",
      ],
    );

    // Central hook (also covers invoice-project-threshold.service, which creates
    // projects only through this function) — callers must not repeat it.
    void notifyProjectCreated(ins.rows[0].id, actorUserId);
    return { ok: true, created: true, linked: false, projectId: ins.rows[0].id };
  } catch (err) {
    console.error("Failed to create project for legacy source:", err);
    return { ok: false, reason: "Unexpected error" };
  }
}
