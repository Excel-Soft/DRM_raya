import { Router } from "express";
import multer from "multer";
import path from "path";
import fs from "fs";
import { pool } from "../db";
import { managerRolesForDepartment, notifyRoles, notifyUserIds } from "../utils/action-notify";

const router = Router();

// Real disk-backed file storage — mirrors portfolio-routes.ts's multer setup.
// The previous version of this route never actually received a file; the
// frontend only read the picked file's *name* client-side and sent that
// string as "documentUrl", so nothing was ever stored anywhere and the
// resulting "view document" link on any downstream dashboard could never work.
const PROJECT_DOC_UPLOAD_DIR = path.join(process.cwd(), "uploads", "project-documents");
fs.mkdirSync(PROJECT_DOC_UPLOAD_DIR, { recursive: true });

const storage = multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, PROJECT_DOC_UPLOAD_DIR),
    filename: (_req, file, cb) => {
        const unique = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
        cb(null, `${unique}${path.extname(file.originalname)}`);
    },
});

const upload = multer({
    storage,
    limits: { fileSize: 15 * 1024 * 1024 }, // 15MB
}).array("document", 20); // several files at once (logo, banner, certificates …)

// POST /api/projects/:id/documents - Upload document and project details
router.post("/:id/documents", (req, res, next) => {
    upload(req as any, res as any, (err: any) => {
        if (err) {
            console.error("Error uploading project document:", err);
            return res.status(400).json({ error: err.message || "Failed to upload document" });
        }
        next();
    });
}, async (req: any, res: any) => {
    try {
        if (!req.user) return res.status(401).json({ error: "Not authenticated" });

        const { id } = req.params;
        const {
            packageName, minisiteUrl, phone, mobile,
            address, reference, categories, detailNotes,
            evidenceUrl, documentUrl
        } = req.body;

        // Ensure project exists
        const projectRes = await pool.query(`SELECT id FROM drm.projects WHERE id = $1`, [id]);
        if (projectRes.rows.length === 0) {
            return res.status(404).json({ error: "Project not found" });
        }

        // Block re-upload once the routed department has already verified the
        // current document — matches pms-pending-approvals.tsx's own
        // isVerifiedNow logic (latest APPROVED project_documents row newer
        // than any later rejection). A rejection always re-opens uploads
        // again; this only locks the genuinely-done state.
        const verifyState = await pool.query(
            `SELECT
               (SELECT max(pd.updated_at) FROM drm.project_documents pd WHERE pd.project_id = $1 AND pd.status = 'APPROVED') as approved_at,
               (SELECT max(rh.created_at) FROM drm.product_posting_workflows wf2
                  JOIN drm.product_posting_rework_history rh ON rh.workflow_id = wf2.id
                  WHERE wf2.project_id = $1 AND rh.action = 'DOCUMENT_REJECTED') as rejected_at`,
            [id],
        );
        const { approved_at: approvedAt, rejected_at: rejectedAt } = verifyState.rows[0] || {};
        if (approvedAt && (!rejectedAt || new Date(approvedAt) > new Date(rejectedAt))) {
            return res.status(409).json({
                error: "This document has already been verified by the department. No further upload is needed.",
            });
        }

        // --- Resolve Target Department ---
        // 1. Prioritize resolving from the project's service_type in the catalog (Dynamic resolution)
        // 2. If that fails, try to resolve from the packageName submitted in this form.
        // 3. If that fails, fall back to the project's already-assigned department_type.
        const projectRow = await pool.query(
            `SELECT department_type, service_type FROM drm.projects WHERE id = $1`,
            [id]
        );

        let projDept: string | null = null;
        
        const serviceType = projectRow.rows[0]?.service_type;
        if (serviceType) {
            const svcCheck = await pool.query(`
                SELECT COALESCE(ss.project_department, s_parent.project_department, s.project_department) AS project_department
                FROM (SELECT $1::text AS s_name) AS input
                LEFT JOIN drm.service_subservices ss ON ss.name = input.s_name
                LEFT JOIN drm.services s_parent ON s_parent.id = ss.service_id
                LEFT JOIN drm.services s ON s.name = input.s_name
                LIMIT 1
            `, [serviceType]);
            projDept = svcCheck.rows[0]?.project_department || null;
        }

        if (!projDept && packageName) {
            // 2. Try to resolve from the packageName submitted in the form
            const pkgCheck = await pool.query(`
                SELECT COALESCE(ss.project_department, s_parent.project_department, s.project_department) AS project_department
                FROM (SELECT $1::text AS s_name) AS input
                LEFT JOIN drm.service_subservices ss ON ss.name = input.s_name
                LEFT JOIN drm.services s_parent ON s_parent.id = ss.service_id
                LEFT JOIN drm.services s ON s.name = input.s_name
                LIMIT 1
            `, [packageName]);
            projDept = pkgCheck.rows[0]?.project_department || null;
        }

        if (!projDept) {
            // 3. Fall back to the project's already-assigned department_type
            projDept = projectRow.rows[0]?.department_type || null;
        }

        if (!projDept) {
            return res.status(400).json({
                error: "Project Target Department is not assigned to this service. Please assign a department to this service first."
            });
        }
        // ------------------------------------------------

        // Real uploaded file takes priority; documentUrl/evidenceUrl strings stay
        // as a fallback for any caller that still posts a URL directly instead
        // of a file (kept for backward compatibility, not used by this page anymore).
        const uploaded: any[] = Array.isArray(req.files) ? req.files : req.file ? [req.file] : [];
        const docUrls: string[] = uploaded.length
            ? uploaded.map((f) => `/uploads/project-documents/${f.filename}`)
            : [documentUrl || evidenceUrl || 'uploaded-document'];

        // Everything below writes state that must land together: a project_documents
        // row with no matching product_posting_workflows row is exactly the silent
        // inconsistency that made #1043/#1044 invisible to the D&D manager's queue
        // (which requires a workflow row to exist) despite the document upload
        // itself having "succeeded". Wrapping it in one transaction means a failure
        // partway now rolls everything back and surfaces a real error to retry,
        // instead of leaving a project stuck in this half-uploaded state again.
        const client = await pool.connect();
        try {
            await client.query('BEGIN');

            // Upsert project_details safely without ON CONFLICT (in case of missing unique constraint)
            const checkDetails = await client.query(`SELECT id FROM drm.project_details WHERE project_id = $1`, [id]);
            if (checkDetails.rows.length === 0) {
                await client.query(`
                    INSERT INTO drm.project_details (
                        project_id, package_name, minisite_url, phone, mobile,
                        address, reference, categories, detail_notes, evidence_url,
                        created_at, updated_at
                    ) VALUES (
                        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now(), now()
                    )
                `, [
                    id, packageName || null, minisiteUrl || null, phone || null, mobile || null,
                    address || null, reference || null, categories || null, detailNotes || null,
                    evidenceUrl || null
                ]);
            } else {
                await client.query(`
                    UPDATE drm.project_details SET
                        package_name = $2,
                        minisite_url = $3,
                        phone = $4,
                        mobile = $5,
                        address = $6,
                        reference = $7,
                        categories = $8,
                        detail_notes = $9,
                        evidence_url = $10,
                        updated_at = now()
                    WHERE project_id = $1
                `, [
                    id, packageName || null, minisiteUrl || null, phone || null, mobile || null,
                    address || null, reference || null, categories || null, detailNotes || null,
                    evidenceUrl || null
                ]);
            }

            // One project_documents row per file (all of the same upload share created_at).
            for (const docUrl of docUrls) {
                await client.query(`
                    INSERT INTO drm.project_documents (project_id, document_url, uploaded_by_user_id, status, created_at, updated_at)
                    VALUES ($1, $2, $3, 'PENDING', now(), now())
                `, [id, docUrl, req.user.userId]);
            }

            // All departments (P&P, D&D, IT, SEO/SMM, etc.) now rely on the product_posting_workflows 
            // table for document upload/rejection history and manager queues.
            const wfRes = await client.query(`
                SELECT id FROM drm.product_posting_workflows WHERE project_id = $1
            `, [id]);

            if (wfRes.rows.length === 0) {
                await client.query(`
                    INSERT INTO drm.product_posting_workflows (
                        project_id, current_phase, salesperson_uploaded_at, created_at, updated_at
                    ) VALUES (
                        $1, 'PENDING_PROJECT', now(), now(), now()
                    )
                `, [id]);
            } else {
                await client.query(`
                    UPDATE drm.product_posting_workflows
                    SET salesperson_uploaded_at = now(), updated_at = now(), current_phase = 'PENDING_PROJECT'
                    WHERE project_id = $1
                `, [id]);
            }

            // Change project status to Active if it was Documents Pending, and route to the correct department
            await client.query(`
                UPDATE drm.projects SET status = 'Active', department_type = $2 WHERE id = $1 AND status = 'Documents Pending'
            `, [id, projDept]);

            await client.query('COMMIT');
        } catch (txError) {
            await client.query('ROLLBACK');
            throw txError;
        } finally {
            client.release();
        }

        void (async () => {
            const pr = await pool.query(
                `SELECT p.name, p.department_type, c.company_name FROM drm.projects p
                   LEFT JOIN drm.customers c ON c.id = p.customer_id WHERE p.id = $1`, [id]);
            const row = pr.rows[0] || {};
            const dept = managerRolesForDepartment(projDept) || managerRolesForDepartment(row.department_type);
            if (!dept) return;
            await notifyRoles(dept.roles, {
                actorId: req.user.userId,
                message: `New project document uploaded for '${row.name || "project"}'${row.company_name ? ` (${row.company_name})` : ""} and is waiting for verification.`,
                module: "pms", entityType: "project", entityId: String(id), targetUrl: "/pms",
            });
        })().catch((e) => console.error("[project-doc] upload notify failed", e));

        res.status(200).json({ success: true, message: "Document uploaded successfully" });
    } catch (error) {
        console.error("Error uploading document:", error);
        res.status(500).json({ error: "Failed to upload document" });
    }
});

// GET /documents/pending - Stub endpoint for pending documents
router.get("/documents/pending", async (req: any, res: any) => {
    // This endpoint was called by the frontend but not implemented.
    // The product-posting-dashboard relies on /manager/queue instead,
    // so we return an empty array here to prevent 500 errors.
    return res.json([]);
});

// PUT /documents/:id/verify - Verify project document
router.put("/documents/:id/verify", async (req: any, res: any) => {
    try {
        if (!req.user) return res.status(401).json({ error: "Not authenticated" });
        const { id } = req.params;
        const { action, reason } = req.body;
        
        const status = action === 'APPROVE' ? 'APPROVED' : 'REJECTED';
        
        let docRes = await pool.query(
            `UPDATE drm.project_documents SET status = $1, updated_at = now() WHERE id::text = $2 RETURNING id, project_id, uploaded_by_user_id`,
            [status, id]
        );

        // Old-DRM projects (and any project verified without an uploaded file) reach this
        // endpoint with the PROJECT id, because there is no document row. Before, that returned
        // 404 "Document not found", so Approve/Reject silently did nothing for them. Now the
        // decision is stored on the project's workflow row instead (created when missing).
        if (docRes.rowCount === 0) {
            const pr = await pool.query(
                `SELECT p.id, p.created_by AS uploaded_by_user_id FROM drm.projects p
                  WHERE p.id::text = $1 AND coalesce(p.is_deleted, false) = false`,
                [id]
            );
            if (pr.rowCount === 0) return res.status(404).json({ error: "Document not found" });
            await pool.query(
                `INSERT INTO drm.product_posting_workflows (project_id, current_phase, created_at, updated_at)
                 VALUES ($1, 'PENDING_PROJECT', now(), now())
                 ON CONFLICT (project_id) DO NOTHING`,
                [pr.rows[0].id]
            );
            docRes = { ...pr, rows: [{ id: null, project_id: pr.rows[0].id, uploaded_by_user_id: pr.rows[0].uploaded_by_user_id }] } as any;
        }
        
        const projectId = docRes.rows[0].project_id;

        // The decision is for the project's upload: the other files still pending on this
        // project (several files can be uploaded at once) get the same status.
        if (docRes.rows[0].id) {
            await pool.query(
                `UPDATE drm.project_documents SET status = $1, updated_at = now()
                  WHERE project_id = $2 AND status = 'PENDING' AND id::text <> $3`,
                [status, projectId, String(docRes.rows[0].id)]
            );
        }
        
        if (status === 'REJECTED') {
            const wfRes = await pool.query(
                `SELECT id, current_phase FROM drm.product_posting_workflows WHERE project_id = $1`,
                [projectId]
            );
            if (wfRes.rows.length > 0) {
                await pool.query(
                    `INSERT INTO drm.product_posting_rework_history (workflow_id, from_phase, to_phase, action, remarks, actor_user_id)
                     VALUES ($1, $2, 'PENDING_PROJECT', 'DOCUMENT_REJECTED', $3, $4)`,
                    [wfRes.rows[0].id, wfRes.rows[0].current_phase, reason, req.user?.userId || req.user?.id]
                );
                
                await pool.query(
                    `UPDATE drm.product_posting_workflows SET current_phase = 'RETURNED_FOR_CHANGE', return_count = return_count + 1, updated_at = now() WHERE id = $1`,
                    [wfRes.rows[0].id]
                );
            }
        } else {
            // If approved, move phase to VERIFICATION_COMPLETE
            await pool.query(
                `UPDATE drm.product_posting_workflows SET current_phase = 'VERIFICATION_COMPLETE', updated_at = now() WHERE project_id = $1`,
                [projectId]
            );
        }

        void (async () => {
            const pr = await pool.query(`SELECT name, owner_user_id FROM drm.projects WHERE id = $1`, [projectId]);
            const name = pr.rows[0]?.name || "project";
            await notifyUserIds([docRes.rows[0].uploaded_by_user_id, pr.rows[0]?.owner_user_id], {
                actorId: req.user?.userId || req.user?.id,
                type: status === 'APPROVED' ? "SUCCESS" : "WARNING",
                message: status === 'APPROVED'
                    ? `The document for project '${name}' was verified by the department.`
                    : `The document for project '${name}' was rejected. Please upload it again.${reason ? ` Reason: ${reason}` : ""}`,
                module: "pms", entityType: "project", entityId: String(projectId), targetUrl: "/pms",
            });
        })().catch((e) => console.error("[project-doc] verify notify failed", e));

        return res.json({ success: true });
    } catch (error) {
        console.error("Error verifying document:", error);
        return res.status(500).json({ error: "Failed to verify document" });
    }
});

/**
 * Files the sales person uploaded for an old-DRM project in the old DRM
 * (legacy_archive.webxl_project_img.images = "<stored name>|<original name>", read only).
 * Only the names and dates are known here; the files themselves stay on the old server.
 */
async function legacyProjectFiles(projectId: string): Promise<Array<{ name: string; storedName: string; uploadedAt: string | null }>> {
    try {
        const r = await pool.query(`
            SELECT img.images, img.create_date
              FROM migration_meta.migration_legacy_ids m
              JOIN legacy_archive.webxl_project_img img ON btrim(img.pid) = btrim(m.legacy_id)
             WHERE m.modern_table = 'projects' AND m.modern_id = $1::text
               AND nullif(btrim(img.images), '') IS NOT NULL
             ORDER BY img._legacy_pk::bigint DESC
             LIMIT 20`, [String(projectId)]);
        return r.rows.map((x: any) => {
            const [stored, original] = String(x.images).split("|");
            return {
                storedName: (stored || "").trim(),
                name: (original || stored || "").trim(),
                uploadedAt: x.create_date ? String(x.create_date) : null,
            };
        });
    } catch {
        return [];
    }
}

// GET /api/projects/:id/details - Fetch project details
router.get("/:id/details", async (req: any, res: any) => {
    try {
        if (!req.user) return res.status(401).json({ error: "Not authenticated" });
        const { id } = req.params;
        
        const detailsRes = await pool.query(`
            SELECT pd.*, 
                   json_build_object(
                       'id', p.id,
                       'companyName', COALESCE(c.company_name, inv.company_name, p.name)
                   ) as project
            FROM drm.project_details pd
            JOIN drm.projects p ON p.id = pd.project_id
            LEFT JOIN drm.customers c ON c.id = p.customer_id
            LEFT JOIN drm.product_posting_invoices inv ON inv.id = p.invoice_id
            WHERE pd.project_id = $1
        `, [id]);
        
        if (detailsRes.rows.length === 0) {
            // Provide fallback if no details uploaded yet
            const projectRes = await pool.query(`
                SELECT p.id, COALESCE(c.company_name, inv.company_name, p.name) as "companyName", p.created_at as "createdAt"
                FROM drm.projects p
                LEFT JOIN drm.customers c ON c.id = p.customer_id
                LEFT JOIN drm.product_posting_invoices inv ON inv.id = p.invoice_id
                WHERE p.id = $1
            `, [id]);
            if (projectRes.rows.length > 0) {
                // Old-DRM projects keep the sales form (package, web url, phone, ...) as JSON in
                // legacy_archive.webxl_project_data (read only). Use the latest one when present.
                let legacy: any = null;
                try {
                    const lr = await pool.query(`
                        SELECT d.data, d.create_at
                          FROM migration_meta.migration_legacy_ids m
                          JOIN legacy_archive.webxl_project_data d
                            ON btrim(d.pro_id) = btrim(m.legacy_id) AND d._source_table = 'webxl_project_data'
                         WHERE m.modern_table = 'projects' AND m.modern_id = $1::text
                           AND d.data ~ '^\\s*[{]'
                         ORDER BY d._legacy_pk::bigint DESC
                         LIMIT 1
                    `, [String(id)]);
                    if (lr.rows[0]?.data) {
                        legacy = JSON.parse(lr.rows[0].data);
                        legacy.__at = lr.rows[0].create_at;
                    }
                } catch (legacyErr) {
                    legacy = null;
                }
                const pick = (k: string) => {
                    const v = legacy?.[k];
                    return v == null || String(v).trim() === "" ? null : String(v).trim();
                };
                return res.json({ data: {
                    project: projectRes.rows[0],
                    createdAt: projectRes.rows[0].createdAt,
                    legacyFiles: await legacyProjectFiles(String(id)),
                    ...(legacy ? {
                        packageName: pick("package"),
                        minisiteUrl: pick("web_url"),
                        phone: pick("phone"),
                        mobile: pick("mobile"),
                        address: pick("address"),
                        reference: pick("referance_web"),
                        categories: pick("categories"),
                        detailNotes: pick("detail"),
                        legacySubmittedAt: legacy.__at || null,
                    } : {}),
                } });
            }
            return res.status(404).json({ error: "Project not found" });
        }
        
        const row = detailsRes.rows[0];
        res.json({
            data: {
                project: row.project,
                packageName: row.package_name,
                minisiteUrl: row.minisite_url,
                phone: row.phone,
                mobile: row.mobile,
                address: row.address,
                reference: row.reference,
                categories: row.categories,
                detailNotes: row.detail_notes,
                evidenceUrl: row.evidence_url,
                createdAt: row.created_at,
                updatedAt: row.updated_at,
                legacyFiles: await legacyProjectFiles(String(id)),
            }
        });
    } catch (error) {
        console.error("Error fetching project details:", error);
        res.status(500).json({ error: "Failed to fetch project details" });
    }
});

// GET /api/projects/:id/documents - Fetch project documents
router.get("/:id/documents", async (req: any, res: any) => {
    try {
        if (!req.user) return res.status(401).json({ error: "Not authenticated" });
        const { id } = req.params;
        
        const docsRes = await pool.query(`
            SELECT id, document_url as "documentUrl", status, created_at as "createdAt"
            FROM drm.project_documents
            WHERE project_id = $1
            ORDER BY created_at DESC
        `, [id]);
        
        res.json({ data: docsRes.rows });
    } catch (error) {
        console.error("Error fetching project documents:", error);
        res.status(500).json({ error: "Failed to fetch project documents" });
    }
});

export const projectDocRouter = router;
